import type { ModeDto, ModeInput, ModeKind, ModesDto } from '@/api/types';

/*
 * Opieka › Tryby: pure helpers of the screen (formatting in the person's time zone, the choices of the selects, the preview of the
 * effective thresholds). The server is the authority: it validates, applies the mode in the alarm engine and ends it on time. Everything
 * here only explains what the server will do. Thresholds are always mg/dL; mmol/L is a display unit.
 */

/** the same rule as the backend: letters, digits, space and `_ . , + / ( ) -`, starting with a letter or a digit */
export const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.,+/()-]*$/u;

export type NameProblem = 'empty' | 'long' | 'chars';

export function nameProblem(raw: string, max: number): NameProblem | null {
  const name = raw.trim();
  if (!name) return 'empty';
  if (name.length > max) return 'long';
  return NAME_RE.test(name) ? null : 'chars';
}

/** `v` mg/dL as the person's unit */
export function fmtGlucose(mgdl: number, units: 'mg/dl' | 'mmol', lang: string): string {
  return units === 'mmol'
    ? `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(mgdl / 18)} mmol/L`
    : `${mgdl} mg/dL`;
}

function zoneOf(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** "18:00" when the end falls on the same day (in the person's zone) as `nowMs`, otherwise "6 Oct 18:00" */
export function fmtUntil(iso: string, timeZone: string, nowMs: number, lang: string): string {
  const zone = zoneOf(timeZone);
  const at = new Date(iso);
  const hm = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(at);
  const day = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  if (day(at) === day(new Date(nowMs))) return hm;
  return `${new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', timeZone: zone }).format(at)} ${hm}`;
}

/** "Oct 6, 2026 18:00" style stamp for the history */
export function fmtStamp(iso: string, timeZone: string, lang: string): string {
  return new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zoneOf(timeZone) }).format(new Date(iso));
}

const range = (a: number, b: number, step: number): number[] => {
  const out: number[] = [];
  for (let x = a; x <= b; x += step) out.push(x);
  return out;
};
const withCurrent = (list: number[], current: number | null): number[] => [...new Set(current === null ? list : [...list, current])].sort((a, b) => a - b);

/** the values the selects offer (within the server bounds; a value already saved is always among them) */
export const lowOptions = (b: ModesDto['bounds'], current: number | null) => withCurrent(range(b.low.min, b.low.max, 5), current);
export const highOptions = (b: ModesDto['bounds'], current: number | null) => withCurrent(range(b.high.min, b.high.max, 10), current);
export const snoozeOptions = (b: ModesDto['bounds'], current: number | null) => withCurrent(range(b.snoozeMin.min, b.snoozeMin.max, 5), current);

/** what the engine will apply over the person's own thresholds: the low one only ever rises, the high one is the mode's value */
export function effectiveOf(base: ModesDto['base'], bounds: ModesDto['bounds'], v: Pick<ModeInput, 'lowThreshold' | 'highThreshold' | 'snoozeMin'>) {
  return {
    low: v.lowThreshold === null ? base.low.threshold : Math.max(base.low.threshold, v.lowThreshold),
    high: v.highThreshold === null ? base.high.threshold : v.highThreshold,
    snoozeMin: v.snoozeMin ?? bounds.defaultSnoozeMin,
  };
}

/** minutes offered when switching a mode on (the server accepts 5 to 10080 or no end at all = 7 days) */
export const DURATIONS = [30, 60, 120, 240, 480, 720, 1440, 4320, 10_080] as const;
export const OPEN_END = 'open';
/** the suggested time by kind: a workout, a night, an illness of a few days (as in the "sick day" mock-up: 3 days) */
export const defaultDuration = (kind: ModeKind): number => (kind === 'activity' ? 120 : kind === 'illness' ? 4320 : 480);

/** a preset as the values of a new mode */
export function presetValues(p: ModesDto['presets'][number], name: string): ModeInput {
  return { name, kind: p.kind, lowThreshold: p.lowThreshold, highThreshold: p.highThreshold, snoozeMin: p.snoozeMin };
}

export const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
export const nameTaken = (modes: readonly ModeDto[], name: string, exceptId?: string) => modes.some((m) => m.id !== exceptId && sameName(m.name, name));
