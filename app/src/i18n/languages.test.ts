import { describe, expect, it } from 'vitest';
import { ACTIVE_LANGS, config } from '@/config';
import { isLanguageCode, LANGUAGES, languageOf, SOURCE_LANG } from './languages';

describe('language registry', () => {
  it('has unique codes and labels, and for every language a non-empty, duplicate-free list of upper-case ISO regions', () => {
    expect(new Set(LANGUAGES.map((l) => l.code)).size).toBe(LANGUAGES.length);
    expect(new Set(LANGUAGES.map((l) => l.label)).size).toBe(LANGUAGES.length);
    for (const l of LANGUAGES) {
      expect(l.code, l.code).toMatch(/^[a-z]{2}$/);
      expect(l.regions.length, l.code).toBeGreaterThan(0);
      expect(new Set(l.regions).size, l.code).toBe(l.regions.length);
      for (const region of l.regions) expect(region, l.code).toMatch(/^[A-Z]{2}$/);
    }
  });

  it('has English as its one source language', () => {
    expect(LANGUAGES.filter((l) => l.status === 'source').map((l) => l.code)).toEqual([SOURCE_LANG]);
  });

  it('offers a language in the panel menu only as source or reviewed: no other switch, no exception', () => {
    for (const l of LANGUAGES) expect(l.enabled, l.code).toBe(l.status === 'source' || l.status === 'reviewed');
  });

  it('today offers English and Polish; German is a draft until a native speaker has checked its safety messages (owner decision of 5 Oct 2026)', () => {
    expect(LANGUAGES.filter((l) => l.enabled).map((l) => l.code)).toEqual(['en', 'pl']);
    expect(languageOf('de').status).toBe('draft');
  });

  it('isLanguageCode accepts exactly the registered codes', () => {
    for (const l of LANGUAGES) expect(isLanguageCode(l.code), l.code).toBe(true);
    for (const value of ['EN', 'en-GB', 'xx', '', null, undefined]) expect(isLanguageCode(value), String(value)).toBe(false);
  });
});

// Interim guard: config.langs still drives the language menu until the menu reads the registry. Delete this block together with config.langs.
describe('registry vs config.langs', () => {
  it('agrees with every language the app lists today on its name, its default locale and whether it is only announced', () => {
    for (const l of config.langs) {
      const registered = languageOf(l.code);
      expect(registered.label, l.code).toBe(l.label);
      expect(`${registered.code}-${registered.regions[0]}`, l.code).toBe(l.locale);
      expect(registered.status === 'planned', l.code).toBe('soon' in l && l.soon === true);
    }
  });

  it('offers only languages the app ships today; German is the one it ships but, as a draft, will no longer offer once the menu reads the registry', () => {
    const offered = LANGUAGES.filter((l) => l.enabled).map((l) => l.code);
    for (const code of offered) expect(ACTIVE_LANGS, code).toContain(code);
    expect(ACTIVE_LANGS.filter((code) => !offered.includes(code))).toEqual(['de']);
  });
});
