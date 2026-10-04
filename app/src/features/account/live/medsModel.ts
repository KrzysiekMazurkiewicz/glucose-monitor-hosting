import type { GlucoseUnit, MedsItemDto, MedsReadingItemDto, MedUnit } from '@/api/types';
import { MGDL_PER_MMOL, glucoseMgdl, hba1cToMmolMol } from '@/api/medsRules';

/*
 * Leki i pomiary: the pure logic of the page. Times are UTC in the API; the person's time zone decides the day boundaries,
 * the clock shown and what a typed "date and time" means (also across daylight saving changes). No React, no I/O.
 */

const DAY = 86_400_000;

// ---------------------------------------------------------------------------------------------------- time zones
const parts = (utcMs: number, timeZone: string) => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return Object.fromEntries(f.formatToParts(new Date(utcMs)).map((p) => [p.type, p.value])) as Record<string, string>;
};

/** the offset (ms) of `timeZone` at the instant `utcMs`: wall clock minus UTC */
export function tzOffsetMs(utcMs: number, timeZone: string): number {
  const p = parts(utcMs, timeZone);
  const wall = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return wall - Math.floor(utcMs / 1000) * 1000;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * "YYYY-MM-DDTHH:mm" read as the wall clock in `timeZone` → the UTC instant. At the spring change (the hour that does not exist) the time moves
 * forward by that hour; at the autumn change (the hour that happens twice) it is the first occurrence. Invalid text → null.
 */
export function zonedToUtc(local: string, timeZone: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!m) return null;
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  if (Number.isNaN(wall)) return null;
  const before = tzOffsetMs(wall - DAY, timeZone);
  const after = tzOffsetMs(wall + DAY, timeZone);
  const offsets = before === after ? [before] : [before, after];
  const valid = offsets.map((o) => wall - o).filter((t, i) => tzOffsetMs(t, timeZone) === offsets[i]);
  return new Date(valid.length ? Math.min(...valid) : wall - before);
}

/** the UTC instant as "YYYY-MM-DDTHH:mm" on the wall clock of `timeZone` (what <input type="datetime-local"> shows) */
export function utcToZonedInput(at: string | number | Date, timeZone: string): string {
  const p = parts(new Date(at).getTime(), timeZone);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** the calendar day ("YYYY-MM-DD") of an instant in `timeZone` */
export const dayKey = (at: string | number | Date, timeZone: string): string => utcToZonedInput(at, timeZone).slice(0, 10);

/** the calendar day shifted by `n` days (pure date arithmetic, no time zone involved) */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** the instants of local midnight at the start of `day` and of the next day (a day with a time change is 23 or 25 hours long) */
export function dayBounds(day: string, timeZone: string): { from: Date; to: Date } {
  return { from: zonedToUtc(`${day}T00:00`, timeZone)!, to: zonedToUtc(`${addDays(day, 1)}T00:00`, timeZone)! };
}

export const isDay = (s: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && addDays(s, 0) === s;

// ---------------------------------------------------------------------------------------------------- ranges
export type RangePreset = 'today' | '7d' | '30d' | 'custom';
export const RANGE_PRESETS: readonly RangePreset[] = ['today', '7d', '30d', 'custom'];
export const MAX_RANGE_DAYS = 366;

export interface RangeResult { from: string; to: string }
export type RangeError = 'order' | 'long' | 'invalid';

/**
 * The API range for a preset or two typed days (in the person's time zone). `today`, `7d` and `30d` end now (+ the 5 minutes of skew the API allows);
 * `custom` runs from the start of the first day to the end of the last one. Returns an error code for an impossible range.
 */
export function rangeFor(preset: RangePreset, nowMs: number, timeZone: string, custom?: { from: string; to: string }): RangeResult | RangeError {
  const today = dayKey(nowMs, timeZone);
  if (preset === 'custom') {
    if (!custom || !isDay(custom.from) || !isDay(custom.to)) return 'invalid';
    if (custom.from > custom.to) return 'order';
    const from = dayBounds(custom.from, timeZone).from;
    const to = new Date(dayBounds(custom.to, timeZone).to.getTime() - 1);
    if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * DAY) return 'long';
    return { from: from.toISOString(), to: to.toISOString() };
  }
  const back = preset === 'today' ? 0 : preset === '7d' ? 6 : 29;
  return { from: dayBounds(addDays(today, -back), timeZone).from.toISOString(), to: new Date(nowMs + 5 * 60_000).toISOString() };
}

export interface DayGroup<T> { day: string; items: T[] }
/** newest first (as the API returns them), grouped by the person's calendar day */
export function groupByDay<T extends { at: string }>(items: T[], timeZone: string): DayGroup<T>[] {
  const out: DayGroup<T>[] = [];
  for (const it of items) {
    const day = dayKey(it.at, timeZone);
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(it);
    else out.push({ day, items: [it] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------- numbers and values
/** "5,6" and "5.6" are the same number; empty → null; garbage → NaN */
export const toNum = (s: string): number | null => {
  const v = s.trim().replace(',', '.');
  if (!v) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
};

const nf = (lang: string, digits: number) => new Intl.NumberFormat(lang, { minimumFractionDigits: 0, maximumFractionDigits: digits });
export const fmtNum = (v: number, lang: string, digits = 2): string => nf(lang, digits).format(v);

export const glucoseUnitLabel = (u: GlucoseUnit): string => (u === 'mmol' ? 'mmol/L' : 'mg/dL');

/**
 * Glucose in the units of the instance. A value entered in the same unit is shown exactly as typed; a value from the other unit is converted once
 * (mmol/L → mg/dL with the server's `valueMgdl`, mg/dL → mmol/L to one decimal), never rounded twice.
 */
export function fmtGlucose(r: Pick<MedsReadingItemDto, 'value' | 'unit' | 'valueMgdl'>, display: GlucoseUnit, lang: string): string {
  const unit = r.unit === 'mmol' ? 'mmol' : 'mg/dl';
  if (unit === display) return `${fmtNum(r.value, lang, display === 'mmol' ? 1 : 0)} ${glucoseUnitLabel(display)}`;
  if (display === 'mmol') return `${fmtNum(Math.round((r.value / MGDL_PER_MMOL) * 10) / 10, lang, 1)} mmol/L`;
  return `${fmtNum(r.valueMgdl ?? Math.round(glucoseMgdl(r.value, 'mmol')), lang, 0)} mg/dL`;
}

/** the value of a reading with its unit, e.g. "5,6 mmol/L", "120/80 mmHg", "72,4 kg" */
export function fmtReading(r: MedsReadingItemDto, display: GlucoseUnit, lang: string): string {
  switch (r.type) {
    case 'glucose': return fmtGlucose(r, display, lang);
    case 'weight': return `${fmtNum(r.value, lang, 1)} kg`;
    case 'blood_pressure': return `${fmtNum(r.value, lang, 0)}/${fmtNum(r.value2 ?? 0, lang, 0)} mmHg`;
    case 'ketones': return `${fmtNum(r.value, lang, 1)} mmol/L`;
    case 'temperature': return `${fmtNum(r.value, lang, 1)} °C`;
  }
}

export const fmtHba1c = (pct: number, lang: string): string => `${fmtNum(pct, lang, 1)} % (${hba1cToMmolMol(pct)} mmol/mol)`;

export function fmtDose(dose: number, unit: MedUnit, unitLabel: Record<MedUnit, string>, lang: string): string {
  return `${fmtNum(dose, lang, 2)} ${unitLabel[unit]}`;
}

/** the time of day of an instant on the person's clock, e.g. "08:15" */
export const fmtClock = (at: string, timeZone: string, lang: string): string => new Intl.DateTimeFormat(lang, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(at));

/** a day heading, e.g. "wtorek, 13 października" (the weekday and month in the UI language) */
export function fmtDay(day: string, lang: string): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(lang, { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** how long ago, coarse: "3 min", "5 h", "2 d" (for the "last taken" line) */
export function agoShort(fromMs: number, nowMs: number): { n: number; unit: 'min' | 'h' | 'd' } {
  const min = Math.max(0, Math.round((nowMs - fromMs) / 60_000));
  if (min < 60) return { n: min, unit: 'min' };
  if (min < 48 * 60) return { n: Math.round(min / 60), unit: 'h' };
  return { n: Math.round(min / 1440), unit: 'd' };
}

export type ItemKey = MedsItemDto['kind'] | MedsReadingItemDto['type'];
/** the filter token of an item (`intake`, a reading type or `hba1c`) */
export const filterKindOf = (it: MedsItemDto): string => (it.kind === 'reading' ? it.type : it.kind);
