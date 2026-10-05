import { describe, expect, it } from 'vitest';
import { COUNTRY_CODES, normalizeCountry as isoCountry } from '@/lib/countries';
import { MMOL_TO_MGDL } from '@/lib/instanceSettings';
import { MGDL_PER_MMOL, addressMarket, currencyForCountry, exampleGlucose, exampleGlucoseWithUnit, isEuropeanUnion, marketFor, normalizeMarketKey, resolveCountry } from './market';

describe('market model of the landing page (P1)', () => {
  it('EU members are the 27 member states: every one is an EU market of the currency rule, and the euro users outside the EU are not members', () => {
    const members = COUNTRY_CODES.filter((cc) => isEuropeanUnion(cc));
    expect(members).toHaveLength(27);
    for (const cc of members) expect(currencyForCountry(cc), cc).toBe(cc === 'PL' ? 'PLN' : 'EUR');
    for (const cc of ['AD', 'MC', 'SM', 'VA', 'ME', 'XK']) {
      expect(isEuropeanUnion(cc), cc).toBe(false);
      expect(currencyForCountry(cc), cc).toBe('EUR'); // the currency stays as it was
    }
    for (const cc of ['NO', 'IS', 'LI', 'CH', 'GB', 'UA', 'EU', 'OTHER']) expect(isEuropeanUnion(cc), cc).toBe(false);
  });
  it('the EU tax line is for the EU, the euro users outside it and the rest of the EEA – and for no other country', () => {
    const members = COUNTRY_CODES.filter((cc) => isEuropeanUnion(cc));
    const eu = COUNTRY_CODES.filter((cc) => marketFor(cc).taxRule === 'eu');
    expect([...eu].sort()).toEqual([...members, 'AD', 'MC', 'SM', 'VA', 'ME', 'XK', 'NO', 'IS', 'LI'].sort());
    expect(marketFor('EU').taxRule).toBe('eu');
  });
  it('Poland: mg/dL, PLN, Telegram example, school pack, VAT included, EU disclaimer, Libre first', () => {
    const m = marketFor('PL');
    expect(m).toMatchObject({ country: 'PL', region: 'eu-central', units: 'mg/dl', currency: 'PLN', channel: 'telegram', schoolDoc: 'pl', taxRule: 'eu', disclaimer: 'eu' });
    expect(m.devices[0]).toMatch(/Libre/);
  });
  it('the approved country → unit table: UK, Czechia, Slovakia, Netherlands, Canada and Ukraine count in mmol/L; Germany, Poland and the US in mg/dL', () => {
    for (const cc of ['GB', 'IE', 'CZ', 'SK', 'NL', 'DK', 'SE', 'NO', 'FI', 'CA', 'AU', 'UA']) expect(marketFor(cc).units, cc).toBe('mmol/l');
    for (const cc of ['DE', 'US', 'PL', 'FR', 'ES']) expect(marketFor(cc).units, cc).toBe('mg/dl');
  });
  it('"UK" is not an ISO country: it means the United Kingdom (GB), in a ?country= value', () => {
    expect(normalizeMarketKey('uk')).toBe('GB');
    expect(normalizeMarketKey('en-UK')).toBe('GB');
    expect(marketFor('uk')).toMatchObject({ country: 'GB', units: 'mmol/l', schoolDoc: 'uk' });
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
    expect(normalizeMarketKey('pl-PL')).toBe('PL');
    expect(normalizeMarketKey(' de ')).toBe('DE');
    expect(normalizeMarketKey('other')).toBe('OTHER');
    expect(normalizeMarketKey('POL')).toBeNull();
  });
  it('a market key is a country by the one shared rule (lib/countries, the backend\'s): the two catch-alls pass, a tag is read by its region, two letters that are no country are no key', () => {
    expect(normalizeMarketKey(' eu ')).toBe('EU');
    expect(normalizeMarketKey('Other')).toBe('OTHER');
    expect(normalizeMarketKey('de-ZZ')).toBeNull();
    // what the old rule of this file let through and the shared rule does not: two letters that are no country
    for (const raw of ['zz', 'XX', 'T1', 'AA', 'USA', 'p', '', null, undefined]) expect(normalizeMarketKey(raw), String(raw)).toBeNull();
    // the shape is checked before the case: toUpperCase would turn these into SS, FI, IT and SK, which are countries
    for (const raw of ['ß', 'ﬁ', 'ıt', 'ſk']) expect(normalizeMarketKey(raw), raw).toBeNull();
    // every country the shared list knows is a key, in any case, and means what lib/countries says (Kosovo included)
    expect(normalizeMarketKey('xk')).toBe('XK');
    for (const code of COUNTRY_CODES) {
      expect(normalizeMarketKey(code.toLowerCase()), code).toBe(code);
      expect(normalizeMarketKey(`en-${code}`), code).toBe(isoCountry(code));
    }
    expect(normalizeMarketKey('uk')).toBe(isoCountry('uk'));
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
    expect(resolveCountry({ addressLang: 'pl', suggested: 'US' })).toBe('PL');
    expect(resolveCountry({ addressLang: 'de', suggested: 'US' })).toBe('DE');
    expect(resolveCountry({ addressLang: 'pl', override: 'cz', suggested: 'US' })).toBe('CZ');
    expect(resolveCountry({ addressLang: 'en', suggested: 'US' })).toBe('US');
    expect(resolveCountry({ addressLang: null, suggested: 'DE' })).toBe('DE');
  });
  it('resolveCountry: explicit choice > language address > API hint > the generic EU market – and nothing else is a source (the language of the UI or the browser never picks US, CA or GB)', () => {
    expect(resolveCountry({ override: 'us', suggested: 'PL' })).toBe('US');
    expect(resolveCountry({ suggested: 'PL' })).toBe('PL');
    expect(resolveCountry({ suggested: null })).toBe('EU');
    expect(resolveCountry({ addressLang: 'en' })).toBe('EU'); // /en has three regions and says nothing
    expect(resolveCountry({})).toBe('EU');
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
