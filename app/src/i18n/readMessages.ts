import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// explicit extension on purpose: plain Node (the Vite config, build tools) loads this file too, not only Vite
import { SOURCE_LANG } from './languages.ts';

/** key → message; the text is ICU MessageFormat (`{name}` placeholders) whichever catalog it came from */
export type Messages = Record<string, string>;

export interface ReadMessagesOptions {
  /**
   * true: a key the language lacks gets the English text – what a build ships, one fallback language instead of PL and EN mixed.
   * false: only what the language really has – the publication gate compares this with English to see whether a language is finished.
   * No default: the two answers mean opposite things, so every caller says which one it wants.
   */
  fallback: boolean;
  /** directory that holds `locales/` and `messages/`; the default is this file's own directory (app/src/i18n) */
  dir?: string;
}

const I18N_DIR = dirname(fileURLToPath(import.meta.url));

/** the code becomes part of a file name, so only plain language codes pass (`pl`, `cs`), never a path */
const LANGUAGE_CODE = /^[a-z]{2,3}$/;

/** the old catalogs use i18next's `{{name}}`; they hold plain names only (no formats, no dotted names), so nothing else has to be handled */
const LEGACY_PLACEHOLDER = /\{\{\s*(\w+)\s*\}\}/g;

function readCatalog(file: string): Messages | null {
  if (!existsSync(file)) return null;
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${file}: ${(error as Error).message}`, { cause: error });
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`${file}: expected a flat JSON object of messages`);
  const messages: Messages = {};
  for (const [key, value] of Object.entries(data)) {
    // `@key` entries sit beside the English keys and carry the translator's notes (description, variables, limits), not text
    if (key.startsWith('@')) continue;
    if (typeof value !== 'string') throw new Error(`${file}: "${key}" is not a string`);
    messages[key] = value;
  }
  return messages;
}

/** the new catalogs live in messages/<area>/<language>.json; the areas are read in name order so the result never depends on the file system */
function areasOf(dir: string): string[] {
  const root = join(dir, 'messages');
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
}

function readOwn(lang: string, dir: string): Messages {
  const messages: Messages = {};
  for (const [key, text] of Object.entries(readCatalog(join(dir, 'locales', `${lang}.json`)) ?? {})) {
    messages[key] = text.replace(LEGACY_PLACEHOLDER, '{$1}');
  }
  const areaOf = new Map<string, string>();
  for (const area of areasOf(dir)) {
    for (const [key, text] of Object.entries(readCatalog(join(dir, 'messages', area, `${lang}.json`)) ?? {})) {
      const other = areaOf.get(key);
      if (other !== undefined) throw new Error(`"${key}" is defined in messages/${other} and in messages/${area} (${lang})`);
      areaOf.set(key, area);
      // a key moved into messages/ wins over its old copy in locales/
      messages[key] = text;
    }
  }
  return messages;
}

/**
 * All messages of one language: the old flat catalog (locales/<lang>.json, `{{x}}` turned into `{x}`) plus every messages/<area>/<lang>.json,
 * without the `@key` notes. Plain Node, no Vite: the build plugins and the site generator read through this one function.
 * A language without any catalog has no messages of its own.
 */
export function readMessages(lang: string, { fallback, dir = I18N_DIR }: ReadMessagesOptions): Messages {
  if (!LANGUAGE_CODE.test(lang)) throw new Error(`readMessages: "${lang}" is not a language code`);
  const own = readOwn(lang, dir);
  if (!fallback || lang === SOURCE_LANG) return own;
  return { ...readOwn(SOURCE_LANG, dir), ...own };
}
