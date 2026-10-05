import { describe, expect, it } from 'vitest';
import { ACTIVE_LANGS, localeOf } from '@/config';
import { isLanguageCode, isShippedLanguage, isSiteLanguage, LANGUAGES, languageOf, localeTagOf, menuLanguages, SHIPPED_LANGUAGES, SITE_LANGUAGES, SOURCE_LANG, type LangCode } from './languages';
import { readMessages } from './readMessages';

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

describe('where a language is offered: one registry, three questions', () => {
  it('the app ships a catalog for a language exactly when it is source, reviewed or draft; the config keeps the old name for that list, not a list of its own', () => {
    expect([...SHIPPED_LANGUAGES]).toEqual(LANGUAGES.filter((l) => l.status === 'source' || l.status === 'reviewed' || l.status === 'draft').map((l) => l.code));
    expect([...SHIPPED_LANGUAGES]).toEqual(['en', 'pl', 'de']);
    expect([...ACTIVE_LANGS]).toEqual([...SHIPPED_LANGUAGES]);
    for (const code of SHIPPED_LANGUAGES) expect(Object.keys(readMessages(code, { fallback: false })).length, code).toBeGreaterThan(0);
    for (const l of LANGUAGES) expect(isShippedLanguage(l.code), l.code).toBe((SHIPPED_LANGUAGES as readonly string[]).includes(l.code));
    for (const value of ['EN', 'cs', 'xx', '', null, undefined]) expect(isShippedLanguage(value), String(value)).toBe(false);
  });

  it('the public site publishes a language only when it ships a catalog and its messages are complete: every key English has, no English fallback (the publication gate, until the site area is split off)', () => {
    const english = Object.keys(readMessages(SOURCE_LANG, { fallback: false })).sort();
    const published = LANGUAGES.filter((l) => l.site);
    expect(published.map((l) => l.code)).toEqual(['en', 'pl', 'de']);
    expect([...SITE_LANGUAGES]).toEqual(published.map((l) => l.code));
    for (const l of published) {
      expect(isShippedLanguage(l.code), `${l.code} ships a catalog`).toBe(true);
      expect(Object.keys(readMessages(l.code, { fallback: false })).sort(), l.code).toEqual(english);
    }
    for (const value of ['EN', 'cs', 'es', 'xx', '', null, undefined]) expect(isSiteLanguage(value), String(value)).toBe(false);
  });

  it('German is on the public site but not in the panel menu: the site gate and the panel gate differ (owner decision of 5 Oct 2026)', () => {
    const offered = (scope: 'site' | 'panel') => menuLanguages(scope).filter((l) => l.status !== 'planned').map((l) => l.code);
    expect(offered('site')).toEqual(['en', 'pl', 'de']);
    expect(offered('panel')).toEqual(['en', 'pl']);
  });

  it('both menus list the announced languages as "soon" (they cannot be picked) and neither lists a skeleton language', () => {
    for (const scope of ['site', 'panel'] as const) {
      const codes = menuLanguages(scope).map((l) => l.code);
      for (const planned of ['es', 'fr', 'nl'] as const) {
        expect(codes, `${scope} lists ${planned}`).toContain(planned);
        expect(languageOf(planned).status).toBe('planned');
      }
      for (const skeleton of ['cs', 'sk', 'uk'] as const) expect(codes, `${scope} hides ${skeleton}`).not.toContain(skeleton);
    }
  });

  it('a language of the site is always one the app ships (the type says so too: LangCode covers every site language)', () => {
    const site: readonly LangCode[] = SITE_LANGUAGES;
    expect(site.length).toBeGreaterThan(0);
    for (const code of SITE_LANGUAGES) expect(isShippedLanguage(code), code).toBe(true);
  });
});

describe('default locale tags: one table, the registry', () => {
  it('a language\'s default locale is its code and its first region; the six tags the app listed before are unchanged', () => {
    expect(LANGUAGES.map((l) => [l.code, localeTagOf(l.code)])).toEqual([
      ['en', 'en-GB'], ['pl', 'pl-PL'], ['de', 'de-DE'], ['cs', 'cs-CZ'], ['sk', 'sk-SK'], ['uk', 'uk-UA'], ['es', 'es-ES'], ['fr', 'fr-FR'], ['nl', 'nl-NL'],
    ]);
  });

  it('localeOf (the locale the app formats with) reads that table, and gives English (GB) for what the registry does not know', () => {
    for (const l of LANGUAGES) expect(localeOf(l.code), l.code).toBe(localeTagOf(l.code));
    for (const value of ['xx', '', 'EN', 'pl-PL']) expect(localeOf(value), value).toBe('en-GB');
  });
});
