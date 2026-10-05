import { DEFAULT_BRAND } from '../config.js';
import type { Ctx } from '../ctx.js';
import { MGDL_PER_MMOL } from '../domain/glucose-units.js';
import { isValidZone } from '../i18n/zone.js';

/*
 * Glukoza dla panelu klienta („Dziś”, „Start”). Orchestrator co tick pobiera z Nightscouta każdej działającej instancji
 * ostatnie 24 h odczytów, wpisy (posiłki, insulina, ruch, notatki) i najnowszy devicestatus (pętla, baterie);
 * co 30 min także 14 dni odczytów na statystyki i wiek sensora / wkłucia. Wynik (skrót) trafia do glucose_snapshots.
 * API tylko czyta skrót – nie ma trasy do instancji. Funkcje build* są czyste (testy jednostkowe).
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

const enc = encodeURIComponent;
const STATS_EVERY_MS = 30 * 60_000;
/** ile dni archiwum odczytów trzyma (raporty 14 / 30 / 90 dni) */
export const ARCHIVE_DAYS = 90;
const TICK_BUDGET_MS = 40_000;
const CONCURRENCY = 4;

interface PollRow { id: string; subdomain: string; api_secret_enc: string; settings: Record<string, any>; created_at: Date; data: GlucoseSnapshot | null; stats_at: Date | null; backfilled_at: Date | null; read_therapy: boolean }

/** Zadanie orchestratora: odśwież skróty instancji tego hosta (najdawniej odświeżane najpierw, w budżecie czasu ticku). */
export async function pollGlucose(ctx: Ctx, opts: { budgetMs?: number } = {}): Promise<{ polled: number; failed: number }> {
  const reader = ctx.nightscout;
  if (!reader) return { polled: 0, failed: 0 };
  const rows = (await ctx.db.query(
    `SELECT i.id, i.subdomain, i.api_secret_enc, i.settings, i.created_at, g.data, g.stats_at, g.backfilled_at, COALESCE(p.read_therapy, true) AS read_therapy
       FROM instances i LEFT JOIN glucose_snapshots g ON g.instance_id = i.id LEFT JOIN instance_prefs p ON p.instance_id = i.id
      WHERE i.status = 'running' AND i.host_id = $1 AND i.api_secret_enc IS NOT NULL
      ORDER BY g.fetched_at NULLS FIRST, i.id LIMIT 200`,
    [ctx.config.hostId],
  )).rows as PollRow[];
  await pruneArchive(ctx);
  const started = Date.now();
  const budget = opts.budgetMs ?? TICK_BUDGET_MS;
  let polled = 0;
  let failed = 0;
  let next = 0;
  const worker = async () => {
    while (next < rows.length && Date.now() - started < budget) {
      const row = rows[next++]!;
      try {
        await pollOne(ctx, row);
        polled++;
      } catch (e) {
        failed++;
        await ctx.db.query(
          `INSERT INTO glucose_snapshots(instance_id, error, error_at, updated_at) VALUES ($1,$2,$3,$3)
           ON CONFLICT (instance_id) DO UPDATE SET error=EXCLUDED.error, error_at=EXCLUDED.error_at, updated_at=EXCLUDED.updated_at`,
          [row.id, clipText(String((e as Error)?.message ?? e), 300), ctx.clock.now()], // komunikat bywa z treści odpowiedzi (np. U+0000 z błędu JSON): bez czyszczenia zapis błędu padał, a z nim wątek ticku
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
  return { polled, failed };
}

async function pollOne(ctx: Ctx, row: PollRow): Promise<void> {
  const now = ctx.clock.now();
  const nowMs = now.getTime();
  const apiSecret = ctx.secretBox.decrypt(row.api_secret_enc, `instances.api_secret:${row.id}`);
  const ns = (path: string) => ctx.nightscout!.get({ subdomain: row.subdomain, apiSecret }, path);
  const since24 = nowMs - DAY;
  const [entries, treatments, devicestatus] = await Promise.all([
    ns(`/api/v1/entries/sgv.json?count=400&find[date][$gte]=${since24}`),
    ns(`/api/v1/treatments.json?count=300&find[created_at][$gte]=${enc(new Date(since24).toISOString())}`),
    ns('/api/v1/devicestatus.json?count=5'),
  ]);
  const statsDue = !row.stats_at || nowMs - row.stats_at.getTime() >= STATS_EVERY_MS;
  let stats14 = row.data?.stats14 ?? null;
  let ages: { sensor?: unknown; site?: unknown; insulin?: unknown } = {};
  if (statsDue) {
    const from = Math.max(nowMs - 14 * DAY, row.created_at.getTime());
    const [e14, sensor, sensorChange, site, insulin] = await Promise.all([
      ns(`/api/v1/entries/sgv.json?count=4500&find[date][$gte]=${from}`),
      ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Sensor Start')}`),
      ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Sensor Change')}`),
      ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Site Change')}`),
      ns(`/api/v1/treatments.json?count=1&find[eventType]=${enc('Insulin Change')}`),
    ]);
    const tz = typeof row.settings?.timezone === 'string' ? row.settings.timezone : 'Europe/Warsaw';
    stats14 = buildStats(buildReadings(e14), from, nowMs, tz);
    const newest = [sensor, sensorChange].flatMap((x) => (Array.isArray(x) ? x : [])).sort((a: any, b: any) => (time(b?.created_at) ?? 0) - (time(a?.created_at) ?? 0));
    ages = { sensor: newest, site, insulin };
  }
  // terapia (tylko odczyt, gdy osoba tego nie wyłączyła): profil co 30 min; błąd profilu nie psuje odczytów
  let profile: TherapyProfile | null | undefined;
  if (statsDue && row.read_therapy) {
    try {
      profile = buildProfile(await ns('/api/v1/profile.json?count=1'));
    } catch {
      profile = undefined;
    }
  }
  const data: GlucoseSnapshot = {
    readings: buildReadings(entries).filter(([t]) => t >= since24),
    treatments: buildTreatments(treatments).filter((x) => x.at >= since24),
    loop: buildLoop(devicestatus, nowMs),
    device: buildDevice(devicestatus, ages, row.data?.device ?? null),
    stats14,
    tempBasals: row.read_therapy ? buildTempBasals(treatments).filter((x) => x.at + x.minutes * 60_000 >= since24) : [],
  };
  // archiwum (raporty, dziennik): odczyty nowsze niż ostatni zapisany, wpisy z 24 h; raz na dobę pełne 90 dni wstecz (luki)
  const lastAt = (await ctx.db.query('SELECT max(at) AS at FROM glucose_readings WHERE instance_id=$1', [row.id])).rows[0]?.at as Date | null;
  await archiveReadings(ctx, row.id, lastAt ? data.readings.filter(([t]) => t > lastAt.getTime()) : data.readings);
  await archiveTreatments(ctx, row.id, data.treatments);
  if (row.read_therapy) await archiveTempBasals(ctx, row.id, buildTempBasals(treatments).filter((x) => x.at >= since24));
  let backfilled = false;
  if (!row.backfilled_at || nowMs - row.backfilled_at.getTime() >= DAY) {
    const from = Math.max(nowMs - ARCHIVE_DAYS * DAY, row.created_at.getTime());
    const [e90, t90] = await Promise.all([
      ns(`/api/v1/entries/sgv.json?count=27000&find[date][$gte]=${from}`),
      ns(`/api/v1/treatments.json?count=5000&find[created_at][$gte]=${enc(new Date(from).toISOString())}`),
    ]);
    await archiveReadings(ctx, row.id, buildReadings(e90).filter(([t]) => t >= from));
    await archiveTreatments(ctx, row.id, buildTreatments(t90).filter((x) => x.at >= from));
    if (row.read_therapy) await archiveTempBasals(ctx, row.id, buildTempBasals(t90).filter((x) => x.at >= from));
    backfilled = true;
  }
  await ctx.db.query(
    `INSERT INTO glucose_snapshots(instance_id, data, fetched_at, stats_at, error, error_at, updated_at) VALUES ($1,$2,$3,$4,NULL,NULL,$3)
     ON CONFLICT (instance_id) DO UPDATE SET data=EXCLUDED.data, fetched_at=EXCLUDED.fetched_at,
       stats_at=COALESCE(EXCLUDED.stats_at, glucose_snapshots.stats_at), error=NULL, error_at=NULL, updated_at=EXCLUDED.updated_at`,
    [row.id, jsonbText(data), now, statsDue ? now : null],
  );
  if (backfilled) await ctx.db.query('UPDATE glucose_snapshots SET backfilled_at=$2 WHERE instance_id=$1', [row.id, now]);
  if (profile !== undefined) await ctx.db.query('UPDATE glucose_snapshots SET profile=$2, profile_at=$3 WHERE instance_id=$1', [row.id, profile ? jsonbText(profile) : null, now]);
  // pętla widziana w ostatnim devicestatus: blokuje zapis węglowodanów i insuliny jako wartości do Nightscouta
  if (data.loop) await ctx.db.query('UPDATE glucose_snapshots SET loop_seen_at=GREATEST(COALESCE(loop_seen_at, $2), $2) WHERE instance_id=$1', [row.id, new Date(data.loop.at)]);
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

export async function getGlucoseView(ctx: Ctx, accountId: string) {
  const rows = (await ctx.db.query(
    `SELECT s.id AS subscription_id, i.id AS instance_id, i.subdomain, i.status AS instance_status, i.settings,
            g.data, g.fetched_at, g.error_at, g.profile, COALESCE(p.read_therapy, true) AS read_therapy
       FROM subscriptions s
       JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'
       LEFT JOIN glucose_snapshots g ON g.instance_id = i.id
       LEFT JOIN instance_prefs p ON p.instance_id = i.id
      WHERE s.account_id = $1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')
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
      };
    }),
  };
}
