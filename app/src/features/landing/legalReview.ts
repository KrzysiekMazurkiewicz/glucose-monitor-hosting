/**
 * Wording that a health-tech lawyer must approve per market before launch (P1 §7). Every key is a locale key (en/pl/de).
 * The components render each of them with `data-legal-review="<key>"` (through `legalReview()` below), so a reviewer can find every
 * sentence on the live page; `legalReview.dom.test.tsx` renders the pages and fails when a key of this list is not marked (or a mark is not on the list).
 *  - EU: "not a medical device" (MDR), GDPR wording.
 *  - US: FDA "general wellness" language – no "prevents", "treats", "detects", "diagnoses", "cures" (legalReview.test.ts checks).
 *  - Tax lines: what the displayed price contains (careful "where applicable" until P2 wires Stripe Tax; the wording must match the invoice).
 *  - The US / Canada region note (waiting list until the region opens).
 *  - School sections that name official documents (DMMP, 504 plan, IHP).
 *  - The migration page: "our team does the import by hand" and how the data export is handed over (agreed by e-mail, never credentials
 *    or a connection string in a message) – the owner's decision of 5 Oct 2026; the lawyer still reads it.
 *  - The "not a medical device" line under the heading of every panel screen that shows glucose or insulin (components/MedicalNotice).
 */
export const LEGAL_REVIEW_KEYS = [
  'ld_eu_h', 'disc_body',
  'ld_us_h', 'ld_us_p',
  'lx_eu', 'lx_uk', 'lx_us', 'lx_none',
  'lm_region_us_h', 'lm_region_us_p',
  'ls_us_h', 'ls_us_p', 'ls_uk_h', 'ls_uk_p',
  'mig_s2_h', 'mig_s2_p', 'mig_time_p', 'faq_a9',
  'med_notice',
] as const;

export type LegalReviewKey = (typeof LEGAL_REVIEW_KEYS)[number];

/** props that mark the sentence of a locale key for the lawyer's review in the DOM: nothing for a key that is not on the list */
export function legalReview(key: string): { 'data-legal-review'?: string } {
  return (LEGAL_REVIEW_KEYS as readonly string[]).includes(key) ? { 'data-legal-review': key } : {};
}

/** claims the US wellness wording must not make (one regexp per language) */
export const US_FORBIDDEN_CLAIMS: Record<'en' | 'pl' | 'de', RegExp> = {
  en: /\b(prevent|treat|detect|diagnos|cure)\w*/i,
  // "leczy / leczenie" (treats) but not "zespół leczący" (care team)
  pl: /\b(zapobieg\w*|leczy\b|leczeni\w*|wykryw\w*|diagnoz\w*|uzdraw\w*)/i,
  de: /\b(verhinder|behandel|erkenn|diagnos|heil)\w*/i,
};
