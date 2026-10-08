import { describe, expect, it } from 'vitest';
import { LANGS, mentionsExport, namesRealRoute, promisesMissingExport, type Lang } from '@/test/exportPromise';
import de from './locales/de.json';
import en from './locales/en.json';
import pl from './locales/pl.json';

/*
 * AUD-184: no text promises an export the production panel does not have. In API mode http `exportAvailable` is false (Dashboard.tsx: mock only);
 * what exists is the CSV files of Reports and of Medication & readings, and a full copy on request by e-mail (src/test/exportPromise.ts).
 */
const L: Record<Lang, Record<string, string>> = { en, pl, de };

/** keys that mention export and are NOT a promise of a panel function that does not exist; every entry says why */
const NOT_A_PROMISE: Record<string, string> = {
  act_export: 'heading of the settings card; the line under it (act_export_csv) names the real route',
  act_export_b: 'button label, rendered only with exportAvailable (mock mode)',
  bk_export_now: 'button label, rendered only with exportAvailable (mock mode)',
  bk_note: 'rendered only with exportAvailable (mock mode); http mode shows bk_note_noexport',
  export_data: 'button label, rendered only with exportAvailable (mock mode)',
  export_download: 'ExportStatus, rendered only with exportAvailable (mock mode)',
  export_failed: 'ExportStatus, rendered only with exportAvailable (mock mode)',
  export_no_link: 'ExportStatus, rendered only with exportAvailable (mock mode)',
  export_preparing: 'ExportStatus, rendered only with exportAvailable (mock mode)',
  export_ready: 'ExportStatus, rendered only with exportAvailable (mock mode)',
  export_started: 'announcement after the mock-only export button',
  f_export: 'unused key (no component renders it)',
  mig_s2_p: 'the export of the OTHER host the customer moves away from; the import is done by hand',
};

/** the texts of the audit (AUD-184) and the ones found by grep: every one must say which route really exists */
const MUST_NAME_THE_ROUTE = [
  'faq_a5', 'faq_a7', 'lm_region_eu_p',
  'bk_susp', 'cancel_p2', 'del_p', 'del_cd_p', 'del_cd_p_admin', 'del_cd_p_sched', 'del_sched_p', 'susp_p2', 'act_export_csv',
  'terms_p4', 'privacy_p4',
] as const;

describe('AUD-184: texts about export match what the production panel can do', () => {
  it('every message that mentions export names the CSV files or the e-mail request (the exceptions are listed above, with the reason)', () => {
    const bad: string[] = [];
    for (const lang of LANGS) {
      for (const [key, text] of Object.entries(L[lang])) {
        if (key in NOT_A_PROMISE) continue;
        if (promisesMissingExport(text, lang)) bad.push(`${lang}.${key}: ${text}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('the list of exceptions is tight: every key exists in all three languages and still mentions export in at least one of them', () => {
    for (const key of Object.keys(NOT_A_PROMISE)) {
      for (const lang of LANGS) expect(L[lang][key], `${lang}.${key}`).toBeTruthy();
      expect(LANGS.some((lang) => mentionsExport(L[lang][key]!, lang)), key).toBe(true);
    }
  });

  it('the texts of the audit name the route that exists (CSV files, e-mail request) in pl, en and de', () => {
    for (const lang of LANGS) {
      for (const key of MUST_NAME_THE_ROUTE) {
        const text = L[lang][key];
        expect(text, `${lang}.${key} exists`).toBeTruthy();
        expect(namesRealRoute(text!), `${lang}.${key}: ${text}`).toBe(true);
      }
    }
  });

  it('the rule itself: bare promises are caught, the honest wording and unrelated texts pass', () => {
    expect(promisesMissingExport('Po zawieszeniu nadal możesz wyeksportować dane.', 'pl')).toBe(true);
    expect(promisesMissingExport('Export your data first.', 'en')).toBe(true);
    expect(promisesMissingExport('Exportieren Sie zuerst Ihre Daten.', 'de')).toBe(true);
    expect(promisesMissingExport('Z panelu możesz wyeksportować wszystko oraz usunąć konto.', 'pl')).toBe(true);
    expect(promisesMissingExport('Pliki CSV pobierzesz w Raportach; eksport pełnej kopii na prośbę.', 'pl')).toBe(false);
    expect(promisesMissingExport('We send a full copy on request: {{email}} (data export).', 'en')).toBe(false);
    expect(promisesMissingExport('Write to <privacyLink/> for the export.', 'en')).toBe(false);
    expect(promisesMissingExport('Pay to resume straight away.', 'en')).toBe(false);
    expect(mentionsExport('Datenexport', 'de')).toBe(true);
  });
});
