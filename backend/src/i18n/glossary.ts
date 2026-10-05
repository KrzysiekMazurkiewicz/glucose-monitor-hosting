/*
 * The glossary: terms that are not the same in every market (HbA1c or A1C, the order the devices are named in), as pure data.
 * It reaches a message as the arguments `{term_<id>}`: msg() adds them to every message it renders, in the market of the recipient.
 *
 * glossary.json is the backend copy of the glossary of the app (app/src/i18n/glossary.json); the two must stay equal, and the data and
 * the test that keeps them equal come with the glossary of the site. This file is the structure and the resolver only: the copy is
 * an empty skeleton until the first message that needs a term, so nothing here depends on a market yet.
 *
 * A term has a text per language under `default` and, where a market says it differently, under `byMarket` (ISO 3166 alpha-2, upper case).
 * `note` is the context for the translator, in English. `en` must always be there: it is the last resort of the chain.
 */
import glossary from './glossary.json' with { type: 'json' };

/** a text per language code; `en` is required in `default`, optional in a market */
export type LocalizedText = Readonly<Record<string, string>>;

export interface TermEntry {
  readonly note: string;
  readonly default: LocalizedText;
  readonly byMarket?: Readonly<Record<string, LocalizedText>>;
}

export interface Glossary {
  readonly terms: Readonly<Record<string, TermEntry>>;
  /** the order devices are listed in per market: not used by messages yet */
  readonly lineups: Readonly<Record<string, unknown>>;
  /** the names of the documents of a school or a clinic per market: not used by messages yet */
  readonly docs: Readonly<Record<string, unknown>>;
}

export const GLOSSARY: Glossary = glossary;

/** a message argument for term `a1c` is `{term_a1c}` */
export const TERM_ARGUMENT_PREFIX = 'term_';

const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * The text of one term for a market and a language, or undefined when the entry has none. The chain: the market in the language, the
 * language, the market in English, English. A recipient therefore never gets a term in the wrong language, and a market that has no
 * word of its own for a term gets the default one.
 */
export function resolveTerm(entry: TermEntry, market: string | null | undefined, language: string): string | undefined {
  const inMarket = market ? own(entry.byMarket, market) : undefined;
  return own(inMarket, language) ?? own(entry.default, language) ?? own(inMarket, 'en') ?? own(entry.default, 'en');
}

/** The `term_*` arguments for a market and a language: every term of the glossary that resolves to a text. `market` null or `default` = no market. */
export function resolveTerms(market: string | null | undefined, language: string, source: Glossary = GLOSSARY): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, entry] of Object.entries(source.terms)) {
    const text = resolveTerm(entry, market, language);
    if (text !== undefined) out[`${TERM_ARGUMENT_PREFIX}${id}`] = text;
  }
  return out;
}
