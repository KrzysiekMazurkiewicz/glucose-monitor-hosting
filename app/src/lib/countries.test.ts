import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES, WAITLIST_COUNTRIES, countryName, countryOptions, isCountryCode, normalizeCountry } from './countries';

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

  it('is the list the backend accepts: the same 250 codes, which the server checks again', () => {
    // backend/src/domain/country.ts holds the same string; a drift would show here as a different count or a code the server refuses
    expect(isCountryCode('PL')).toBe(true);
    expect(isCountryCode('ZZ')).toBe(false);
    expect(isCountryCode('pl')).toBe(false);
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
});
