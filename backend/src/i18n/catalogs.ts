/*
 * The message catalogs, loaded once. One flat JSON file per language in ./catalog: key -> ICU message, nothing else.
 * English is the source: every other language is measured against it and falls back to it (see messages.ts).
 *
 * Next to a key the English file may carry `@key`, a metadata entry for the translator (description, where the text is used, the
 * variables with an example each, tags such as `safety`). Entries starting with `@` are never messages: msg() ignores them, the other
 * languages do not have them, and test/unit/i18n-catalogs.test.ts checks them against the message.
 *
 * The JSON is imported with an import attribute: tsc copies it to dist and Node 24 loads it without flags, so the Dockerfiles need no change.
 */
import cs from './catalog/cs.json' with { type: 'json' };
import de from './catalog/de.json' with { type: 'json' };
import en from './catalog/en.json' with { type: 'json' };
import pl from './catalog/pl.json' with { type: 'json' };
import sk from './catalog/sk.json' with { type: 'json' };
import uk from './catalog/uk.json' with { type: 'json' };

/** What the English file says about one message, for the translator and for the checks. All optional here; the test says what is required. */
export interface KeyMeta {
  description?: string;
  /** where the text shows up: label, button, telegram, email-subject, ... (the allowed values are the test's business) */
  placement?: string;
  maxLength?: number;
  /** variable name -> what it is and an example value (the example is what the render smoke test passes) */
  variables?: Record<string, { description?: string; example?: string | number }>;
  tone?: string;
  /** safety, legal, billing, marketing */
  tags?: string[];
  note?: string;
}

export type Catalog = Readonly<Record<string, string | KeyMeta>>;

/** language code -> catalog. A language without a file here (status `planned`) has no entry and falls back to English. */
export const CATALOGS: Readonly<Record<string, Catalog>> = { en, pl, de, cs, sk, uk };

export const isMetaKey = (key: string): boolean => key.startsWith('@');

/**
 * The message text of a key, or undefined: absent, a metadata entry, an inherited property such as `constructor`, or blank. A blank text
 * is as good as a missing one: an alarm with an empty body is worse than the English one.
 */
export function messageOf(catalog: Catalog | undefined, key: string): string | undefined {
  if (!catalog || isMetaKey(key) || !Object.hasOwn(catalog, key)) return undefined;
  const text = catalog[key];
  return typeof text === 'string' && text.trim() !== '' ? text : undefined;
}

/** The message keys of a catalog (metadata entries left out), in file order. */
export const messageKeys = (catalog: Catalog): string[] => Object.keys(catalog).filter((key) => !isMetaKey(key));
