/*
 * Mock adapter copy of backend/src/services/analysis.ts (+ buildStats from glucose.ts): the demo computes the journal
 * responses, report statistics, AGP, basal and insights with exactly the backend's rules. Keep in sync when the backend changes.
 */
type Reading = [number, number, string | null];
export interface Stats14 { from: number; to: number; readings: number; expected: number; bands: [number, number, number, number, number]; mean: number | null; gmi: number | null; cv: number | null; nights: { total: number; calm: number } }
const round1 = (n: number) => Math.round(n * 10) / 10;

/** lokalna data i godzina w strefie instancji */
function localParts(fmt: Intl.DateTimeFormat, t: number): { day: string; hour: number } {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

/** statystyki 14 dni: 5 zakresów (cele ADA), średnia, GMI, CV, % aktywności sensora, noce (00–06) i noce bez niskiego (<70) */
function buildStats(readings: Reading[], from: number, to: number, timeZone: string): Stats14 {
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

/*
 * Analiza danych glikemii dla dziennika i raportów – czyste funkcje (testy jednostkowe). Wejście: odczyty z archiwum
 * jako pary [czas ms, mg/dL] rosnąco. Zakresy jak w raportach AGP (cele ADA/ATTD): <54, 54–69, 70–180, 181–250, >250.
 */

export type Pt = [number, number];

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** indeks pierwszego punktu z czasem >= t */
function lowerBound(pts: Pt[], t: number): number {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]![0] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** punkty z przedziału [from, to] */
export function slice(pts: Pt[], from: number, to: number): Pt[] {
  return pts.slice(lowerBound(pts, from), lowerBound(pts, to + 1));
}

/** wartość najbliższa czasowi `at`, nie dalej niż `maxMs` */
export function nearest(pts: Pt[], at: number, maxMs: number): number | null {
  const i = lowerBound(pts, at);
  let best: Pt | undefined;
  for (const p of [pts[i - 1], pts[i]]) {
    if (p && Math.abs(p[0] - at) <= maxMs && (!best || Math.abs(p[0] - at) < Math.abs(best[0] - at))) best = p;
  }
  return best ? best[1] : null;
}

export interface MealResponse {
  /** cukier w chwili posiłku (najbliższy odczyt ±20 min) */
  before: number;
  peak: number;
  peakAfterMin: number;
  /** po 2 h (±10 min); null, gdy brak odczytu */
  after2h: number | null;
  /** szczyt − przed posiłkiem */
  rise: number;
  /** po ilu minutach od posiłku cukier wrócił do poziomu sprzed (+20 mg/dL); null, gdy nie w ciągu 4 h */
  backAfterMin: number | null;
  /** minęły już 3 h – wynik ostateczny */
  complete: boolean;
}

/** reakcja cukru na posiłek: szczyt w ciągu 3 h, wartość po 2 h, powrót w ciągu 4 h */
export function mealResponse(pts: Pt[], at: number, now: number): MealResponse | null {
  const before = nearest(pts, at, 20 * MIN);
  if (before === null) return null;
  const win = slice(pts, at + 1, at + 3 * HOUR);
  if (!win.length) return null;
  let peak = win[0]!;
  for (const p of win) if (p[1] > peak[1]) peak = p;
  let backAfterMin: number | null = null;
  for (const p of slice(pts, peak[0], at + 4 * HOUR)) {
    if (p[1] <= before + 20) {
      backAfterMin = Math.round((p[0] - at) / MIN);
      break;
    }
  }
  const rise = Math.max(0, peak[1] - before);
  return {
    before,
    peak: peak[1],
    peakAfterMin: Math.round((peak[0] - at) / MIN),
    after2h: now - at >= 2 * HOUR ? nearest(pts, at + 2 * HOUR, 10 * MIN) : null,
    rise,
    backAfterMin: rise <= 20 ? 0 : backAfterMin,
    complete: now - at >= 3 * HOUR,
  };
}

export interface ActivityResponse {
  before: number;
  lowest: number;
  /** spadek: przed − najniższy w trakcie i do 2 h po */
  drop: number;
  lowestAfterMin: number;
  /** w trakcie lub po ruchu był odczyt < 70 */
  wentLow: boolean;
  complete: boolean;
}

export function activityResponse(pts: Pt[], at: number, minutes: number, now: number): ActivityResponse | null {
  const before = nearest(pts, at, 20 * MIN);
  if (before === null) return null;
  const end = at + (minutes || 30) * MIN + 2 * HOUR;
  const win = slice(pts, at + 1, end);
  if (!win.length) return null;
  let low = win[0]!;
  for (const p of win) if (p[1] < low[1]) low = p;
  return { before, lowest: low[1], drop: Math.max(0, before - low[1]), lowestAfterMin: Math.round((low[0] - at) / MIN), wentLow: low[1] < 70, complete: now >= end };
}

/** lokalna data, godzina i minuta w strefie */
export function localClock(timeZone: string): (t: number) => { day: string; hour: number; minute: number } {
  let fmt: Intl.DateTimeFormat;
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  try {
    fmt = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone });
  } catch {
    fmt = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: 'UTC' });
  }
  return (t) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute) };
  };
}

export interface HypoSummary {
  /** epizody: co najmniej 15 min poniżej 70 mg/dL */
  count: number;
  /** z tego w nocy (00:00–06:00 czasu lokalnego) */
  night: number;
  /** epizody poniżej 54 mg/dL */
  severe: number;
}

/** epizody niedocukrzenia (definicja konsensusu CGM: ≥15 min poniżej progu; przerwa > 15 min kończy epizod) */
export function hypoEvents(pts: Pt[], timeZone: string): HypoSummary {
  const clock = localClock(timeZone);
  const out: HypoSummary = { count: 0, night: 0, severe: 0 };
  let start: Pt | null = null;
  let last: Pt | null = null;
  let min = Infinity;
  const close = () => {
    if (start && last && last[0] - start[0] + 5 * MIN >= 15 * MIN) {
      out.count += 1;
      if (clock(start[0]).hour < 6) out.night += 1;
      if (min < 54) out.severe += 1;
    }
    start = null;
    last = null;
    min = Infinity;
  };
  for (const p of pts) {
    if (p[1] < 70) {
      if (last && p[0] - last[0] > 15 * MIN) close();
      if (!start) start = p;
      last = p;
      min = Math.min(min, p[1]);
    } else if (start) close();
  }
  close();
  return out;
}

export interface PeriodStats extends Stats14 {
  sd: number | null;
  hypos: HypoSummary;
  /** % czasu z odczytami (cel ≥ 70%) */
  activePct: number;
}

export function periodStats(pts: Pt[], from: number, to: number, timeZone: string): PeriodStats {
  const r = slice(pts, from, to);
  const base = buildStats(r.map(([t, v]) => [t, v, null] as Reading), from, to, timeZone);
  const n = r.length;
  const mean = n ? r.reduce((a, p) => a + p[1], 0) / n : null;
  const sd = n > 1 && mean !== null ? Math.sqrt(r.reduce((a, p) => a + (p[1] - mean) ** 2, 0) / (n - 1)) : null;
  return { ...base, sd: sd !== null ? Math.round(sd) : null, hypos: hypoEvents(r, timeZone), activePct: Math.min(100, Math.round((n / base.expected) * 1000) / 10) };
}

function percentile(sorted: number[], p: number): number {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo));
}

/** AGP: 48 przedziałów po 30 min doby (czas lokalny), w każdym percentyle 5/25/50/75/95; null przy < 5 odczytach */
export function agp(pts: Pt[], timeZone: string): ([number, number, number, number, number] | null)[] {
  const clock = localClock(timeZone);
  const slots: number[][] = Array.from({ length: 48 }, () => []);
  for (const [t, v] of pts) {
    const c = clock(t);
    slots[c.hour * 2 + (c.minute >= 30 ? 1 : 0)]!.push(v);
  }
  return slots.map((s) => {
    if (s.length < 5) return null;
    s.sort((a, b) => a - b);
    return [percentile(s, 0.05), percentile(s, 0.25), percentile(s, 0.5), percentile(s, 0.75), percentile(s, 0.95)];
  });
}

export interface DayProfile {
  date: string;
  mean: number | null;
  /** % odczytów w zakresie 70–180 */
  tir: number | null;
  min: number | null;
  max: number | null;
  /** średnia z każdej godziny (24 wartości, null bez odczytów) */
  hourly: (number | null)[];
}

/** profile dzienne ostatnich `days` dni (czas lokalny), od najstarszego */
export function dailyProfiles(pts: Pt[], to: number, days: number, timeZone: string): DayProfile[] {
  const clock = localClock(timeZone);
  const order: string[] = [];
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = clock(to - i * DAY).day;
    if (!order.includes(d)) order.push(d);
  }
  const acc = new Map<string, { sum: number[]; n: number[]; all: number[] }>(order.map((d) => [d, { sum: Array(24).fill(0), n: Array(24).fill(0), all: [] }]));
  for (const [t, v] of slice(pts, to - (days + 1) * DAY, to)) {
    const c = clock(t);
    const a = acc.get(c.day);
    if (!a) continue;
    a.sum[c.hour] = (a.sum[c.hour] ?? 0) + v;
    a.n[c.hour] = (a.n[c.hour] ?? 0) + 1;
    a.all.push(v);
  }
  return order.map((date) => {
    const a = acc.get(date)!;
    const n = a.all.length;
    return {
      date,
      mean: n ? Math.round(a.all.reduce((x, y) => x + y, 0) / n) : null,
      tir: n ? Math.round((a.all.filter((v) => v >= 70 && v <= 180).length / n) * 100) : null,
      min: n ? Math.min(...a.all) : null,
      max: n ? Math.max(...a.all) : null,
      hourly: a.sum.map((s, h) => (a.n[h] ? Math.round(s / a.n[h]) : null)),
    };
  });
}

export type DayPart = 'breakfast' | 'lunch' | 'dinner' | 'night';
/** pora posiłku z godziny lokalnej */
export function dayPart(hour: number): DayPart {
  if (hour >= 4 && hour < 10) return 'breakfast';
  if (hour >= 10 && hour < 15) return 'lunch';
  if (hour >= 15 && hour < 21) return 'dinner';
  return 'night';
}

export interface Insight {
  code: 'low_data' | 'tir_change' | 'hypo_change' | 'hypo_night' | 'low_time' | 'high_time' | 'breakfast_high' | 'meal_rise' | 'cv_high' | 'good';
  /** ocena: dobra wiadomość / do uwagi / informacja */
  tone: 'good' | 'warn' | 'info';
  params: Record<string, number | string>;
}

const hhmm = (slot: number) => `${String(Math.floor(slot / 2)).padStart(2, '0')}:${slot % 2 ? '30' : '00'}`;

/**
 * Wnioski z okresu – reguły, nie diagnoza: dane z czujnika, porównanie z poprzednim okresem, pory dnia z niskim lub
 * wysokim cukrem, poranki powyżej zakresu, reakcja na posiłki (z dziennika i Nightscouta) i zmienność.
 */
export function insights(input: {
  cur: PeriodStats;
  prev: PeriodStats | null;
  agp: ReturnType<typeof agp>;
  pts: Pt[];
  timeZone: string;
  meals: { part: DayPart; rise: number }[];
}): Insight[] {
  const { cur, prev } = input;
  const out: Insight[] = [];
  if (cur.readings === 0) return out;
  if (cur.activePct < 70) out.push({ code: 'low_data', tone: 'warn', params: { pct: cur.activePct } });
  const tir = cur.bands[2];
  if (prev && prev.readings > 0 && Math.abs(tir - prev.bands[2]) >= 2) {
    out.push({ code: 'tir_change', tone: tir > prev.bands[2] ? 'good' : 'warn', params: { from: Math.round(prev.bands[2]), to: Math.round(tir) } });
  }
  if (prev && prev.readings > 0 && cur.hypos.count !== prev.hypos.count) {
    out.push({ code: 'hypo_change', tone: cur.hypos.count < prev.hypos.count ? 'good' : 'warn', params: { from: prev.hypos.count, to: cur.hypos.count } });
  }
  if (cur.hypos.night >= 2 && cur.hypos.night * 2 >= cur.hypos.count) out.push({ code: 'hypo_night', tone: 'warn', params: { night: cur.hypos.night, total: cur.hypos.count } });
  // pora doby z największym udziałem niskich odczytów (dolny percentyl < 70)
  let lowSlot = -1;
  input.agp.forEach((s, i) => {
    if (s && s[0] < 70 && (lowSlot < 0 || s[0] < input.agp[lowSlot]![0])) lowSlot = i;
  });
  if (lowSlot >= 0) out.push({ code: 'low_time', tone: 'warn', params: { time: hhmm(lowSlot), value: input.agp[lowSlot]![0] } });
  let highSlot = -1;
  input.agp.forEach((s, i) => {
    if (s && (highSlot < 0 || s[2] > input.agp[highSlot]![2])) highSlot = i;
  });
  if (highSlot >= 0 && input.agp[highSlot]![2] > 180) out.push({ code: 'high_time', tone: 'warn', params: { time: hhmm(highSlot), value: input.agp[highSlot]![2] } });
  // poranki: dni, w których między 5:00 a 10:00 był odczyt > 180
  const clock = localClock(input.timeZone);
  const mornings = new Map<string, boolean>();
  for (const [t, v] of slice(input.pts, cur.from, cur.to)) {
    const c = clock(t);
    if (c.hour < 5 || c.hour >= 10) continue;
    mornings.set(c.day, (mornings.get(c.day) ?? false) || v > 180);
  }
  const highMornings = [...mornings.values()].filter(Boolean).length;
  if (mornings.size >= 3 && highMornings * 10 >= mornings.size * 3) out.push({ code: 'breakfast_high', tone: 'warn', params: { days: highMornings, total: mornings.size } });
  const parts = new Map<DayPart, number[]>();
  for (const m of input.meals) parts.set(m.part, [...(parts.get(m.part) ?? []), m.rise]);
  let worst: [DayPart, number] | null = null;
  for (const [part, rises] of parts) {
    if (rises.length < 2) continue;
    const avg = Math.round(rises.reduce((a, b) => a + b, 0) / rises.length);
    if (!worst || avg > worst[1]) worst = [part, avg];
  }
  if (worst && worst[1] >= 60) out.push({ code: 'meal_rise', tone: 'warn', params: { part: worst[0], rise: worst[1] } });
  if (cur.cv !== null && cur.cv > 36) out.push({ code: 'cv_high', tone: 'warn', params: { cv: cur.cv } });
  if (!out.some((x) => x.tone === 'warn') && tir >= 70) out.push({ code: 'good', tone: 'good', params: { tir: Math.round(tir) } });
  return out;
}

export interface RateBlock { min: number; value: number }
export interface TempRate { at: number; rate: number; minutes: number }

/** stawka z harmonogramu dla minuty doby (ostatni blok, który się zaczął; przed pierwszym – ostatni z poprzedniej doby) */
export function rateAt(blocks: RateBlock[], minuteOfDay: number): number {
  if (!blocks.length) return 0;
  let v = blocks[blocks.length - 1]!.value;
  for (const b of blocks) {
    if (b.min <= minuteOfDay) v = b.value;
    else break;
  }
  return v;
}

/**
 * Insulina bazowa podana w każdym dniu (czas lokalny): harmonogram z profilu, zastępowany przez bazy tymczasowe pętli
 * (późniejsza baza tymczasowa kończy wcześniejszą). Krok 5 min. Dni od najstarszego.
 */
export function basalByDay(blocks: RateBlock[], temps: TempRate[], from: number, to: number, timeZone: string): { date: string; units: number }[] {
  const clock = localClock(timeZone);
  const sorted = [...temps].sort((a, b) => a.at - b.at);
  const out = new Map<string, number>();
  const STEP = 5 * MIN;
  let ti = -1;
  let hourKey = -1;
  let hourClock = { day: '', hour: 0, minute: 0 };
  for (let t = Math.ceil(from / STEP) * STEP; t < to; t += STEP) {
    while (ti + 1 < sorted.length && sorted[ti + 1]!.at <= t) ti += 1;
    const temp = ti >= 0 ? sorted[ti]! : null;
    const k = Math.floor(t / HOUR);
    if (k !== hourKey) {
      hourKey = k;
      hourClock = clock(k * HOUR);
    }
    const minuteOfDay = hourClock.hour * 60 + hourClock.minute + Math.floor((t - k * HOUR) / MIN);
    const rate = temp && t < temp.at + temp.minutes * MIN ? temp.rate : rateAt(blocks, minuteOfDay % 1440);
    out.set(hourClock.day, (out.get(hourClock.day) ?? 0) + (rate * STEP) / HOUR);
  }
  return [...out].map(([date, units]) => ({ date, units: Math.round(units * 100) / 100 }));
}

// ------------------------------------------------------------------------------------------------ karty posiłków
/** przesunięcia krzywej reakcji: co 15 min od posiłku do 4 h */
export const CURVE_STEPS = Array.from({ length: 17 }, (_, i) => i * 15);

/** klucz grupowania posiłków: ta sama nazwa bez względu na wielkość liter, spacje i interpunkcję na końcach */
export function mealKey(title: string): string {
  return title.toLocaleLowerCase('pl').normalize('NFC').replace(/\s+/g, ' ').replace(/^[\s.,;:!?-]+|[\s.,;:!?-]+$/g, '').trim();
}

/** zmiana cukru względem chwili posiłku co 15 min (±7 min do najbliższego odczytu); null = brak odczytu */
export function mealCurve(pts: Pt[], at: number, before: number): (number | null)[] {
  return CURVE_STEPS.map((m) => {
    const v = nearest(pts, at + m * MIN, 7 * MIN);
    return v === null ? null : v - before;
  });
}

export interface MealCardInput { id: string; at: number; title: string | null; carbs: number | null; part: DayPart; response: MealResponse | null; curve: (number | null)[] | null }
export interface MealCard {
  key: string;
  title: string;
  count: number;
  /** posiłki z pełną reakcją (minęły 3 h, były odczyty) */
  analysed: number;
  avgRise: number | null;
  avgPeak: number | null;
  avgPeakAfterMin: number | null;
  /** średni powrót do poziomu sprzed posiłku – tylko z posiłków, po których cukier wrócił w ciągu 4 h */
  avgBackAfterMin: number | null;
  /** ile z przeanalizowanych nie wróciło w ciągu 4 h */
  notBack: number;
  avgCarbs: number | null;
  part: DayPart;
  lastAt: string;
  /** średnia krzywa (mg/dL względem chwili posiłku) w punktach CURVE_STEPS */
  curve: (number | null)[];
  items: { id: string; at: string; carbs: number | null; rise: number | null; peak: number | null; peakAfterMin: number | null; backAfterMin: number | null; complete: boolean }[];
}

const mean = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

/** posiłki z dziennika zgrupowane po nazwie: jak cukier reagował średnio (bez porad i ocen – same pomiary) */
export function mealCards(meals: MealCardInput[]): { cards: MealCard[]; untitled: number } {
  const groups = new Map<string, MealCardInput[]>();
  let untitled = 0;
  for (const m of meals) {
    const key = m.title ? mealKey(m.title) : '';
    if (!key) { untitled++; continue; }
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const cards: MealCard[] = [];
  for (const [key, list] of groups) {
    const sorted = list.slice().sort((a, b) => b.at - a.at);
    const done = sorted.filter((m) => m.response?.complete);
    const parts = new Map<DayPart, number>();
    for (const m of sorted) parts.set(m.part, (parts.get(m.part) ?? 0) + 1);
    const curves = done.map((m) => m.curve).filter((c): c is (number | null)[] => !!c);
    cards.push({
      key,
      title: sorted[0]!.title!.trim(),
      count: sorted.length,
      analysed: done.length,
      avgRise: mean(done.map((m) => m.response!.rise)),
      avgPeak: mean(done.map((m) => m.response!.peak)),
      avgPeakAfterMin: mean(done.map((m) => m.response!.peakAfterMin)),
      avgBackAfterMin: mean(done.map((m) => m.response!.backAfterMin).filter((x): x is number => x !== null)),
      notBack: done.filter((m) => m.response!.backAfterMin === null).length,
      avgCarbs: mean(sorted.map((m) => m.carbs).filter((x): x is number => x !== null)),
      part: [...parts].sort((a, b) => b[1] - a[1])[0]![0],
      lastAt: new Date(sorted[0]!.at).toISOString(),
      curve: CURVE_STEPS.map((_, i) => mean(curves.map((c) => c[i]).filter((x): x is number => x !== null && x !== undefined))),
      items: sorted.map((m) => ({
        id: m.id, at: new Date(m.at).toISOString(), carbs: m.carbs, rise: m.response?.rise ?? null, peak: m.response?.peak ?? null,
        peakAfterMin: m.response?.peakAfterMin ?? null, backAfterMin: m.response?.backAfterMin ?? null, complete: !!m.response?.complete,
      })),
    });
  }
  // najczęstsze na górze (porównanie ma sens dla powtarzanych posiłków), potem ostatnio jedzone
  cards.sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt));
  return { cards, untitled };
}
