import { CONTACT_EMAILS } from '@/config';

/**
 * AUD-184: what a text may say about "export".
 *
 * In production (API mode http) the panel has NO "export my data" button (`Dashboard.tsx`: `exportAvailable = extras`, mock only). What exists:
 *  - CSV files: Reports (glucose + logbook, 14 / 30 / 90 days) and Medication & readings (90 days) – they also work for a suspended account;
 *  - a full copy of the data on request, by e-mail to the privacy mailbox (`CONTACT_EMAILS.privacy`).
 * A text that talks about exporting must name one of these two routes; otherwise it promises a panel function that does not exist.
 */
export type Lang = 'en' | 'pl' | 'de';
export const LANGS: readonly Lang[] = ['en', 'pl', 'de'];

const MENTIONS_EXPORT: Record<Lang, RegExp> = {
  pl: /eksport/i, // eksport, eksportuj, wyeksportuj, wyeksportować, eksportu
  en: /\bexport/i, // export, exported, exporting
  de: /export/i, // Export, exportieren, Datenexport
};

export function mentionsExport(text: string, lang: Lang): boolean {
  return MENTIONS_EXPORT[lang].test(text);
}

/** a raw message template (placeholder / component) or a rendered text: does it name the CSV files or the e-mail request? */
export function namesRealRoute(text: string): boolean {
  return /\bCSV\b/.test(text) || text.includes('{{email}}') || text.includes('<privacyLink/>') || text.includes(CONTACT_EMAILS.privacy);
}

/** the text talks about exporting but names neither the CSV files nor the e-mail request: a promise the production panel does not keep */
export function promisesMissingExport(text: string, lang: Lang): boolean {
  return mentionsExport(text, lang) && !namesRealRoute(text);
}
