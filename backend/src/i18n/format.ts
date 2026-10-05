/*
 * Formatting for messages: times, dates, numbers and glucose, in the locale and the time zone of the RECIPIENT.
 *
 * Numbers, times and units go into a message as finished strings: the ICU message does the grammar (plural, select) and nothing else, so
 * the overrides of a person (12/24 h, decimal separator) work in one place. The strings are exact and the same on every Node and ICU
 * version: the time is put together from `formatToParts`, with a plain space (U+0020) before the day period, because the space that
 * Intl itself puts there differs between ICU versions (U+202F in some, U+0020 in others). The vectors every language of the app and the
 * backend must agree on are in qa/contract/vectors/locale.json.
 *
 * Glucose is a whole number of mg/dL everywhere else; here it becomes what the person sees: toDisplay() (src/domain/glucose-units.ts)
 * rounds to the display grid (whole mg/dL, mmol/L with one decimal, ties away from zero) and the separator of the locale is applied.
 * The unit labels "mg/dL" and "mmol/L" are never translated.
 *
 * Every function is total: an instant that is not a time, or a zone Intl does not know, gives a dash or the fallback zone, never an exception.
 */
import { displayFractionDigits, toDisplay, type GlucoseUnit } from '../domain/glucose-units.js';
import { localeDefaults, type HourCycle, type ResolvedLocale } from './locale.js';
import { FALLBACK_ZONE, isValidZone } from './zone.js';

/** A plain space. Named so that nobody "fixes" it into the narrow no-break space of newer ICU data. */
const PLAIN_SPACE = '\u0020';
const NO_BREAK_SPACE = '\u00a0';
const MINUS_SIGN = '\u2212';
const PLUS_MINUS_SIGN = '\u00b1';
const EN_DASH = '\u2013';
/** what a value that cannot be shown turns into */
const NO_VALUE = EN_DASH;
/** ECMAScript time value limit: a Date outside it is not a time */
const MAX_TIME = 8.64e15;

export const UNIT_LABELS: Readonly<Record<GlucoseUnit, string>> = { 'mg/dl': 'mg/dL', mmol: 'mmol/L' };

// -------------------------------------------------------------------------------------------------------------- caches

const MAX_CACHED = 2048;

/** Intl formatters are slow to build and cheap to run: one per (tag, zone, options). The key space is small, a flood of garbage only costs a reset. */
function memo<T>(cache: Map<string, T>, key: string, build: () => T): T {
  const known = cache.get(key);
  if (known) return known;
  if (cache.size >= MAX_CACHED) cache.clear();
  const made = build();
  cache.set(key, made);
  return made;
}

const clocks = new Map<string, Intl.DateTimeFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();
const numbers = new Map<string, Intl.NumberFormat>();

/** the Latin digits of the Intl locale: the vectors and the messages are the same whatever the numbering system of the region */
const intlLocale = (tag: string) => `${tag}-u-nu-latn`;

const zoneOrFallback = (timeZone: string) => (isValidZone(timeZone) ? timeZone : FALLBACK_ZONE);

/** epoch milliseconds of an instant, or null when it is not a time */
function instant(at: number | Date): number | null {
  const ms = at instanceof Date ? at.getTime() : at;
  return Number.isFinite(ms) && Math.abs(ms) <= MAX_TIME ? ms : null;
}

// ---------------------------------------------------------------------------------------------------------------- time

const clock = (tag: string, hourCycle: HourCycle, timeZone: string) =>
  memo(clocks, `${tag}|${hourCycle}|${timeZone}`, () =>
    new Intl.DateTimeFormat(intlLocale(tag), { timeZone, hourCycle, hour: hourCycle === 'h23' ? '2-digit' : 'numeric', minute: '2-digit' }));

/**
 * The time of day in the zone: 24 h is `HH:mm` (midnight is 00:05, never 24:05); 12 h is `h:mm`, a plain space and the day period of the
 * locale (`AM`, `pm`, `dop.`, `дп`), never a literal AM/PM. The colon is always a colon.
 */
export function formatTime(at: number | Date, loc: ResolvedLocale, timeZone: string): string {
  const ms = instant(at);
  if (ms === null) return NO_VALUE;
  const parts = clock(loc.tag, loc.hourCycle, zoneOrFallback(timeZone)).formatToParts(ms);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  const minute = part('minute');
  if (loc.hourCycle === 'h23') {
    const hour = part('hour');
    return `${hour === '24' ? '00' : hour}:${minute}`; // 24 only if an old engine ignores h23 for 2-digit hours
  }
  const period = part('dayPeriod');
  return period ? `${part('hour')}:${minute}${PLAIN_SPACE}${period}` : `${part('hour')}:${minute}`;
}

// ---------------------------------------------------------------------------------------------------------------- date

/**
 * long      5 października 2026 | 5 October 2026 | October 5, 2026
 * short     05.10.2026 | 05/10/2026 | 10/05/2026   (the order of the region)
 * dayMonth  05.10 | 05/10 | 10/05
 */
export type DateStyle = 'long' | 'short' | 'dayMonth';

const DATE_OPTIONS: Readonly<Record<DateStyle, Intl.DateTimeFormatOptions>> = {
  long: { day: 'numeric', month: 'long', year: 'numeric' },
  short: { day: '2-digit', month: '2-digit', year: 'numeric' },
  dayMonth: { day: '2-digit', month: '2-digit' },
};

/** The calendar date in the zone, in the order and the words of the region. Not touched by the overrides of a person. */
export function formatDate(at: number | Date, loc: ResolvedLocale, timeZone: string, style: DateStyle): string {
  const ms = instant(at);
  if (ms === null) return NO_VALUE;
  const zone = zoneOrFallback(timeZone);
  const options = DATE_OPTIONS[style] ?? DATE_OPTIONS.short;
  return memo(dates, `${style}|${loc.tag}|${zone}`, () => new Intl.DateTimeFormat(intlLocale(loc.tag), { timeZone: zone, ...options })).format(ms);
}

// -------------------------------------------------------------------------------------------------------------- number

const numberFormat = (tag: string, digits: number | undefined, group: boolean) =>
  memo(numbers, `${tag}|${digits ?? '*'}|${group}`, () =>
    // `useGrouping: true` would mean "always" and group the four digits pl writes without a group: leave the option out unless grouping is off
    new Intl.NumberFormat(intlLocale(tag), { ...(group ? {} : { useGrouping: false }), ...(digits === undefined ? {} : { minimumFractionDigits: digits, maximumFractionDigits: digits }) }));

/**
 * A number the way the locale writes it. `digits` is an exact count of fraction digits (3.0 stays 3.0); without it Intl decides (up to 3).
 * The separators are what CLDR says for the region (U+00A0 groups pl, cs, sk, uk; U+202F groups fr; pl does not group four digits) unless
 * the person chose the other decimal sign: then the decimal sign is swapped and the group sign follows the convention that goes with it
 * (decimal comma: no-break space, decimal point: comma). Choosing what the region does anyway changes nothing.
 */
export function formatNumber(value: number, loc: ResolvedLocale, opts: { digits?: number; group?: boolean } = {}): string {
  const digits = opts.digits === undefined || !Number.isFinite(opts.digits) ? undefined : Math.min(20, Math.max(0, Math.trunc(opts.digits)));
  const parts = numberFormat(loc.tag, digits, opts.group !== false).formatToParts(value);
  if (loc.decimal === localeDefaults(loc.tag).decimal) return parts.map((p) => p.value).join('');
  const decimal = loc.decimal === 'comma' ? ',' : '.';
  const group = loc.decimal === 'comma' ? NO_BREAK_SPACE : ',';
  return parts.map((p) => (p.type === 'decimal' ? decimal : p.type === 'group' ? group : p.value)).join('');
}

// ------------------------------------------------------------------------------------------------------------- glucose

const unitOf = (units: GlucoseUnit): GlucoseUnit => (units === 'mmol' ? 'mmol' : 'mg/dl');

/** the number a person sees for a glucose value, on the display grid, without a sign and without a unit */
function shownNumber(shown: number, units: GlucoseUnit, loc: ResolvedLocale): string {
  return formatNumber(shown, loc, { digits: displayFractionDigits(units), group: false });
}

const withUnit = (text: string, units: GlucoseUnit, unit: boolean | undefined) => (unit === false ? text : `${text}${PLAIN_SPACE}${UNIT_LABELS[units]}`);

/**
 * A glucose level in the unit of the person: `118 mg/dL`, `6,5 mmol/L`. `unit: false` leaves the label out (`6,5`) for a place where the
 * unit is written once for several values.
 */
export function formatGlucose(mgdl: number, units: GlucoseUnit, loc: ResolvedLocale, opts: { unit?: boolean } = {}): string {
  const u = unitOf(units);
  if (!Number.isFinite(mgdl)) return NO_VALUE;
  return withUnit(shownNumber(toDisplay(mgdl, u), u, loc), u, opts.unit);
}

/**
 * A change in glucose, with its sign: `+4 mg/dL`, `−0,2 mmol/L` (U+2212), `±0,0` when it rounds to nothing. The sign comes from the value
 * the person SEES, so a change of 0.4 mg/dL is `±0,0 mmol/L`, never `+0,0`. `minus: 'ascii'` writes a hyphen-minus instead (`-4`), for the
 * places that have always done so (the e-mail of an alarm); `unit: false` leaves the label out (a Telegram line writes "−4 in 5 min").
 */
export function formatGlucoseDelta(deltaMgdl: number, units: GlucoseUnit, loc: ResolvedLocale, opts: { unit?: boolean; minus?: 'unicode' | 'ascii' } = {}): string {
  const u = unitOf(units);
  if (!Number.isFinite(deltaMgdl)) return NO_VALUE;
  const shown = toDisplay(deltaMgdl, u);
  const sign = shown > 0 ? '+' : shown < 0 ? (opts.minus === 'ascii' ? '-' : MINUS_SIGN) : PLUS_MINUS_SIGN;
  return withUnit(`${sign}${shownNumber(Math.abs(shown), u, loc)}`, u, opts.unit);
}

/** A range of glucose values, joined by an en dash with the unit written once at the end: `70–180 mg/dL`, `3,9–10,0 mmol/L`. */
export function formatGlucoseRange(lowMgdl: number, highMgdl: number, units: GlucoseUnit, loc: ResolvedLocale, opts: { unit?: boolean } = {}): string {
  const u = unitOf(units);
  if (!Number.isFinite(lowMgdl) || !Number.isFinite(highMgdl)) return NO_VALUE;
  return withUnit(`${shownNumber(toDisplay(lowMgdl, u), u, loc)}${EN_DASH}${shownNumber(toDisplay(highMgdl, u), u, loc)}`, u, opts.unit);
}
