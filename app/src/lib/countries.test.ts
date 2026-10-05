import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CLOSED_COUNTRIES } from '@/api/mock/db';
import { marketFor } from '@/features/landing/market';
import { CLOSED_REGIONS, COUNTRY_CODES, REGION_COUNTRIES, WAITLIST_COUNTRIES, countryName, countryOptions, isCountryCode, normalizeCountry } from './countries';

describe('the list of countries', () => {
  it('is the 249 ISO 3166-1 alpha-2 codes plus XK, each once, as two upper-case letters', () => {
    expect(COUNTRY_CODES).toHaveLength(250);
    expect(new Set(COUNTRY_CODES).size).toBe(250);
    for (const code of COUNTRY_CODES) expect(code, code).toMatch(/^[A-Z]{2}$/);
    expect(COUNTRY_CODES).toContain('XK');
  });

  it('has a name in the language of every page, so no option shows a bare code', () => {
    for (const lang of ['en', 'pl', 'de']) {
      const bare = COUNTRY_CODES.filter((code) => countryName(code, lang) === code);
      expect(bare, lang).toEqual([]);
    }
  });

  it('answers for single codes: a country is true, a non-country and a lower-case code are false', () => {
    expect(isCountryCode('PL')).toBe(true);
    expect(isCountryCode('ZZ')).toBe(false);
    expect(isCountryCode('pl')).toBe(false);
  });
});

/** the string literals of `const COUNTRY_CODES = ( 'AD AE …' + '…' ).split(' ')` in a source file, as the list they spell */
const HERE = dirname(fileURLToPath(import.meta.url));
const codesIn = (file: string): string[] => {
  const text = readFileSync(file, 'utf8');
  const start = text.indexOf('const COUNTRY_CODES');
  const block = text.slice(start, text.indexOf(".split(' ')", start));
  return [...block.matchAll(/'([A-Z ]+)'/g)].map((m) => m[1]!).join('').split(' ').filter(Boolean);
};

describe('the list of countries in the front and in the backend', () => {
  it('is the same as backend/src/domain/country.ts, code by code and in the same order: the form offers exactly what the server accepts', () => {
    const backend = codesIn(join(HERE, '..', '..', '..', 'backend', 'src', 'domain', 'country.ts'));
    expect(backend).toHaveLength(250);
    expect([...COUNTRY_CODES]).toEqual(backend);
  });

  it('is read from the front source the same way (so the comparison above compares the real lists)', () => {
    expect(codesIn(join(HERE, 'countries.ts'))).toEqual([...COUNTRY_CODES]);
  });
});

describe('normalizeCountry', () => {
  it('trims, upper-cases and reads UK as GB, like the backend', () => {
    expect(normalizeCountry(' pl ')).toBe('PL');
    expect(normalizeCountry('uk')).toBe('GB');
    expect(normalizeCountry('XK')).toBe('XK');
  });

  it('is null for what is not a country', () => {
    for (const value of ['', 'ZZ', 'XX', 'T1', 'EU', 'POL', 'P']) expect(normalizeCountry(value), value).toBeNull();
  });

  it('is null for letters outside ASCII whose upper case is a country: ß (SS), ﬁ (FI), ıt (IT), ſk (SK), and look-alikes', () => {
    // toUpperCase alone would let each of them through as South Sudan, Finland, Italy and Slovakia
    for (const value of ['ß', 'ﬁ', 'ıt', 'ſk', 'ſs', 'ＰＬ', 'pł', 'ük', 'p\u0307l']) expect(normalizeCountry(value), value).toBeNull();
    expect(normalizeCountry('\u00A0pl\u00A0')).toBe('PL'); // surrounding white space, also the non-breaking one, is trimmed
  });
});

describe('countryName and countryOptions', () => {
  it('name a country in the language of the page', () => {
    expect(countryName('PL', 'en')).toBe('Poland');
    expect(countryName('PL', 'pl')).toBe('Polska');
    expect(countryName('PL', 'de')).toBe('Polen');
    expect(countryName('US', 'en')).toBe('United States');
  });

  it('fall back to the code for a code the browser does not know', () => {
    expect(countryName('QQ', 'en')).toBe('QQ');
  });

  it('list every country once, sorted by the name the way the language sorts', () => {
    for (const lang of ['en', 'pl', 'de']) {
      const options = countryOptions(lang);
      expect(options, lang).toHaveLength(250);
      const collator = new Intl.Collator(lang);
      const names = options.map((o) => o.name);
      expect(names, lang).toEqual([...names].sort(collator.compare));
    }
    expect(countryOptions('pl').find((o) => o.code === 'PL')?.name).toBe('Polska');
  });
});

describe('the countries on the waiting list', () => {
  it('are real countries: the United States and Canada while their region is preparing', () => {
    expect([...WAITLIST_COUNTRIES]).toEqual(['US', 'CA']);
    for (const code of WAITLIST_COUNTRIES) expect(isCountryCode(code), code).toBe(true);
  });

  it('come from the one table of region countries, like the market\'s North America and the closed countries of the mock', () => {
    expect(REGION_COUNTRIES).toEqual({ 'us-east': ['US', 'CA'] });
    expect([...CLOSED_REGIONS]).toEqual(['us-east']);
    expect(DEFAULT_CLOSED_COUNTRIES).toEqual({ US: 'us-east', CA: 'us-east' });
    for (const code of COUNTRY_CODES) expect(marketFor(code).region, code).toBe(code === 'US' || code === 'CA' ? 'us-east' : 'eu-central');
  });
});
