import { describe, expect, it } from 'vitest';
import { MMOL_TO_MGDL } from '@/lib/instanceSettings';
import { MGDL_PER_MMOL, addressMarket, countryFromLanguage, currencyForCountry, exampleGlucose, exampleGlucoseWithUnit, marketFor, normalizeCountry, resolveCountry } from './market';

describe('market model of the landing page (P1)', () => {
  it('Poland: mg/dL, PLN, Telegram example, school pack, VAT included, EU disclaimer, Libre first', () => {
    const m = marketFor('PL');
    expect(m).toMatchObject({ country: 'PL', region: 'eu-central', units: 'mg/dl', currency: 'PLN', channel: 'telegram', schoolDoc: 'pl', taxRule: 'eu', disclaimer: 'eu' });
    expect(m.devices[0]).toMatch(/Libre/);
  });
  it('the approved country → unit table: UK, Czechia, Slovakia, Netherlands, Canada and Ukraine count in mmol/L; Germany, Poland and the US in mg/dL', () => {
    for (const cc of ['GB', 'IE', 'CZ', 'SK', 'NL', 'DK', 'SE', 'NO', 'FI', 'CA', 'AU', 'UA']) expect(marketFor(cc).units, cc).toBe('mmol/l');
    for (const cc of ['DE', 'US', 'PL', 'FR', 'ES']) expect(marketFor(cc).units, cc).toBe('mg/dl');
  });
  it('"UK" is not an ISO country: it means the United Kingdom (GB), in a ?country= value and in a language tag', () => {
    expect(normalizeCountry('uk')).toBe('GB');
    expect(normalizeCountry('en-UK')).toBe('GB');
    expect(marketFor('uk')).toMatchObject({ country: 'GB', units: 'mmol/l', schoolDoc: 'uk' });
    expect(countryFromLanguage('en-UK')).toBe('GB');
    expect(countryFromLanguage('uk')).toBe('UA'); // the Ukrainian language, not the country code
  });
  it('US and Canada: us-east region, USD, e-mail alarm example, Dexcom first, net prices, wellness disclaimer; US gets the DMMP / 504 section', () => {
    const us = marketFor('US');
    expect(us).toMatchObject({ region: 'us-east', currency: 'USD', channel: 'email', schoolDoc: 'us', taxRule: 'us', disclaimer: 'us' });
    expect(us.devices[0]).toMatch(/Dexcom G7/);
    expect(marketFor('CA')).toMatchObject({ region: 'us-east', schoolDoc: 'generic', disclaimer: 'us' });
  });
  it('UK: Individual Healthcare Plan section, UK VAT wording, USD until GBP exists (same rule as the backend hint: everything outside the EU is USD)', () => {
    expect(marketFor('GB')).toMatchObject({ schoolDoc: 'uk', taxRule: 'uk', region: 'eu-central', disclaimer: 'eu', currency: 'USD' });
    expect(currencyForCountry('GB')).toBe('USD');
  });
  it('currency follows the backend rule (services/plans.ts suggestCurrency): PL → PLN, EU → EUR, everything else → USD', () => {
    expect(currencyForCountry('PL')).toBe('PLN');
    for (const cc of ['DE', 'CZ', 'NL', 'FR', 'EU']) expect(currencyForCountry(cc), cc).toBe('EUR');
    for (const cc of ['US', 'CA', 'GB', 'UA', 'NO', 'CH', 'OTHER']) expect(currencyForCountry(cc), cc).toBe('USD');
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
  it('a language address stands for one market only when the registry offers the language with one region: /pl → PL, /de → DE; /en and /fr say nothing', () => {
    expect(addressMarket('pl')).toBe('PL');
    expect(addressMarket('de')).toBe('DE');
    expect(addressMarket('cs')).toBe('CZ');
    expect(addressMarket('en')).toBeNull(); // GB, US, CA
    expect(addressMarket('fr')).toBeNull(); // FR, CA
    expect(addressMarket('xx')).toBeNull();
    expect(addressMarket(null)).toBeNull();
  });
  it('resolveCountry: the market of a one-region language address beats the IP hint (but not an explicit choice); /en and plain addresses use the hint', () => {
    expect(resolveCountry({ addressLang: 'pl', suggested: 'US', browserLanguages: ['en-US'], uiLang: 'pl' })).toBe('PL');
    expect(resolveCountry({ addressLang: 'de', suggested: 'US', uiLang: 'de' })).toBe('DE');
    expect(resolveCountry({ addressLang: 'pl', override: 'cz', suggested: 'US' })).toBe('CZ');
    expect(resolveCountry({ addressLang: 'en', suggested: 'US', browserLanguages: ['en-GB'], uiLang: 'en' })).toBe('US');
    expect(resolveCountry({ addressLang: null, suggested: 'DE', browserLanguages: ['en-US'], uiLang: 'en' })).toBe('DE');
  });
  it('resolveCountry: explicit choice > language address > API hint > UI language (pl/de) > browser languages > EU', () => {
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
  it('the conversion constant is the approved 18.01559, the one the wizard uses – no constant of its own', () => {
    expect(MGDL_PER_MMOL).toBe(18.01559);
    expect(MGDL_PER_MMOL).toBe(MMOL_TO_MGDL);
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
