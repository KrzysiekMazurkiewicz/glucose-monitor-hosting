import { describe, expect, it } from 'vitest';
import { countryFromLanguage, currencyForCountry, exampleGlucose, exampleGlucoseWithUnit, marketFor, normalizeCountry, resolveCountry } from './market';

describe('market model of the landing page (P1)', () => {
  it('Poland: mg/dL, PLN, Telegram example, school pack, VAT included, EU disclaimer, Libre first', () => {
    const m = marketFor('PL');
    expect(m).toMatchObject({ country: 'PL', region: 'eu-central', units: 'mg/dl', currency: 'PLN', channel: 'telegram', schoolDoc: 'pl', taxRule: 'eu', disclaimer: 'eu' });
    expect(m.devices[0]).toMatch(/Libre/);
  });
  it('UK, Czechia, Slovakia, Netherlands, Canada count in mmol/L; Germany and the US in mg/dL', () => {
    for (const cc of ['GB', 'CZ', 'SK', 'NL', 'CA']) expect(marketFor(cc).units, cc).toBe('mmol/l');
    for (const cc of ['DE', 'US', 'PL', 'FR', 'ES', 'UA']) expect(marketFor(cc).units, cc).toBe('mg/dl');
  });
  it('US and Canada: us-east region, USD, e-mail alarm example, Dexcom first, net prices, wellness disclaimer; US gets the DMMP / 504 section', () => {
    const us = marketFor('US');
    expect(us).toMatchObject({ region: 'us-east', currency: 'USD', channel: 'email', schoolDoc: 'us', taxRule: 'us', disclaimer: 'us' });
    expect(us.devices[0]).toMatch(/Dexcom G7/);
    expect(marketFor('CA')).toMatchObject({ region: 'us-east', schoolDoc: 'generic', disclaimer: 'us' });
  });
  it('UK: Individual Healthcare Plan section, UK VAT wording, EUR until GBP exists (same rule as the backend hint)', () => {
    expect(marketFor('GB')).toMatchObject({ schoolDoc: 'uk', taxRule: 'uk', region: 'eu-central', disclaimer: 'eu' });
    expect(currencyForCountry('GB')).toBe(currencyForCountry('CH'));
  });
  it('currency follows the backend rule: PL → PLN, EU/EEA → EUR, rest → USD', () => {
    expect(currencyForCountry('PL')).toBe('PLN');
    for (const cc of ['DE', 'CZ', 'NL', 'FR', 'NO', 'EU']) expect(currencyForCountry(cc), cc).toBe('EUR');
    for (const cc of ['US', 'CA', 'UA', 'OTHER']) expect(currencyForCountry(cc), cc).toBe('USD');
  });
  it('Telegram is shown only where real users use it (PL, DE, UA, CZ, SK); everywhere else the e-mail alarm – the only other channel the product has (no push, no SMS)', () => {
    for (const cc of ['PL', 'DE', 'UA', 'CZ', 'SK']) expect(marketFor(cc).channel, cc).toBe('telegram');
    for (const cc of ['GB', 'FR', 'ES', 'NL', 'US', 'CA', 'EU', 'OTHER']) expect(marketFor(cc).channel, cc).toBe('email');
  });
  it('unknown input falls back to the generic European market', () => {
    expect(marketFor(null).country).toBe('EU');
    expect(marketFor('xyz').country).toBe('EU');
    expect(normalizeCountry('pl-PL')).toBe('PL');
    expect(normalizeCountry(' de ')).toBe('DE');
    expect(normalizeCountry('other')).toBe('OTHER');
    expect(normalizeCountry('POL')).toBeNull();
  });
  it('resolveCountry: explicit choice > API hint > UI language (pl/de) > browser languages > EU', () => {
    expect(resolveCountry({ override: 'us', suggested: 'PL', browserLanguages: ['de-DE'], uiLang: 'pl' })).toBe('US');
    expect(resolveCountry({ suggested: 'PL', browserLanguages: ['de-DE'], uiLang: 'en' })).toBe('PL');
    expect(resolveCountry({ suggested: null, browserLanguages: ['en', 'en-GB'], uiLang: 'en' })).toBe('GB');
    expect(resolveCountry({ browserLanguages: ['cs'], uiLang: 'en' })).toBe('CZ');
    expect(resolveCountry({ browserLanguages: ['en'], uiLang: 'pl' })).toBe('PL');
    expect(resolveCountry({ browserLanguages: ['en-US'], uiLang: 'pl' })).toBe('PL'); // reading /pl on an en-US system
    expect(resolveCountry({ browserLanguages: ['en-US'], uiLang: 'en' })).toBe('US');
    expect(resolveCountry({ browserLanguages: [], uiLang: 'en' })).toBe('EU');
    expect(countryFromLanguage('uk-UA')).toBe('UA');
    expect(countryFromLanguage('uk')).toBe('UA');
    expect(countryFromLanguage('en')).toBeNull();
  });
  it('example readings: canonical mg/dL, one decimal in mmol/L with the locale separator', () => {
    expect(exampleGlucose(142, 'mg/dl', 'en')).toBe('142');
    expect(exampleGlucose(142, 'mmol/l', 'en')).toBe('7.9');
    expect(exampleGlucose(142, 'mmol/l', 'pl')).toBe('7,9');
    expect(exampleGlucose(64, 'mmol/l', 'de')).toBe('3,6');
    expect(exampleGlucoseWithUnit(64, 'mg/dl', 'en')).toBe('64\u00A0mg/dL');
    expect(exampleGlucoseWithUnit(180, 'mmol/l', 'en')).toBe('10.0\u00A0mmol/L');
  });
});
