import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Catalog } from '../../src/i18n/catalogs.js';
import { CATALOGS } from '../../src/i18n/catalogs.js';
import { LANGUAGES, LANGUAGE_REGIONS, SAFETY_NAMESPACES, SOURCE_LANG, defaultRegion, isLanguageCode, isLanguageComplete, languageOf, listLanguages, missingSafetyKeys, safetyKeys } from '../../src/i18n/languages.js';

/*
 * The language table of the backend (src/i18n/catalog/languages.json) is a mirror: it must say what the registry of the app says
 * (app/src/i18n/languages.ts) and what the shared vectors say (qa/contract/vectors/locale.json). Whoever changes one of the three
 * changes the others in the same pull request, or this test fails.
 */

const VECTORS = new URL('../../../qa/contract/vectors/locale.json', import.meta.url);
const FRONT = new URL('../../../app/src/i18n/languages.ts', import.meta.url);
const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { languageRegions: Record<string, string[]>; defaults: Record<string, unknown> };

describe('the language table', () => {
  it('has unique two-letter codes and, per language, a non-empty duplicate-free list of upper-case ISO regions', () => {
    expect(new Set(LANGUAGES.map((l) => l.code)).size).toBe(LANGUAGES.length);
    for (const l of LANGUAGES) {
      expect(l.code, l.code).toMatch(/^[a-z]{2}$/);
      expect(l.regions.length, l.code).toBeGreaterThan(0);
      expect(new Set(l.regions).size, l.code).toBe(l.regions.length);
      for (const region of l.regions) expect(region, l.code).toMatch(/^[A-Z]{2}$/);
      expect(['source', 'reviewed', 'draft', 'skeleton', 'planned'], l.code).toContain(l.status);
    }
  });

  it('has English as its one source language, and a catalog for every language that is not only planned', () => {
    expect(LANGUAGES.filter((l) => l.status === 'source').map((l) => l.code)).toEqual([SOURCE_LANG]);
    expect(LANGUAGES.filter((l) => l.status !== 'planned' && !CATALOGS[l.code]).map((l) => l.code)).toEqual([]);
    expect(LANGUAGES.filter((l) => l.status === 'planned' && CATALOGS[l.code]).map((l) => l.code)).toEqual([]);
  });

  it('looks languages up: a bare language has its first region as the default', () => {
    expect(languageOf('pl')?.status).toBe('reviewed');
    expect(languageOf('xx')).toBeUndefined();
    expect(isLanguageCode('de')).toBe(true);
    for (const bad of ['EN', 'en-GB', '', null, undefined, 5]) expect(isLanguageCode(bad), String(bad)).toBe(false);
    expect([defaultRegion('en'), defaultRegion('pl'), defaultRegion('fr'), defaultRegion('xx')]).toEqual(['GB', 'PL', 'FR', undefined]);
  });
});

describe('the mirror', () => {
  it('lists the languages and regions of qa/contract/vectors/locale.json, the default region first', () => {
    expect(Object.fromEntries(Object.entries(LANGUAGE_REGIONS).map(([k, v]) => [k, [...v]]))).toEqual(vectors.languageRegions);
  });

  it('has a defaults entry in the vectors for every language-region pair of the table, and for nothing else', () => {
    const pairs = LANGUAGES.flatMap((l) => l.regions.map((region) => `${l.code}-${region}`));
    expect(Object.keys(vectors.defaults).sort()).toEqual(pairs.sort());
  });

  it('is the registry of the app: the same languages, in the same order, with the same status and regions', async () => {
    const front = (await import(FRONT.href)) as { LANGUAGES: { code: string; status: string; regions: string[] }[] };
    expect(front.LANGUAGES.map((l) => ({ code: l.code, status: l.status, regions: [...l.regions] }))).toEqual(
      LANGUAGES.map((l) => ({ code: l.code, status: l.status, regions: [...l.regions] })),
    );
  });
});

describe('a complete language', () => {
  // English, then Polish: the one reviewed language of the shipped table; the rest are drafts, skeletons or only planned
  it('is, today, English and Polish, and no other', () => {
    expect(listLanguages().filter((l) => l.complete).map((l) => l.lang)).toEqual(['en', 'pl']);
    expect(listLanguages()).toEqual(LANGUAGES.map((l) => ({ lang: l.code, regions: [...l.regions], complete: l.code === 'en' || l.code === 'pl' })));
  });

  /** English with one tagged message and one that is safety by its namespace; the status of the language is the one of the shipped table */
  const english: Catalog = {
    'alert.low.title': 'Low',
    'common.days': '{count, plural, one {# day} other {# days}}',
    'mail.magicLink.subject': 'Your link',
    '@mail.magicLink.subject': { description: 'Subject of the sign-in link', tags: ['safety'] },
    'mail.news.subject': 'News',
  };

  it('finds the safety messages: tagged safety, or in alert., telegram. and night.', () => {
    expect([...SAFETY_NAMESPACES]).toEqual(['alert.', 'telegram.', 'night.']);
    expect(safetyKeys(english)).toEqual(['alert.low.title', 'mail.magicLink.subject']);
    expect(safetyKeys({ 'telegram.hello': 'Hi', 'night.report.title': 'Night', 'nsNote.x': 'x' })).toEqual(['telegram.hello', 'night.report.title']);
  });

  it('needs every safety message translated, and the other messages need not be', () => {
    expect(missingSafetyKeys('pl', { en: english, pl: { 'alert.low.title': 'Niski' } })).toEqual(['mail.magicLink.subject']);
    expect(missingSafetyKeys('pl', { en: english, pl: { 'alert.low.title': 'Niski', 'mail.magicLink.subject': 'Twój link' } })).toEqual([]);
    expect(isLanguageComplete('pl', { en: english, pl: { 'alert.low.title': 'Niski' } })).toBe(false);
    expect(isLanguageComplete('pl', { en: english, pl: { 'alert.low.title': 'Niski', 'mail.magicLink.subject': 'Twój link' } })).toBe(true);
  });

  it('is never a language that is not reviewed, however much of it is translated (German stays out until a native speaker has checked it)', () => {
    const all: Catalog = { 'alert.low.title': 'Niedrig', 'mail.magicLink.subject': 'Ihr Link' };
    expect(missingSafetyKeys('de', { en: english, de: all })).toEqual([]);
    expect(isLanguageComplete('de', { en: english, de: all })).toBe(false);
    for (const code of ['cs', 'sk', 'uk', 'es', 'fr', 'nl', 'xx']) expect(isLanguageComplete(code, { en: english, [code]: all }), code).toBe(false);
  });

  it('has an English that is complete by definition, and no safety messages to lack in a catalog set without English', () => {
    expect(isLanguageComplete('en', { en: english })).toBe(true);
    expect(missingSafetyKeys('pl', {})).toEqual([]);
  });
});
