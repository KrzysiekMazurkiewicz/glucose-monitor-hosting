import { describe, expect, it } from 'vitest';
import { countryHint, isCountryCode, normalizeCountry } from '../../src/domain/country.js';
import { suggestCurrency } from '../../src/services/plans.js';

/** every code the module accepts, found by trying all 676 two-letter combinations */
const accepted = (): string[] => {
  const out: string[] = [];
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    if (isCountryCode(code)) out.push(code);
  }
  return out;
};

describe('normalizeCountry', () => {
  it('returns the upper-case code, ignoring case and surrounding spaces', () => {
    expect(normalizeCountry('PL')).toBe('PL');
    expect(normalizeCountry('pl')).toBe('PL');
    expect(normalizeCountry(' Ua ')).toBe('UA');
    expect(normalizeCountry('\tde\n')).toBe('DE');
  });

  it('reads UK as GB (the ISO code of the United Kingdom), in any case', () => {
    expect(normalizeCountry('UK')).toBe('GB');
    expect(normalizeCountry('uk')).toBe('GB');
    expect(normalizeCountry('GB')).toBe('GB');
  });

  it('accepts the codes the plans name: GR (Greece), XK (Kosovo), and the North American ones', () => {
    for (const code of ['GR', 'XK', 'US', 'CA', 'CZ', 'SK', 'UA', 'IE', 'NL', 'DK', 'SE', 'NO', 'FI', 'AU']) expect(normalizeCountry(code), code).toBe(code);
  });

  it('rejects what is not a country: XX (unknown), T1 (Tor), ZZ, EU, UN and the legacy proxy codes', () => {
    for (const code of ['XX', 'T1', 'ZZ', 'EU', 'UN', 'A1', 'A2', 'O1', 'QQ', 'AN', 'YU', 'EL']) expect(normalizeCountry(code), code).toBeNull();
  });

  it('rejects anything that is not exactly two letters, and values that are not text', () => {
    for (const value of ['', ' ', 'P', 'POL', 'Poland', 'P L', 'P1', '12', 'PL ,DE', null, undefined, 48, {}, ['PL']]) expect(normalizeCountry(value), String(value)).toBeNull();
  });
});

describe('the list of codes', () => {
  it('has 249 officially assigned codes plus XK, and no duplicates are possible (a set)', () => {
    expect(accepted()).toHaveLength(250);
  });

  it('every code has a country name in the ICU data of this Node, so a typo in the list shows up here', () => {
    const names = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
    const unnamed = accepted().filter((code) => { const name = names.of(code); return !name || name === code; });
    expect(unnamed).toEqual([]);
  });

  it('every code is upper case and normalizes to itself', () => {
    for (const code of accepted()) expect(normalizeCountry(code), code).toBe(code);
  });
});

describe('countryHint', () => {
  it('takes CF-IPCountry first', () => {
    expect(countryHint({ cfIpCountry: 'PL', acceptLanguage: 'de-DE' })).toEqual({ country: 'PL', source: 'ip' });
    expect(countryHint({ cfIpCountry: 'pl' })).toEqual({ country: 'PL', source: 'ip' });
    expect(countryHint({ cfIpCountry: 'UK' })).toEqual({ country: 'GB', source: 'ip' });
  });

  it('skips XX (unknown) and T1 (Tor) and falls back to the region of Accept-Language', () => {
    expect(countryHint({ cfIpCountry: 'XX', acceptLanguage: 'pl-PL,pl;q=0.9' })).toEqual({ country: 'PL', source: 'language' });
    expect(countryHint({ cfIpCountry: 'T1', acceptLanguage: 'en-US,en;q=0.9' })).toEqual({ country: 'US', source: 'language' });
  });

  it('reads the first region subtag that is a country, in the order the browser sent them', () => {
    expect(countryHint({ acceptLanguage: 'pl-PL,pl;q=0.9,en-US;q=0.8,en;q=0.7' })).toEqual({ country: 'PL', source: 'language' });
    expect(countryHint({ acceptLanguage: 'en;q=0.9,de-AT;q=0.8,fr-FR;q=0.7' })).toEqual({ country: 'AT', source: 'language' });
    expect(countryHint({ acceptLanguage: 'zh-Hans-CN' })).toEqual({ country: 'CN', source: 'language' });
    expect(countryHint({ acceptLanguage: 'sr-Latn-RS,en;q=0.5' })).toEqual({ country: 'RS', source: 'language' });
    expect(countryHint({ acceptLanguage: 'de-CH-1901' })).toEqual({ country: 'CH', source: 'language' });
    expect(countryHint({ acceptLanguage: 'pt_BR' })).toEqual({ country: 'BR', source: 'language' });
    expect(countryHint({ acceptLanguage: 'en-UK' })).toEqual({ country: 'GB', source: 'language' });
  });

  it('skips a region that is not a country and keeps looking', () => {
    expect(countryHint({ acceptLanguage: 'en-ZZ,de-DE' })).toEqual({ country: 'DE', source: 'language' });
    expect(countryHint({ acceptLanguage: 'es-419,es-MX' })).toEqual({ country: 'MX', source: 'language' });
  });

  it('a bare language says nothing about the country', () => {
    for (const acceptLanguage of ['pl', 'pl,en;q=0.5', 'de', '*', 'en-x-private', '']) expect(countryHint({ acceptLanguage }), acceptLanguage).toEqual({ country: null, source: null });
  });

  it('no headers, or only junk, is no hint', () => {
    expect(countryHint({})).toEqual({ country: null, source: null });
    expect(countryHint({ cfIpCountry: 'XX', acceptLanguage: 'en' })).toEqual({ country: null, source: null });
    expect(countryHint({ cfIpCountry: 'ZZ', acceptLanguage: ';;,,--' })).toEqual({ country: null, source: null });
  });
});

describe('suggestCurrency on the shared hint', () => {
  it('keeps today\'s answers: the country header first, then the region of Accept-Language, then a bare pl, then EUR', () => {
    expect(suggestCurrency('PL', undefined)).toBe('PLN');
    expect(suggestCurrency('DE', undefined)).toBe('EUR');
    expect(suggestCurrency('CZ', undefined)).toBe('EUR');
    expect(suggestCurrency('US', undefined)).toBe('USD');
    expect(suggestCurrency('pl', undefined)).toBe('PLN');
    expect(suggestCurrency('XX', 'pl-PL')).toBe('PLN');
    expect(suggestCurrency('T1', 'pl-PL')).toBe('PLN');
    expect(suggestCurrency('T1', 'en-US')).toBe('USD');
    expect(suggestCurrency('XX', undefined)).toBe('EUR');
    expect(suggestCurrency(undefined, 'pl')).toBe('PLN');
    expect(suggestCurrency(undefined, 'pl,en;q=0.5')).toBe('PLN');
    expect(suggestCurrency(undefined, 'de-DE,de;q=0.9')).toBe('EUR');
    expect(suggestCurrency(undefined, 'en-US,en;q=0.9')).toBe('USD');
    expect(suggestCurrency(undefined, undefined)).toBe('EUR');
  });

  it('a value that is not a country counts as no hint (it used to answer USD for any pair of letters)', () => {
    expect(suggestCurrency('ZZ', undefined)).toBe('EUR');
    expect(suggestCurrency('ZZ', 'pl-PL')).toBe('PLN');
    expect(suggestCurrency(undefined, 'en-ZZ')).toBe('EUR');
  });

  it('Kosovo and the UK are the countries they are', () => {
    expect(suggestCurrency('XK', undefined)).toBe('EUR');
    expect(suggestCurrency('UK', undefined)).toBe('USD'); // GB is not in the euro area
  });
});
