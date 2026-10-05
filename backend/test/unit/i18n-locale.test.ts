import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCALE_TAG, isSupportedLocaleTag, localeDefaults, normalizeLocaleTag, parseLocaleFormat, resolveLocale } from '../../src/i18n/locale.js';

const VECTORS = new URL('../../../qa/contract/vectors/locale.json', import.meta.url);
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { defaults: Record<string, { hourCycle: string; weekStart: number }> };

describe('tags', () => {
  it('normalizes what is stored: a bare language gets its default region, case and underscores are repaired, extensions dropped', () => {
    const table: [unknown, string | null][] = [
      ['pl', 'pl-PL'], ['en', 'en-GB'], ['de', 'de-DE'], ['uk', 'uk-UA'], ['fr', 'fr-FR'],
      ['pl-PL', 'pl-PL'], ['PL-pl', 'pl-PL'], ['pl_PL', 'pl-PL'], [' pl ', 'pl-PL'], ['en-US', 'en-US'], ['en-CA', 'en-CA'], ['fr-CA', 'fr-CA'],
      ['pl-PL-u-hc-h12', 'pl-PL'], ['en-Latn-US', 'en-US'],
    ];
    for (const [input, expected] of table) expect(normalizeLocaleTag(input), String(input)).toBe(expected);
  });

  it('keeps the language when the region is not one it is offered with (a value that was good when stored must not change the language of an alarm)', () => {
    expect(normalizeLocaleTag('en-AU')).toBe('en-GB');
    expect(normalizeLocaleTag('fr-BE')).toBe('fr-FR');
    expect(normalizeLocaleTag('pl-DE')).toBe('pl-PL');
  });

  it('refuses what is not a usable tag: another language, a string that is no tag, a value that is no string', () => {
    for (const bad of ['xx', 'zh-Hans-CN', 'ja', '', '   ', 'not a tag', 'pl--PL', '123', 'a'.repeat(40), null, undefined, 5, {}, [], Symbol('x')]) {
      expect(normalizeLocaleTag(bad), String(typeof bad === 'symbol' ? 'symbol' : bad)).toBeNull();
    }
  });

  it('accepts as input exactly the languages of the table with no region or one of theirs (what registration and settings check)', () => {
    for (const ok of ['pl', 'pl-PL', 'en-US', 'en-CA', 'fr-CA', 'sk', 'uk-UA', 'PL-pl']) expect(isSupportedLocaleTag(ok), ok).toBe(true);
    for (const bad of ['en-AU', 'pl-DE', 'xx', 'xx-PL', '', 'not a tag', null, undefined, 7]) expect(isSupportedLocaleTag(bad), String(bad)).toBe(false);
  });
});

describe('the overrides of a person', () => {
  it('keeps the valid fields of a stored jsonb value and nothing else', () => {
    expect(parseLocaleFormat({ hourCycle: 'h12', decimal: 'comma', weekStart: 7 })).toEqual({ hourCycle: 'h12', decimal: 'comma', weekStart: 7 });
    expect(parseLocaleFormat({ hourCycle: 'h24', decimal: ',', weekStart: 2, extra: 1 })).toEqual({});
    expect(parseLocaleFormat({ hourCycle: 'h23', weekStart: 6 })).toEqual({ hourCycle: 'h23', weekStart: 6 });
    for (const bad of [null, undefined, 'h12', 5, [], [{ hourCycle: 'h12' }], true]) expect(parseLocaleFormat(bad), String(bad)).toEqual({});
  });
});

describe('what a region does by itself', () => {
  it('is what qa/contract/vectors/locale.json says for every language-region pair (12/24 h and the first day of the week)', () => {
    for (const [tag, expected] of Object.entries(vectors.defaults)) {
      const { hourCycle, weekStart } = localeDefaults(tag);
      expect({ hourCycle, weekStart }, tag).toEqual(expected);
    }
  });

  it('writes a decimal comma everywhere but in English', () => {
    for (const tag of Object.keys(vectors.defaults)) expect(localeDefaults(tag).decimal, tag).toBe(tag.startsWith('en-') ? 'point' : 'comma');
  });
});

describe('resolveLocale', () => {
  it('gives English (en-GB, 24 h, a point, weeks from Monday) when nothing is given', () => {
    const english = { tag: 'en-GB', lang: 'en', region: 'GB', hourCycle: 'h23', decimal: 'point', weekStart: 1 };
    expect(DEFAULT_LOCALE_TAG).toBe('en-GB');
    expect(resolveLocale([])).toEqual(english);
    expect(resolveLocale([null, undefined, {}, { locale: null }, { locale: '' }, { locale: 'xx' }])).toEqual(english);
  });

  it('fills every field from the region: pl-PL is 24 h, a comma, Monday; en-US is 12 h, a point, Sunday', () => {
    expect(resolveLocale([{ locale: 'pl-PL' }])).toEqual({ tag: 'pl-PL', lang: 'pl', region: 'PL', hourCycle: 'h23', decimal: 'comma', weekStart: 1 });
    expect(resolveLocale([{ locale: 'en-US' }])).toEqual({ tag: 'en-US', lang: 'en', region: 'US', hourCycle: 'h12', decimal: 'point', weekStart: 7 });
  });

  it('reads the old accounts: a bare language is its default region', () => {
    expect(resolveLocale([{ locale: 'pl' }]).tag).toBe('pl-PL');
    expect(resolveLocale([{ locale: 'en' }]).tag).toBe('en-GB');
    expect(resolveLocale([{ locale: 'de' }]).tag).toBe('de-DE');
  });

  it('applies the overrides of the level that won, over the region', () => {
    expect(resolveLocale([{ locale: 'pl-PL', format: { hourCycle: 'h12', decimal: 'point', weekStart: 7 } }])).toEqual({ tag: 'pl-PL', lang: 'pl', region: 'PL', hourCycle: 'h12', decimal: 'point', weekStart: 7 });
    expect(resolveLocale([{ locale: 'pl-PL', format: { hourCycle: 'h12' } }])).toMatchObject({ hourCycle: 'h12', decimal: 'comma', weekStart: 1 });
  });

  it('lets the recipient win with ITS language and ITS overrides: the 12 h clock of the owner does not leak into the grandmother\'s messages', () => {
    const owner = { locale: 'en-GB', format: { hourCycle: 'h12', decimal: 'comma' } };
    const grandmother = { locale: 'pl-PL' };
    expect(resolveLocale([grandmother, owner])).toEqual({ tag: 'pl-PL', lang: 'pl', region: 'PL', hourCycle: 'h23', decimal: 'comma', weekStart: 1 });
    expect(resolveLocale([{ locale: 'de-DE', format: { weekStart: 7 } }, owner])).toMatchObject({ tag: 'de-DE', hourCycle: 'h23', weekStart: 7 });
  });

  it('lets a recipient without a locale follow the account, language and overrides together; its own overrides are not read without a locale', () => {
    const owner = { locale: 'en-GB', format: { hourCycle: 'h12', decimal: 'comma' } };
    expect(resolveLocale([{ locale: null, format: { hourCycle: 'h23' } }, owner])).toEqual({ tag: 'en-GB', lang: 'en', region: 'GB', hourCycle: 'h12', decimal: 'comma', weekStart: 1 });
    expect(resolveLocale([{ locale: undefined }, owner]).hourCycle).toBe('h12');
  });

  it('skips a level whose locale cannot be used and takes the next one', () => {
    expect(resolveLocale([{ locale: 'xx-XX', format: { hourCycle: 'h12' } }, { locale: 'cs-CZ' }])).toMatchObject({ tag: 'cs-CZ', hourCycle: 'h23' });
    expect(resolveLocale([{ locale: 'xx' }, { locale: 'yy' }]).tag).toBe('en-GB');
  });

  it('survives any stored value: junk in the format, junk in the levels', () => {
    for (const junk of [null, undefined, 'x', 7, [], { hourCycle: 'h99' }, { decimal: {} }, { weekStart: '1' }]) {
      expect(resolveLocale([{ locale: 'pl-PL', format: junk }]), JSON.stringify(junk) ?? 'undefined').toEqual({ tag: 'pl-PL', lang: 'pl', region: 'PL', hourCycle: 'h23', decimal: 'comma', weekStart: 1 });
    }
    expect(() => resolveLocale([{ locale: 5 as never }, 7 as never, 'pl' as never, [] as never])).not.toThrow();
  });

  it('resolves every language-region pair of the table to the defaults of the vectors', () => {
    for (const [tag, expected] of Object.entries(vectors.defaults)) {
      const resolved = resolveLocale([{ locale: tag }]);
      expect({ tag: resolved.tag, hourCycle: resolved.hourCycle, weekStart: resolved.weekStart }, tag).toEqual({ tag, ...expected });
    }
  });
});
