/*
 * Glucose maths for the app screens. Pure functions, unit tested. Ported from the web panel
 * (app/src/features/account/live/model.ts); values stay in mg/dL and are converted only for display.
 */

export type Direction = 'DoubleUp' | 'SingleUp' | 'FortyFiveUp' | 'Flat' | 'FortyFiveDown' | 'SingleDown' | 'DoubleDown';

/** one reading as the API sends it: [epoch ms, mg/dL, Nightscout direction] */
export type Reading = readonly [at: number, mgdl: number, direction: Direction | null];

export type Units = 'mg/dl' | 'mmol';

/** the backend's single conversion factor (backend/src/domain/glucose-units.ts, owner's decision) */
export const MGDL_PER_MMOL = 18.01559;

/** no reading for this long = "no new data" (same as the web panel and the "no data" alarm default) */
export const STALE_MS = 20 * 60_000;
/** the freshness dot is green up to this age */
export const FRESH_MS = 10 * 60_000;

const MIN5 = 5 * 60_000;

export const ARROW: Record<Direction, string> = {
  DoubleUp: '⇈',
  SingleUp: '↑',
  FortyFiveUp: '↗',
  Flat: '→',
  FortyFiveDown: '↘',
  SingleDown: '↓',
  DoubleDown: '⇊',
};

/** display level of a value: thresholds of the time-in-range bands (54 / 70 / 180 / 250 mg/dL) */
export type Level = 'veryLow' | 'low' | 'inRange' | 'high' | 'veryHigh';

export function levelOf(mgdl: number): Level {
  if (mgdl < 54) return 'veryLow';
  if (mgdl < 70) return 'low';
  if (mgdl <= 180) return 'inRange';
  if (mgdl <= 250) return 'high';
  return 'veryHigh';
}

export type Freshness = 'fresh' | 'aging' | 'stale' | 'none';

export function freshnessOf(lastAt: number | null, now: number): Freshness {
  if (lastAt == null) return 'none';
  const age = now - lastAt;
  if (age > STALE_MS) return 'stale';
  if (age > FRESH_MS) return 'aging';
  return 'fresh';
}

/** change of the last reading against the one ~5 min before, scaled to 5 min; null without a recent pair */
export function deltaPer5(readings: readonly Reading[]): number | null {
  const last = readings[readings.length - 1];
  if (!last) return null;
  for (let i = readings.length - 2; i >= 0; i -= 1) {
    const prev = readings[i]!;
    const dt = last[0] - prev[0];
    if (dt < 4 * 60_000) continue;
    if (dt > 11 * 60_000) return null;
    return ((last[1] - prev[1]) * MIN5) / dt;
  }
  return null;
}

/** arrow of the last reading; falls back to the 5-minute change when the direction is missing */
export function arrowOf(readings: readonly Reading[]): string {
  const last = readings[readings.length - 1];
  if (!last) return '';
  if (last[2]) return ARROW[last[2]];
  const d = deltaPer5(readings);
  if (d == null) return '';
  if (d <= -10) return ARROW.DoubleDown;
  if (d <= -5) return ARROW.SingleDown;
  if (d <= -2) return ARROW.FortyFiveDown;
  if (d < 2) return ARROW.Flat;
  if (d < 5) return ARROW.FortyFiveUp;
  if (d < 10) return ARROW.SingleUp;
  return ARROW.DoubleUp;
}

export function fmtValue(mgdl: number, units: Units, locale: string): string {
  if (units === 'mmol') {
    return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mgdl / MGDL_PER_MMOL);
  }
  return String(Math.round(mgdl));
}

/** signed change per 5 min in the person's units ("+3", "−0,4"); no sign for zero */
export function fmtDelta(d: number, units: Units, locale: string): string {
  const v = units === 'mmol' ? d / MGDL_PER_MMOL : Math.round(d);
  const abs = new Intl.NumberFormat(
    locale,
    units === 'mmol' ? { minimumFractionDigits: 1, maximumFractionDigits: 1 } : { maximumFractionDigits: 0 },
  ).format(Math.abs(v));
  const zero = units === 'mmol' ? Math.abs(v) < 0.05 : v === 0;
  return zero ? abs : `${v > 0 ? '+' : '−'}${abs}`;
}

export const unitLabel = (units: Units) => (units === 'mmol' ? 'mmol/l' : 'mg/dl');

/** whole minutes since `at` (never negative) */
export function minutesSince(at: number, now: number): number {
  return Math.max(0, Math.floor((now - at) / 60_000));
}

/** Catmull-Rom through the points, as cubic Béziers (the web chart's curve) */
export function smoothPath(points: readonly (readonly [number, number])[]): string {
  const f = (n: number) => n.toFixed(1);
  const first = points[0];
  if (!first) return '';
  if (points.length === 1) return `M${f(first[0])},${f(first[1])} L${f(first[0] + 0.1)},${f(first[1])}`;
  let d = `M${f(first[0])},${f(first[1])}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] ?? points[i]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    d += ` C${f(p1[0] + (p2[0] - p0[0]) / 6)},${f(p1[1] + (p2[1] - p0[1]) / 6)} ${f(p2[0] - (p3[0] - p1[0]) / 6)},${f(p2[1] - (p3[1] - p1[1]) / 6)} ${f(p2[0])},${f(p2[1])}`;
  }
  return d;
}

/** a gap longer than this breaks the chart line instead of joining across it */
export const GAP_MS = 15 * 60_000;

export interface ChartGeometry {
  /** one path per continuous run of readings */
  segments: string[];
  last: { x: number; y: number } | null;
  /** y of the 70 / 180 / 250 mg/dL lines */
  y70: number;
  y180: number;
  y250: number;
}

/** readings of the last `hours` hours drawn into a width × height box (y: 40–300 mg/dL) */
export function chartGeometry(readings: readonly Reading[], now: number, hours: number, width: number, height: number): ChartGeometry {
  const span = hours * 3_600_000;
  const from = now - span;
  const x = (at: number) => Math.max(0, Math.min(width, ((at - from) / span) * width));
  const y = (v: number) => height - ((Math.max(40, Math.min(300, v)) - 40) / 260) * height;
  const inWindow = readings.filter(([at]) => at >= from - MIN5 && at <= now);
  const step = Math.max(1, Math.ceil(inWindow.length / 120));
  const runs: [number, number][][] = [];
  let run: [number, number][] = [];
  let prevAt = -Infinity;
  inWindow.forEach(([at, v], i) => {
    if (at - prevAt > GAP_MS && run.length) {
      runs.push(run);
      run = [];
    }
    if (i % step === 0 || i === inWindow.length - 1) run.push([x(at), y(v)]);
    prevAt = at;
  });
  if (run.length) runs.push(run);
  const lastReading = inWindow[inWindow.length - 1];
  return {
    segments: runs.map(smoothPath),
    last: lastReading ? { x: x(lastReading[0]), y: y(lastReading[1]) } : null,
    y70: y(70),
    y180: y(180),
    y250: y(250),
  };
}

/**
 * Dziś od północy (czas telefonu): % w zakresie 70–180, najniższy i najwyższy odczyt. Karta osoby na ekranie Dziś (właściciel 10.10.2026: „na pierwszej stronie
 * mało danych”). Mniej niż godzina odczytów (12) – null, żeby kilka wartości po północy nie udawało dnia.
 */
export function todayStats(readings: readonly Reading[], now: number): { tir: number; min: number; max: number; n: number } | null {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const vals = readings.filter(([at]) => at >= midnight.getTime() && at <= now).map(([, v]) => v);
  if (vals.length < 12) return null;
  const inRange = vals.filter((v) => v >= 70 && v <= 180).length;
  return { tir: Math.round((inRange / vals.length) * 100), min: Math.min(...vals), max: Math.max(...vals), n: vals.length };
}
