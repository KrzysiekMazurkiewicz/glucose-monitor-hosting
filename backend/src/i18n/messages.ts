/*
 * msg(): the one way a message from a catalog becomes text.
 *
 *   msg(loc, 'common.days', { count: 3 })                       -> "3 dni" for a Polish recipient
 *   msg(loc, 'alert.low.body', { name }, { channel: 'telegram' }) -> Telegram HTML, every value escaped
 *
 * It NEVER throws: a message is part of an alarm, and an alarm that fails to compose is worse than one with the wrong language.
 *   1. the text in the language of the recipient;
 *   2. when that is missing, or fails to format, the English text, formatted by the rules of ENGLISH: the plural of "one {# day} other
 *      {# days}" must not be read by the rules of Ukrainian ("21 day");
 *   3. when English is missing or fails too, a placeholder that is plainly an error: `[i18n:key] Ola 4,1`, carrying the plain values.
 * Every step is counted (msgCounters) and a problem is reported once per message and language: a missing translation of a language that
 * claims to be complete, a message that does not parse or format, a key that is in no catalog. A skeleton language falling back to English
 * is normal and silent (it is only counted).
 *
 * Parsing a message is the slow part (20 to 50 times the cost of formatting it), so every parsed message is kept, per locale tag,
 * language and key. The catalogs do not change while the process runs.
 *
 * The parameters are data, never ICU and never markup: a value that looks like `{x}` or `<b>` is written as it is (text) or escaped
 * (telegram, email). Numbers, times and units go in as finished strings (format.ts); ICU does the grammar: plural, select, and the two tags
 * `<b>` and `<i>`. msg() adds `brand`, `market` and the `term_*` of the glossary to every message; a parameter of the same name wins.
 */
import { IntlMessageFormat } from 'intl-messageformat';
import { DEFAULT_BRAND } from '../config.js';
import { CATALOGS, messageOf, type Catalog } from './catalogs.js';
import { GLOSSARY, resolveTerms, type Glossary } from './glossary.js';
import { defaultRegion, languageOf, SOURCE_LANG } from './languages.js';
import { normalizeLocaleTag } from './locale.js';

/**
 * text      plain text, the tags dropped (an e-mail subject, an SMS, a Nightscout note)
 * telegram  the HTML subset of Telegram: `<b>`, `<i>`; `&`, `<` and `>` in text and values escaped
 * email     HTML for the body of an e-mail: the same tags, quotes escaped as well
 */
export type Channel = 'text' | 'telegram' | 'email';

export type MsgParam = string | number | boolean | Date | null | undefined;
export type MsgParams = Readonly<Record<string, MsgParam>>;

/** What msg() needs of a locale: a ResolvedLocale is one. Anything else is repaired: an unknown language is English. */
export interface MsgLocale {
  readonly tag: string;
  readonly lang: string;
  readonly region?: string;
}

export interface MsgOptions {
  channel?: Channel;
  /** the market the terms and the `{market}` selects are resolved for (ISO 3166 alpha-2, upper case); default: the region of the locale, else `default` */
  market?: string | null;
  /** default: the brand of the product */
  brand?: string;
}

export type MsgProblemKind = 'format-error' | 'missing-key' | 'missing-translation';

export interface MsgProblem {
  kind: MsgProblemKind;
  key: string;
  lang: string;
  tag: string;
  error?: string;
}

export type MsgReporter = (problem: MsgProblem) => void;

export interface MsgCounters {
  /** served in English although another language was asked for (a missing translation or a broken one) */
  fallbackEn: number;
  /** a catalog message that did not parse or did not format */
  formatError: number;
  /** a key that is in no catalog */
  missingKey: number;
  /** a placeholder went out instead of a text: the numbers to alarm on */
  placeholder: number;
}

export interface Messenger {
  msg(loc: MsgLocale | null | undefined, key: string, params?: MsgParams, opts?: MsgOptions): string;
  counters(): Readonly<MsgCounters>;
  /** How many messages are parsed and kept (a broken one counts: its error is kept, not parsed again). */
  cacheSize(): number;
  /** Replaces where problems go (default: one JSON line on stderr per message and language). */
  setReporter(reporter: MsgReporter): void;
  /** Forgets the parsed messages, the counters and what was reported already. For tests. */
  reset(): void;
}

// ---------------------------------------------------------------------------------------------------------- escaping

/** The output of a tag in an HTML channel. A class, so that a parameter value can never pass for one. */
class Html {
  constructor(readonly html: string) {}
}

const escapeTelegram = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeEmail = (s: string) => escapeTelegram(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const ESCAPE: Record<Channel, (s: string) => string> = { text: (s) => s, telegram: escapeTelegram, email: escapeEmail };

const chunkText = (chunk: unknown, escape: (s: string) => string) => (chunk instanceof Html ? chunk.html : escape(String(chunk)));
const wrap = (tag: string, escape: (s: string) => string) => (chunks: unknown[]) => new Html(`<${tag}>${chunks.map((c) => chunkText(c, escape)).join('')}</${tag}>`);
const strip = (chunks: unknown[]) => chunks.map((c) => String(c)).join('');

/** the functions the tags of a message are formatted with, per channel */
const TAGS: Record<Channel, Record<string, (chunks: unknown[]) => unknown>> = {
  text: { b: strip, i: strip },
  telegram: { b: wrap('b', escapeTelegram), i: wrap('i', escapeTelegram) },
  email: { b: wrap('b', escapeEmail), i: wrap('i', escapeEmail) },
};

// ----------------------------------------------------------------------------------------------------------- helpers

/** the shape of the ICU syntax tree that msg() reads: just enough to find the plural arguments */
interface AstNode {
  type: number;
  value?: string;
  options?: Record<string, { value: AstNode[] }>;
  children?: AstNode[];
}
const AST_PLURAL = 6;

function pluralArguments(nodes: readonly AstNode[], found = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type === AST_PLURAL && node.value) found.add(node.value);
    for (const option of Object.values(node.options ?? {})) pluralArguments(option.value, found);
    if (node.children) pluralArguments(node.children, found);
  }
  return found;
}

interface Parsed {
  format: IntlMessageFormat;
  /** the arguments the message reads as a count: they must be finite numbers, or "NaN minutes" would go out as if it were a text */
  pluralArgs: readonly string[];
}

/** what the cache holds for a message: the parsed message, or the error it failed with (a broken message is not parsed again on every alarm) */
type Cached = Parsed | { error: unknown };

/** a parameter value msg() lets through: text, numbers, booleans and valid dates; objects, symbols and functions are not message values */
function cleanValue(value: unknown): MsgParam {
  switch (typeof value) {
    case 'string':
    case 'number':
    case 'boolean':
      return value;
    case 'bigint':
      return Number(value);
    case 'object':
      return value instanceof Date && !Number.isNaN(value.getTime()) ? value : value === null ? null : undefined;
    default:
      return undefined;
  }
}

/** `MissingValueError: The intl string context variable "name" was not provided ...`: the class name says more than `error.name`, which is `Error` for the errors of the formatter */
const explain = (error: unknown) => (error instanceof Error ? `${error.constructor.name}: ${error.message.split('\n')[0]}` : String(error)).slice(0, 300);

const defaultTag = (lang: string) => `${lang}-${defaultRegion(lang)}`;

/** a key as text for a report, whatever it is: a caller bug (a symbol, an object) must not stop the report, nor the message */
function keyLabel(key: unknown): string {
  try {
    return String(key);
  } catch {
    return '?';
  }
}

/** The language of the text and the tag it is formatted with: a language we do not know is English, a tag of another language is replaced. */
function textLocale(loc: MsgLocale | null | undefined): { lang: string; tag: string } {
  const lang = typeof loc?.lang === 'string' && languageOf(loc.lang) ? loc.lang : SOURCE_LANG;
  const tag = normalizeLocaleTag(loc?.tag);
  return { lang, tag: tag !== null && tag.startsWith(`${lang}-`) ? tag : defaultTag(lang) };
}

const MAX_REPORTED = 1000;
const MAX_TERM_SETS = 256;

const consoleReporter: MsgReporter = (problem) => {
  const { kind, key, lang, tag, error } = problem;
  const line = JSON.stringify({ level: kind === 'missing-translation' ? 'warn' : 'error', msg: 'i18n message problem', kind, key, lang, tag, ...(error ? { err: error } : {}) });
  if (kind === 'missing-translation') console.warn(line);
  else console.error(line);
};

// ----------------------------------------------------------------------------------------------------------- factory

export function createMessenger(config: { catalogs: Readonly<Record<string, Catalog>>; glossary?: Glossary; reporter?: MsgReporter }): Messenger {
  const catalogs = config.catalogs;
  const glossary = config.glossary ?? GLOSSARY;
  let reporter: MsgReporter = config.reporter ?? consoleReporter;
  const parsed = new Map<string, Cached>();
  const termSets = new Map<string, Record<string, string>>();
  const reported = new Set<string>();
  const counts: MsgCounters = { fallbackEn: 0, formatError: 0, missingKey: 0, placeholder: 0 };

  /** counts every problem, tells the reporter about each distinct one once; a broken reporter must not break an alarm */
  function problem(kind: MsgProblemKind, key: string, lang: string, tag: string, error?: string): void {
    const id = `${kind}|${lang}|${key}`;
    if (reported.has(id)) return;
    if (reported.size >= MAX_REPORTED) reported.clear();
    reported.add(id);
    try {
      reporter({ kind, key, lang, tag, ...(error === undefined ? {} : { error }) });
    } catch {
      // nothing to do: the message still goes out
    }
  }

  function termsFor(market: string, lang: string): Record<string, string> {
    const id = `${market}|${lang}`;
    let set = termSets.get(id);
    if (!set) {
      if (termSets.size >= MAX_TERM_SETS) termSets.clear();
      set = resolveTerms(market, lang, glossary);
      termSets.set(id, set);
    }
    return set;
  }

  function parse(text: string, tag: string, lang: string, key: string): Parsed {
    const id = `${tag}|${lang}|${key}`;
    let known = parsed.get(id);
    if (!known) {
      try {
        const format = new IntlMessageFormat(text, tag); // SyntaxError for a broken message, RangeError for a tag Intl refuses
        known = { format, pluralArgs: [...pluralArguments(format.getAst() as unknown as AstNode[])] };
      } catch (error) {
        known = { error };
      }
      parsed.set(id, known);
    }
    if ('error' in known) throw known.error;
    return known;
  }

  function render(text: string, tag: string, lang: string, key: string, vars: Record<string, unknown>, channel: Channel): string {
    const { format, pluralArgs } = parse(text, tag, lang, key);
    for (const name of pluralArgs) {
      const value = vars[name];
      if (name in vars && (typeof value !== 'number' || !Number.isFinite(value))) throw new TypeError(`plural argument "${name}" is not a finite number`);
    }
    const values = Object.assign(Object.create(null), vars, TAGS[channel]) as Record<string, never>;
    const escape = ESCAPE[channel];
    let out = '';
    for (const part of format.formatToParts<unknown>(values)) out += part.value instanceof Html ? part.value.html : escape(String(part.value));
    return out;
  }

  /** a text that is plainly an error and still carries the facts: `[i18n:alert.low.body] Ola 4,1 mmol/L` */
  function placeholder(key: unknown, params: unknown, channel: Channel): string {
    counts.placeholder += 1;
    let values = '';
    try {
      const bag = params as Record<string, unknown> | null | undefined;
      values = bag ? Object.keys(bag).map((k) => bag[k]).filter((v) => typeof v === 'string' || typeof v === 'number').join(' ') : '';
    } catch {
      // a parameter bag that cannot even be read: the key alone will do
    }
    const label = keyLabel(key);
    return ESCAPE[channel](values ? `[i18n:${label}] ${values}` : `[i18n:${label}]`);
  }

  function run(loc: MsgLocale | null | undefined, key: string, params: MsgParams | undefined, opts: MsgOptions | undefined, channel: Channel): string {
    const want = textLocale(loc);
    const label = typeof key === 'string' ? key : keyLabel(key);
    const market = opts?.market ?? (typeof loc?.region === 'string' && loc.region ? loc.region : 'default');
    const candidates = want.lang === SOURCE_LANG ? [want] : [want, { lang: SOURCE_LANG, tag: defaultTag(SOURCE_LANG) }];
    const clean: Record<string, unknown> = Object.create(null);
    for (const name of Object.keys(params ?? {})) clean[name] = cleanValue((params as Record<string, unknown>)[name]);

    const textOf = (lang: string) => (typeof key === 'string' ? messageOf(catalogs[lang], key) : undefined);

    let untranslated = false;
    for (const [index, candidate] of candidates.entries()) {
      const text = textOf(candidate.lang);
      if (text === undefined) {
        untranslated ||= index === 0;
        continue;
      }
      // English has the text and the language asked for does not: a gap, but only a mistake in a language that claims to be complete
      if (index > 0 && untranslated && languageOf(want.lang)?.status === 'reviewed') problem('missing-translation', label, want.lang, want.tag);
      const vars = Object.assign(Object.create(null), { brand: opts?.brand ?? DEFAULT_BRAND, market }, termsFor(market, candidate.lang), clean) as Record<string, unknown>;
      try {
        const out = render(text, candidate.tag, candidate.lang, key, vars, channel);
        if (index > 0) counts.fallbackEn += 1;
        return out;
      } catch (error) {
        counts.formatError += 1;
        problem('format-error', label, candidate.lang, candidate.tag, explain(error));
      }
    }
    if (textOf(SOURCE_LANG) === undefined) {
      counts.missingKey += 1;
      problem('missing-key', label, want.lang, want.tag);
    }
    return placeholder(key, params, channel);
  }

  return {
    msg(loc, key, params, opts) {
      let channel: Channel = 'text';
      try {
        channel = opts?.channel === 'telegram' || opts?.channel === 'email' ? opts.channel : 'text';
        return run(loc, key, params, opts, channel);
      } catch {
        return placeholder(key, undefined, channel); // only a hostile argument (a getter that throws) gets here
      }
    },
    counters: () => ({ ...counts }),
    cacheSize: () => parsed.size,
    setReporter(next) {
      reporter = next;
    },
    reset() {
      parsed.clear();
      termSets.clear();
      reported.clear();
      counts.fallbackEn = counts.formatError = counts.missingKey = counts.placeholder = 0;
    },
  };
}

// ------------------------------------------------------------------------------------------------------- the bundled one

/** the messenger of the product: the bundled catalogs and glossary */
const bundled = createMessenger({ catalogs: CATALOGS });

export const msg = bundled.msg;
export const msgCounters = bundled.counters;
export const setMsgReporter = bundled.setReporter;
export const resetMessenger = bundled.reset;
