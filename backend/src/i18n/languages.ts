/*
 * The languages the backend knows, from ./catalog/languages.json (a mirror of the app's registry app/src/i18n/languages.ts), and what
 * "complete" means for one: only a complete language is offered for alarms, the bot and e-mails.
 *
 * status says how far a language is:
 *   source    the language the messages are written in (English)
 *   reviewed  every message is translated and the safety messages were checked by a native speaker
 *   draft     translated in part or not checked yet
 *   skeleton  the catalog exists but holds (almost) nothing
 *   planned   announced only: no catalog, English text
 *
 * A language is complete when its status is source or reviewed AND every safety message of the English catalog has a translation.
 * Safety messages are those tagged `safety` in the English metadata, plus everything under alert., telegram. and night. (no tag needed).
 * The alarm texts themselves are not in the catalogs yet: they live in the code in Polish, English and German (alert-lang.ts, owner's decision of
 * 11 Oct 2026 for German alarms before a native speaker checked them); moving them here is step IB3.
 * Formatting (time, numbers) works for every language in the table, complete or not: only the text depends on the catalog.
 */
import manifest from './catalog/languages.json' with { type: 'json' };
import { CATALOGS, isMetaKey, messageOf, type Catalog, type KeyMeta } from './catalogs.js';

export type LanguageStatus = 'source' | 'reviewed' | 'draft' | 'skeleton' | 'planned';

export interface Language {
  readonly code: string;
  readonly status: LanguageStatus;
  /** ISO 3166 alpha-2, upper case; the first one is the default region of the language */
  readonly regions: readonly [string, ...string[]];
}

export const LANGUAGES: readonly Language[] = manifest.languages as unknown as Language[];

/** the language the messages are written in; every other language falls back to it */
export const SOURCE_LANG = 'en';

/** language -> its regions, the default first: the table qa/contract/vectors/locale.json shares with the app */
export const LANGUAGE_REGIONS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(LANGUAGES.map((l) => [l.code, l.regions]));

export function languageOf(code: unknown): Language | undefined {
  return LANGUAGES.find((l) => l.code === code);
}

export const isLanguageCode = (code: unknown): code is string => languageOf(code) !== undefined;

/** the region a bare language gets: `pl` is `pl-PL`, `en` is `en-GB` */
export const defaultRegion = (code: string): string | undefined => languageOf(code)?.regions[0];

/** Safety messages are never left to chance: these namespaces are safety by default, whatever the metadata says. */
export const SAFETY_NAMESPACES = ['alert.', 'telegram.', 'night.'] as const;

const metaOf = (catalog: Catalog, key: string): KeyMeta | undefined => {
  const meta = catalog[`@${key}`];
  return typeof meta === 'object' ? meta : undefined;
};

/** The keys of the source catalog that carry a safety message: tagged `safety`, or in a safety namespace. */
export function safetyKeys(source: Catalog): string[] {
  return Object.keys(source).filter(
    (key) => !isMetaKey(key) && (SAFETY_NAMESPACES.some((ns) => key.startsWith(ns)) || metaOf(source, key)?.tags?.includes('safety') === true),
  );
}

/** Safety messages the language has no translation for (empty = all there). */
export function missingSafetyKeys(code: string, catalogs: Readonly<Record<string, Catalog>> = CATALOGS): string[] {
  const own = catalogs[code];
  return safetyKeys(catalogs[SOURCE_LANG] ?? {}).filter((key) => messageOf(own, key) === undefined);
}

export function isLanguageComplete(code: string, catalogs: Readonly<Record<string, Catalog>> = CATALOGS): boolean {
  const language = languageOf(code);
  if (!language || (language.status !== 'source' && language.status !== 'reviewed')) return false;
  return missingSafetyKeys(code, catalogs).length === 0;
}

/** Every language with its regions and whether it is complete: the list the language pickers of the API are built from. */
export function listLanguages(catalogs: Readonly<Record<string, Catalog>> = CATALOGS): { lang: string; regions: string[]; complete: boolean }[] {
  return LANGUAGES.map((l) => ({ lang: l.code, regions: [...l.regions], complete: isLanguageComplete(l.code, catalogs) }));
}
