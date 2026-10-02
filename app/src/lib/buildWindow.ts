import type { AapsBuildWindowDto, FieldProblem } from '@/api/types';

/** the decision: night window 02:00–05:00 Warsaw time, every day; the admin can change it */
export const DEFAULT_BUILD_WINDOW: AapsBuildWindowDto = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };
export const DEFAULT_TIMEZONE = 'Europe/Warsaw';
export const ALL_DAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isHHMM = (v: unknown): v is string => typeof v === 'string' && HHMM.test(v);
export const toMinutes = (v: string): number => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
/** end earlier than start = the window runs through midnight into the next day */
export const crossesMidnight = (w: Pick<AapsBuildWindowDto, 'start' | 'end'>): boolean => isHHMM(w.start) && isHHMM(w.end) && toMinutes(w.end) < toMinutes(w.start);

export function isTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export type WindowField = 'start' | 'end' | 'timezone' | 'days';
/** error codes (also the `code` of `errors[]` the backend sends in 422 aaps_window_invalid) */
export type WindowErrorCode = 'required' | 'format' | 'same' | 'invalid' | 'empty';
export type WindowErrors = Partial<Record<WindowField, WindowErrorCode>>;

/** same rules as the backend: HH:MM, start ≠ end, at least one day of 1..7, a real IANA zone */
export function validateWindow(w: AapsBuildWindowDto): WindowErrors {
  const e: WindowErrors = {};
  if (!w.start) e.start = 'required';
  else if (!isHHMM(w.start)) e.start = 'format';
  if (!w.end) e.end = 'required';
  else if (!isHHMM(w.end)) e.end = 'format';
  if (!e.start && !e.end && w.start === w.end) e.end = 'same';
  if (!isTimeZone(w.timezone)) e.timezone = 'invalid';
  if (!Array.isArray(w.days) || w.days.length === 0) e.days = 'empty';
  else if (w.days.some((d) => !Number.isInteger(d) || d < 1 || d > 7) || new Set(w.days).size !== w.days.length) e.days = 'invalid';
  return e;
}

/** server-side field errors → the same shape as the local ones (unknown codes become `invalid`) */
export function fromFieldProblems(errors: FieldProblem[] | undefined): WindowErrors {
  const out: WindowErrors = {};
  for (const f of errors ?? []) {
    if (f.field !== 'start' && f.field !== 'end' && f.field !== 'timezone' && f.field !== 'days') continue;
    const code: WindowErrorCode = f.code === 'required' || f.code === 'format' || f.code === 'same' || f.code === 'empty' ? f.code : 'invalid';
    out[f.field] = code;
  }
  return out;
}

const SHORT_ZONES = ['Europe/Warsaw', 'UTC', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Europe/Kyiv', 'America/New_York', 'America/Los_Angeles', 'Asia/Dubai', 'Australia/Sydney'];

/** "common" short list + every Europe/* zone the runtime knows (the current value is always included) */
export function timezoneOptions(current: string): { common: string[]; europe: string[] } {
  let all: string[] = [];
  try {
    all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  } catch {
    all = [];
  }
  const common = SHORT_ZONES.filter((z) => z === 'UTC' || isTimeZone(z));
  if (current && !common.includes(current) && !all.includes(current) && isTimeZone(current)) common.push(current);
  const europe = all.filter((z) => z.startsWith('Europe/') && !common.includes(z));
  if (current.startsWith('Europe/') === false && all.includes(current) && !common.includes(current)) common.push(current);
  return { common, europe };
}

export const sameWindow = (a: AapsBuildWindowDto, b: AapsBuildWindowDto): boolean =>
  a.enabled === b.enabled && a.start === b.start && a.end === b.end && a.timezone === b.timezone && [...a.days].sort().join() === [...b.days].sort().join();
