import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import de from './locales/de.json';
import en from './locales/en.json';
import pl from './locales/pl.json';
import { readMessages } from './readMessages';

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** a throw-away i18n directory: path inside it → JSON value (or a raw string for a broken file) */
function dirWith(files: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'read-messages-'));
  made.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

describe('readMessages on the real catalogs', () => {
  const legacy: Record<string, Record<string, string>> = { en, pl, de };
  const legacyNames = (text: string) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
  const icuNames = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
  // the real texts in a directory of their own, so these checks keep their meaning once messages/ appears next to locales/
  let dir = '';
  beforeAll(() => {
    dir = dirWith(Object.fromEntries(Object.entries(legacy).map(([lang, messages]) => [`locales/${lang}.json`, messages])));
  });

  it.each(['en', 'pl', 'de'])('%s: the legacy catalog key for key, with only its {{x}} placeholders turned into {x}', (lang) => {
    const read = readMessages(lang, { fallback: false, dir });
    expect(Object.keys(read)).toEqual(Object.keys(legacy[lang]!));
    for (const [key, text] of Object.entries(legacy[lang]!)) {
      expect(icuNames(read[key]!), `${lang}.${key}`).toEqual(legacyNames(text));
      expect(read[key], `${lang}.${key}`).not.toContain('{{');
      expect(read[key]!.replace(/\{(\w+)\}/g, '{{$1}}'), `${lang}.${key}`).toBe(text);
    }
  });

  it('has nothing to fall back on while the three languages have the same keys (locales.test.ts keeps them so)', () => {
    for (const lang of ['pl', 'de']) expect(readMessages(lang, { fallback: true, dir })).toEqual(readMessages(lang, { fallback: false, dir }));
  });

  it('reads app/src/i18n when no directory is given', () => {
    for (const lang of ['en', 'pl', 'de']) expect(Object.keys(readMessages(lang, { fallback: false }))).toEqual(expect.arrayContaining(Object.keys(legacy[lang]!)));
  });
});

describe('readMessages', () => {
  it('merges the old flat catalog with every messages/<area> catalog and leaves out the @key notes', () => {
    const dir = dirWith({
      'locales/en.json': { greet: 'Hello {{name}}', old_only: 'Old' },
      'messages/site/en.json': { 'site.title': 'Title', '@site.title': { description: 'Page title', placement: 'heading' } },
      'messages/common/en.json': { 'common.ok': 'OK', '@common.ok': { description: 'Confirm button' } },
    });
    expect(readMessages('en', { fallback: false, dir })).toEqual({ greet: 'Hello {name}', old_only: 'Old', 'site.title': 'Title', 'common.ok': 'OK' });
  });

  it('turns {{x}} into {x} in the old catalog only; text in messages/ is already ICU and stays as written', () => {
    const dir = dirWith({
      'locales/en.json': { old: '{{n}} and {{ n }} and {{brand}}' },
      'messages/a/en.json': { 'a.new': '{count, plural, one {# day} other {# days}} {brand}' },
    });
    expect(readMessages('en', { fallback: false, dir })).toEqual({
      old: '{n} and {n} and {brand}',
      'a.new': '{count, plural, one {# day} other {# days}} {brand}',
    });
  });

  it('without fallback gives only what the language has; with fallback the English text fills every gap and the language wins where it has its own', () => {
    const dir = dirWith({
      'locales/en.json': { a: 'A {{n}}', b: 'B' },
      'locales/pl.json': { a: 'A pl {{n}}' },
      'messages/site/en.json': { 'site.t': 'T', '@site.t': { description: 'x' } },
      'messages/site/pl.json': { 'site.extra': 'Extra' },
    });
    expect(readMessages('pl', { fallback: false, dir })).toEqual({ a: 'A pl {n}', 'site.extra': 'Extra' });
    // a key the language has but English lacks is kept, so it can still be reported
    expect(readMessages('pl', { fallback: true, dir })).toEqual({ a: 'A pl {n}', b: 'B', 'site.t': 'T', 'site.extra': 'Extra' });
    expect(Object.keys(readMessages('pl', { fallback: true, dir }))).toEqual(['a', 'b', 'site.t', 'site.extra']);
  });

  it('has nothing to fall back on for English itself', () => {
    const dir = dirWith({ 'locales/en.json': { a: 'A' }, 'messages/x/en.json': { 'x.b': 'B' } });
    expect(readMessages('en', { fallback: true, dir })).toEqual(readMessages('en', { fallback: false, dir }));
  });

  it('gives a language without any catalog no messages of its own, and English when asked to fall back', () => {
    const dir = dirWith({ 'locales/en.json': { a: 'A' }, 'messages/x/en.json': { 'x.b': 'B' } });
    expect(readMessages('xx', { fallback: false, dir })).toEqual({});
    expect(readMessages('xx', { fallback: true, dir })).toEqual({ a: 'A', 'x.b': 'B' });
  });

  it('works when there is no locales/ or no messages/ at all', () => {
    expect(readMessages('en', { fallback: true, dir: dirWith({ 'messages/x/en.json': { 'x.a': 'A' } }) })).toEqual({ 'x.a': 'A' });
    expect(readMessages('en', { fallback: true, dir: dirWith({ 'locales/en.json': { a: 'A' } }) })).toEqual({ a: 'A' });
    expect(readMessages('en', { fallback: true, dir: dirWith({}) })).toEqual({});
  });

  it('lets a key moved into messages/ win over its old copy in locales/', () => {
    const dir = dirWith({ 'locales/en.json': { k: 'old' }, 'messages/a/en.json': { k: 'new' } });
    expect(readMessages('en', { fallback: false, dir })).toEqual({ k: 'new' });
  });

  it('refuses a key that two areas both define, and names them', () => {
    const dir = dirWith({ 'messages/a/en.json': { k: '1' }, 'messages/b/en.json': { k: '2' } });
    expect(() => readMessages('en', { fallback: false, dir })).toThrow('"k" is defined in messages/a and in messages/b (en)');
  });

  it('reads the areas in name order, whatever order the file system lists them in, and skips files that are not areas', () => {
    const dir = dirWith({
      'messages/zeta/en.json': { 'zeta.k': '1' },
      'messages/README.md': 'not an area',
      'messages/alpha/en.json': { 'alpha.k': '2' },
      'messages/mid/pl.json': { 'mid.k': '3' },
    });
    expect(Object.keys(readMessages('en', { fallback: false, dir }))).toEqual(['alpha.k', 'zeta.k']);
  });

  it('accepts only plain language codes: the code becomes a file name', () => {
    for (const lang of ['../en', 'en/../pl', 'EN', 'pl-PL', 'e', 'english', '']) {
      expect(() => readMessages(lang, { fallback: false }), lang).toThrow('is not a language code');
    }
  });

  it('names the file when a catalog is not valid JSON, not an object, or holds a value that is not text', () => {
    expect(() => readMessages('en', { fallback: false, dir: dirWith({ 'locales/en.json': '{ nope' }) })).toThrow(/locales[\\/]en\.json/);
    expect(() => readMessages('en', { fallback: false, dir: dirWith({ 'locales/en.json': ['a'] }) })).toThrow(/locales[\\/]en\.json: expected a flat JSON object/);
    expect(() => readMessages('en', { fallback: false, dir: dirWith({ 'messages/a/en.json': { 'a.n': 1 } }) })).toThrow(/messages[\\/]a[\\/]en\.json: "a\.n" is not a string/);
  });
});
