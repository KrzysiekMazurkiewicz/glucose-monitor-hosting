import type { Currency } from '@/api/types';
import { localeOf } from '@/config';
import { LANGUAGES } from '@/i18n/languages';
import { normalizeCountry as isoCountry } from '@/lib/countries';
import { MMOL_TO_MGDL } from '@/lib/instanceSettings';

/**
 * Market model of the public site (P1). One visitor → one market, derived from a country code (ISO 3166-1 alpha-2).
 * It decides only the *presentation* of the landing page: the glucose unit in examples, the devices named first,
 * the alarm channel in the example message, the school-document section, the tax wording and the regional disclaimer.
 * Nothing here is stored on the account – the unit of a person (P13) and the data region (P14) come from their own models.
 */

export type Region = 'eu-central' | 'us-east';
export type Units = 'mg/dl' | 'mmol/l';
/**
 * which channel the "how an alarm looks" example shows: Telegram where it is common, e-mail elsewhere (Telegram is never the default).
 * Only channels the product has: push and SMS join this list when the channel layer (P15) ships them.
 */
export type AlarmChannel = 'telegram' | 'email';
/**
 * The languages the product writes its alarms in: the backend sends Telegram and e-mail alerts in Polish or English only (services/alerts.ts `loc: 'pl' | 'en'`,
 * the e-mail templates the same; every other locale gets English). The "how an alarm looks" sample must show what the product really sends, so on a page in
 * another language (German today) it is the English sample, with a note in the page's own language. The catalogues hold the English text under the sample keys
 * of such a language, and `alarmLanguages.test.ts` keeps it so: when German alerts exist, add 'de' here and translate the keys.
 */
export const ALARM_LANGUAGES: readonly string[] = ['en', 'pl'];

/** the language the alarm sample is in on a page in `lang`: its own when the product has alarms in it, else English */
export function alarmLanguage(lang: string): string {
  return ALARM_LANGUAGES.includes(lang) ? lang : 'en';
}

export type SchoolDoc = 'pl' | 'us' | 'uk' | 'generic';
export type TaxRule = 'eu' | 'uk' | 'us' | 'none';
export type DisclaimerKind = 'eu' | 'us';

export interface Market {
  /** ISO 3166-1 alpha-2, or 'EU' when only "somewhere in Europe" is known */
  country: string;
  region: Region;
  units: Units;
  currency: Currency;
  channel: AlarmChannel;
  schoolDoc: SchoolDoc;
  taxRule: TaxRule;
  disclaimer: DisclaimerKind;
  /** CGM systems and uploaders in the order they are named on this market */
  devices: readonly string[];
}

/** Countries a visitor can pick explicitly (target markets in launch order), plus the two catch-alls. */
export const SELECTABLE_COUNTRIES = ['PL', 'CZ', 'SK', 'UA', 'DE', 'GB', 'FR', 'ES', 'NL', 'US', 'CA', 'EU', 'OTHER'] as const;
export type SelectableCountry = (typeof SELECTABLE_COUNTRIES)[number];

/** The 27 member states of the EU – membership, not the euro: Poland, Czechia or Sweden are members, Montenegro is not. */
const EU_MEMBERS = new Set(['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK']);
/** countries that pay in euro without being members of the EU: EUR prices and the EU tax line, but never called "EU" */
const EURO_OUTSIDE_EU = new Set(['AD', 'MC', 'SM', 'VA', 'ME', 'XK']);
const EEA_EXTRA = new Set(['NO', 'IS', 'LI']);
/**
 * markets that count glucose in mmol/L: the approved country → unit table of the units plan (GB, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU and
 * UA – a launch market), plus NZ and CH. DE is a question there, the landing shows mg/dL.
 */
const MMOL = new Set(['GB', 'IE', 'CZ', 'SK', 'NL', 'DK', 'SE', 'NO', 'FI', 'CA', 'AU', 'UA', 'NZ', 'CH']);
/** Telegram is the alarm channel real beta users rely on in these countries; elsewhere the example shows the e-mail alarm */
const TELEGRAM = new Set(['PL', 'DE', 'UA', 'CZ', 'SK']);
/**
 * The countries of the `us-east` data region, which this market model calls North America (US wording, Dexcom first): a front copy of the backend's
 * `region_countries` rows of that region (migration 037). The model reads it from the region profile once that reaches the front (IF6, see the plan).
 * It is not `WAITLIST_COUNTRIES` of lib/countries: that is the countries the order form closes today (the same two), and a region that opens leaves
 * that list while it stays North America here.
 */
const NORTH_AMERICA = new Set(['US', 'CA']);

const DEVICES_EU = ['FreeStyle Libre 2 / 3', 'Dexcom G6 / G7 / ONE+', 'AAPS', 'Loop', 'xDrip+', 'Nightscout'] as const;
const DEVICES_US = ['Dexcom G7 / G6', 'FreeStyle Libre 2 / 3', 'Loop', 'xDrip+', 'AAPS', 'Nightscout'] as const;

/** a member state of the EU (a label that says "EU" names only these; the euro users outside the EU are not members) */
export function isEuropeanUnion(cc: string): boolean {
  return EU_MEMBERS.has(cc);
}

/**
 * The one currency rule of the storefront, the same as the backend's `suggestCurrency` (services/plans.ts), and both are checked on the shared
 * vectors (qa/contract/vectors/currency.json): PL → PLN, the EU ('EU' = "somewhere in the EU") and the euro users outside it → EUR, everything
 * else (UK, the rest of the EEA, the US, Ukraine, "other") → USD. GBP arrives with P2. The "Prices for" picker uses it too.
 */
export function currencyForCountry(cc: string): Currency {
  if (cc === 'PL') return 'PLN';
  if (cc === 'EU' || isEuropeanUnion(cc) || EURO_OUTSIDE_EU.has(cc)) return 'EUR';
  return 'USD';
}

export function marketFor(countryRaw: string | null | undefined): Market {
  const cc = normalizeMarketKey(countryRaw) ?? 'EU';
  const northAmerica = NORTH_AMERICA.has(cc);
  // the EU tax line: the EU, the euro users outside it and the rest of the EEA
  const eu = cc === 'EU' || isEuropeanUnion(cc) || EURO_OUTSIDE_EU.has(cc) || EEA_EXTRA.has(cc);
  return {
    country: cc,
    region: northAmerica ? 'us-east' : 'eu-central',
    units: MMOL.has(cc) ? 'mmol/l' : 'mg/dl',
    currency: currencyForCountry(cc),
    channel: TELEGRAM.has(cc) ? 'telegram' : 'email',
    schoolDoc: cc === 'PL' ? 'pl' : cc === 'US' ? 'us' : cc === 'GB' || cc === 'IE' ? 'uk' : 'generic',
    taxRule: eu ? 'eu' : cc === 'GB' ? 'uk' : northAmerica ? 'us' : 'none',
    disclaimer: northAmerica ? 'us' : 'eu',
    devices: northAmerica ? DEVICES_US : DEVICES_EU,
  };
}

/**
 * A market key from input a visitor or the API gives (`?country=`, the stored choice, the picker, the API hint): one of the two catch-alls ('EU' =
 * "somewhere in the EU", 'OTHER' = a country the list does not name), or an
 * ISO 3166-1 country by the shared rule of `lib/countries` (the backend's own: two ASCII letters, `UK` read as `GB`, a code that is a country), also
 * written as a language-region tag (`pl-PL` → 'PL'). Anything else – two letters that are no country (`ZZ`) included – is no market key (null).
 */
export function normalizeMarketKey(raw: string | null | undefined): string | null {
  const v = raw?.trim() ?? '';
  // the shape is checked before the case is changed (lib/countries says why: `toUpperCase` turns `ß` into SS, which is a country)
  if (/^(eu|other)$/i.test(v)) return v.toUpperCase();
  return isoCountry(v.replace(/^[A-Za-z]{2,3}-(?=[A-Za-z]{2}$)/, ''));
}

/**
 * The market a language ADDRESS (`/pl`, `/de/migrate`) stands for: the one region the language registry (i18n/languages.ts) offers it with.
 * A language with several regions (English: GB, US, CA) says nothing about the market → null.
 */
export function addressMarket(lang: string | null | undefined): string | null {
  const language = LANGUAGES.find((l) => l.code === lang);
  return language && language.regions.length === 1 ? language.regions[0] : null;
}

/**
 * Country of the visitor, first source that knows – and these are the only sources:
 *  1. an explicit choice (`?country=` / the "Prices for" picker, stored);
 *  2. the language address, when its language has exactly one region in the registry (`/pl` → PL, `/de` → DE): the market of a
 *     language page never depends on who looks at it – a crawler from the US and a reader on holiday see the same page (the approved
 *     i18n plan: "the market never comes from the IP; on the public site it is the market of the language address");
 *  3. the API hint (`GET /v1/country/hint`: CF-IPCountry, then the region of Accept-Language) – for addresses without a language or
 *     with a multi-region one (`/`, `/en`);
 *  4. 'EU', the generic European market, when nobody knows.
 * The language of the UI and of the browser is NOT a source. It says in which language to write, not where the reader lives: an en-US browser
 * in Berlin is an EU reader, and the US wording (FDA "general wellness" instead of "not a medical device" and the GDPR sentences, a US region
 * "in preparation", mmol/L for an en-GB tag) must never reach an EU reader through a language tag – neither before the hint arrives nor for the
 * whole visit when the API is down. A language can at most give the language of the text.
 */
export function resolveCountry(src: {
  override?: string | null | undefined;
  /** language of the address (`/pl` → 'pl'), null when the path carries none */
  addressLang?: string | null | undefined;
  suggested?: string | null | undefined;
}): string {
  return normalizeMarketKey(src.override) ?? addressMarket(src.addressLang) ?? normalizeMarketKey(src.suggested) ?? 'EU';
}

/**
 * mg/dL per mmol/L: the approved constant of the units plan (18.01559, the one Nightscout uses, not the 18.0182 of the prompt pack) –
 * the same value the wizard already uses (`MMOL_TO_MGDL`), so this file keeps no constant of its own.
 * TODO: to be replaced by the shared conversion of the `lib/glucose` module (UF1) when it lands.
 */
export const MGDL_PER_MMOL = MMOL_TO_MGDL;

export function unitLabel(units: Units): string {
  return units === 'mmol/l' ? 'mmol/L' : 'mg/dL';
}

/** One example reading for the illustrations: stored in mg/dL (as Nightscout does), shown in the market's unit with the locale's decimal separator. */
export function exampleGlucose(mgdl: number, units: Units, lang: string): string {
  if (units === 'mg/dl') return String(Math.round(mgdl));
  return new Intl.NumberFormat(localeOf(lang), { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(mgdl / MGDL_PER_MMOL);
}

/** `exampleGlucose` plus the unit: "142 mg/dL", "7,9 mmol/L" */
export function exampleGlucoseWithUnit(mgdl: number, units: Units, lang: string): string {
  return `${exampleGlucose(mgdl, units, lang)}\u00A0${unitLabel(units)}`;
}
