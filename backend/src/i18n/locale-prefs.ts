/*
 * The locale of a person as the API shows it and as the database keeps it, and how a new account gets its first one. Pure: no database.
 *
 * The API shows `LocalePrefs`: the language, the region and the three overrides (12/24 h, decimal sign, first day of the week), an override being
 * null when the person did not choose one ("what the region does"). The database keeps a tag in `locale` and the chosen overrides in `locale_format`
 * (jsonb, only the keys that were chosen).
 *
 * STORED FORM. The tag is stored as the bare language when its region is the default one of the language (`pl`, not `pl-PL`) and in full otherwise
 * (`en-US`). That is what every account has today (`en`, `pl`, `de`), so the code that reads `accounts.locale` as a string keeps working until it
 * reads the locale through resolveLocale(): the Nightscout notes look the word list up by the exact value. The resolver reads both forms as the
 * same locale, so nothing else depends on the form. The columns of recipients and links keep the same form.
 *
 * A NEW ACCOUNT. The browser says a language and sometimes a region; the country the user declares can complete a bare language (`en` and US make
 * `en-US`). It is used only at sign-up: a country that changes later never changes a locale.
 */
import { normalizeCountry } from '../domain/country.js';
import { LANGUAGES, defaultRegion } from './languages.js';
import { localeParts, parseLocaleFormat, resolveLocale, type DecimalStyle, type HourCycle, type LocaleFormat, type WeekStart } from './locale.js';

export type LocaleSource = 'default' | 'user';

export interface LocalePrefs {
  language: string;
  region: string;
  hourCycle: HourCycle | null;
  decimal: DecimalStyle | null;
  weekStart: WeekStart | null;
}

/** `source` says who chose: `default` is the language the browser had at sign-up, `user` is a choice made on the settings screen. */
export interface AccountLocalePrefs extends LocalePrefs {
  source: LocaleSource;
}

/** The form a locale is stored in: the bare language for the default region of the language, the full tag for any other. */
export function storedLocale(language: string, region?: string | null): string {
  return region && region !== defaultRegion(language) ? `${language}-${region}` : language;
}

/** What the API shows for a stored locale and its overrides. A stored value that cannot be used shows as English (the resolver's answer). */
export function prefsOf(locale: unknown, format: unknown): LocalePrefs {
  const resolved = resolveLocale([{ locale: typeof locale === 'string' ? locale : null }]);
  const chosen = parseLocaleFormat(format);
  return { language: resolved.lang, region: resolved.region, hourCycle: chosen.hourCycle ?? null, decimal: chosen.decimal ?? null, weekStart: chosen.weekStart ?? null };
}

export function accountPrefsOf(row: { locale: unknown; locale_format: unknown; locale_source: unknown }): AccountLocalePrefs {
  return { ...prefsOf(row.locale, row.locale_format), source: row.locale_source === 'user' ? 'user' : 'default' };
}

/** The overrides to store: only the ones that were chosen, so `{}` means "what the region does". */
export function overridesOf(p: { hourCycle?: HourCycle | null; decimal?: DecimalStyle | null; weekStart?: WeekStart | null }): LocaleFormat {
  const out: LocaleFormat = {};
  if (p.hourCycle) out.hourCycle = p.hourCycle;
  if (p.decimal) out.decimal = p.decimal;
  if (p.weekStart) out.weekStart = p.weekStart;
  return out;
}

// ------------------------------------------------------------------------------------------------------------------ a new account

/** Country (ISO 3166-1 alpha-2) -> the languages the registry offers with that region, in the order of the registry: PL -> pl-PL; CA -> en-CA, fr-CA. */
export const COUNTRY_LOCALES: Readonly<Record<string, readonly { lang: string; region: string }[]>> = (() => {
  const out: Record<string, { lang: string; region: string }[]> = {};
  for (const language of LANGUAGES) for (const region of language.regions) (out[region] ??= []).push({ lang: language.code, region });
  return out;
})();

/**
 * The tags of an Accept-Language header, best first: by q, then in the order the browser wrote them. Ranges with q=0 or a q that is not one, and `*`,
 * are left out. The header is not trusted: only its first 1000 characters and 30 ranges are read.
 */
export function parseAcceptLanguage(header: unknown): string[] {
  if (typeof header !== 'string') return [];
  const ranges: { tag: string; q: number; at: number }[] = [];
  header.slice(0, 1000).split(',').slice(0, 30).forEach((part, at) => {
    const [first = '', ...params] = part.split(';');
    const tag = first.trim();
    if (!tag || tag === '*') return;
    let q = 1;
    for (const param of params) {
      const m = /^\s*q\s*=\s*(\d(?:\.\d{0,3})?)\s*$/i.exec(param);
      if (m) q = Number(m[1]);
    }
    if (q > 0 && q <= 1) ranges.push({ tag, q, at });
  });
  return ranges.sort((a, b) => b.q - a.q || a.at - b.at).map((r) => r.tag);
}

/**
 * The locale a new account (or a waiting-list entry) gets, in the stored form. In this order:
 *  1. the tag the client sent (already checked: a language of the table with no region or one of its regions);
 *  2. else the first range of Accept-Language whose language we have (its region only when the language is offered with it);
 *  3. else the first language the declared country is offered in, else English.
 * A language without a region takes the region of the declared country when the country has that language (`en` + US = `en-US`, `fr` + CA = `fr-CA`);
 * a country that has not got the language changes nothing (`pl` + DE stays `pl`). No country: the language as it is. The country is read by
 * normalizeCountry() (src/domain/country.ts), the one reader of a country in the backend: `us` and `UK` are US and GB, what is no country is none.
 */
export function registrationLocale(input: { locale?: string | undefined; country?: string | null | undefined; acceptLanguage?: unknown }): string {
  let pick = input.locale === undefined ? null : localeParts(input.locale);
  if (!pick) for (const tag of parseAcceptLanguage(input.acceptLanguage)) if ((pick = localeParts(tag))) break;
  const country = normalizeCountry(input.country);
  const ofCountry = country && Object.hasOwn(COUNTRY_LOCALES, country) ? COUNTRY_LOCALES[country]! : [];
  if (!pick) pick = ofCountry[0] ? { lang: ofCountry[0].lang, region: ofCountry[0].region } : { lang: 'en', region: null };
  else if (!pick.region) {
    const same = ofCountry.find((c) => c.lang === pick!.lang);
    if (same) pick = { lang: same.lang, region: same.region };
  }
  return storedLocale(pick.lang, pick.region);
}
