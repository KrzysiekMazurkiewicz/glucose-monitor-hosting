import { createHash } from 'node:crypto';
import { DEFAULT_BRAND } from '../config.js';
import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { fromDisplay, MGDL_PER_MMOL } from '../domain/glucose-units.js';
import { isValidZone } from '../i18n/zone.js';
import type { GlucoseChange } from './glucose-stream.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Glukoza dla panelu klienta („Dziś”, „Start”). Orchestrator co tick ma dla każdej działającej instancji skrót ostatnich 24 h
 * odczytów i wpisów (posiłki, insulina, ruch, notatki) oraz najnowszy devicestatus (pętla, baterie); co 30 min także 14 dni
 * odczytów na statystyki i wiek sensora / wkłucia. Odczyty i wpisy pobiera przyrostowo (tylko nowsze niż ostatni znany, scalone
 * z poprzednim skrótem), a pełne okno 24 h raz na godzinę i zawsze, gdy coś budzi wątpliwość – patrz „Pobieranie przyrostowe”.
 * Wynik (skrót) trafia do glucose_snapshots. API tylko czyta skrót – nie ma trasy do instancji. Funkcje build*, merge*,
 * increment* i trimWindow są czyste (testy jednostkowe).
 * Z GLUCOSE_SOURCE=changestream nowe dokumenty przychodzą zdarzeniami z Mongo (applyGlucoseChange, services/glucose-stream.ts),
 * a odpytywanie przy żywym strumieniu jest tylko kontrolą (controlDue): pełne okno co godzinę, statystyki co 30 min, archiwum raz na dobę.
 */

export type Direction = 'DoubleUp' | 'SingleUp' | 'FortyFiveUp' | 'Flat' | 'FortyFiveDown' | 'SingleDown' | 'DoubleDown' | null;
/** [czas epoch ms, mg/dL, kierunek] – rosnąco w czasie */
export type Reading = [number, number, Direction];
export interface Treatment { at: number; kind: 'meal' | 'insulin' | 'activity' | 'note'; carbs?: number; insulin?: number; minutes?: number; text?: string }
export interface LoopState { app: string; at: number; iob: number | null; cob: number | null; basalRate: number | null; basalMinutesLeft: number | null; forecast: number[] }
export interface DeviceState { uploaderBattery: number | null; pumpBattery: number | null; pumpReservoir: number | null; sensorStartedAt: number | null; siteChangedAt: number | null; insulinChangedAt: number | null }
export interface Stats14 { from: number; to: number; readings: number; expected: number; bands: [number, number, number, number, number]; mean: number | null; gmi: number | null; cv: number | null; nights: { total: number; calm: number } }
export interface GlucoseSnapshot {
  readings: Reading[];
  treatments: Treatment[];
  loop: LoopState | null;
  device: DeviceState;
  stats14: Stats14 | null;
  /** bazy tymczasowe pętli z ostatnich 24 h (wykres „Dziś”) */
  tempBasals?: TempBasal[];
  /** zdarzenia terapii z ostatnich 24 h: zmiana profilu, cel tymczasowy, pętla wyłączona (karta pętli w „Dziś”) */
  events?: TherapyEvent[];
  /** zmiany profilu sprzed okna 24 h, które nadal obowiązują (profileBefore()): bez nich profil ustawiony dawniej niż dobę temu znikał */
  profileBefore?: TherapyEvent[];
}

const DAY = 86_400_000;
const DIRECTIONS = new Set(['DoubleUp', 'SingleUp', 'FortyFiveUp', 'Flat', 'FortyFiveDown', 'SingleDown', 'DoubleDown']);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
/**
 * czas w ms jako liczba całkowita: Nightscout zapisuje `date` tak, jak przysłał uploader, także z ułamkiem milisekundy, a archiwa rzutują czas
 * na bigint (ułamek = błąd zapisu w każdym ticku przez 24 h: zamrożona migawka, fałszywy „brak danych”, nieoceniane niskie cukry)
 */
const time = (v: unknown): number | null => {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Znaki, których Postgres nie przyjmie w tekście z Nightscouta: samotny surogat UTF-16 (emoji przecięte na pół albo zepsuty uploader;
 * JSON.stringify zapisuje go jako `\udXXX`, a jsonb go odrzuca) i U+0000 (text: „invalid byte sequence for encoding UTF8: 0x00”, jsonb:
 * „unsupported Unicode escape sequence”). W migawce to oznacza błąd zapisu w każdym ticku: zamrożona migawka, fałszywy „brak danych”
 * i nieoceniane niskie cukry, dopóki wpis jest w oknie 24 h.
 */
const NOT_STORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** tekst z Nightscouta: najwyżej `max` jednostek UTF-16 bez przecinania znaku na pół, znaki nie do zapisania w Postgresie zamienione na U+FFFD */
export function clipText(s: string, max: number): string {
  let t = s.replace(NOT_STORABLE, '\uFFFD');
  if (t.length > max) {
    t = t.slice(0, max);
    if (/[\uD800-\uDBFF]$/.test(t)) t = t.slice(0, -1);
  }
  return t;
}

/** JSON do kolumn jsonb z danymi z Nightscouta: każdy tekst do zapisania (bez samotnych surogatów i U+0000), poza tym bajt w bajt jak JSON.stringify */
export function jsonbText(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (typeof x === 'string' ? x.replace(NOT_STORABLE, '\uFFFD') : x));
}

/** entries (sgv) → odczyty rosnąco, bez duplikatów czasu i wartości spoza 20–600 mg/dL */
export function buildReadings(entries: unknown): Reading[] {
  if (!Array.isArray(entries)) return [];
  const byTime = new Map<number, Reading>();
  for (const e of entries as Record<string, unknown>[]) {
    if (!e || (e.type !== undefined && e.type !== 'sgv')) continue;
    const v = num(e.sgv);
    const t = time(e.date) ?? time(e.dateString);
    if (v === null || t === null || v < 20 || v > 600) continue;
    const d = typeof e.direction === 'string' && DIRECTIONS.has(e.direction) ? (e.direction as Direction) : null;
    byTime.set(t, [t, Math.round(v), d]);
  }
  return [...byTime.values()].sort((a, b) => a[0] - b[0]);
}

/** treatments → znaczniki na wykresie (posiłek / insulina / ruch / notatka); techniczne wpisy (bazy, zmiany sprzętu) pominięte */
/**
 * `enteredBy` wpisów, które serwis zapisuje do Nightscouta z dziennika (nie wracają do archiwum jako duble). Nowe wpisy niosą markę GlucareHub.
 * Wpisy z dawnej marki już leżą w Nightscoutach klientów, więc `LEGACY_ENTERED_BY` nadal jest rozpoznawane (inaczej wróciłyby do archiwum jako dublety).
 */
export const ENTERED_BY = DEFAULT_BRAND;
export const LEGACY_ENTERED_BY = ['GlucoHost'] as const;
const ours = (r: Record<string, unknown>) =>
  typeof r.enteredBy === 'string' && [ENTERED_BY, ...LEGACY_ENTERED_BY].some((p) => (r.enteredBy as string).startsWith(p));

export function buildTreatments(raw: unknown): Treatment[] {
  if (!Array.isArray(raw)) return [];
  const out: Treatment[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || ours(r)) continue;
    const at = time(r.created_at) ?? time(r.date) ?? time(r.mills);
    if (at === null) continue;
    const type = String(r.eventType ?? '');
    const carbs = num(r.carbs);
    const insulin = num(r.insulin);
    if (carbs && carbs > 0) out.push({ at, kind: 'meal', carbs: Math.round(carbs) });
    if (insulin && insulin > 0) out.push({ at, kind: 'insulin', insulin: round1(insulin) });
    if (/exercise|activity/i.test(type)) out.push({ at, kind: 'activity', ...(num(r.duration) ? { minutes: Math.round(num(r.duration)!) } : {}) });
    else if (/^(note|announcement)$/i.test(type) && typeof r.notes === 'string' && r.notes.trim()) out.push({ at, kind: 'note', text: clipText(r.notes.trim(), 120) });
  }
  return out.sort((a, b) => a.at - b.at);
}

export interface TempBasal { at: number; rate: number; minutes: number }

/** bazy tymczasowe pętli (treatments „Temp Basal”: `absolute` albo `rate` j/h, `duration` min); procentowe bez stawki pominięte */
export function buildTempBasals(raw: unknown): TempBasal[] {
  if (!Array.isArray(raw)) return [];
  const out: TempBasal[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || !/^temp basal$/i.test(String(r.eventType ?? ''))) continue;
    const at = time(r.created_at) ?? time(r.date) ?? time(r.mills);
    const rate = num(r.absolute) ?? num(r.rate);
    const ms = num(r.durationInMilliseconds);
    const minutes = num(r.duration) ?? (ms !== null ? ms / 60_000 : null);
    if (at === null || rate === null || rate < 0 || rate > 50 || minutes === null || minutes < 0) continue;
    out.push({ at, rate: Math.round(rate * 1000) / 1000, minutes: Math.min(1440, Math.round(minutes * 100) / 100) });
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Zdarzenie terapii z treatments: `profile` – zmiana profilu („Profile Switch”: nazwa, procent, minuty; 0 minut = do odwołania),
 * `target` – cel tymczasowy („Temporary Target”: zakres w mg/dL, minuty, powód; 0 minut = odwołanie celu, bez zakresu),
 * `loop_off` – pętla wyłączona albo wstrzymana („OpenAPS Offline”: minuty, powód). Pola tylko te, które dany rodzaj ma.
 */
export interface TherapyEvent { at: number; kind: 'profile' | 'target' | 'loop_off'; name?: string; percent?: number; minutes?: number; low?: number; high?: number; reason?: string }

/** zdarzenie z polami w stałej kolejności (buildEvents i readWindowLists składają je tak samo); pola undefined pomijane */
function therapyEvent(e: TherapyEvent): TherapyEvent {
  const out: TherapyEvent = { at: e.at, kind: e.kind };
  for (const k of ['name', 'percent', 'minutes', 'low', 'high', 'reason'] as const) if (e[k] !== undefined) (out as unknown as Record<string, unknown>)[k] = e[k];
  return out;
}

/**
 * nazwa profilu ze zmiany profilu: AAPS zapisuje w `profile` nazwę z dopiskiem „(90%)” albo „(90%,1h)” (procent i przesunięcie są też
 * w osobnych polach), a czystą nazwę w `originalProfileName` – bez tego panel pokazywał „patrycja_48 (90%) · 90%”
 */
function profileName(r: Record<string, unknown>): string | null {
  const raw = typeof r.originalProfileName === 'string' && r.originalProfileName.trim() ? r.originalProfileName : r.profile;
  if (typeof raw !== 'string') return null;
  const name = raw.trim().replace(/\s*\(\s*\d+\s*%\s*(?:,\s*-?\d+(?:\.\d+)?\s*h\s*)?\)$/, '').trim();
  return name ? clipText(name, 60) : null;
}

/** tekst powodu z Nightscouta (cel tymczasowy, pętla wyłączona) albo nic */
const reasonOf = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? clipText(v.trim(), 40) : undefined);
/** zakres celu w mg/dL: `units` mmol albo wartość, która nie może być w mg/dL (< 30), to mmol/L */
const targetMgdl = (v: number, mmol: boolean): number => fromDisplay(v, mmol || v < 30 ? 'mmol' : 'mg/dl');

/** zmiany profilu, cele tymczasowe i wyłączenia pętli z treatments (rosnąco); dokument bez wymaganych pól jest pomijany */
export function buildEvents(raw: unknown): TherapyEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: TherapyEvent[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r) continue;
    const type = String(r.eventType ?? '');
    const at = time(r.created_at) ?? time(r.date) ?? time(r.mills);
    if (at === null) continue;
    const dur = num(r.duration);
    const minutes = dur !== null && dur >= 0 ? Math.min(100_000, Math.round(dur)) : undefined;
    if (/^profile switch$/i.test(type)) {
      const name = profileName(r);
      if (!name) continue;
      const pct = num(r.percentage);
      out.push(therapyEvent({ at, kind: 'profile', name, percent: pct !== null && pct > 0 && pct <= 1000 ? Math.round(pct) : 100, minutes: minutes ?? 0 }));
    } else if (/^temporary target$/i.test(type)) {
      if (minutes === undefined) continue;
      if (minutes === 0) {
        out.push(therapyEvent({ at, kind: 'target', minutes: 0 }));
        continue;
      }
      const lo = num(r.targetBottom), hi = num(r.targetTop);
      if (lo === null || hi === null || lo <= 0 || hi < lo) continue;
      const mmol = String(r.units ?? '').toLowerCase().startsWith('mmol');
      const low = targetMgdl(lo, mmol), high = targetMgdl(hi, mmol);
      if (low < 40 || high > 400) continue;
      const reason = reasonOf(r.reason);
      out.push(therapyEvent({ at, kind: 'target', minutes, low, high, reason }));
    } else if (/^openaps offline$/i.test(type)) {
      const reason = reasonOf(r.reason) ?? reasonOf(r.notes);
      out.push(therapyEvent({ at, kind: 'loop_off', minutes, reason }));
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/**
 * Zmiany profilu sprzed `since`, które nadal mogą obowiązywać – jak w Nightscoucie: działa ostatnia stała (bez minut), a czasowa do końca
 * swoich minut. Zostaje ostatnia stała i późniejsze czasowe, które trwają jeszcze w chwili `since` (rosnąco, bez powtórzeń).
 */
export function profileBefore(list: TherapyEvent[], since: number): TherapyEvent[] {
  const profiles = addMissing([], list.filter((e) => e.kind === 'profile' && e.at < since), eventKey);
  let lastPermanent = 0;
  profiles.forEach((e, i) => {
    if (!e.minutes) lastPermanent = i;
  });
  return profiles.slice(lastPermanent).filter((e) => !e.minutes || e.at + e.minutes * 60_000 > since);
}

/** przedział profilu: od minuty doby, wartość */
export interface ProfileBlock { min: number; value: number }
export interface TherapyProfile {
  name: string;
  /** jednostki profilu w Nightscoucie; wrażliwość i cele poniżej zawsze w mg/dL */
  units: 'mg/dl' | 'mmol';
  timezone: string | null;
  /** czas działania insuliny (h) */
  dia: number | null;
  basal: ProfileBlock[];
  /** przelicznik węglowodanów (g na 1 j) */
  carbRatio: ProfileBlock[];
  /** wrażliwość na insulinę (mg/dL na 1 j) */
  sens: ProfileBlock[];
  targetLow: ProfileBlock[];
  targetHigh: ProfileBlock[];
  /** od kiedy profil obowiązuje */
  startDate: number | null;
}

function blocks(raw: unknown, factor = 1): ProfileBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: ProfileBlock[] = [];
  for (const b of raw as Record<string, unknown>[]) {
    if (!b) continue;
    const v = num(b.value);
    let min = num(b.timeAsSeconds) !== null ? Math.round(num(b.timeAsSeconds)! / 60) : null;
    if (min === null && typeof b.time === 'string' && /^\d{1,2}:\d{2}/.test(b.time)) {
      const [h, m] = b.time.split(':').map(Number);
      min = h! * 60 + m!;
    }
    if (v === null || min === null || min < 0 || min >= 1440) continue;
    out.push({ min, value: Math.round(v * factor * 100) / 100 });
  }
  return out.sort((a, b) => a.min - b.min).filter((b, i, a) => i === 0 || b.min !== a[i - 1]!.min);
}

/** aktywny profil z `/api/v1/profile.json` (najnowszy dokument, jego `defaultProfile`) – wrażliwość i cele w mg/dL */
export function buildProfile(raw: unknown): TherapyProfile | null {
  const docs = (Array.isArray(raw) ? raw : raw ? [raw] : []) as Record<string, any>[];
  const doc = docs.filter((d) => d && d.store).sort((a, b) => (time(b.startDate) ?? time(b.created_at) ?? 0) - (time(a.startDate) ?? time(a.created_at) ?? 0))[0];
  if (!doc) return null;
  const name = typeof doc.defaultProfile === 'string' && doc.store[doc.defaultProfile] ? doc.defaultProfile : Object.keys(doc.store)[0];
  const p = name ? doc.store[name] : null;
  if (!p) return null;
  const mmol = String(p.units ?? doc.units ?? '').toLowerCase().startsWith('mmol');
  const f = mmol ? MGDL_PER_MMOL : 1;
  const basal = blocks(p.basal);
  if (!basal.length) return null;
  return {
    name: clipText(String(name), 60),
    units: mmol ? 'mmol' : 'mg/dl',
    timezone: isValidZone(p.timezone) ? p.timezone : null, // nieznana strefa wywracałaby Intl.DateTimeFormat (wykres „Dziś”)
    dia: num(p.dia),
    basal,
    carbRatio: blocks(p.carbratio),
    sens: blocks(p.sens, f),
    targetLow: blocks(p.target_low, f),
    targetHigh: blocks(p.target_high, f),
    startDate: time(doc.startDate) ?? time(doc.created_at),
  };
}

/** najnowszy devicestatus z pętlą: AAPS / OpenAPS (`openaps`) albo Loop (`loop`) */
export function buildLoop(devicestatus: unknown, now: number): LoopState | null {
  if (!Array.isArray(devicestatus)) return null;
  const list = (devicestatus as Record<string, any>[]).filter(Boolean).sort((a, b) => (time(b.created_at) ?? 0) - (time(a.created_at) ?? 0));
  for (const ds of list) {
    const at = time(ds.created_at);
    if (at === null) continue;
    if (ds.openaps) {
      const o = ds.openaps;
      const iobRaw = Array.isArray(o.iob) ? o.iob[0] : o.iob;
      const sug = o.suggested ?? {};
      const enacted = o.enacted ?? {};
      const pred = sug.predBGs ?? {};
      const series: unknown = pred.COB ?? pred.UAM ?? pred.IOB ?? pred.ZT;
      return {
        app: /androidaps/i.test(String(ds.device ?? '')) ? 'AAPS' : 'OpenAPS',
        at,
        iob: num(iobRaw?.iob) !== null ? round1(num(iobRaw.iob)!) : null,
        cob: num(sug.COB) !== null ? Math.round(num(sug.COB)!) : null,
        ...basal(enacted, now),
        forecast: forecast(series),
      };
    }
    if (ds.loop) {
      const l = ds.loop;
      return {
        app: 'Loop',
        at,
        iob: num(l.iob?.iob) !== null ? round1(num(l.iob.iob)!) : null,
        cob: num(l.cob?.cob) !== null ? Math.round(num(l.cob.cob)!) : null,
        ...basal(l.enacted ?? {}, now),
        forecast: forecast(l.predicted?.values),
      };
    }
  }
  return null;
}

function basal(enacted: Record<string, unknown>, now: number): { basalRate: number | null; basalMinutesLeft: number | null } {
  const rate = num(enacted.rate);
  const duration = num(enacted.duration);
  const at = time(enacted.timestamp) ?? time(enacted.created_at);
  if (rate === null) return { basalRate: null, basalMinutesLeft: null };
  const left = duration !== null && at !== null ? Math.max(0, Math.round(duration - (now - at) / 60_000)) : null;
  return { basalRate: Math.round(rate * 100) / 100, basalMinutesLeft: left };
}

/** prognoza na ~30 min (7 punktów co 5 min), mg/dL */
function forecast(series: unknown): number[] {
  if (!Array.isArray(series)) return [];
  return series.slice(0, 7).map(num).filter((v): v is number => v !== null && v >= 20 && v <= 600).map(Math.round);
}

/** baterie (z najnowszego devicestatus, który je ma) i wiek sprzętu (z najnowszych wpisów Sensor Start / Site Change / Insulin Change) */
export function buildDevice(devicestatus: unknown, ages: { sensor?: unknown; site?: unknown; insulin?: unknown }, previous?: DeviceState | null): DeviceState {
  const list = Array.isArray(devicestatus) ? (devicestatus as Record<string, any>[]).filter(Boolean).sort((a, b) => (time(b.created_at) ?? 0) - (time(a.created_at) ?? 0)) : [];
  const first = <T>(f: (d: Record<string, any>) => T | null): T | null => {
    for (const d of list) {
      const v = f(d);
      if (v !== null && v !== undefined) return v;
    }
    return null;
  };
  const pct = (v: unknown) => {
    const n = num(v);
    return n === null ? null : Math.max(0, Math.min(100, Math.round(n)));
  };
  const latest = (raw: unknown) => (Array.isArray(raw) && raw[0] ? time((raw[0] as Record<string, unknown>).created_at) : null);
  return {
    uploaderBattery: first((d) => pct(d.uploader?.battery ?? d.uploaderBattery)),
    pumpBattery: first((d) => pct(d.pump?.battery?.percent)),
    pumpReservoir: first((d) => (num(d.pump?.reservoir) !== null ? round1(num(d.pump.reservoir)!) : null)),
    // wiek sprzętu odświeżany co 30 min: między przeliczeniami zostaje poprzednia wartość
    sensorStartedAt: ages.sensor !== undefined ? latest(ages.sensor) : previous?.sensorStartedAt ?? null,
    siteChangedAt: ages.site !== undefined ? latest(ages.site) : previous?.siteChangedAt ?? null,
    insulinChangedAt: ages.insulin !== undefined ? latest(ages.insulin) : previous?.insulinChangedAt ?? null,
  };
}

/** lokalna data i godzina w strefie instancji */
function localParts(fmt: Intl.DateTimeFormat, t: number): { day: string; hour: number } {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

/** statystyki 14 dni: 5 zakresów (cele ADA), średnia, GMI, CV, % aktywności sensora, noce (00–06) i noce bez niskiego (<70) */
export function buildStats(readings: Reading[], from: number, to: number, timeZone: string): Stats14 {
  const r = readings.filter(([t]) => t >= from && t <= to);
  const expected = Math.max(1, Math.floor((to - from) / 300_000));
  const bands: [number, number, number, number, number] = [0, 0, 0, 0, 0];
  let sum = 0;
  for (const [, v] of r) {
    sum += v;
    bands[v < 54 ? 0 : v < 70 ? 1 : v <= 180 ? 2 : v <= 250 ? 3 : 4] += 1;
  }
  const n = r.length;
  const pctBands = bands.map((b) => (n ? round1((b / n) * 100) : 0)) as Stats14['bands'];
  const mean = n ? sum / n : null;
  const sd = n > 1 && mean !== null ? Math.sqrt(r.reduce((a, [, v]) => a + (v - mean) ** 2, 0) / (n - 1)) : null;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  }
  const nights = new Map<string, boolean>(); // dzień → spokojna (bez odczytu < 70)
  for (const [t, v] of r) {
    const { day, hour } = localParts(fmt, t);
    if (hour >= 6) continue;
    nights.set(day, (nights.get(day) ?? true) && v >= 70);
  }
  return {
    from, to, readings: n, expected,
    bands: pctBands,
    mean: mean !== null ? Math.round(mean) : null,
    gmi: mean !== null ? round1(3.31 + 0.02392 * mean) : null,
    cv: sd !== null && mean ? round1((sd / mean) * 100) : null,
    nights: { total: nights.size, calm: [...nights.values()].filter(Boolean).length },
  };
}

// ------------------------------------------------------------------------------------------------ pobieranie przyrostowe (czyste)

/*
 * Pobieranie przyrostowe. Zamiast pełnego okna 24 h (do 400 odczytów i 300 wpisów co tick) orchestrator pyta Nightscouta tylko
 * o dokumenty od granicy `from` (`find[date][$gte]=from` / `find[created_at][$gte]=from`) i scala je z listami poprzedniej migawki.
 * Migawka po scaleniu jest taka sama jak po pełnym pobraniu tych samych danych (ten sam kształt i treść glucose_snapshots.data) –
 * panel, API, archiwum i silnik alarmów (alerts.ts) niczego nie rozróżniają. Funkcje niżej są czyste: dostają poprzednie listy
 * i surowe dokumenty, oddają listy albo powód, dla którego trzeba pełnego okna – to samo może zasilać inne źródło nowych
 * dokumentów (np. change streams Mongo).
 *
 * Model: odpowiedź na `$gte from` jest pełną prawdą o przedziale [from, ∞) – wszystko z poprzedniej migawki od `from` w górę
 * zastępują świeże dokumenty, starsze zostaje. `$gte`, nie `$gt`: dokument z tą samą milisekundą co ostatni znany (drugie źródło,
 * drugi wpis tej samej chwili, poprawiona wartość) przychodzi razem z granicznym i nie ginie, a graniczny wraca jeszcze raz
 * i zastępuje swoją starą kopię – bez duplikatów. Elementy poprzedniej migawki z [from, ∞) MUSZĄ wrócić bez zmian; jeśli któryś
 * nie wrócił albo jest inny (usunięty, poprawiony), to sygnał zmian w Nightscoucie i tick bierze pełne okno.
 *
 * Granica = czas najnowszego znanego dokumentu z migawki (nie czas poprzedniego pobrania) minus okno patrzenia wstecz, więc
 * dokumenty dosłane z opóźnieniem, ale nowsze niż ostatni znany (telefon bez zasięgu wysyła zaległe odczyty), są łapane od razu,
 * a odczyty z ostatnich 30 min (ENTRIES_LOOKBACK_MS) zawsze przychodzą świeże: odczyt dosłany między znane (punkty historyczne
 * LibreLinkUp z nightscout-connect, drugi uploader, wysyłka poza kolejnością) jest w migawce od razu, więc reguły alarmów
 * liczone z kilku odczytów (high 30 min, fast_drop 15 min) widzą to samo co przy pełnym pobraniu.
 *
 * Czego pobranie przyrostowe NIE widzi – łapie to pełne okno raz na godzinę (FULL_EVERY_MS):
 * - odczytów dosłanych z datą starszą niż ostatni znany minus 30 min (uzupełnianie dłuższych luk przez Libre / xDrip /
 *   nightscout-connect). Dziura zamknięta w ostatnich 30 min (HOLE_WATCH_MS) daje pełne okno co tick, więc dotyczy to tylko
 *   dosyłania później niż 30 min po dziurze i punktów historycznych starszych niż 30 min bez dziury (np. LibreLinkUp co 15 min) –
 *   poza oknami reguł alarmów. Nightscout API v1 nie ma indeksowanego pola z czasem zapisu na serwerze: entries indeksuje date,
 *   type, sgv, mbg, sysTime, dateString (wszystkie z czasu urządzenia; sysTime = dateString / date, upsert po sysTime + type), treatments – created_at
 *   (czas zdarzenia). `_id` (ObjectId z sekundą wstawienia) jest indeksowany, ale wartość z `find[_id][$gt]` zamienia na ObjectId
 *   Nightscout 15.0.8, a 15.0.3 jeszcze nie – tam zapytanie po cichu zwraca pustą listę (nowe odczyty byłyby niewidoczne =
 *   przegapiony alarm); do tego upsert istniejącego odczytu i `_id` nadane przez klienta nie zmieniają się. Dlatego go nie używamy;
 * - wpisów dosłanych z czasem starszym niż ostatni znany wpis minus 3 h (TREATMENTS_LOOKBACK_MS); wpis z czasem wstecz do 3 h
 *   („zjadł 20 min temu”, dwa dokumenty poza kolejnością) jest w migawce i w archiwum (Dziennik) od razu;
 * - zmian i usunięć odczytów starszych niż ostatni znany minus 30 min i wpisów starszych niż ostatni znany minus 3 h (nowsze:
 *   element nie wrócił albo wrócił inny ⇒ `changed` ⇒ pełne okno w tym samym ticku).
 */

/** pełne okno 24 h: te same limity co przed pobieraniem przyrostowym */
const FULL_ENTRIES_COUNT = 400;
const FULL_TREATMENTS_COUNT = 300;
/** zmiany profilu sprzed okna w jednym zapytaniu: ostatnia stała i czasowe po niej (profileBefore()) */
const PROFILE_BEFORE_COUNT = 10;
/** pobranie przyrostowe: tyle dokumentów albo więcej ⇒ mogło ich być więcej (luka) ⇒ pełne okno */
export const INCREMENTAL_ENTRIES_COUNT = 60;
/** wpisy: 3 h wstecz od granicy (Loop z bolusami automatycznymi ~70 dokumentów na 3 h); więcej ⇒ pełne okno */
export const INCREMENTAL_TREATMENTS_COUNT = 200;
/** pełne okno co najmniej raz na godzinę per instancja (odczyty wsteczne, edycje i usunięcia) */
export const FULL_EVERY_MS = 3_600_000;
/**
 * Odczyty pobierane przyrostowo od ostatniego znanego MINUS tyle: najdłuższe okno reguły alarmu liczonej z kilku odczytów
 * (high: HIGH_FOR_MS w alerts.ts; fast_drop 15 min). Granica wypada najpóźniej „teraz − 30 min”, więc każdy odczyt z okien
 * reguł pochodzi ze świeżej odpowiedzi, także dosłany między znane odczyty. Koszt: przy CGM co 5 min ok. 6 dokumentów więcej.
 */
export const ENTRIES_LOOKBACK_MS = 30 * 60_000;
/**
 * Wpisy pobierane przyrostowo od ostatniego znanego MINUS tyle: wpis z czasem wstecz („zjadł 20 min temu, 30 g” w Loop / AAPS /
 * xDrip / Careportalu, dwa dokumenty poza kolejnością) przychodzi po nowszych bazach tymczasowych pętli i bez tego czekałby na
 * pełne okno (wykres „Dziś”, Dziennik, dawki dzienne). Starsze dosłania i edycje łapie pełne okno co godzinę.
 */
export const TREATMENTS_LOOKBACK_MS = 3 * 3_600_000;
/** dziura w odczytach: przerwa co najmniej tyle (CGM co 5 min – jeden brakujący odczyt to ~10 min) */
export const HOLE_MS = 9 * 60_000;
/**
 * Po dziurze zamkniętej odczytem nowszym niż tyle – pełne okno odczytów co tick. Aplikacje dosyłają brakujące odczyty z datą
 * wsteczną (Dexcom / xDrip po odzyskaniu połączenia, Libre z historii sensora) zwykle w ciągu kilku minut; te z ostatnich 30 min
 * łapie już ENTRIES_LOOKBACK_MS, a pełne okno dokłada starszą część dłuższej przerwy (wykres 24 h) bez czekania na pełne co godzinę.
 */
export const HOLE_WATCH_MS = 30 * 60_000;

/** czas dokumentu entries tak, jak liczy go buildReadings */
export function entryTime(doc: unknown): number | null {
  if (!doc || typeof doc !== 'object') return null;
  const e = doc as Record<string, unknown>;
  return time(e.date) ?? time(e.dateString);
}

/** czas dokumentu treatments tak, jak liczą go buildTreatments i buildTempBasals */
export function treatmentTime(doc: unknown): number | null {
  if (!doc || typeof doc !== 'object') return null;
  const r = doc as Record<string, unknown>;
  return time(r.created_at) ?? time(r.date) ?? time(r.mills);
}

/** listy migawki zależne od okna 24 h (pętla, sprzęt i statystyki liczą się co tick od nowa albo osobno) */
export interface WindowLists { readings: Reading[]; treatments: Treatment[]; tempBasals: TempBasal[]; events: TherapyEvent[] }

const TREATMENT_KINDS = new Set(['meal', 'insulin', 'activity', 'note']);
const TREATMENT_KEYS = new Set(['at', 'kind', 'carbs', 'insulin', 'minutes', 'text']);
const TEMP_BASAL_KEYS = new Set(['at', 'rate', 'minutes']);
const EVENT_KINDS = new Set(['profile', 'target', 'loop_off']);
const EVENT_KEYS = new Set(['at', 'kind', 'name', 'percent', 'minutes', 'low', 'high', 'reason']);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Listy okna z zapisanej migawki (jsonb) albo null, gdy nie da się ich bezpiecznie odczytać: brak listy, inny kształt, nieznane
 * pole, wartość, której build* nie wytworzyłby, czasy nie rosną. null ⇒ pełne pobranie. Obiekty składane od nowa w kolejności
 * pól z build* (jsonb przestawia klucze), więc dalej są nie do odróżnienia od świeżo zbudowanych.
 */
export function readWindowLists(data: unknown): WindowLists | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  // migawka sprzed zdarzeń terapii (bez `events`) ⇒ null ⇒ jedno pełne pobranie
  if (!Array.isArray(d.readings) || !Array.isArray(d.treatments) || !Array.isArray(d.tempBasals) || !Array.isArray(d.events)) return null;
  const readings: Reading[] = [];
  for (const r of d.readings) {
    if (!Array.isArray(r) || r.length !== 3) return null;
    const [t, v, dir] = r as unknown[];
    if (!finite(t) || !Number.isInteger(v) || (v as number) < 20 || (v as number) > 600) return null;
    if (dir !== null && !(typeof dir === 'string' && DIRECTIONS.has(dir))) return null;
    if (readings.length && t <= readings.at(-1)![0]) return null;
    readings.push([t, v as number, dir as Direction]);
  }
  const treatments: Treatment[] = [];
  for (const x of d.treatments) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = x as Record<string, unknown>;
    if (Object.keys(o).some((k) => !TREATMENT_KEYS.has(k)) || !finite(o.at) || typeof o.kind !== 'string' || !TREATMENT_KINDS.has(o.kind)) return null;
    if ((o.carbs !== undefined && !finite(o.carbs)) || (o.insulin !== undefined && !finite(o.insulin)) || (o.minutes !== undefined && !finite(o.minutes)) || (o.text !== undefined && typeof o.text !== 'string')) return null;
    if (treatments.length && o.at < treatments.at(-1)!.at) return null;
    treatments.push({
      at: o.at, kind: o.kind as Treatment['kind'],
      ...(o.carbs !== undefined ? { carbs: o.carbs as number } : {}),
      ...(o.insulin !== undefined ? { insulin: o.insulin as number } : {}),
      ...(o.minutes !== undefined ? { minutes: o.minutes as number } : {}),
      ...(o.text !== undefined ? { text: o.text as string } : {}),
    });
  }
  const tempBasals: TempBasal[] = [];
  for (const x of d.tempBasals) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = x as Record<string, unknown>;
    if (Object.keys(o).some((k) => !TEMP_BASAL_KEYS.has(k)) || !finite(o.at) || !finite(o.rate) || !finite(o.minutes)) return null;
    if (tempBasals.length && o.at < tempBasals.at(-1)!.at) return null;
    tempBasals.push({ at: o.at, rate: o.rate, minutes: o.minutes });
  }
  const events: TherapyEvent[] = [];
  for (const x of d.events) {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return null;
    const o = x as Record<string, unknown>;
    if (Object.keys(o).some((k) => !EVENT_KEYS.has(k)) || !finite(o.at) || typeof o.kind !== 'string' || !EVENT_KINDS.has(o.kind)) return null;
    if ((o.name !== undefined && typeof o.name !== 'string') || (o.reason !== undefined && typeof o.reason !== 'string')) return null;
    if (['percent', 'minutes', 'low', 'high'].some((k) => o[k] !== undefined && !finite(o[k]))) return null;
    if (events.length && o.at < events.at(-1)!.at) return null;
    events.push(therapyEvent(o as unknown as TherapyEvent));
  }
  return { readings, treatments, tempBasals, events };
}

/** odcisk list okna: pobieranie przyrostowe tylko na migawce identycznej z tą, którą ten proces zapisał (niezależny od kolejności kluczy jsonb) */
export function windowDigest(l: WindowLists): string {
  const canonical = [
    l.readings,
    l.treatments.map((x) => [x.at, x.kind, x.carbs ?? null, x.insulin ?? null, x.minutes ?? null, x.text ?? null]),
    l.tempBasals.map((x) => [x.at, x.rate, x.minutes]),
    l.events.map(eventFields),
  ];
  return createHash('sha1').update(JSON.stringify(canonical)).digest('hex');
}

/**
 * Granica pobrania przyrostowego: czas najnowszego znanego dokumentu (`newest`, null = lista pusta), ale nie później niż poprzednie
 * udane pobranie (`fetchedAt`) – dokument z datą w przyszłości (zły zegar telefonu, preBolus) nie może zasłonić nowych dokumentów
 * z „teraz” – cofnięty o `lookbackMs` (dokumenty dosłane z datą sprzed ostatniego znanego) i nie wcześniej niż początek okna (`since`).
 */
export function incrementalFrom(newest: number | null, fetchedAt: number, since: number, lookbackMs = 0): number {
  return Math.max(since, Math.min(newest ?? since, fetchedAt) - lookbackMs);
}

/** czy w odczytach (rosnąco) jest dziura (>= HOLE_MS) zamknięta odczytem z ostatnich HOLE_WATCH_MS – mogą jeszcze dojść brakujące odczyty z datą wsteczną */
export function recentHole(readings: Reading[], now: number): boolean {
  for (let i = readings.length - 1; i > 0 && readings[i]![0] >= now - HOLE_WATCH_MS; i--) {
    if (readings[i]![0] - readings[i - 1]![0] >= HOLE_MS) return true;
  }
  return false;
}

/**
 * Odczyty poprzedniej migawki + świeże → jedna lista rosnąco, bez duplikatów czasu (świeży wygrywa). `from` = świeże są pełną
 * prawdą o [from, ∞): poprzednie od `from` w górę odpadają (usunięte w Nightscoucie nie zostają). Bez `from` – dopisanie / podmiana
 * pojedynczych odczytów (np. zdarzenie change streamu). Okna nie przycina – to robi trimWindow.
 */
export function mergeReadings(prev: Reading[], fresh: Reading[], o: { from?: number } = {}): Reading[] {
  const byTime = new Map<number, Reading>();
  for (const r of prev) if (o.from === undefined || r[0] < o.from) byTime.set(r[0], r);
  for (const r of fresh) byTime.set(r[0], r);
  return [...byTime.values()].sort((a, b) => a[0] - b[0]);
}

/**
 * Elementy poprzedniej migawki sprzed `from` + świeże z [from, ∞), rosnąco (sortowanie stabilne: elementy tej samej chwili w kolejności
 * z Nightscouta, jak w buildTreatments). Znaczniki wpisów i bazy tymczasowe nie mają identyfikatora (jeden dokument daje posiłek
 * i insulinę, dwa dokumenty mogą mieć tę samą chwilę), więc scalanie działa tylko przedziałami – `from` jest wymagane.
 */
function mergeFrom<T extends { at: number }>(prev: T[], fresh: T[], o: { from: number }): T[] {
  return [...prev.filter((x) => x.at < o.from), ...fresh.filter((x) => x.at >= o.from)].sort((a, b) => a.at - b.at);
}
export const mergeTreatments: (prev: Treatment[], fresh: Treatment[], o: { from: number }) => Treatment[] = mergeFrom;
export const mergeTempBasals: (prev: TempBasal[], fresh: TempBasal[], o: { from: number }) => TempBasal[] = mergeFrom;
export const mergeEvents: (prev: TherapyEvent[], fresh: TherapyEvent[], o: { from: number }) => TherapyEvent[] = mergeFrom;

/**
 * Przycięcie list do okna od `since` dokładnie tak, jak wychodzi z pełnego pobrania: pełne pobiera dokumenty z `date` / `created_at`
 * >= since, więc odczyty i wpisy od since, a bazy tymczasowe od since (dodatkowo pełne odrzuca bazę, która skończyła się przed since).
 * Baza zaczęta przed oknem, choć jeszcze trwa, w pełnym pobraniu się nie pojawia – tu też odpada.
 */
export function trimWindow(l: WindowLists, since: number): WindowLists {
  return {
    readings: l.readings.filter(([t]) => t >= since),
    treatments: l.treatments.filter((x) => x.at >= since),
    tempBasals: l.tempBasals.filter((x) => x.at >= since && x.at + x.minutes * 60_000 >= since),
    events: l.events.filter((x) => x.at >= since),
  };
}

/**
 * Wynik pobrania przyrostowego albo powód pełnego okna:
 * - not_array – odpowiedź nie jest listą (błąd po stronie Nightscouta),
 * - saturated – przyszło `count` dokumentów lub więcej: mogło być ich więcej (luka między nimi a poprzednią migawką),
 * - out_of_range – dokument sprzed `from`: Nightscout nie zastosował filtra,
 * - changed – element poprzedniej migawki z [from, ∞) nie wrócił albo wrócił inny (usunięty / poprawiony w Nightscoucie);
 *   pełne okno złapie przy okazji starsze zmiany,
 * - over_limit – po scaleniu więcej odczytów w oknie niż limit pełnego pobrania (400): pełne pobranie oddałoby tylko najnowsze
 *   dokumenty do limitu, więc o liście decyduje ono (i strumień staje się „gęsty”).
 */
export type IncrementResult<T> = { ok: true; value: T } | { ok: false; reason: 'not_array' | 'saturated' | 'out_of_range' | 'changed' | 'over_limit' };
export type IncrementFailure = Extract<IncrementResult<unknown>, { ok: false }>['reason'];

function rawProblem(raw: unknown, count: number, from: number, timeOf: (d: unknown) => number | null): IncrementFailure | null {
  if (!Array.isArray(raw)) return 'not_array';
  if (raw.length >= count) return 'saturated';
  if (raw.some((d) => { const t = timeOf(d); return t !== null && t < from; })) return 'out_of_range';
  return null;
}

/** najnowszy czas dokumentu w odpowiedzi Nightscouta (null: brak dokumentów z czasem albo odpowiedź nie jest listą) */
export function newestDocTime(raw: unknown, timeOf: (d: unknown) => number | null): number | null {
  if (!Array.isArray(raw)) return null;
  let max: number | null = null;
  for (const d of raw) {
    const t = timeOf(d);
    if (t !== null && (max === null || t > max)) max = t;
  }
  return max;
}

/** czy każdy element `need` (z krotnością) jest w `have` – po kluczu */
function containsAll<T>(have: T[], need: T[], key: (x: T) => string): boolean {
  const left = new Map<string, number>();
  for (const x of have) left.set(key(x), (left.get(key(x)) ?? 0) + 1);
  for (const x of need) {
    const n = left.get(key(x)) ?? 0;
    if (n === 0) return false;
    left.set(key(x), n - 1);
  }
  return true;
}
const readingKey = (r: Reading) => JSON.stringify(r);
const treatmentKey = (x: Treatment) => JSON.stringify([x.at, x.kind, x.carbs ?? null, x.insulin ?? null, x.minutes ?? null, x.text ?? null]);
const tempBasalKey = (x: TempBasal) => JSON.stringify([x.at, x.rate, x.minutes]);
/** pola zdarzenia w stałej kolejności (odcisk okna i porównanie przy pobraniu przyrostowym) */
const eventFields = (x: TherapyEvent) => [x.at, x.kind, x.name ?? null, x.percent ?? null, x.minutes ?? null, x.low ?? null, x.high ?? null, x.reason ?? null];
const eventKey = (x: TherapyEvent) => JSON.stringify(eventFields(x));

/**
 * Granica w zapytaniu o odczyty: `from − 1`. Nightscout trzyma `date` tak, jak przysłał uploader (także z ułamkiem ms), a time()
 * zaokrągla do całej ms – odczyt z `date` = from − 0,4 ma w migawce czas `from`, ale `$gte from` by go nie zwrócił (kontrola
 * `changed` ⇒ pełne okno w każdym ticku). Nightscout obcina wartość z zapytania do liczby całkowitej (parseInt), więc pół ms
 * niżej się nie da; `from − 1` łapie wszystko, co po zaokrągleniu ma czas >= from, a dokumenty z czasem from − 1 incrementReadings
 * pomija (należą do przedziału poprzedniej migawki).
 */
export const entriesQueryFrom = (from: number): number => from - 1;

/**
 * Odczyty po pobraniu przyrostowym entries (`find[date][$gte]=entriesQueryFrom(from)&count=count`): poprzednie sprzed `from` + świeże
 * od `from`, przycięte do okna od `since` – albo powód pełnego okna (IncrementResult). `limit` = limit pełnego pobrania: więcej
 * odczytów ⇒ over_limit.
 * Nie przycinamy do najnowszych `limit`: pełne pobranie bierze najnowsze `limit` DOKUMENTÓW, a nie każdy dokument daje odczyt
 * (wartość spoza 20–600, ta sama milisekunda), więc tylko ono daje pewnie tę samą listę; potem strumień i tak jest „gęsty”.
 * Zostaje luka: strumień z dokumentami bez odczytu, który między pełnymi oknami przekroczy 400 dokumentów na dobę, mając
 * najwyżej 400 odczytów – do pełnego okna co godzinę może mieć na lewym brzegu wykresu odczyty, których pełne już nie odda.
 */
export function incrementReadings(prev: Reading[], raw: unknown, o: { from: number; since: number; count: number; limit?: number }): IncrementResult<Reading[]> {
  const problem = rawProblem(raw, o.count, entriesQueryFrom(o.from), entryTime);
  if (problem) return { ok: false, reason: problem };
  const fresh = buildReadings(raw).filter(([t]) => t >= o.from);
  if (!containsAll(fresh, prev.filter(([t]) => t >= o.from), readingKey)) return { ok: false, reason: 'changed' };
  const value = mergeReadings(prev, fresh, { from: o.from }).filter(([t]) => t >= o.since);
  if (o.limit !== undefined && value.length > o.limit) return { ok: false, reason: 'over_limit' };
  return { ok: true, value };
}

/** listy okna z treatments: znaczniki wpisów, bazy tymczasowe i zdarzenia terapii */
export type TreatmentLists = Pick<WindowLists, 'treatments' | 'tempBasals' | 'events'>;

/**
 * Znaczniki wpisów, bazy tymczasowe i zdarzenia terapii po pobraniu przyrostowym treatments (`find[created_at][$gte]=from&count=count`)
 * – jak incrementReadings. `readTherapy` false ⇒ bazy tymczasowe i zdarzenia terapii puste (jak w pełnym pobraniu).
 */
export function incrementTreatments(
  prev: TreatmentLists, raw: unknown, o: { from: number; since: number; count: number; readTherapy: boolean },
): IncrementResult<TreatmentLists> {
  const problem = rawProblem(raw, o.count, o.from, treatmentTime);
  if (problem) return { ok: false, reason: problem };
  const fresh = buildTreatments(raw);
  const freshTemps = o.readTherapy ? buildTempBasals(raw) : [];
  const prevTemps = o.readTherapy ? prev.tempBasals : [];
  const freshEvents = o.readTherapy ? buildEvents(raw) : [];
  const prevEvents = o.readTherapy ? prev.events : [];
  if (!containsAll(fresh, prev.treatments.filter((x) => x.at >= o.from), treatmentKey)) return { ok: false, reason: 'changed' };
  if (!containsAll(freshTemps, prevTemps.filter((x) => x.at >= o.from), tempBasalKey)) return { ok: false, reason: 'changed' };
  if (!containsAll(freshEvents, prevEvents.filter((x) => x.at >= o.from), eventKey)) return { ok: false, reason: 'changed' };
  const merged = trimWindow({
    readings: [], treatments: mergeTreatments(prev.treatments, fresh, o), tempBasals: mergeTempBasals(prevTemps, freshTemps, o), events: mergeEvents(prevEvents, freshEvents, o),
  }, o.since);
  return { ok: true, value: { treatments: merged.treatments, tempBasals: merged.tempBasals, events: merged.events } };
}

// ------------------------------------------------------------------------------------------------ zadanie orchestratora

const enc = encodeURIComponent;
const STATS_EVERY_MS = 30 * 60_000;
/** po błędzie statystyk, profilu albo archiwum następna próba tego etapu najwcześniej po 10 min (nie co tick) */
const STAGE_RETRY_MS = 10 * 60_000;
/** po błędzie backfillu 90 dni – najwcześniej po godzinie */
const BACKFILL_RETRY_MS = 60 * 60_000;
/** limit czasu żądań backfillu (27 000 odczytów, 5000 wpisów); pozostałe żądania mają domyślny limit czytnika */
const BACKFILL_TIMEOUT_MS = 20_000;
/** ile dni archiwum odczytów trzyma (raporty 14 / 30 / 90 dni) */
export const ARCHIVE_DAYS = 90;
const TICK_BUDGET_MS = 40_000;
const CONCURRENCY = 4;

interface PollRow {
  id: string; subdomain: string; api_secret_enc: string; settings: Record<string, any>; created_at: Date; data: GlucoseSnapshot | null;
  fetched_at: Date | null; error_at: Date | null; stats_at: Date | null; backfilled_at: Date | null; read_therapy: boolean;
  /** ostatni błąd etapu po zapisie migawki (zerowany po sukcesie etapu) – odkłada następną próbę */
  stats_error_at: Date | null; profile_error_at: Date | null; archive_error_at: Date | null; backfill_error_at: Date | null;
}

/** etap pobrania: okno 24 h (entries, treatments, devicestatus) i zapis migawki, potem osobno statystyki, profil, archiwum i backfill */
type PollStage = 'entries' | 'treatments' | 'devicestatus' | 'snapshot' | 'stats' | 'profile' | 'archive' | 'backfill';
/** błąd żądania do Nightscouta z etapem i czasem trwania (log `glucose poll: fetch failed`) */
class PollStageError extends Error {
  constructor(readonly stage: PollStage, readonly ms: number, readonly original: unknown) {
    super(String((original as Error)?.message ?? original));
  }
}
/** komunikat do logu: bez treści odpowiedzi (błąd JSON cytuje jej początek – mogą tam być odczyty) */
function logText(e: unknown): string {
  const original = e instanceof PollStageError ? e.original : e;
  if (original instanceof SyntaxError) return 'invalid JSON in response';
  return clipText(String((original as Error)?.message ?? original), 300);
}
/** termin etapu: co `everyMs` od ostatniego sukcesu, a po błędzie najwcześniej po `retryMs` */
function stageDue(doneAt: Date | null, everyMs: number, failedAt: Date | null, retryMs: number, nowMs: number): boolean {
  return (!doneAt || nowMs - doneAt.getTime() >= everyMs) && (!failedAt || nowMs - failedAt.getTime() >= retryMs);
}
const statsDue = (row: PollRow, nowMs: number) => stageDue(row.stats_at, STATS_EVERY_MS, row.stats_error_at, STAGE_RETRY_MS, nowMs);
const backfillDue = (row: PollRow, nowMs: number) => stageDue(row.backfilled_at, DAY, row.backfill_error_at, BACKFILL_RETRY_MS, nowMs);

/**
 * Pamięć procesu o tym, co ten orchestrator ostatnio zapisał w migawce instancji – bez nowej kolumny. Pobranie przyrostowe tylko,
 * gdy migawka w bazie jest DOKŁADNIE tą zapisaną (fetched_at i odcisk list okna), bez błędu po niej, przy tym samym read_therapy,
 * a pełne okno danego strumienia było mniej niż godzinę temu i nie było „gęste”. Restart procesu = pusta pamięć = pełne okno
 * przy pierwszym ticku. `dense`: pełne okno przyszło z pełnym limitem (400 odczytów / 300 wpisów na dobę – np. CGM co minutę,
 * AAPS z SMB) – wtedy pełne pobranie samo jest ucięte do najnowszych N, a scalanie dałoby więcej niż ono; taki strumień zostaje
 * przy pełnym oknie co tick (jak przed zmianą). `rawNewest` (tylko wpisy): czas najnowszego surowego dokumentu z ostatniej
 * odpowiedzi, która była pełną prawdą o swoim przedziale – także bez znacznika (baza tymczasowa przy wyłączonym pobieraniu terapii,
 * BG Check, wpis z dziennika GlucareHub). Granica wpisów bierze późniejszy z niego i najnowszego znacznika; bez tego u osoby
 * z pętlą i wyłączonym pobieraniem terapii granica stała na ostatnim posiłku, a każde przyrostowe przynosiło setki baz (`count`
 * ⇒ dodatkowe pełne okno w każdym ticku, 4 żądania zamiast 3). Dokumenty między znacznikiem a `rawNewest` nie dają znaczników,
 * więc nic nie ginie; ich późniejsze edycje są w 3 h patrzenia wstecz albo czekają na pełne okno jak każda starsza edycja.
 */
interface StreamMemory { fullAt: number; dense: boolean; rawNewest?: number | null }
interface PollMemory { writtenAt: number; digest: string; readTherapy: boolean; entries: StreamMemory; treatments: StreamMemory }
const pollMemory = new Map<string, PollMemory>();

/** zapomina stan pobierania (testy: „restart procesu”; bez argumentu – wszystkie instancje) */
export function forgetPollMemory(instanceId?: string): void {
  if (instanceId === undefined) pollMemory.clear();
  else pollMemory.delete(instanceId);
}

/** licznik żądań do Nightscoutów w ticku (log `glucose poll: nightscout requests`) */
interface PollMetrics {
  full: number; incremental: number; devicestatus: number; stats: number; backfill: number;
  /** pobrania przyrostowe zamienione w tym samym ticku na pełne okno (dodatkowe żądanie), wg powodu */
  fallbacks: Partial<Record<IncrementFailure, number>>;
  /** dokumentów w odpowiedziach (miara ruchu) */
  docs: number;
}
type RequestKind = 'full' | 'incremental' | 'devicestatus' | 'stats' | 'backfill';

/** granice pobrań przyrostowych tej instancji (null = pełne okno) i poprzednie listy, na których scalać */
function planFetch(row: PollRow, nowMs: number, since: number): { base: WindowLists | null; entriesFrom: number | null; treatmentsFrom: number | null } {
  const full = { base: null, entriesFrom: null, treatmentsFrom: null };
  const mem = pollMemory.get(row.id);
  const fetchedAt = row.fetched_at?.getTime() ?? null;
  if (!mem || fetchedAt === null || mem.writtenAt !== fetchedAt || nowMs < fetchedAt || mem.readTherapy !== row.read_therapy) return full;
  // poprzednie pobranie tej instancji skończyło się błędem (także w innym procesie) ⇒ pełne okno
  if (row.error_at && row.error_at.getTime() >= fetchedAt) return full;
  const base = readWindowLists(row.data);
  if (!base || windowDigest(base) !== mem.digest) return full;
  const fresh = (s: StreamMemory) => !s.dense && nowMs >= s.fullAt && nowMs - s.fullAt < FULL_EVERY_MS;
  // granica wpisów = najnowszy znacznik z migawki albo najnowszy surowy dokument z ostatniej odpowiedzi (rawNewest), co późniejsze
  const newestTreatment = Math.max(base.treatments.at(-1)?.at ?? -Infinity, base.tempBasals.at(-1)?.at ?? -Infinity, base.events.at(-1)?.at ?? -Infinity, mem.treatments.rawNewest ?? -Infinity);
  return {
    base,
    // świeżo zamknięta dziura w odczytach: brakujące odczyty sprzed okna patrzenia wstecz zobaczy tylko pełne okno
    entriesFrom: fresh(mem.entries) && !recentHole(base.readings, nowMs) ? incrementalFrom(base.readings.at(-1)?.[0] ?? null, fetchedAt, since, ENTRIES_LOOKBACK_MS) : null,
    treatmentsFrom: fresh(mem.treatments) ? incrementalFrom(Number.isFinite(newestTreatment) ? newestTreatment : null, fetchedAt, since, TREATMENTS_LOOKBACK_MS) : null,
  };
}

/** Zadanie orchestratora: odśwież skróty instancji tego hosta (najdawniej odświeżane najpierw, w budżecie czasu ticku). */
export async function pollGlucose(ctx: Ctx, opts: { budgetMs?: number } = {}): Promise<{ polled: number; failed: number }> {
  const reader = ctx.nightscout;
  if (!reader) return { polled: 0, failed: 0 };
  const rows = (await ctx.db.query(
    `SELECT i.id, i.subdomain, i.api_secret_enc, i.settings, i.created_at, g.data, g.fetched_at, g.error_at, g.stats_at, g.backfilled_at, COALESCE(p.read_therapy, true) AS read_therapy,
            g.stats_error_at, g.profile_error_at, g.archive_error_at, g.backfill_error_at
       FROM instances i LEFT JOIN glucose_snapshots g ON g.instance_id = i.id LEFT JOIN instance_prefs p ON p.instance_id = i.id
      WHERE i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL
      ORDER BY g.fetched_at NULLS FIRST, i.id LIMIT 200`,
    [ctx.config.hostId],
  )).rows as PollRow[];
  await pruneArchive(ctx);
  // change streams (GLUCOSE_SOURCE=changestream): instancje, których zmian strumień nie scalił (usunięcie, edycja; po utracie strumienia
  // wszystkie), dostają pełne okno – pamięć pobierania przyrostowego znika; przy żywym strumieniu reszta czeka na kontrolę (controlDue)
  const feed = ctx.glucoseFeed;
  const forced = feed?.takeFullRefresh() ?? new Set<string>();
  if (forced === 'all') pollMemory.clear();
  else for (const id of forced) pollMemory.delete(id);
  const streaming = feed?.streaming() ?? false;
  const tickMs = ctx.clock.now().getTime();
  const due = streaming ? rows.filter((r) => controlDue(r, tickMs)) : rows;
  const started = Date.now();
  const budget = opts.budgetMs ?? TICK_BUDGET_MS;
  const m: PollMetrics = { full: 0, incremental: 0, devicestatus: 0, stats: 0, backfill: 0, fallbacks: {}, docs: 0 };
  let polled = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < due.length && Date.now() - started < budget) {
      const row = due[next++]!;
      const rowStarted = Date.now();
      try {
        await withInstanceLock(row.id, () => pollOne(ctx, row, m));
        polled++;
      } catch (e) {
        failed++;
        // migawka nie zapisana: który etap, ile trwał i dlaczego (bez wartości glikemii, bez sekretu i bez subdomeny)
        const stage = e instanceof PollStageError ? e.stage : 'snapshot';
        ctx.log.warn({ task: 'glucose', instance_id: row.id, stage, ms: e instanceof PollStageError ? e.ms : Date.now() - rowStarted, err: logText(e) }, 'glucose poll: fetch failed');
        // następny tick tej instancji: pełne okno (pamięć o zapisanej migawce już nie obowiązuje)
        pollMemory.delete(row.id);
        await ctx.db.query(
          `INSERT INTO glucose_snapshots(instance_id, error, error_at, updated_at) VALUES ($1,$2,$3,$3)
           ON CONFLICT (instance_id) DO UPDATE SET error=EXCLUDED.error, error_at=EXCLUDED.error_at, updated_at=EXCLUDED.updated_at`,
          [row.id, clipText(String((e as Error)?.message ?? e), 300), ctx.clock.now()], // komunikat bywa z treści odpowiedzi (np. U+0000 z błędu JSON): bez czyszczenia zapis błędu padał, a z nim wątek ticku
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, due.length) }, worker));
  // pamięć tylko dla instancji odpytywanych na bieżąco (starszy wpis i tak wymusiłby pełne okno)
  const nowMs = ctx.clock.now().getTime();
  for (const [id, s] of pollMemory) if (nowMs - s.writtenAt > 2 * FULL_EVERY_MS || s.writtenAt > nowMs) pollMemory.delete(id);
  // metryka: jedna linia na tick (grep: "glucose poll: nightscout requests"); requests = full + incremental + devicestatus + stats + backfill
  if (rows.length) {
    const requests = m.full + m.incremental + m.devicestatus + m.stats + m.backfill;
    // z GLUCOSE_SOURCE=changestream: źródło w tym ticku i instancje pominięte, bo strumień trzyma ich migawki
    const source = feed ? { source: streaming ? 'stream' : 'poll', skipped: rows.length - due.length } : {};
    ctx.log.info({ task: 'glucose', instances: rows.length, polled, failed, requests, ...source, ...m }, 'glucose poll: nightscout requests');
  }
  return { polled, failed };
}

async function pollOne(ctx: Ctx, row: PollRow, m: PollMetrics): Promise<void> {
  const now = ctx.clock.now();
  const nowMs = now.getTime();
  const apiSecret = ctx.secretBox.decrypt(row.api_secret_enc, `instances.api_secret:${row.id}`);
  const ns = async (path: string, kind: RequestKind, stage: PollStage, opts?: { timeoutMs: number }) => {
    m[kind]++;
    const started = Date.now();
    const i = { subdomain: row.subdomain, apiSecret };
    try {
      const res = await (opts ? ctx.nightscout!.get(i, path, opts) : ctx.nightscout!.get(i, path));
      if (Array.isArray(res)) m.docs += res.length;
      return res;
    } catch (e) {
      throw new PollStageError(stage, Date.now() - started, e);
    }
  };
  const since24 = nowMs - DAY;
  const plan = planFetch(row, nowMs, since24);
  const mem = pollMemory.get(row.id);
  const fullEntries = () => ns(`/api/v1/entries/sgv.json?count=${FULL_ENTRIES_COUNT}&find[date][$gte]=${since24}`, 'full', 'entries');
  const fullTreatments = () => ns(`/api/v1/treatments.json?count=${FULL_TREATMENTS_COUNT}&find[created_at][$gte]=${enc(new Date(since24).toISOString())}`, 'full', 'treatments');
  const [entries, treatments, devicestatus] = await Promise.all([
    plan.entriesFrom === null ? fullEntries() : ns(`/api/v1/entries/sgv.json?count=${INCREMENTAL_ENTRIES_COUNT}&find[date][$gte]=${entriesQueryFrom(plan.entriesFrom)}`, 'incremental', 'entries'),
    plan.treatmentsFrom === null ? fullTreatments()
      : ns(`/api/v1/treatments.json?count=${INCREMENTAL_TREATMENTS_COUNT}&find[created_at][$gte]=${enc(new Date(plan.treatmentsFrom).toISOString())}`, 'incremental', 'treatments'),
    ns('/api/v1/devicestatus.json?count=5', 'devicestatus', 'devicestatus'),
  ]);
  const fallback = (reason: IncrementFailure) => { m.fallbacks[reason] = (m.fallbacks[reason] ?? 0) + 1; };

  // odczyty: scalenie z migawką albo (pierwszy raz, co godzinę, po wątpliwości) pełne okno jak dotąd
  let readings: Reading[] | null = null;
  let entriesMem: StreamMemory = mem?.entries ?? { fullAt: nowMs, dense: false };
  if (plan.base && plan.entriesFrom !== null) {
    const inc = incrementReadings(plan.base.readings, entries, { from: plan.entriesFrom, since: since24, count: INCREMENTAL_ENTRIES_COUNT, limit: FULL_ENTRIES_COUNT });
    if (inc.ok) readings = inc.value;
    else fallback(inc.reason);
  }
  if (!readings) {
    const raw = plan.entriesFrom === null ? entries : await fullEntries();
    readings = buildReadings(raw).filter(([t]) => t >= since24);
    entriesMem = { fullAt: nowMs, dense: Array.isArray(raw) && raw.length >= FULL_ENTRIES_COUNT };
  }

  // wpisy i bazy tymczasowe – tak samo
  let lists: TreatmentLists | null = null;
  let treatmentsMem: StreamMemory = mem?.treatments ?? { fullAt: nowMs, dense: false };
  if (plan.base && plan.treatmentsFrom !== null) {
    const inc = incrementTreatments(plan.base, treatments, { from: plan.treatmentsFrom, since: since24, count: INCREMENTAL_TREATMENTS_COUNT, readTherapy: row.read_therapy });
    if (inc.ok) {
      lists = inc.value;
      treatmentsMem = { ...treatmentsMem, rawNewest: newestDocTime(treatments, treatmentTime) };
    } else fallback(inc.reason);
  }
  if (!lists) {
    const raw = plan.treatmentsFrom === null ? treatments : await fullTreatments();
    lists = {
      treatments: buildTreatments(raw).filter((x) => x.at >= since24),
      tempBasals: row.read_therapy ? buildTempBasals(raw).filter((x) => x.at + x.minutes * 60_000 >= since24) : [],
      events: row.read_therapy ? buildEvents(raw).filter((x) => x.at >= since24) : [],
    };
    treatmentsMem = { fullAt: nowMs, dense: Array.isArray(raw) && raw.length >= FULL_TREATMENTS_COUNT, rawNewest: newestDocTime(raw, treatmentTime) };
  }

  // zmiany profilu sprzed okna: między pobraniami poprzednie plus te, które właśnie wyszły z okna (undefined = jeszcze nie pobrane – panel
  // nie zgaduje profilu domyślnego); z Nightscouta odświeża je etap profilu poniżej
  const carried = row.data?.profileBefore;
  const before = !row.read_therapy ? [] : carried === undefined ? undefined : profileBefore([...carried, ...(row.data?.events ?? [])], since24);
  // AUD-015: migawka 24 h zapisana od razu – statystyki 14 dni, wiek sprzętu i profil zostają z poprzedniej, a odświeżają je etapy niżej;
  // ich błąd (timeout przy 14 / 90 dniach, archiwum) nie cofa świeżych odczytów i nie wstrzymuje alarmów
  const data: GlucoseSnapshot = {
    readings,
    treatments: lists.treatments,
    loop: buildLoop(devicestatus, nowMs),
    device: buildDevice(devicestatus, {}, row.data?.device ?? null),
    stats14: row.data?.stats14 ?? null,
    tempBasals: lists.tempBasals,
    events: lists.events,
    profileBefore: before,
  };
  const writeStarted = Date.now();
  try {
    await ctx.db.query(
      `INSERT INTO glucose_snapshots(instance_id, data, fetched_at, error, error_at, updated_at) VALUES ($1,$2,$3,NULL,NULL,$3)
       ON CONFLICT (instance_id) DO UPDATE SET data=EXCLUDED.data, fetched_at=EXCLUDED.fetched_at, error=NULL, error_at=NULL, updated_at=EXCLUDED.updated_at`,
      [row.id, jsonbText(data), now],
    );
    // pętla widziana w ostatnim devicestatus: blokuje zapis węglowodanów i insuliny jako wartości do Nightscouta
    if (data.loop) await ctx.db.query('UPDATE glucose_snapshots SET loop_seen_at=GREATEST(COALESCE(loop_seen_at, $2), $2) WHERE instance_id=$1', [row.id, new Date(data.loop.at)]);
  } catch (e) {
    throw new PollStageError('snapshot', Date.now() - writeStarted, e);
  }
  pollMemory.set(row.id, { writtenAt: nowMs, digest: windowDigest({ readings, ...lists }), readTherapy: row.read_therapy, entries: entriesMem, treatments: treatmentsMem });

  /** etap po zapisie migawki: błąd → log i znacznik `<etap>_error_at` (następna próba po STAGE_RETRY_MS / BACKFILL_RETRY_MS), migawka zostaje */
  const runStage = async (name: 'stats' | 'profile' | 'archive' | 'backfill', run: () => Promise<void>) => {
    const started = Date.now();
    try {
      await run();
    } catch (e) {
      ctx.log.warn({ task: 'glucose', instance_id: row.id, stage: name, ms: Date.now() - started, err: logText(e) }, 'glucose poll: stage failed');
      await ctx.db.query(`UPDATE glucose_snapshots SET ${name}_error_at=$2 WHERE instance_id=$1`, [row.id, now]);
    }
  };
  // archiwum (raporty, dziennik): odczyty nowsze niż ostatni zapisany, wpisy z 24 h
  if (!row.archive_error_at || nowMs - row.archive_error_at.getTime() >= STAGE_RETRY_MS) {
    await runStage('archive', async () => {
      const lastAt = (await ctx.db.query('SELECT max(at) AS at FROM glucose_readings WHERE instance_id=$1', [row.id])).rows[0]?.at as Date | null;
      await archiveReadings(ctx, row.id, lastAt ? data.readings.filter(([t]) => t > lastAt.getTime()) : data.readings);
      await archiveTreatments(ctx, row.id, data.treatments);
      // bazy z okna migawki (przy pełnym pobraniu to dokładnie buildTempBasals(odpowiedź) od since24, jak dotąd; przy przyrostowym – te same)
      if (row.read_therapy) await archiveTempBasals(ctx, row.id, lists.tempBasals.filter((x) => x.at >= since24));
      if (row.archive_error_at) await ctx.db.query('UPDATE glucose_snapshots SET archive_error_at=NULL WHERE instance_id=$1', [row.id]);
    });
  }
  // statystyki 14 dni i wiek sprzętu co 30 min
  const statsCycle = statsDue(row, nowMs);
  if (statsCycle) {
    await runStage('stats', async () => {
      const from = Math.max(nowMs - 14 * DAY, row.created_at.getTime());
      const [e14, sensor, sensorChange, site, insulin] = await Promise.all([
        ns(`/api/v1/entries/sgv.json?count=4500&find[date][$gte]=${from}`, 'stats', 'stats'),
        ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Sensor Start')}`, 'stats', 'stats'),
        ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Sensor Change')}`, 'stats', 'stats'),
        ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Site Change')}`, 'stats', 'stats'),
        ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Insulin Change')}`, 'stats', 'stats'),
      ]);
      const tz = typeof row.settings?.timezone === 'string' ? row.settings.timezone : 'Europe/Warsaw';
      const stats14 = buildStats(buildReadings(e14), from, nowMs, tz);
      const newest = [sensor, sensorChange].flatMap((x) => (Array.isArray(x) ? x : [])).sort((a: any, b: any) => (time(b?.created_at) ?? 0) - (time(a?.created_at) ?? 0));
      const device = buildDevice(devicestatus, { sensor: newest, site, insulin }, row.data?.device ?? null);
      await ctx.db.query('UPDATE glucose_snapshots SET data = data || $2::jsonb, stats_at=$3, stats_error_at=NULL WHERE instance_id=$1', [row.id, jsonbText({ stats14, device }), now]);
    });
  }
  // terapia (tylko odczyt, gdy osoba tego nie wyłączyła): profil co 30 min, zmiany profilu sprzed okna co 30 min i od razu, gdy jeszcze ich
  // nie pobrano
  if (row.read_therapy && (statsCycle || before === undefined) && (!row.profile_error_at || nowMs - row.profile_error_at.getTime() >= STAGE_RETRY_MS)) {
    await runStage('profile', async () => {
      if (statsCycle) {
        const profile = buildProfile(await ns('/api/v1/profile.json?count=1', 'stats', 'profile'));
        await ctx.db.query('UPDATE glucose_snapshots SET profile=$2, profile_at=$3 WHERE instance_id=$1', [row.id, profile ? jsonbText(profile) : null, now]);
      }
      const raw = await ns(`/api/v1/treatments.json?count=${PROFILE_BEFORE_COUNT}&find[eventType]=${enc('Profile Switch')}&find[created_at][$lt]=${enc(new Date(since24).toISOString())}`, 'stats', 'profile');
      await ctx.db.query('UPDATE glucose_snapshots SET data = data || $2::jsonb, profile_error_at=NULL WHERE instance_id=$1', [row.id, jsonbText({ profileBefore: profileBefore(buildEvents(raw), since24) })]);
    });
  }
  // raz na dobę pełne 90 dni wstecz (luki w archiwum), z dłuższym limitem czasu
  if (backfillDue(row, nowMs)) {
    await runStage('backfill', async () => {
      const from = Math.max(nowMs - ARCHIVE_DAYS * DAY, row.created_at.getTime());
      const [e90, t90] = await Promise.all([
        ns(`/api/v1/entries/sgv.json?count=27000&find[date][$gte]=${from}`, 'backfill', 'backfill', { timeoutMs: BACKFILL_TIMEOUT_MS }),
        ns(`/api/v1/treatments.json?count=5000&find[created_at][$gte]=${enc(new Date(from).toISOString())}`, 'backfill', 'backfill', { timeoutMs: BACKFILL_TIMEOUT_MS }),
      ]);
      await archiveReadings(ctx, row.id, buildReadings(e90).filter(([t]) => t >= from));
      await archiveTreatments(ctx, row.id, buildTreatments(t90).filter((x) => x.at >= from));
      if (row.read_therapy) await archiveTempBasals(ctx, row.id, buildTempBasals(t90).filter((x) => x.at >= from));
      await ctx.db.query('UPDATE glucose_snapshots SET backfilled_at=$2, backfill_error_at=NULL WHERE instance_id=$1', [row.id, now]);
    });
  }
}

// ------------------------------------------------------------------------------------------------ change streams (GLUCOSE_SOURCE=changestream)

/**
 * Przy żywym strumieniu instancja potrzebuje HTTP tylko wtedy, gdy strumień jej nie wystarcza: brak pamięci pobierania (start procesu,
 * pełne okno wymuszone przez strumień, migawkę zapisał ktoś inny), błąd poprzedniego pobrania, pełne okno starsze niż godzina (FULL_EVERY_MS:
 * kontrola luk, edycji i usunięć), strumień „gęsty” (pełne okno co tick jak przy odpytywaniu), statystyki 14 dni / wiek sprzętu / profil
 * (co 30 min) albo archiwum 90 dni (raz na dobę). Odczyty, wpisy i devicestatus między kontrolami dochodzą zdarzeniami.
 */
function controlDue(row: PollRow, nowMs: number): boolean {
  const mem = pollMemory.get(row.id);
  const fetchedAt = row.fetched_at?.getTime() ?? null;
  if (!mem || fetchedAt === null || mem.writtenAt !== fetchedAt) return true;
  if (row.error_at && row.error_at.getTime() >= fetchedAt) return true;
  if (mem.entries.dense || mem.treatments.dense || nowMs - Math.min(mem.entries.fullAt, mem.treatments.fullAt) >= FULL_EVERY_MS) return true;
  // po błędzie statystyk albo backfillu – dopiero w terminie ponownej próby (inaczej pobranie co tick)
  return statsDue(row, nowMs) || backfillDue(row, nowMs);
}

/**
 * Jedno pobranie albo jedno zdarzenie strumienia naraz na instancję w tym procesie: bez tego pobranie, które pobrało dane przed zapisem
 * dokumentu, nadpisałoby migawkę zaktualizowaną w międzyczasie przez strumień (a strumień nie przyśle tego dokumentu drugi raz).
 */
const instanceLocks = new Map<string, Promise<unknown>>();
async function withInstanceLock<T>(instanceId: string, fn: () => Promise<T>): Promise<T> {
  const run = (instanceLocks.get(instanceId) ?? Promise.resolve()).catch(() => {}).then(fn);
  instanceLocks.set(instanceId, run);
  try {
    return await run;
  } finally {
    if (instanceLocks.get(instanceId) === run) instanceLocks.delete(instanceId);
  }
}

/** dopisuje elementy, których jeszcze nie ma (po kluczu): powtórzone zdarzenie strumienia (wznowienie po restarcie) niczego nie dubluje */
function addMissing<T extends { at: number }>(prev: T[], fresh: T[], key: (x: T) => string): T[] {
  const have = new Set(prev.map(key));
  return [...prev, ...fresh.filter((x) => !have.has(key(x)))].sort((a, b) => a.at - b.at);
}

/**
 * Change stream (GLUCOSE_SOURCE=changestream, services/glucose-stream.ts): jeden dokument zapisany w Mongo instancji trafia do migawki
 * i archiwum tymi samymi klockami co odpytywanie (build*, mergeReadings, trimWindow, limit pełnego okna) – migawka ma kształt i treść
 * pełnego pobrania tych samych danych:
 *  - entries insert/update/replace: odczyt scalony po czasie (nowa wartość tej samej chwili zastępuje starą), archiwum ON CONFLICT DO NOTHING;
 *  - treatments insert: znaczniki (posiłek, insulina, ruch, notatka) i bazy tymczasowe dopisane, jeśli jeszcze ich nie ma;
 *  - devicestatus: pętla z tego dokumentu (dokument bez pętli zostawia poprzednią), baterie i zbiornik z niego albo poprzednie (odpytywanie
 *    bierze pierwszą wartość z 5 ostatnich dokumentów i co 30 min liczy to od nowa); dokument starszy niż znana pętla niczego nie zmienia;
 *  - usunięcie, edycja wpisu, dokument zniknął przed odczytem albo migawka nieczytelna: `full` – pełne okno 24 h w najbliższym ticku;
 *  - dokument, którego odpytywanie nie zobaczy (odczyt bez `type: 'sgv'` albo bez liczbowego `date`, wpis bez `created_at`, devicestatus
 *    bez `created_at` – zapytania API filtrują po tych polach): `skipped`, żeby migawka ze strumienia była tą samą co z odpytywania.
 * Czasy biorą build* przez time() (zaokrąglenie do całej ms, hotfix P2), więc `date` z ułamkiem ms nie psuje archiwum (bigint).
 * Statystyki 14 dni, wiek sprzętu i profil zostają przy odpytywaniu co 30 min. Instancja niedziałająca albo jeszcze bez udanego pobrania:
 * `skipped` (pierwszą migawkę buduje odpytywanie; po purge nic nie powstaje na nowo).
 */
export async function applyGlucoseChange(ctx: Ctx, c: GlucoseChange): Promise<'applied' | 'skipped' | 'full'> {
  if (c.op === 'delete' || !c.doc || (c.collection === 'treatments' && c.op !== 'insert')) return 'full';
  const doc = c.doc;
  if (c.collection === 'entries' ? doc.type !== 'sgv' || typeof doc.date !== 'number' : typeof doc.created_at !== 'string') return 'skipped';
  return withInstanceLock(c.instanceId, async () => {
    const out = await withTx(ctx.db, async (tx) => {
      const row = (await tx.query(
        `SELECT g.data, g.fetched_at, COALESCE(p.read_therapy, true) AS read_therapy
           FROM instances i JOIN glucose_snapshots g ON g.instance_id = i.id LEFT JOIN instance_prefs p ON p.instance_id = i.id
          WHERE i.id = $1 AND i.status = 'running' AND g.fetched_at IS NOT NULL FOR UPDATE OF g`,
        [c.instanceId],
      )).rows[0] as { data: GlucoseSnapshot; fetched_at: Date; read_therapy: boolean } | undefined;
      if (!row) return { result: 'skipped' as const };
      const base = readWindowLists(row.data);
      if (!base) return { result: 'full' as const };
      const nowMs = ctx.clock.now().getTime();
      const since = nowMs - DAY;
      let { readings, treatments, tempBasals, events } = base;
      let { loop, device } = row.data;
      const fresh: WindowLists = { readings: [], treatments: [], tempBasals: [], events: [] };
      if (c.collection === 'entries') {
        fresh.readings = buildReadings([doc]);
        // jak pełne okno: najwyżej FULL_ENTRIES_COUNT najnowszych odczytów (strumień „gęsty”, np. CGM co minutę)
        readings = mergeReadings(readings, fresh.readings).slice(-FULL_ENTRIES_COUNT);
      } else if (c.collection === 'treatments') {
        fresh.treatments = buildTreatments([doc]);
        fresh.tempBasals = row.read_therapy ? buildTempBasals([doc]) : [];
        treatments = addMissing(treatments, fresh.treatments, treatmentKey);
        tempBasals = addMissing(tempBasals, fresh.tempBasals, tempBasalKey);
        fresh.events = row.read_therapy ? buildEvents([doc]) : [];
        events = addMissing(events, fresh.events, eventKey);
      } else {
        const at = time(doc.created_at);
        if (at === null || (loop && at < loop.at)) return { result: 'skipped' as const };
        loop = buildLoop([doc], nowMs) ?? loop;
        const d = buildDevice([doc], {}, device);
        device = {
          ...d,
          uploaderBattery: d.uploaderBattery ?? device?.uploaderBattery ?? null,
          pumpBattery: d.pumpBattery ?? device?.pumpBattery ?? null,
          pumpReservoir: d.pumpReservoir ?? device?.pumpReservoir ?? null,
        };
      }
      const lists = trimWindow({ readings, treatments, tempBasals, events }, since);
      const carried = row.data.profileBefore;
      const before = !row.read_therapy ? [] : carried === undefined ? undefined : profileBefore([...carried, ...events], since);
      const data: GlucoseSnapshot = { ...row.data, readings: lists.readings, treatments: lists.treatments, loop: loop ?? null, device, tempBasals: lists.tempBasals, events: lists.events, profileBefore: before };
      const now = new Date(nowMs);
      await tx.query('UPDATE glucose_snapshots SET data=$2, fetched_at=$3, updated_at=$3 WHERE instance_id=$1', [c.instanceId, jsonbText(data), now]);
      // pętla widziana w devicestatus: blokuje zapis węglowodanów i insuliny jako wartości do Nightscouta (jak w pollOne)
      if (c.collection === 'devicestatus' && data.loop) {
        await tx.query('UPDATE glucose_snapshots SET loop_seen_at=GREATEST(COALESCE(loop_seen_at, $2), $2) WHERE instance_id=$1', [c.instanceId, new Date(data.loop.at)]);
      }
      return { result: 'applied' as const, fresh, since, nowMs, readTherapy: row.read_therapy, prevFetchedAt: row.fetched_at.getTime(), digest: windowDigest(lists) };
    });
    if (out.result !== 'applied') return out.result;
    // archiwum po zatwierdzeniu migawki; błąd tu = zdarzenie nie jest potwierdzone, strumień poda je jeszcze raz (wszystko idempotentne)
    await archiveReadings(ctx, c.instanceId, out.fresh.readings.filter(([t]) => t >= out.since));
    await archiveTreatments(ctx, c.instanceId, out.fresh.treatments.filter((x) => x.at >= out.since));
    if (out.readTherapy) await archiveTempBasals(ctx, c.instanceId, out.fresh.tempBasals.filter((x) => x.at >= out.since));
    // pamięć pobierania przyrostowego: migawka zmieniona przez strumień dalej jest „tą zapisaną” (bez tego kontrola wzięłaby pełne okno)
    const mem = pollMemory.get(c.instanceId);
    if (mem && mem.writtenAt === out.prevFetchedAt) pollMemory.set(c.instanceId, { ...mem, writtenAt: out.nowMs, digest: out.digest });
    return 'applied';
  });
}

async function archiveTempBasals(ctx: Ctx, instanceId: string, list: TempBasal[]): Promise<void> {
  if (!list.length) return;
  await ctx.db.query(
    `INSERT INTO ns_temp_basals(instance_id, at, rate, duration_min)
     SELECT $1, to_timestamp(t / 1000.0), r, m FROM unnest($2::bigint[], $3::numeric[], $4::numeric[]) AS u(t, r, m)
     ON CONFLICT DO NOTHING`,
    [instanceId, list.map((x) => x.at), list.map((x) => x.rate), list.map((x) => x.minutes)],
  );
}

/** odczyty do archiwum jednym INSERT-em (duplikaty pomijane) */
async function archiveReadings(ctx: Ctx, instanceId: string, readings: Reading[]): Promise<void> {
  for (let i = 0; i < readings.length; i += 5000) {
    const part = readings.slice(i, i + 5000);
    await ctx.db.query(
      `INSERT INTO glucose_readings(instance_id, at, mgdl)
       SELECT $1, to_timestamp(t / 1000.0), v FROM unnest($2::bigint[], $3::int[]) AS x(t, v)
       ON CONFLICT DO NOTHING`,
      [instanceId, part.map((r) => r[0]), part.map((r) => r[1])],
    );
  }
}

async function archiveTreatments(ctx: Ctx, instanceId: string, list: Treatment[]): Promise<void> {
  if (!list.length) return;
  await ctx.db.query(
    `INSERT INTO ns_treatments(instance_id, at, kind, carbs, insulin, minutes, text)
     SELECT $1, to_timestamp(t / 1000.0), k, c, i, m, x FROM unnest($2::bigint[], $3::text[], $4::numeric[], $5::numeric[], $6::int[], $7::text[]) AS u(t, k, c, i, m, x)
     ON CONFLICT DO NOTHING`,
    [instanceId, list.map((x) => x.at), list.map((x) => x.kind), list.map((x) => x.carbs ?? null), list.map((x) => x.insulin ?? null), list.map((x) => x.minutes ?? null), list.map((x) => x.text ?? null)],
  );
}

let lastPrune = 0;
/** archiwum trzymamy 90 dni (+2 dni zapasu na strefy czasowe); kasowanie raz na godzinę */
async function pruneArchive(ctx: Ctx): Promise<void> {
  const now = ctx.clock.now().getTime();
  if (now - lastPrune < 3_600_000 && now >= lastPrune) return;
  lastPrune = now;
  const before = new Date(now - (ARCHIVE_DAYS + 2) * DAY);
  await ctx.db.query('DELETE FROM glucose_readings WHERE at < $1', [before]);
  await ctx.db.query('DELETE FROM ns_treatments WHERE at < $1', [before]);
  await ctx.db.query('DELETE FROM ns_temp_basals WHERE at < $1', [before]);
}

/** GET /v1/me/glucose – skróty wszystkich instancji konta (od najstarszej), bez danych technicznych i tekstu błędów. */
/** baza na wykres „Dziś”: plan z profilu (minuty doby w strefie profilu) i bazy tymczasowe pętli; null bez danych */
function basalView(readTherapy: boolean, profile: TherapyProfile | null, temps: TempBasal[], instanceTz: unknown) {
  if (!readTherapy || (!profile?.basal.length && !temps.length)) return null;
  const tz = profile?.timezone ?? (typeof instanceTz === 'string' && instanceTz ? instanceTz : 'Europe/Warsaw');
  return { timeZone: tz, schedule: profile?.basal ?? [], temps };
}

/** kafelek Start: alarmy z 14 dni per instancja – dostarczone (sent / partial) i potwierdzone („Zajmuję się”) */
async function alerts14Of(ctx: Ctx, instanceIds: string[], now: Date): Promise<Map<string, { delivered: number; acknowledged: number }>> {
  if (!instanceIds.length) return new Map();
  const rows = (await ctx.db.query(
    `SELECT instance_id, count(*) FILTER (WHERE status IN ('sent','partial'))::int AS delivered, count(*) FILTER (WHERE acked_at IS NOT NULL)::int AS acknowledged
       FROM alert_log WHERE instance_id = ANY($1::uuid[]) AND rule NOT IN ('test','resolved') AND at >= $2 GROUP BY instance_id`,
    [instanceIds, new Date(now.getTime() - 14 * 86_400_000)],
  )).rows as { instance_id: string; delivered: number; acknowledged: number }[];
  return new Map(rows.map((r) => [r.instance_id, { delivered: r.delivered, acknowledged: r.acknowledged }]));
}

/**
 * Zdarzenia dla panelu: zmiany profilu sprzed okna, które nadal obowiązują, i zdarzenia z 24 h. Bez żadnej zmiany profilu – profil domyślny
 * z Nightscouta (`defaultProfile`, 100 %, `at` = jego startDate albo 0), tak jak pokazuje go sam Nightscout: profil ma być widoczny zawsze.
 * Profil domyślny dopiero wtedy, gdy zmiany sprzed okna zostały pobrane (`profileBefore` jest) – inaczej panel mógłby pokazać zły procent.
 */
export function eventsView(data: Partial<GlucoseSnapshot> | null, profile: TherapyProfile | null): TherapyEvent[] {
  const events = [...(data?.profileBefore ?? []), ...(data?.events ?? [])];
  if (!profile?.name || data?.profileBefore === undefined || events.some((e) => e.kind === 'profile')) return events;
  return [therapyEvent({ at: profile.startDate ?? 0, kind: 'profile', name: profile.name, percent: 100, minutes: 0 }), ...events];
}

export async function getGlucoseView(ctx: Ctx, accountId: string) {
  const rows = (await ctx.db.query(
    `SELECT s.id AS subscription_id, i.id AS instance_id, i.subdomain, i.status AS instance_status, i.settings,
            g.data, g.fetched_at, g.error_at, g.profile, COALESCE(p.read_therapy, true) AS read_therapy
       FROM subscriptions s
       JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
       LEFT JOIN instance_prefs p ON p.instance_id = i.id
      WHERE s.account_id = $1 AND ${liveSubscriptionSql()}
      ORDER BY s.created_at, s.id`,
    [accountId],
  )).rows;
  const alerts14 = await alerts14Of(ctx, rows.map((r) => r.instance_id as string), ctx.clock.now());
  return {
    items: rows.map((r) => {
      const data = (r.data ?? null) as Partial<GlucoseSnapshot> | null;
      const units = r.settings?.instanceSettings?.units ?? r.settings?.units ?? 'mg/dl';
      return {
        subscriptionId: r.subscription_id as string,
        instanceId: r.instance_id as string,
        subdomain: r.subdomain as string,
        units: units === 'mmol' ? 'mmol' : 'mg/dl',
        /** pobieranie zawodzi od ostatniego udanego razu (instancja nieosiągalna) */
        unreachable: !!r.error_at && (!r.fetched_at || (r.error_at as Date).getTime() > (r.fetched_at as Date).getTime()),
        fetchedAt: r.fetched_at ? (r.fetched_at as Date).toISOString() : null,
        readings: data?.readings ?? [],
        treatments: data?.treatments ?? [],
        loop: data?.loop ?? null,
        device: data?.device ?? null,
        stats14: data?.stats14 ?? null,
        alerts14: alerts14.get(r.instance_id as string) ?? { delivered: 0, acknowledged: 0 },
        basal: basalView(r.read_therapy, r.profile as TherapyProfile | null, data?.tempBasals ?? [], r.settings?.timezone),
        /** zmiany profilu, cele tymczasowe, pętla wyłączona (24 h, na początku profil, który nadal obowiązuje); puste, gdy osoba wyłączyła pobieranie terapii */
        events: r.read_therapy ? eventsView(data, r.profile as TherapyProfile | null) : [],
      };
    }),
  };
}
