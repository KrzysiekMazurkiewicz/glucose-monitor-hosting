import { describe, expect, it } from 'vitest';
import { GLOSSARY, TERM_ARGUMENT_PREFIX, resolveTerm, resolveTerms, type Glossary, type TermEntry } from '../../src/i18n/glossary.js';

describe('the shipped glossary', () => {
  it('has the three sections of the glossary of the app, and no entries yet: the data comes with the first message that needs a term', () => {
    expect(Object.keys(GLOSSARY).sort()).toEqual(['docs', 'lineups', 'terms']);
    expect(GLOSSARY.terms).toEqual({});
    expect(resolveTerms('US', 'en')).toEqual({});
    expect(resolveTerms(null, 'pl')).toEqual({});
  });

  it('will have, for every term it gets, a note for the translator and an English default (the last resort of the chain)', () => {
    for (const [id, entry] of Object.entries(GLOSSARY.terms)) {
      expect(id, id).toMatch(/^[a-z][A-Za-z0-9]*$/);
      expect(entry.note.trim(), id).not.toBe('');
      expect(entry.default.en?.trim(), id).toBeTruthy();
      for (const market of Object.keys(entry.byMarket ?? {})) expect(market, `${id} ${market}`).toMatch(/^[A-Z]{2}$/);
    }
  });
});

describe('resolveTerm: the market in the language, the language, the market in English, English', () => {
  const sensor: TermEntry = {
    note: 'The thing on the arm that measures glucose',
    default: { en: 'sensor', pl: 'sensor', de: 'Sensor' },
    byMarket: { GB: { en: 'CGM sensor' }, DE: { de: 'Glukosesensor', en: 'glucose sensor' } },
  };

  it('prefers what the market says in the language of the text', () => {
    expect(resolveTerm(sensor, 'DE', 'de')).toBe('Glukosesensor');
    expect(resolveTerm(sensor, 'GB', 'en')).toBe('CGM sensor');
  });

  it('then the language without the market', () => {
    expect(resolveTerm(sensor, 'GB', 'pl')).toBe('sensor');
    expect(resolveTerm(sensor, 'FR', 'de')).toBe('Sensor');
    expect(resolveTerm(sensor, null, 'de')).toBe('Sensor');
    expect(resolveTerm(sensor, undefined, 'pl')).toBe('sensor');
    expect(resolveTerm(sensor, 'default', 'pl')).toBe('sensor');
  });

  it('then the market in English, then English', () => {
    expect(resolveTerm(sensor, 'DE', 'uk')).toBe('glucose sensor');
    expect(resolveTerm(sensor, 'FR', 'uk')).toBe('sensor');
    expect(resolveTerm(sensor, null, 'uk')).toBe('sensor');
  });

  it('has nothing to say when the entry has no text for any step, and is not fooled by names every object has', () => {
    const none: TermEntry = { note: 'n', default: {} };
    expect(resolveTerm(none, 'DE', 'de')).toBeUndefined();
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      expect(resolveTerm(none, name, name), name).toBeUndefined();
      expect(resolveTerm(sensor, name, name), name).toBe('sensor'); // the English default, not a member of Object
    }
  });
});

describe('resolveTerms', () => {
  const glossary: Glossary = {
    terms: {
      a1c: { note: 'Glycated haemoglobin', default: { en: 'HbA1c' }, byMarket: { US: { en: 'A1C' }, CA: { en: 'A1C' } } },
      cgm: { note: 'Continuous glucose monitoring', default: { en: 'CGM', pl: 'CGM' } },
      empty: { note: 'No text at all', default: {} },
    },
    lineups: {},
    docs: {},
  };

  it('gives one argument per term that resolves, named term_<id>', () => {
    expect(TERM_ARGUMENT_PREFIX).toBe('term_');
    expect(resolveTerms(null, 'en', glossary)).toEqual({ term_a1c: 'HbA1c', term_cgm: 'CGM' });
  });

  it('resolves for the market and the language of the text', () => {
    expect(resolveTerms('US', 'en', glossary)).toEqual({ term_a1c: 'A1C', term_cgm: 'CGM' });
    expect(resolveTerms('CA', 'pl', glossary)).toEqual({ term_a1c: 'A1C', term_cgm: 'CGM' }); // no Polish word for the term in Canada: the English one of the market
    expect(resolveTerms('PL', 'pl', glossary)).toEqual({ term_a1c: 'HbA1c', term_cgm: 'CGM' });
  });
});
