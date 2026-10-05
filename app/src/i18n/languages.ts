/**
 * The registry of languages: the one place that knows which languages exist, how far each one is and which regions it is offered with.
 * The panel's language menu, the public-site routes (hreflang) and the API `locale` enum are meant to read it, so no other list of languages grows.
 * Until the app switches to it, `config.langs` and `ACTIVE_LANGS` still drive the menu; languages.test.ts keeps the two in step.
 *
 * `status` says how far a language is:
 *   source    the language the message keys are written in (English)
 *   reviewed  complete: every area of the panel is translated (no English fallback) and the safety/legal messages were checked by a native speaker
 *   draft     translated in part or not checked yet – kept out of the panel menu
 *   skeleton  the catalogs exist but hold (almost) nothing – hidden
 *   planned   announced only – the menu may list it as "soon"
 *
 * A language is `enabled` (offered in the panel menu) exactly when it is `source` or `reviewed`. There is no other switch and no exception:
 * German stays out of the menu while it is `draft` and comes back the moment its status becomes `reviewed`.
 * The public site does not ask `enabled`: it gates per area (the `site` messages must be complete), so `/de` stays up while German is out of the menu.
 *
 * Pure data and no imports, so Node tooling can load this file as it is. The language/region table is shared with the backend:
 * qa/contract/vectors/locale.json (localeVectors.test.ts keeps the two equal).
 */
export type LanguageStatus = 'source' | 'reviewed' | 'draft' | 'skeleton' | 'planned';

const SEEDS = [
  { code: 'en', label: 'English', status: 'source', regions: ['GB', 'US', 'CA'] },
  { code: 'pl', label: 'Polski', status: 'reviewed', regions: ['PL'] },
  // owner decision of 5 Oct 2026: the German safety messages stay `draft` until a native speaker has checked them
  { code: 'de', label: 'Deutsch', status: 'draft', regions: ['DE'] },
  { code: 'cs', label: 'Čeština', status: 'skeleton', regions: ['CZ'] },
  { code: 'sk', label: 'Slovenčina', status: 'skeleton', regions: ['SK'] },
  { code: 'uk', label: 'Українська', status: 'skeleton', regions: ['UA'] },
  { code: 'es', label: 'Español', status: 'planned', regions: ['ES'] },
  { code: 'fr', label: 'Français', status: 'planned', regions: ['FR', 'CA'] },
  { code: 'nl', label: 'Nederlands', status: 'planned', regions: ['NL'] },
] as const satisfies readonly { code: string; label: string; status: LanguageStatus; regions: readonly [string, ...string[]] }[];

export type LanguageCode = (typeof SEEDS)[number]['code'];
/** ISO 3166 alpha-2, upper case: the region part of a locale tag (`pl-PL`) */
export type RegionCode = (typeof SEEDS)[number]['regions'][number];

export interface Language {
  readonly code: LanguageCode;
  /** the language's own name (endonym), as the menu shows it */
  readonly label: string;
  readonly status: LanguageStatus;
  /** regions the language is offered with; the first one is its default region, and `${code}-${regions[0]}` is its default locale tag */
  readonly regions: readonly [RegionCode, ...RegionCode[]];
  /** offered in the panel's language menu: derived from `status`, never set by hand (see above) */
  readonly enabled: boolean;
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
