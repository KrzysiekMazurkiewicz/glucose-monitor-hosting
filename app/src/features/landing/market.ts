import type { Currency } from '@/api/types';
import { localeOf } from '@/config';
import { LANGUAGES } from '@/i18n/languages';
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

const EUROZONE = new Set(['AT', 'BE', 'CY', 'DE', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PT', 'SI', 'SK', 'AD', 'MC', 'SM', 'VA', 'ME', 'XK']);
const EU_NONEURO = new Set(['BG', 'CZ', 'DK', 'HU', 'RO', 'SE']);
const EEA_EXTRA = new Set(['NO', 'IS', 'LI']);
/**
 * markets that count glucose in mmol/L: the approved country → unit table of the units plan (GB, IE, CZ, SK, NL, DK, SE, NO, FI, CA, AU and
 * UA – a launch market), plus NZ and CH. DE is a question there, the landing shows mg/dL.
 */
const MMOL = new Set(['GB', 'IE', 'CZ', 'SK', 'NL', 'DK', 'SE', 'NO', 'FI', 'CA', 'AU', 'UA', 'NZ', 'CH']);
/** Telegram is the alarm channel real beta users rely on in these countries; elsewhere the example shows the e-mail alarm */
const TELEGRAM = new Set(['PL', 'DE', 'UA', 'CZ', 'SK']);
const NORTH_AMERICA = new Set(['US', 'CA']);

const DEVICES_EU = ['FreeStyle Libre 2 / 3', 'Dexcom G6 / G7 / ONE+', 'AAPS', 'Loop', 'xDrip+', 'Nightscout'] as const;
const DEVICES_US = ['Dexcom G7 / G6', 'FreeStyle Libre 2 / 3', 'Loop', 'xDrip+', 'AAPS', 'Nightscout'] as const;

export function isEuropeanUnion(cc: string): boolean {
  return cc === 'PL' || EUROZONE.has(cc) || EU_NONEURO.has(cc);
}

/**
 * The one currency rule of the storefront, the same as the backend's `suggestCurrency` (services/plans.ts): PL → PLN, the EU ('EU' = "somewhere
 * in the EU") → EUR, everything else (UK, the rest of the EEA, the US, Ukraine, "other") → USD. GBP arrives with P2. The "Prices for" picker uses it too.
 */
export function currencyForCountry(cc: string): Currency {
  if (cc === 'PL') return 'PLN';
  if (cc === 'EU' || isEuropeanUnion(cc)) return 'EUR';
  return 'USD';
}

export function marketFor(countryRaw: string | null | undefined): Market {
  const cc = normalizeCountry(countryRaw) ?? 'EU';
  const northAmerica = NORTH_AMERICA.has(cc);
  const eu = cc === 'EU' || isEuropeanUnion(cc) || EEA_EXTRA.has(cc);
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

/** 'pl-PL' → 'PL'; 'UK' → 'GB' (ISO has no UK); 'EU' and 'OTHER' pass through; anything that is not two letters → null */
export function normalizeCountry(raw: string | null | undefined): string | null {
  const v = raw?.trim().toUpperCase() ?? '';
  if (v === 'EU' || v === 'OTHER') return v;
  const m = /^(?:[A-Z]{2,3}-)?([A-Z]{2})$/.exec(v);
  if (!m) return null;
  return m[1] === 'UK' ? 'GB' : m[1]!;
}

/**
 * Country from a BCP 47 language tag: the region when there is one (`en-GB` → GB), else the country where the language is spoken
 * by most of our visitors (`pl` → PL, `cs` → CZ, `uk` → UA, `de` → DE); plain `en` says nothing about the country → null.
 */
export function countryFromLanguage(tag: string | null | undefined): string | null {
  const v = (tag ?? '').trim();
  const m = /^[a-zA-Z]{2,3}-([a-zA-Z]{2})\b/.exec(v);
  if (m) return normalizeCountry(m[1]);
  const lang = v.slice(0, 2).toLowerCase();
  const byLanguage: Record<string, string> = { pl: 'PL', cs: 'CZ', sk: 'SK', uk: 'UA', de: 'DE', fr: 'FR', es: 'ES', nl: 'NL' };
  return byLanguage[lang] ?? null;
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
 * Country of the visitor, first source that knows:
 *  1. an explicit choice (`?country=` / the "Prices for" picker, stored);
 *  2. the language address, when its language has exactly one region in the registry (`/pl` → PL, `/de` → DE): the market of a
 *     language page never depends on who looks at it – a crawler from the US and a reader on holiday see the same page (the approved
 *     i18n plan: "the market never comes from the IP; on the public site it is the market of the language address");
 *  3. the API hint (`GET /v1/country/hint`: CF-IPCountry, then the region of Accept-Language) – for addresses without a language or
 *     with a multi-region one (`/`, `/en`);
 *  4. the UI language when it names a market (pl → PL, de → DE), then the browser languages. 'EU' when nobody knows.
 */
export function resolveCountry(src: {
  override?: string | null | undefined;
  /** language of the address (`/pl` → 'pl'), null when the path carries none */
  addressLang?: string | null | undefined;
  suggested?: string | null | undefined;
  browserLanguages?: readonly string[] | undefined;
  uiLang?: string | undefined;
}): string {
  const chosen = normalizeCountry(src.override);
  if (chosen) return chosen;
  const fromAddress = addressMarket(src.addressLang);
  if (fromAddress) return fromAddress;
  const hinted = normalizeCountry(src.suggested);
  if (hinted) return hinted;
  const fromUi = countryFromLanguage(src.uiLang);
  if (fromUi) return fromUi;
  for (const tag of src.browserLanguages ?? []) {
    const cc = countryFromLanguage(tag);
    if (cc) return cc;
  }
  return 'EU';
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
