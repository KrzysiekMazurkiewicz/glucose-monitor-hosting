import { IntlMessageFormat } from 'intl-messageformat';
import type { Catalog, KeyMeta } from '../../src/i18n/catalogs.js';
import { isMetaKey, messageKeys } from '../../src/i18n/catalogs.js';
import type { Language } from '../../src/i18n/languages.js';
import { createMessenger, type MsgProblem } from '../../src/i18n/messages.js';

/*
 * The guard of the message catalogs (test/unit/i18n-catalogs.test.ts runs it on the real ones; the same test plants violations to prove
 * that each check can fail). A catalog is a flat JSON object, key -> ICU message; English is the source and carries `@key` metadata.
 *
 * What it checks, per language:
 *   files      every language of the table except `planned` has a catalog, and no catalog is without a language
 *   keys       lowerCamel segments joined by dots in a known namespace, no empty text, sorted, every key also in English (no orphans),
 *              a language with status `reviewed` has every English key
 *   syntax     every message parses (tags included: a `<` before a letter is a tag), has no legacy `{{x}}`, no `{x, number}`, `{x, date}`,
 *              `{x, time}` (numbers and times go in as finished strings), only the tags <b> and <i>
 *   variables  the arguments and the tags of a translation are those of the English message (`brand`, `market` and `term_*` come from msg()
 *              and may appear anywhere), every plural has the categories its language needs (pl, cs, sk, uk: one few many other)
 *   metadata   `@key` only in English, for an existing key, with a description, a known placement and tags, and variables that are
 *              the arguments of the message, each with an example. Mandatory only with `requireMeta` (the shared checker of the
 *              app will make it so); where present it must be right
 *   smoke      every message renders in every channel for a range of counts without a single problem report, a fallback to English or a
 *              leftover brace, and within its maxLength
 *
 * Placement limits (Telegram 4096 characters, a toast 200) and the rest of the shared checker come with tools/i18n.
 */

export const NAMESPACES = ['alert', 'telegram', 'night', 'mail', 'common', 'nsNote'] as const;
const PLACEMENTS = new Set(['button', 'heading', 'label', 'aria', 'toast', 'email-subject', 'email-body', 'telegram', 'telegram-toast', 'telegram-button', 'error', 'hint', 'legal', 'ns-note', 'sms']);
const TAGS = new Set(['safety', 'legal', 'billing', 'marketing']);
const MARKUP = new Set(['b', 'i']);
const KEY_PATTERN = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/;
/** counts a message is rendered with: the plural categories of pl, cs, sk, uk (one, few, many, other) and the awkward ones (0, 21, 1.5) */
const COUNTS = [0, 1, 2, 3, 4, 5, 11, 12, 21, 22, 25, 100, 1.5];
/** the order CLDR names the plural categories in: the engine returns them in an order of its own, and the messages must read the same everywhere */
const CATEGORY_ORDER = ['zero', 'one', 'two', 'few', 'many', 'other'];
const CHANNELS = ['text', 'telegram', 'email'] as const;

export interface CheckOptions {
  requireMeta?: boolean;
}

// the node kinds of the ICU syntax tree (TYPE of @formatjs/icu-messageformat-parser)
const KIND = { argument: 1, number: 2, date: 3, time: 4, select: 5, plural: 6, tag: 8 } as const;
interface AstNode {
  type: number;
  value?: string;
  options?: Record<string, { value: AstNode[] }>;
  children?: AstNode[];
  pluralType?: string;
}

interface Analysis {
  args: Set<string>;
  tags: Set<string>;
  plurals: { arg: string; ordinal: boolean; options: string[] }[];
  forbidden: string[];
}

/** supplied by msg() itself: the brand, the market and the terms of the glossary */
const ambient = (name: string) => name === 'brand' || name === 'market' || name.startsWith('term_');

function walk(nodes: readonly AstNode[], out: Analysis): void {
  for (const node of nodes) {
    if (node.type === KIND.tag) out.tags.add(node.value ?? '');
    else if (node.type === KIND.number || node.type === KIND.date || node.type === KIND.time) out.forbidden.push(node.value ?? '');
    if (node.type === KIND.plural) out.plurals.push({ arg: node.value ?? '', ordinal: node.pluralType === 'ordinal', options: Object.keys(node.options ?? {}) });
    if (node.value && node.type >= KIND.argument && node.type <= KIND.plural) out.args.add(node.value);
    for (const option of Object.values(node.options ?? {})) walk(option.value, out);
    if (node.children) walk(node.children, out);
  }
}

/** The arguments, tags and plurals of a message; the error text when it does not parse. */
export function analyze(text: string): Analysis | string {
  try {
    const out: Analysis = { args: new Set(), tags: new Set(), plurals: [], forbidden: [] };
    walk(new IntlMessageFormat(text, 'en').getAst() as unknown as AstNode[], out);
    return out;
  } catch (error) {
    return (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? 'does not parse';
  }
}

const sorted = (set: Iterable<string>) => [...set].sort();
const own = (set: Set<string>) => new Set(sorted(set).filter((name) => !ambient(name)));

/** the values a message is rendered with: the examples of its metadata, else a made-up word; counts for every plural argument */
function sampleValues(analysis: Analysis, meta: KeyMeta | undefined, count: number): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  // brand and market come from msg(); a term is passed too, because the glossary of the shipped skeleton has none
  for (const arg of analysis.args) if (arg !== 'brand' && arg !== 'market') values[arg] = meta?.variables?.[arg]?.example ?? (arg.startsWith('term_') ? 'Term' : 'Sample');
  for (const plural of analysis.plurals) values[plural.arg] = count;
  return values;
}

export function checkCatalogs(input: { catalogs: Readonly<Record<string, Catalog>>; languages: readonly Language[]; options?: CheckOptions }): string[] {
  const { catalogs, languages, options = {} } = input;
  const problems: string[] = [];
  const add = (language: string, key: string | null, text: string) => problems.push(key === null ? `${language}: ${text}` : `${language}: ${key}: ${text}`);
  const english = catalogs.en ?? {};
  const englishAnalysis = new Map<string, Analysis | string>(messageKeys(english).map((key) => [key, analyze(String(english[key]))]));

  // ---- files
  for (const language of languages) {
    if (language.status === 'planned' && catalogs[language.code]) add(language.code, null, 'is only planned but has a catalog');
    if (language.status !== 'planned' && !catalogs[language.code]) add(language.code, null, `has status ${language.status} but no catalog`);
  }
  for (const code of Object.keys(catalogs)) if (!languages.some((l) => l.code === code)) add(code, null, 'has a catalog but is not in languages.json');

  for (const language of languages) {
    const catalog = catalogs[language.code];
    if (!catalog) continue;
    const code = language.code;
    const keys = messageKeys(catalog);

    // ---- keys
    for (const key of Object.keys(catalog)) {
      const plain = isMetaKey(key) ? key.slice(1) : key;
      if (!KEY_PATTERN.test(plain) || !(NAMESPACES as readonly string[]).includes(plain.split('.')[0] ?? '')) add(code, key, `is not a key: lowerCamel segments joined by dots, the first one of ${NAMESPACES.join(', ')}`);
    }
    const order = keys.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).flatMap((key) => (`@${key}` in catalog ? [key, `@${key}`] : [key]));
    if (Object.keys(catalog).join('\n') !== order.join('\n')) add(code, null, 'keys are not sorted (plain code unit order, an `@key` entry right after its key)');
    for (const key of keys) {
      if (typeof catalog[key] !== 'string') add(code, key, 'is not a string');
      else if (catalog[key].trim() === '') add(code, key, 'is empty');
      else if (code !== 'en' && !(key in english)) add(code, key, 'is not in the English catalog (an orphan)');
    }
    if (language.status === 'reviewed') for (const key of messageKeys(english)) if (!(key in catalog)) add(code, key, 'is missing, and the language is reviewed (no English fallback allowed)');

    // ---- metadata
    for (const key of Object.keys(catalog).filter(isMetaKey)) {
      const base = key.slice(1);
      const meta = catalog[key];
      if (code !== 'en') add(code, key, 'metadata belongs in the English catalog only');
      else if (typeof meta !== 'object' || meta === null) add(code, key, 'is not an object');
      else {
        if (!(base in english) || typeof english[base] !== 'string') add(code, key, `describes ${base}, which is not a message`);
        if (typeof meta.description !== 'string' || meta.description.trim() === '') add(code, key, 'has no description');
        if (meta.placement !== undefined && !PLACEMENTS.has(meta.placement)) add(code, key, `placement "${meta.placement}" is not one of ${[...PLACEMENTS].join(', ')}`);
        for (const tag of meta.tags ?? []) if (!TAGS.has(tag)) add(code, key, `tag "${tag}" is not one of ${[...TAGS].join(', ')}`);
        const analysis = englishAnalysis.get(base);
        if (meta.variables && analysis && typeof analysis !== 'string') {
          const declared = sorted(Object.keys(meta.variables));
          if (declared.join() !== sorted(own(analysis.args)).join()) add(code, key, `declares the variables ${declared.join(', ') || '(none)'} but the message uses ${sorted(own(analysis.args)).join(', ') || '(none)'}`);
          for (const [name, variable] of Object.entries(meta.variables)) if (variable.example === undefined) add(code, key, `variable ${name} has no example`);
        }
      }
    }
    if (options.requireMeta && code === 'en') {
      for (const key of keys) {
        const meta = catalog[`@${key}`];
        if (typeof meta !== 'object') add(code, key, 'has no @key metadata');
        else if (messageHasVariables(englishAnalysis.get(key)) && !meta.variables) add(code, key, 'uses variables but its metadata declares none');
      }
    }

    // ---- syntax, variables, plural categories
    for (const key of keys) {
      const text = catalog[key];
      if (typeof text !== 'string' || text.trim() === '') continue;
      if (text.includes('{{')) add(code, key, 'contains {{ (the old interpolation): write {name}');
      const analysis = code === 'en' ? englishAnalysis.get(key) : analyze(text);
      if (typeof analysis === 'string') {
        add(code, key, `does not parse: ${analysis}`);
        continue;
      }
      if (analysis === undefined) continue;
      for (const name of analysis.forbidden) add(code, key, `uses {${name}, number|date|time}: pass a finished string instead`);
      for (const tag of analysis.tags) if (!MARKUP.has(tag)) add(code, key, `uses the tag <${tag}>: only ${[...MARKUP].map((t) => `<${t}>`).join(' and ')} are allowed`);
      for (const plural of analysis.plurals) {
        const needed = new Intl.PluralRules(code, { type: plural.ordinal ? 'ordinal' : 'cardinal' }).resolvedOptions().pluralCategories.slice().sort((a, b) => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b));
        const lacking = needed.filter((category) => !plural.options.includes(category));
        if (lacking.length) add(code, key, `plural {${plural.arg}} lacks ${lacking.join(', ')} (${code} needs ${needed.join(', ')})`);
      }
      const source = englishAnalysis.get(key);
      if (code !== 'en' && source && typeof source !== 'string') {
        const mine = sorted(own(analysis.args)).join();
        const theirs = sorted(own(source.args)).join();
        if (mine !== theirs) add(code, key, `uses the variables {${mine}} but English uses {${theirs}}`);
        if (sorted(analysis.tags).join() !== sorted(source.tags).join()) add(code, key, `uses the tags <${sorted(analysis.tags).join('>, <')}> but English uses <${sorted(source.tags).join('>, <')}>`);
      }
    }

    // ---- smoke: render every message of the language itself, with no fallback and no report
    const reports: MsgProblem[] = [];
    const messenger = createMessenger({ catalogs, reporter: (p) => reports.push(p) });
    const locale = { tag: `${code}-${language.regions[0]}`, lang: code };
    for (const key of keys) {
      const own = code === 'en' ? englishAnalysis.get(key) : analyze(String(catalog[key]));
      if (typeof own === 'string' || own === undefined) continue; // reported above
      const source = englishAnalysis.get(key);
      const meta = typeof english[`@${key}`] === 'object' ? (english[`@${key}`] as KeyMeta) : undefined;
      // the caller passes what English declares; a translation that wants more (a term) is given that too
      const names: Analysis = { ...own, args: new Set([...own.args, ...(typeof source === 'object' ? source.args : [])]) };
      let failure: string | null = null;
      for (const count of COUNTS) {
        for (const channel of CHANNELS) {
          const out = messenger.msg(locale, key, sampleValues(names, meta, count), { channel });
          if (/\[i18n:/.test(out)) failure ??= `did not render (${channel}, count ${count}): ${out}`;
          else if (channel === 'text' && /\{\w+\}|<\/?[bi]>/.test(out)) failure ??= `leaves a placeholder or a tag in the text (count ${count}): ${out}`;
          else if (meta?.maxLength !== undefined && channel === 'text' && out.length > meta.maxLength) failure ??= `is ${out.length} characters with its examples (count ${count}), over maxLength ${meta.maxLength}`;
        }
      }
      if (failure) add(code, key, failure);
    }
    for (const report of reports.filter((r) => r.kind !== 'missing-translation')) add(code, report.key, `reported ${report.kind}: ${report.error ?? ''}`);
    if (messenger.counters().fallbackEn > 0) add(code, null, 'a message fell back to English while it was rendered with its own catalog');
  }
  return [...new Set(problems)];
}

function messageHasVariables(analysis: Analysis | string | undefined): boolean {
  return typeof analysis === 'object' && own(analysis.args).size > 0;
}
