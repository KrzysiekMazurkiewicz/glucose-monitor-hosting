/*
 * Locale: the language and the formats a message is rendered in, resolved per recipient. Pure: no database, no clock.
 *
 * A locale is a BCP 47 tag `language-REGION` (`pl-PL`, `en-GB`) plus up to three overrides the person chose: 12/24 h, the decimal
 * separator and the first day of the week. The tag decides the language of the text and the regional formats (date order, separators,
 * day period); an override replaces one default of the region and nothing else.
 *
 * Stored on the account and on a recipient (a recipient without a locale of its own follows the account). resolveLocale() takes the
 * levels in order, recipient first: the first level that has a usable locale wins, and ONLY that level may bring overrides, so the
 * 12 h clock of the owner does not leak into the grandmother's messages. Nothing usable at any level means English (en-GB).
 * Old accounts hold a bare language (`pl`, `en`, `de`): it gets the default region of that language.
 *
 * The country of an account is not read here (a recipient does not inherit it), and the time zone is not part of a locale (zone.ts).
 */
import { defaultRegion, isLanguageCode, LANGUAGE_REGIONS } from './languages.js';

export type HourCycle = 'h12' | 'h23';
export type DecimalStyle = 'point' | 'comma';
/** ISO weekday the week starts on: 1 Monday, 6 Saturday, 7 Sunday */
export type WeekStart = 1 | 6 | 7;

/** The overrides stored next to a tag. Every field is optional: absent = what the region does. */
export interface LocaleFormat {
  hourCycle?: HourCycle;
  decimal?: DecimalStyle;
  weekStart?: WeekStart;
}

/** One level of the chain (a recipient, an account): the stored tag and the stored overrides (jsonb, so untrusted until parsed). */
export interface LocaleLevel {
  locale?: string | null;
  format?: unknown;
}

/** Everything a formatter or msg() needs: the effective values, no field is optional. */
export interface ResolvedLocale {
  /** canonical `language-REGION`; the key of every Intl formatter */
  readonly tag: string;
  readonly lang: string;
  /** ISO 3166 alpha-2, upper case; also the market of a recipient's messages */
  readonly region: string;
  readonly hourCycle: HourCycle;
  readonly decimal: DecimalStyle;
  readonly weekStart: WeekStart;
}

export const DEFAULT_LOCALE_TAG = 'en-GB';

/** What a region does when nobody chose anything (the "defaults" of qa/contract/vectors/locale.json). */
export interface LocaleDefaults {
  hourCycle: HourCycle;
  decimal: DecimalStyle;
  weekStart: WeekStart;
}

// ---------------------------------------------------------------------------------------------------------------- tags

/** Intl caches are keyed by user-supplied strings: a cache this big is all the languages and regions ever, so a flood of garbage only costs a reset. */
const CACHE_MAX = 512;
function remember<K, V>(cache: Map<K, V>, key: K, value: V): V {
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, value);
  return value;
}

interface ParsedTag {
  lang: string;
  region: string | null;
}

/** Language and region of a tag, or null when it is not a tag or its language is not in the table. Underscores (`pl_PL`) and any case are tolerated. */
function parseTag(input: unknown): ParsedTag | null {
  if (typeof input !== 'string') return null;
  const raw = input.trim().replace(/_/g, '-');
  if (!raw || raw.length > 35) return null;
  try {
    const locale = new Intl.Locale(raw);
    return isLanguageCode(locale.language) ? { lang: locale.language, region: locale.region ?? null } : null;
  } catch {
    return null; // RangeError: not a language tag
  }
}

const normalized = new Map<string, string | null>();

/**
 * The canonical `language-REGION` of a stored tag, or null when it cannot be used (not a tag, a language we do not know). A bare language
 * gets its default region, and a region the language is not offered with is replaced by the default one: a value that was valid when it
 * was stored must never make an alarm fall back to another language.
 */
export function normalizeLocaleTag(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const known = normalized.get(input);
  if (known !== undefined) return known;
  const parsed = parseTag(input);
  const region = parsed && (parsed.region && LANGUAGE_REGIONS[parsed.lang]?.includes(parsed.region) ? parsed.region : defaultRegion(parsed.lang));
  return remember(normalized, input, parsed && region ? `${parsed.lang}-${region}` : null);
}

/**
 * Whether a tag is one we offer: a language of the table, with no region or one of its regions (`en-AU` and `xx` are not). The check
 * for input from outside (registration, settings); stored values are read with the forgiving normalizeLocaleTag.
 */
export function isSupportedLocaleTag(input: unknown): boolean {
  const parsed = parseTag(input);
  return parsed !== null && (parsed.region === null || LANGUAGE_REGIONS[parsed.lang]?.includes(parsed.region) === true);
}

/**
 * The language and the region of a tag, for input that may be loose (an Accept-Language range, a browser tag): the language must be in the table,
 * the region is kept only when the language is offered with it. `en-AU` is language `en`, region null: the language is a fact, the region is not
 * one we have.
 */
export function localeParts(input: unknown): { lang: string; region: string | null } | null {
  const parsed = parseTag(input);
  if (!parsed) return null;
  return { lang: parsed.lang, region: parsed.region && LANGUAGE_REGIONS[parsed.lang]?.includes(parsed.region) ? parsed.region : null };
}

// ------------------------------------------------------------------------------------------------------------ defaults

/** `getHourCycles` and `getWeekInfo` are not in the TypeScript lib yet; Node 26 dropped the `weekInfo` and `hourCycles` properties, Node 24 has both forms */
interface LocaleInfo {
  getHourCycles?: () => string[];
  hourCycles?: string[];
  getWeekInfo?: () => { firstDay: number };
  weekInfo?: { firstDay: number };
}

const defaultsOfTag = new Map<string, LocaleDefaults>();

/** What the region of a tag does by itself, from the runtime's CLDR data (with a short table for a runtime that cannot tell). */
export function localeDefaults(tag: string): LocaleDefaults {
  const known = defaultsOfTag.get(tag);
  if (known) return known;
  const info = new Intl.Locale(tag) as unknown as LocaleInfo;
  const northAmerica = /-(US|CA)$/.test(tag);
  const cycle = info.getHourCycles?.()[0] ?? info.hourCycles?.[0];
  const firstDay = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay;
  const decimal = new Intl.NumberFormat(`${tag}-u-nu-latn`).formatToParts(1.1).find((p) => p.type === 'decimal')?.value;
  return remember(defaultsOfTag, tag, {
    hourCycle: cycle === undefined ? (tag === 'en-US' || tag === 'en-CA' ? 'h12' : 'h23') : cycle === 'h12' || cycle === 'h11' ? 'h12' : 'h23',
    decimal: decimal === ',' ? 'comma' : 'point',
    weekStart: firstDay === 6 || firstDay === 7 ? firstDay : firstDay === undefined && northAmerica ? 7 : 1,
  });
}

// --------------------------------------------------------------------------------------------------------- resolving

/** The overrides in a stored jsonb value: the fields that are valid, nothing else (a hand-edited or old row must not break a message). */
export function parseLocaleFormat(raw: unknown): LocaleFormat {
  const out: LocaleFormat = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out;
  const o = raw as Record<string, unknown>;
  if (o.hourCycle === 'h12' || o.hourCycle === 'h23') out.hourCycle = o.hourCycle;
  if (o.decimal === 'point' || o.decimal === 'comma') out.decimal = o.decimal;
  if (o.weekStart === 1 || o.weekStart === 6 || o.weekStart === 7) out.weekStart = o.weekStart;
  return out;
}

function build(tag: string, format: LocaleFormat): ResolvedLocale {
  const [lang = 'en', region = 'GB'] = tag.split('-');
  const defaults = localeDefaults(tag);
  return {
    tag,
    lang,
    region,
    hourCycle: format.hourCycle ?? defaults.hourCycle,
    decimal: format.decimal ?? defaults.decimal,
    weekStart: format.weekStart ?? defaults.weekStart,
  };
}

/**
 * The locale a message is rendered in. `levels` are in order of priority, e.g. [recipient, account]; a level counts when its locale is a
 * usable tag, and the first such level decides the language, the region AND the overrides (the others are not looked at). An empty list,
 * or levels with nothing usable, give English (en-GB). A stored value of any shape is tolerated: nothing here throws on data.
 */
export function resolveLocale(levels: readonly (LocaleLevel | null | undefined)[]): ResolvedLocale {
  for (const level of levels) {
    const tag = normalizeLocaleTag(level?.locale);
    if (tag !== null) return build(tag, parseLocaleFormat(level?.format));
  }
  return build(DEFAULT_LOCALE_TAG, {});
}
