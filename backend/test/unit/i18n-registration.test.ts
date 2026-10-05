import { describe, expect, it } from 'vitest';
import { LANGUAGES } from '../../src/i18n/languages.js';
import { localeParts } from '../../src/i18n/locale.js';
import { COUNTRY_LOCALES, accountPrefsOf, overridesOf, parseAcceptLanguage, prefsOf, registrationLocale, storedLocale } from '../../src/i18n/locale-prefs.js';

/*
 * How a locale is stored (the bare language for a default region, the full tag otherwise), what the API shows for it, and the locale a new account gets.
 */

describe('localeParts', () => {
  it('gives the language and, when the language is offered with it, the region: a loose tag says more than we have', () => {
    const table: [unknown, { lang: string; region: string | null } | null][] = [
      ['pl', { lang: 'pl', region: null }], ['pl-PL', { lang: 'pl', region: 'PL' }], ['PL-pl', { lang: 'pl', region: 'PL' }], ['pl_PL', { lang: 'pl', region: 'PL' }],
      ['en-US', { lang: 'en', region: 'US' }], ['en-AU', { lang: 'en', region: null }], ['en-PL', { lang: 'en', region: null }], ['fr-CA', { lang: 'fr', region: 'CA' }],
      ['de-AT', { lang: 'de', region: null }], ['xx', null], ['', null], ['not a tag', null], [null, null], [7, null],
    ];
    for (const [input, expected] of table) expect(localeParts(input), String(input)).toEqual(expected);
  });
});

describe('storedLocale', () => {
  it('is the bare language when the region is the default one of the language (what every account has today), the full tag otherwise', () => {
    expect(storedLocale('pl', 'PL')).toBe('pl');
    expect(storedLocale('pl')).toBe('pl');
    expect(storedLocale('pl', null)).toBe('pl');
    expect(storedLocale('en', 'GB')).toBe('en');
    expect(storedLocale('en', 'US')).toBe('en-US');
    expect(storedLocale('en', 'CA')).toBe('en-CA');
    expect(storedLocale('fr', 'FR')).toBe('fr');
    expect(storedLocale('fr', 'CA')).toBe('fr-CA');
    expect(storedLocale('uk', 'UA')).toBe('uk');
  });
});

describe('what the API shows for a stored locale', () => {
  it('prefsOf: language and region of the tag (a bare language has the default region), the chosen overrides, null for the rest', () => {
    expect(prefsOf('pl', {})).toEqual({ language: 'pl', region: 'PL', hourCycle: null, decimal: null, weekStart: null });
    expect(prefsOf('en-US', { hourCycle: 'h23', decimal: 'comma', weekStart: 1 })).toEqual({ language: 'en', region: 'US', hourCycle: 'h23', decimal: 'comma', weekStart: 1 });
    expect(prefsOf('en', { weekStart: 7 })).toEqual({ language: 'en', region: 'GB', hourCycle: null, decimal: null, weekStart: 7 });
    expect(prefsOf('de-DE', null)).toMatchObject({ language: 'de', region: 'DE' });
  });

  it('prefsOf: a stored value that cannot be used is English with no overrides, and an override that is not one is dropped', () => {
    expect(prefsOf('xx', 5)).toEqual({ language: 'en', region: 'GB', hourCycle: null, decimal: null, weekStart: null });
    expect(prefsOf(null, undefined)).toMatchObject({ language: 'en', region: 'GB' });
    expect(prefsOf('pl', { hourCycle: 'h99', decimal: ',', weekStart: 2, other: 1 })).toEqual({ language: 'pl', region: 'PL', hourCycle: null, decimal: null, weekStart: null });
  });

  it('accountPrefsOf adds who chose: user, or default for anything else', () => {
    expect(accountPrefsOf({ locale: 'pl', locale_format: {}, locale_source: 'user' }).source).toBe('user');
    expect(accountPrefsOf({ locale: 'pl', locale_format: {}, locale_source: 'default' }).source).toBe('default');
    expect(accountPrefsOf({ locale: 'pl', locale_format: {}, locale_source: 'weird' }).source).toBe('default');
  });

  it('overridesOf keeps only the overrides that were chosen, so {} means "what the region does"', () => {
    expect(overridesOf({})).toEqual({});
    expect(overridesOf({ hourCycle: null, decimal: null, weekStart: null })).toEqual({});
    expect(overridesOf({ hourCycle: 'h12', decimal: 'point', weekStart: 6 })).toEqual({ hourCycle: 'h12', decimal: 'point', weekStart: 6 });
    expect(Object.keys(overridesOf({ weekStart: 7, hourCycle: 'h23' }))).toEqual(['hourCycle', 'weekStart']);
  });
});

describe('COUNTRY_LOCALES', () => {
  it('lists, for a country, the languages the registry offers with that region, in the order of the registry', () => {
    expect(COUNTRY_LOCALES.PL).toEqual([{ lang: 'pl', region: 'PL' }]);
    expect(COUNTRY_LOCALES.CA).toEqual([{ lang: 'en', region: 'CA' }, { lang: 'fr', region: 'CA' }]);
    expect(COUNTRY_LOCALES.GB).toEqual([{ lang: 'en', region: 'GB' }]);
    expect(COUNTRY_LOCALES.US).toEqual([{ lang: 'en', region: 'US' }]);
    expect(COUNTRY_LOCALES.UA).toEqual([{ lang: 'uk', region: 'UA' }]);
    for (const [country, lang] of [['DE', 'de'], ['CZ', 'cs'], ['SK', 'sk'], ['ES', 'es'], ['FR', 'fr'], ['NL', 'nl']]) expect(COUNTRY_LOCALES[country!], country).toEqual([{ lang, region: country }]);
    expect(COUNTRY_LOCALES.AT).toBeUndefined();
  });

  it('is derived from the registry: every language-region pair is in it, and nothing else', () => {
    const fromTable = LANGUAGES.flatMap((l) => l.regions.map((r) => `${l.code}-${r}`)).sort();
    const fromCountries = Object.entries(COUNTRY_LOCALES).flatMap(([country, list]) => list.map((c) => `${c.lang}-${country}`)).sort();
    expect(fromCountries).toEqual(fromTable);
  });
});

describe('parseAcceptLanguage', () => {
  it('lists the tags best first: by q, then in the order written', () => {
    expect(parseAcceptLanguage('pl-PL,pl;q=0.9,en;q=0.8')).toEqual(['pl-PL', 'pl', 'en']);
    expect(parseAcceptLanguage('en;q=0.5,pl')).toEqual(['pl', 'en']);
    expect(parseAcceptLanguage('de;q=0.7, fr;q=0.7, en;q=0.7')).toEqual(['de', 'fr', 'en']);
    expect(parseAcceptLanguage(' en ; q = 0.7 , pl ; q=0.9 ')).toEqual(['pl', 'en']);
  });

  it('drops q=0, *, empty ranges and a q above 1; a q it cannot read counts as 1', () => {
    expect(parseAcceptLanguage('en;q=0,pl')).toEqual(['pl']);
    expect(parseAcceptLanguage('*')).toEqual([]);
    expect(parseAcceptLanguage('de-DE, *;q=0.1')).toEqual(['de-DE']);
    expect(parseAcceptLanguage(',,en,,')).toEqual(['en']);
    expect(parseAcceptLanguage('en;q=1.5,pl')).toEqual(['pl']);
    expect(parseAcceptLanguage('fr;q=abc,pl;q=0.5')).toEqual(['fr', 'pl']);
  });

  it('does not trust the header: not a string is nothing, and only the first 30 ranges and 1000 characters are read', () => {
    for (const bad of [undefined, null, 5, {}, ['en', 'pl']]) expect(parseAcceptLanguage(bad), String(bad)).toEqual([]);
    expect(parseAcceptLanguage(Array(60).fill('en').join(','))).toHaveLength(30);
    expect(parseAcceptLanguage(`${'x'.repeat(1200)},pl`)).toEqual(['x'.repeat(1000)]);
  });
});

describe('registrationLocale', () => {
  const table: [string, Parameters<typeof registrationLocale>[0], string][] = [
    // the tag the client sent wins; a default region is not stored
    ['a bare language', { locale: 'pl' }, 'pl'],
    ['the default region', { locale: 'pl-PL' }, 'pl'],
    ['English with GB', { locale: 'en-GB' }, 'en'],
    ['another region', { locale: 'en-US' }, 'en-US'],
    ['case and underscore are tolerated', { locale: 'EN-us' }, 'en-US'],
    ['underscore', { locale: 'pl_PL' }, 'pl'],
    ['German', { locale: 'de' }, 'de'],
    // the declared country completes a bare language, and only a bare one, and only when it has the language
    ['en + US', { locale: 'en', country: 'US' }, 'en-US'],
    ['en + CA', { locale: 'en', country: 'CA' }, 'en-CA'],
    ['fr + CA', { locale: 'fr', country: 'CA' }, 'fr-CA'],
    ['en + GB', { locale: 'en', country: 'GB' }, 'en'],
    ['pl + DE: the country has no Polish', { locale: 'pl', country: 'DE' }, 'pl'],
    ['en-GB + US: the region the browser gave wins', { locale: 'en-GB', country: 'US' }, 'en'],
    ['de + PL', { locale: 'de', country: 'PL' }, 'de'],
    // no tag: Accept-Language, then the country, then English
    ['nothing at all', {}, 'en'],
    ['the country alone: its first language', { country: 'PL' }, 'pl'],
    ['Canada: English first', { country: 'CA' }, 'en-CA'],
    ['France', { country: 'FR' }, 'fr'],
    ['a country with no language of ours', { country: 'AT' }, 'en'],
    ['Accept-Language, region offered', { acceptLanguage: 'pl-PL,pl;q=0.9,en;q=0.8' }, 'pl'],
    ['Accept-Language, region not offered: the language is kept', { acceptLanguage: 'en-AU,en;q=0.9' }, 'en'],
    ['Accept-Language, German in Austria', { acceptLanguage: 'de-AT' }, 'de'],
    ['Accept-Language: the first language we have', { acceptLanguage: 'ja,en;q=0.5' }, 'en'],
    ['Accept-Language: none we have', { acceptLanguage: 'ja' }, 'en'],
    ['Accept-Language: none we have, the country decides', { acceptLanguage: 'ja', country: 'CZ' }, 'cs'],
    ['Accept-Language with a region', { acceptLanguage: 'en-US' }, 'en-US'],
    ['Accept-Language + country completes the language', { acceptLanguage: 'en', country: 'US' }, 'en-US'],
    ['the tag beats the header', { locale: 'pl', acceptLanguage: 'de' }, 'pl'],
    ['a tag that is no tag falls through to the header', { locale: 'xx', acceptLanguage: 'de' }, 'de'],
    ['and then to English', { locale: 'xx' }, 'en'],
    ['the country is read by normalizeCountry: lower case', { locale: 'en', country: 'us' }, 'en-US'],
    ['the country is read by normalizeCountry: UK is GB', { locale: 'en', country: ' uk ' }, 'en'],
    ['the country is read by normalizeCountry: a look-alike is no country', { country: 'ſk' }, 'en'],
    ['a country that is no country', { country: 'ZZ' }, 'en'],
    ['a country that is a property of every object', { country: '__proto__' }, 'en'],
    ['no country (null)', { locale: 'en', country: null }, 'en'],
  ];
  for (const [name, input, expected] of table) it(`${name}: ${JSON.stringify(input)} is ${expected}`, () => expect(registrationLocale(input)).toBe(expected));
});
