/**
 * Countries for the order form and the waiting list: ISO 3166-1 alpha-2 codes (the same 249 + XK as backend/src/domain/country.ts, which is the
 * authority: a code the backend does not know is a 422), and their names in the language of the page from the browser's own data (Intl.DisplayNames).
 */
export const COUNTRY_CODES: readonly string[] = (
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ ' +
  'BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
  'DE DJ DK DM DO DZ EC EE EG EH ER ES ET ' +
  'FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY ' +
  'HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT ' +
  'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ ' +
  'LA LB LC LI LK LR LS LT LU LV LY ' +
  'MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM ' +
  'PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA ' +
  'RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
  'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ ' +
  'UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW XK'
).split(' ');

/**
 * The data regions other than the default one (`eu-central`) and their countries: a front copy of the backend's `region_countries` (migration 037),
 * the one place the front knows that the US and Canada are `us-east`. Every other country is in the default region. Read from the region profile
 * once that reaches the front (IF6).
 */
export const REGION_COUNTRIES: Readonly<Record<string, readonly string[]>> = { 'us-east': ['US', 'CA'] };

/** regions that do not take people yet (backend: status `preparing`, migration 037) */
export const CLOSED_REGIONS: readonly string[] = ['us-east'];

/**
 * Countries whose region does not take people yet (the countries of CLOSED_REGIONS: US and CA). The order form shows the waiting list for them at
 * once. The server decides: it answers 409 `region_not_open` for any such country, also for one that is not on this list, and the form follows that
 * answer too (WizardContext `refusedCountries`).
 */
export const WAITLIST_COUNTRIES: readonly string[] = CLOSED_REGIONS.flatMap((region) => REGION_COUNTRIES[region] ?? []);

export function isCountryCode(value: string): boolean {
  return COUNTRY_CODES.includes(value);
}

/**
 * The backend's normalization (domain/country.ts): trimmed, exactly two ASCII letters, upper case, `UK` read as `GB`; null when it is not a country.
 * The shape is checked before the case is changed: `toUpperCase` turns `ß` into SS, `ﬁ` into FI, `ıt` into IT and `ſk` into SK, which are countries.
 */
export function normalizeCountry(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^[A-Za-z]{2}$/.test(trimmed)) return null;
  const code = trimmed.toUpperCase();
  const iso = code === 'UK' ? 'GB' : code;
  return isCountryCode(iso) ? iso : null;
}

/** Names in `lang`, from the browser's own data; null where the browser cannot name regions in that language at all. */
function displayNames(lang: string): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames([lang], { type: 'region', fallback: 'code' });
  } catch {
    return null;
  }
}

/** The name of a country in `lang`; the code itself where the browser has no name for it. */
export function countryName(code: string, lang: string): string {
  return displayNames(lang)?.of(code) ?? code;
}

/** Every country as `{ code, name }`, sorted by name the way `lang` sorts. */
export function countryOptions(lang: string): { code: string; name: string }[] {
  const names = displayNames(lang);
  const collator = new Intl.Collator(lang);
  return COUNTRY_CODES.map((code) => ({ code, name: names?.of(code) ?? code })).sort((a, b) => collator.compare(a.name, b.name));
}
