/**
 * Wording that a health-tech lawyer must approve per market before launch (P1 §7). Every key is a locale key (en/pl/de).
 * The components render them with `data-legal-review="<key>"`, so a reviewer can find each sentence on the live page.
 *  - EU: "not a medical device" (MDR), GDPR wording.
 *  - US: FDA "general wellness" language – no "prevents", "treats", "detects", "diagnoses", "cures" (legalReview.test.ts checks).
 *  - Tax lines: what the displayed price contains (P2 wires Stripe Tax; the wording must match the invoice).
 *  - School sections that name official documents (DMMP, 504 plan, IHP).
 */
export const LEGAL_REVIEW_KEYS = [
  'ld_eu_h', 'disc_body',
  'ld_us_h', 'ld_us_p',
  'lx_eu', 'lx_uk', 'lx_us', 'lx_none',
  'lm_region_us_h', 'lm_region_us_p',
  'ls_us_h', 'ls_us_p', 'ls_uk_h', 'ls_uk_p',
] as const;

export type LegalReviewKey = (typeof LEGAL_REVIEW_KEYS)[number];

/** claims the US wellness wording must not make (one regexp per language) */
export const US_FORBIDDEN_CLAIMS: Record<'en' | 'pl' | 'de', RegExp> = {
  en: /\b(prevent|treat|detect|diagnos|cure)\w*/i,
  // "leczy / leczenie" (treats) but not "zespół leczący" (care team)
  pl: /\b(zapobieg\w*|leczy\b|leczeni\w*|wykryw\w*|diagnoz\w*|uzdraw\w*)/i,
  de: /\b(verhinder|behandel|erkenn|diagnos|heil)\w*/i,
};
