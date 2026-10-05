/**
 * The registry of languages: the one place that knows which languages exist, how far each one is, which regions it is offered with and where
 * it is offered. The panel's language menu, the public site (routes, hreflang, its language switcher), the languages the app ships catalogs
 * for (`isLang`, i18next's `supportedLngs`) and the API `locale` enum read it, so no other list of languages grows.
 *
 * `status` says how far a language is:
 *   source    the language the message keys are written in (English)
 *   reviewed  complete: every area of the panel is translated (no English fallback) and the safety/legal messages were checked by a native speaker
 *   draft     translated in part or not checked yet – kept out of the panel menu
 *   skeleton  the catalogs exist but hold (almost) nothing – hidden
 *   planned   announced only – the menu may list it as "soon"
 *
 * Where a language is offered:
 *   panel menu   `enabled`: exactly when it is `source` or `reviewed`. There is no other switch and no exception: German stays out of the
 *                panel menu while it is `draft` and comes back the moment its status becomes `reviewed`.
 *   public site  `site`: the language has a page set (`/pl`, `/de/migrate`, …), an hreflang entry and a place in the site's language switcher.
 *                The site does not ask `enabled`: it gates per area (the `site` messages must be complete, no English fallback), so `/de` stays up
 *                while German is out of the panel menu. Until the messages are split into areas the flag is set here by hand, and
 *                languages.test.ts holds it to the gate: a site language ships a catalog with every key English has.
 *   shipped      the languages with a message catalog the app loads (`source`, `reviewed`, `draft`): `LangCode`, `SHIPPED_LANGUAGES`.
 *                A site language is always a shipped one.
 *
 * Pure data and no imports, so Node tooling (the Vite config, the sitemap plugin) can load this file as it is. The language/region table is
 * shared with the backend: qa/contract/vectors/locale.json (localeVectors.test.ts keeps the two equal).
 */
export type LanguageStatus = 'source' | 'reviewed' | 'draft' | 'skeleton' | 'planned';

const SEEDS = [
  { code: 'en', label: 'English', status: 'source', regions: ['GB', 'US', 'CA'], site: true },
  { code: 'pl', label: 'Polski', status: 'reviewed', regions: ['PL'], site: true },
  // owner decision of 5 Oct 2026: the German safety messages stay `draft` until a native speaker has checked them
  { code: 'de', label: 'Deutsch', status: 'draft', regions: ['DE'], site: true },
  { code: 'cs', label: 'Čeština', status: 'skeleton', regions: ['CZ'], site: false },
  { code: 'sk', label: 'Slovenčina', status: 'skeleton', regions: ['SK'], site: false },
  { code: 'uk', label: 'Українська', status: 'skeleton', regions: ['UA'], site: false },
  { code: 'es', label: 'Español', status: 'planned', regions: ['ES'], site: false },
  { code: 'fr', label: 'Français', status: 'planned', regions: ['FR', 'CA'], site: false },
  { code: 'nl', label: 'Nederlands', status: 'planned', regions: ['NL'], site: false },
] as const satisfies readonly { code: string; label: string; status: LanguageStatus; regions: readonly [string, ...string[]]; site: boolean }[];

type Seed = (typeof SEEDS)[number];

export type LanguageCode = Seed['code'];
/** the languages the app ships a message catalog for (src/i18n/locales/<code>.json): every `source`, `reviewed` or `draft` one */
export type LangCode = Extract<Seed, { status: 'source' | 'reviewed' | 'draft' }>['code'];
/** the languages published on the public site */
export type SiteLangCode = Extract<Seed, { site: true }>['code'];
/** ISO 3166 alpha-2, upper case: the region part of a locale tag (`pl-PL`) */
export type RegionCode = Seed['regions'][number];

export interface Language {
  readonly code: LanguageCode;
  /** the language's own name (endonym), as the menu shows it */
  readonly label: string;
  readonly status: LanguageStatus;
  /** regions the language is offered with; the first one is its default region, and `${code}-${regions[0]}` is its default locale tag */
  readonly regions: readonly [RegionCode, ...RegionCode[]];
  /** offered in the panel's language menu: derived from `status`, never set by hand (see above) */
  readonly enabled: boolean;
  /** published on the public site (see above) */
  readonly site: boolean;
}

export const LANGUAGES: readonly Language[] = SEEDS.map((seed) => ({
  ...seed,
  enabled: seed.status === 'source' || seed.status === 'reviewed',
}));

/** the language the message keys are written in: every other language is measured against it and falls back to it */
export const SOURCE_LANG = 'en' satisfies LanguageCode;

export function isLanguageCode(value: string | null | undefined): value is LanguageCode {
  return LANGUAGES.some((language) => language.code === value);
}

export function languageOf(code: LanguageCode): Language {
  const language = LANGUAGES.find((candidate) => candidate.code === code);
  if (!language) throw new Error(`unknown language ${code}`);
  return language;
}

/** the language's default locale tag, BCP 47: `${code}-${regions[0]}` (`pl-PL`, `en-GB`); the one table of default locales – nothing else lists them */
export function localeTagOf(code: LanguageCode): string {
  return `${code}-${languageOf(code).regions[0]}`;
}

/** the languages the app ships a catalog for, in registry order: what a stored choice, `?lang=` and i18next may switch to */
export const SHIPPED_LANGUAGES: readonly LangCode[] = LANGUAGES.filter((l): l is Language & { code: LangCode } => l.status === 'source' || l.status === 'reviewed' || l.status === 'draft').map((l) => l.code);

/** the languages published on the public site, in registry order: its route prefixes and its hreflang set */
export const SITE_LANGUAGES: readonly SiteLangCode[] = LANGUAGES.filter((l): l is Language & { code: SiteLangCode } => l.site).map((l) => l.code);

export function isShippedLanguage(value: string | null | undefined): value is LangCode {
  return !!value && (SHIPPED_LANGUAGES as readonly string[]).includes(value);
}

export function isSiteLanguage(value: string | null | undefined): value is SiteLangCode {
  return !!value && (SITE_LANGUAGES as readonly string[]).includes(value);
}

/** the two places a language menu sits: the public site's bar and the panel's */
export type LanguageMenuScope = 'site' | 'panel';

/**
 * What a language menu lists: the languages offered in that place (`site`: published on the site, `panel`: `enabled`) and the announced ones
 * (`planned`), which the menu shows as "soon" and cannot be picked. Skeleton and draft languages that are not offered there stay out.
 */
export function menuLanguages(scope: LanguageMenuScope): readonly Language[] {
  return LANGUAGES.filter((l) => l.status === 'planned' || (scope === 'panel' ? l.enabled : l.site));
}
