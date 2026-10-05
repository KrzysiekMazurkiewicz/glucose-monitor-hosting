/**
 * Country of an account (`accounts.country`, migration 037): ISO 3166-1 alpha-2, upper case. Pure: no database, no clock, and no ICU data,
 * so the answer does not depend on how Node was built. One normalizer for everything that takes a country from outside: the sign-up,
 * checkout and waitlist bodies, `PUT /v1/me/country`, and the `CF-IPCountry` / `Accept-Language` hint. The currency suggestion and the
 * region lookup (`resolveRegion`) read the same normalized code.
 */

/**
 * The 249 officially assigned ISO 3166-1 alpha-2 codes plus XK (Kosovo: not an ISO code, but user-assigned and used by CLDR, Stripe and Cloudflare).
 * Nothing else is a country: not XX (Cloudflare: unknown), T1 (Tor), ZZ, EU, UN, nor the legacy proxy codes A1 / A2 / O1.
 */
const COUNTRY_CODES: ReadonlySet<string> = new Set(
  (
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
  ).split(' '),
);

/** Codes people write instead of the ISO one: `UK` is the reserved code of the United Kingdom, whose ISO code is `GB`. */
const ALIASES: Readonly<Record<string, string>> = { UK: 'GB' };

export function isCountryCode(value: unknown): value is string {
  return typeof value === 'string' && COUNTRY_CODES.has(value);
}

/**
 * Two ASCII letters and nothing else. The shape is checked BEFORE the case is changed: `toUpperCase` turns `ß` into SS, `ﬁ` into FI, `ıt` into IT and
 * `ſk` into SK, which are countries, so a single letter or a look-alike would otherwise pass for one.
 */
const TWO_LETTERS = /^[A-Za-z]{2}$/;

/** Trims, checks the shape, upper-cases, maps `UK` to `GB`, and returns the code only when it is a country (see COUNTRY_CODES); anything else is null. */
export function normalizeCountry(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!TWO_LETTERS.test(trimmed)) return null;
  const code = trimmed.toUpperCase();
  const iso = ALIASES[code] ?? code;
  return COUNTRY_CODES.has(iso) ? iso : null;
}

export interface CountryHint {
  country: string | null;
  /** `ip` = the `CF-IPCountry` header, `language` = the region in `Accept-Language`; null when there is no hint */
  source: 'ip' | 'language' | null;
}

/** The region subtag of a language tag (`pl-PL` -> PL, `sr-Latn-RS` -> RS, `de-CH-1901` -> CH); a bare language, a script or a private-use tail has none. */
function regionOfTag(tag: string): string | null {
  for (const part of tag.split(/[-_]/).slice(1)) {
    if (part.length === 1) return null; // singleton: an extension or private use starts, no region follows
    if (TWO_LETTERS.test(part)) return part;
  }
  return null;
}

/**
 * Where the visitor probably is, to pre-fill a form. Nothing is decided or stored from it: the country of an account is what the user declares.
 * `CF-IPCountry` first, then the first region subtag of `Accept-Language` that is a country, in the order the browser sent them. A bare language
 * (`pl`) says nothing about the country: people speak Polish in many of them.
 */
export function countryHint(h: { cfIpCountry?: string | undefined; acceptLanguage?: string | undefined }): CountryHint {
  const ip = normalizeCountry(h.cfIpCountry);
  if (ip) return { country: ip, source: 'ip' };
  for (const range of (h.acceptLanguage ?? '').split(',')) {
    const country = normalizeCountry(regionOfTag(range.split(';')[0]!.trim()));
    if (country) return { country, source: 'language' };
  }
  return { country: null, source: null };
}
