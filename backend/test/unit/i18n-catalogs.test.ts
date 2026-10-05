import { describe, expect, it } from 'vitest';
import { CATALOGS, messageKeys, type Catalog } from '../../src/i18n/catalogs.js';
import { LANGUAGES, type Language } from '../../src/i18n/languages.js';
import { NAMESPACES, analyze, checkCatalogs } from '../helpers/i18n-catalog-check.js';

/*
 * The guard of the message catalogs: every language is measured against English. The first block runs it on the shipped catalogs; the rest
 * plants one violation at a time in a small set of catalogs to show that each check can fail (and says what the failure looks like).
 * What the guard checks is written at the top of test/helpers/i18n-catalog-check.ts.
 */

describe('the shipped catalogs', () => {
  it('pass every check', () => {
    expect(checkCatalogs({ catalogs: CATALOGS, languages: LANGUAGES })).toEqual([]);
  });

  it('pass with the metadata made mandatory too: today there is one message, and it is described', () => {
    expect(checkCatalogs({ catalogs: CATALOGS, languages: LANGUAGES, options: { requireMeta: true } })).toEqual([]);
  });

  it('have English as the source, with a reference plural message that every language of the table with a catalog translates', () => {
    expect(messageKeys(CATALOGS.en!)).toContain('common.days');
    for (const language of LANGUAGES.filter((l) => l.status !== 'planned')) expect(CATALOGS[language.code]?.['common.days'], language.code).toEqual(expect.any(String));
  });

  it('are flat JSON objects of key -> text, with `@key` entries in English only', () => {
    for (const [code, catalog] of Object.entries(CATALOGS)) {
      for (const [key, value] of Object.entries(catalog)) {
        if (key.startsWith('@')) {
          expect(code, key).toBe('en');
          expect(typeof value, key).toBe('object');
        } else {
          expect(typeof value, `${code} ${key}`).toBe('string');
        }
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------- planted violations

const LANGS: Language[] = [
  { code: 'en', status: 'source', regions: ['GB'] },
  { code: 'pl', status: 'reviewed', regions: ['PL'] },
  { code: 'de', status: 'draft', regions: ['DE'] },
  { code: 'es', status: 'planned', regions: ['ES'] },
];
const DAYS_EN = '{count, plural, one {# day} other {# days}}';
const DAYS_PL = '{count, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}';
const META_DAYS = { description: 'Days in a sentence', placement: 'label', variables: { count: { description: 'Whole days', example: 3 } } };
const GOOD: Record<string, Catalog> = {
  en: { 'common.days': DAYS_EN, '@common.days': META_DAYS },
  pl: { 'common.days': DAYS_PL },
  de: { 'common.days': '{count, plural, one {# Tag} other {# Tage}}' },
};

/** the problems of the good catalogs with one thing changed */
function planted(change: (c: Record<string, Catalog>) => Record<string, Catalog>, options?: { requireMeta?: boolean }, languages: readonly Language[] = LANGS): string[] {
  return checkCatalogs({ catalogs: change(structuredClone(GOOD)), languages, options });
}

describe('the checker', () => {
  it('passes the good catalogs, so every failure below is the planted one', () => {
    expect(planted((c) => c)).toEqual([]);
  });

  it('finds a key a reviewed language lacks, and an orphan that English does not have', () => {
    expect(planted((c) => ({ ...c, pl: {} }))).toEqual(['pl: common.days: is missing, and the language is reviewed (no English fallback allowed)']);
    expect(planted((c) => ({ ...c, de: {} }))).toEqual([]); // a draft may lack it
    expect(planted((c) => ({ ...c, de: { ...c.de, 'common.hours': '# h' } }))).toEqual(['de: common.hours: is not in the English catalog (an orphan)']);
  });

  it('finds an empty text and a value that is no string', () => {
    expect(planted((c) => ({ ...c, pl: { 'common.days': '   ' } }))).toContain('pl: common.days: is empty');
    expect(planted((c) => ({ ...c, pl: { 'common.days': 5 as never } }))).toContain('pl: common.days: is not a string');
  });

  it('finds a key that is not lowerCamel segments joined by dots in a known namespace', () => {
    for (const key of ['Common.days', 'common', 'common.Days', 'foo.bar', 'common..days', 'common.days!', '.common.days', 'common.9days']) {
      const out = planted((c) => ({ ...c, en: { ...c.en, [key]: 'x' } }));
      expect(out.some((p) => p.startsWith(`en: ${key}: is not a key`)), key).toBe(true);
    }
    expect(NAMESPACES).toEqual(['alert', 'telegram', 'night', 'mail', 'common', 'nsNote']);
    for (const key of ['alert.low.body', 'telegram.hello', 'night.report.title', 'mail.magicLink.subject', 'nsNote.sensor.start']) {
      expect(planted((c) => ({ ...c, en: { ...c.en, [key]: 'x' } })).filter((p) => p.includes('is not a key')), key).toEqual([]);
    }
  });

  it('finds keys that are not sorted, and an `@key` that is not right after its key', () => {
    const unsorted = planted((c) => ({ ...c, en: { 'common.days': DAYS_EN, '@common.days': META_DAYS, 'alert.a.b': 'x' } }));
    expect(unsorted).toContain('en: keys are not sorted (plain code unit order, an `@key` entry right after its key)');
    const early = planted((c) => ({ ...c, en: { '@common.days': META_DAYS, 'common.days': DAYS_EN } }));
    expect(early).toContain('en: keys are not sorted (plain code unit order, an `@key` entry right after its key)');
    expect(planted((c) => ({ ...c, en: { 'alert.a.b': 'x', 'common.days': DAYS_EN, '@common.days': META_DAYS, 'mail.z.y': 'y' } }))).toEqual([
      'pl: alert.a.b: is missing, and the language is reviewed (no English fallback allowed)',
      'pl: mail.z.y: is missing, and the language is reviewed (no English fallback allowed)',
    ]);
  });

  it('finds a message that does not parse: an unclosed brace, a select without other, a < before a letter', () => {
    expect(planted((c) => ({ ...c, en: { ...c.en, 'common.days': '{count, plural, one {# day}' } })).filter((p) => p.startsWith('en: common.days: does not parse'))).toHaveLength(1);
    expect(planted((c) => ({ ...c, en: { ...c.en, 'common.days': '{kind, select, a {A}}' } })).filter((p) => p.startsWith('en: common.days: does not parse'))).toHaveLength(1);
    const lt = planted((c) => ({ ...c, en: { ...c.en, 'common.days': 'below <low' } }));
    expect(lt.some((p) => p.startsWith('en: common.days: does not parse'))).toBe(true);
    expect(planted((c) => ({ ...c, en: { ...c.en, 'common.days': 'below < 70 and <70' } })).filter((p) => p.includes('does not parse'))).toEqual([]); // before a space or a digit it is text
  });

  it('finds the old {{x}} interpolation', () => {
    expect(planted((c) => ({ ...c, pl: { 'common.days': 'za {{count}} dni' } }))).toContain('pl: common.days: contains {{ (the old interpolation): write {name}');
  });

  it('finds {x, number}, {x, date} and {x, time}: numbers and times go in as finished strings', () => {
    for (const kind of ['number', 'date', 'time']) {
      const out = planted((c) => ({ ...c, en: { ...c.en, 'common.days': `{count, ${kind}} days`, '@common.days': META_DAYS } }));
      expect(out, kind).toContain(`en: common.days: uses {count, number|date|time}: pass a finished string instead`);
    }
  });

  it('finds a tag other than <b> and <i>, and a translation whose tags differ from English', () => {
    expect(planted((c) => ({ ...c, en: { ...c.en, 'common.days': 'a <u>{count}</u>' }, pl: { 'common.days': 'a <u>{count}</u>' } })).filter((p) => p.includes('<u>')).length).toBeGreaterThan(0);
    const out = planted((c) => ({ ...c, en: { ...c.en, 'common.days': '<b>{count}</b> days' }, pl: { 'common.days': '{count} dni' } }));
    expect(out).toContain('pl: common.days: uses the tags <> but English uses <b>');
  });

  it('finds a translation that uses other variables than English: one it lacks, one it adds', () => {
    expect(planted((c) => ({ ...c, pl: { 'common.days': '{n, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}' } }))).toContain('pl: common.days: uses the variables {n} but English uses {count}');
    const two = planted((c) => ({ ...c, en: { ...c.en, 'common.days': '{name}: {count, plural, one {# day} other {# days}}', '@common.days': { ...META_DAYS, variables: { name: { description: 'n', example: 'Ola' }, count: { description: 'c', example: 3 } } } }, pl: { 'common.days': DAYS_PL } }));
    expect(two).toContain('pl: common.days: uses the variables {count} but English uses {count,name}');
  });

  it('lets brand, market and term_* appear anywhere: msg() supplies them', () => {
    const out = planted((c) => ({ ...c, en: { ...c.en, 'common.days': `${DAYS_EN} {brand}` }, pl: { 'common.days': `{market, select, PL {w Polsce} other {gdzie indziej}} ${DAYS_PL} {term_a1c}` } }));
    expect(out).toEqual([]);
  });

  it('finds a plural that lacks the categories of its language (Polish needs one, few, many, other)', () => {
    expect(planted((c) => ({ ...c, pl: { 'common.days': '{count, plural, one {# dzień} other {# dni}}' } }))).toContain('pl: common.days: plural {count} lacks few, many (pl needs one, few, many, other)');
    expect(planted((c) => ({ ...c, pl: { 'common.days': '{count, plural, one {# dzień} few {# dni} other {# dni}}' } }))).toContain('pl: common.days: plural {count} lacks many (pl needs one, few, many, other)');
    expect(planted((c) => ({ ...c, en: { ...c.en, 'common.days': '{count, plural, other {# days}}' } }))).toContain('en: common.days: plural {count} lacks one (en needs one, other)');
  });

  it('finds an ordinal plural judged by the ordinal categories, not the cardinal ones', () => {
    const ordinal = '{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}';
    const out = planted((c) => ({ ...c, en: { ...c.en, 'common.days': ordinal, '@common.days': { ...META_DAYS, variables: { n: { description: 'n', example: 1 } } } }, pl: { 'common.days': '{n, selectordinal, other {#.}}' }, de: { 'common.days': '{n, selectordinal, other {#.}}' } }));
    expect(out).toEqual([]);
  });

  it('finds the translation of a language that has no catalog, a catalog of a language that is planned, a catalog nobody listed', () => {
    expect(planted((c) => ({ en: c.en, de: c.de }))).toContain('pl: has status reviewed but no catalog');
    expect(planted((c) => ({ ...c, es: { 'common.days': DAYS_EN } }))).toContain('es: is only planned but has a catalog');
    expect(planted((c) => ({ ...c, fr: {} }))).toContain('fr: has a catalog but is not in languages.json');
  });

  describe('the metadata', () => {
    const meta = (extra: object) => planted((c) => ({ ...c, en: { ...c.en, '@common.days': { ...META_DAYS, ...extra } } }));

    it('is accepted when it is right, and optional unless asked for', () => {
      expect(meta({})).toEqual([]);
      expect(planted((c) => ({ ...c, en: { 'common.days': DAYS_EN } }))).toEqual([]);
    });

    it('is required when asked for: every message needs its @key, and a message with variables needs them declared', () => {
      expect(planted((c) => ({ ...c, en: { 'common.days': DAYS_EN } }), { requireMeta: true })).toEqual(['en: common.days: has no @key metadata']);
      expect(planted((c) => ({ ...c, en: { 'common.days': DAYS_EN, '@common.days': { description: 'd' } } }), { requireMeta: true })).toEqual(['en: common.days: uses variables but its metadata declares none']);
    });

    it('finds a description that is missing, a placement or a tag that is not known', () => {
      expect(meta({ description: '' })).toContain('en: @common.days: has no description');
      expect(meta({ placement: 'wherever' })).toEqual([expect.stringContaining('en: @common.days: placement "wherever" is not one of')]);
      expect(meta({ tags: ['safety', 'fun'] })).toEqual([expect.stringContaining('en: @common.days: tag "fun" is not one of')]);
    });

    it('finds variables that are not the arguments of the message, and a variable without an example', () => {
      expect(meta({ variables: { count: { description: 'c', example: 3 }, extra: { description: 'e', example: 1 } } })).toContain('en: @common.days: declares the variables count, extra but the message uses count');
      expect(meta({ variables: {} })).toContain('en: @common.days: declares the variables (none) but the message uses count');
      expect(meta({ variables: { count: { description: 'c' } } })).toContain('en: @common.days: variable count has no example');
    });

    it('finds metadata that describes no message, or sits in a language other than English', () => {
      expect(planted((c) => ({ ...c, en: { ...c.en, '@common.ghost': { description: 'd' } } })).some((p) => p.includes('describes common.ghost, which is not a message'))).toBe(true);
      expect(planted((c) => ({ ...c, pl: { ...c.pl, '@common.days': { description: 'd' } } }))).toContain('pl: @common.days: metadata belongs in the English catalog only');
    });
  });

  describe('the render smoke test', () => {
    it('finds a message that renders with a leftover placeholder: a quoted brace pair that reads like one', () => {
      const out = planted((c) => ({ ...c, en: { ...c.en, 'common.days': "{count} days '{'name'}'", '@common.days': META_DAYS } }));
      expect(out).toEqual(['en: common.days: leaves a placeholder or a tag in the text (count 0): 3 days {name}']);
    });

    it('finds a message longer than its maxLength with the examples of its metadata', () => {
      const out = planted((c) => ({ ...c, en: { ...c.en, '@common.days': { ...META_DAYS, maxLength: 4 } } }));
      // the limit is English's, and every translation has to fit it too
      expect(out).toEqual([
        'en: common.days: is 6 characters with its examples (count 0), over maxLength 4',
        'pl: common.days: is 5 characters with its examples (count 0), over maxLength 4',
        'de: common.days: is 6 characters with its examples (count 0), over maxLength 4',
      ]);
    });

    it('renders every message for the counts that matter in the languages with four plural forms', () => {
      const out = planted((c) => ({ ...c, pl: { 'common.days': '{count, plural, one {# dzień} few {# dni} many {# dni} other {# dnia}}' } }));
      expect(out).toEqual([]);
    });
  });
});

describe('analyze', () => {
  it('lists the arguments, the tags and the plurals of a message, and the reason when it does not parse', () => {
    const a = analyze('<b>{name}</b> has {n, plural, one {# day} other {# days}} and {kind, select, x {X} other {Y}}');
    expect(typeof a).toBe('object');
    if (typeof a === 'string') return;
    expect([...a.args].sort()).toEqual(['kind', 'n', 'name']);
    expect([...a.tags]).toEqual(['b']);
    expect(a.plurals).toEqual([{ arg: 'n', ordinal: false, options: ['one', 'other'] }]);
    expect(typeof analyze('{broken')).toBe('string');
  });
});
