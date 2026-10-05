import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { LEGAL_REVIEW_KEYS, US_FORBIDDEN_CLAIMS } from './legalReview';

const L = { en, pl, de } as Record<'en' | 'pl' | 'de', Record<string, string>>;

describe('texts for legal review (P1 §7)', () => {
  it('every key marked for review exists in EN, PL and DE', () => {
    for (const lang of ['en', 'pl', 'de'] as const) for (const k of LEGAL_REVIEW_KEYS) expect(L[lang][k], `${lang}.${k}`).toBeTruthy();
  });

  it('the US wording (disclaimer, region note, school section) never says prevents, treats, detects, diagnoses or cures (FDA general-wellness language)', () => {
    for (const lang of ['en', 'pl', 'de'] as const) {
      for (const k of ['ld_us_h', 'ld_us_p', 'lm_region_us_h', 'lm_region_us_p', 'ls_us_h', 'ls_us_p'] as const) expect(L[lang][k], `${lang}.${k}`).not.toMatch(US_FORBIDDEN_CLAIMS[lang]);
    }
  });

  it('the migration page asks for no credentials and no connection string: step 2 only warns against sending them by e-mail, and nowhere else is one named', () => {
    const neverSend: Record<'en' | 'pl' | 'de', RegExp> = {
      en: /never send passwords or a connection string by e-mail/i,
      pl: /nigdy nie wysyłaj haseł ani connection stringa e-mailem/i,
      de: /senden Sie niemals Passwörter oder einen Connection-String per E-Mail/i,
    };
    const migration = (lang: 'en' | 'pl' | 'de') => Object.keys(L[lang]).filter((k) => /^(mig_|seo_mig_)/.test(k) || k === 'faq_a9');
    for (const lang of ['en', 'pl', 'de'] as const) {
      expect(L[lang].mig_s2_p, `${lang}.mig_s2_p`).toMatch(neverSend[lang]);
      for (const k of migration(lang)) {
        if (k !== 'mig_s2_p') expect(L[lang][k], `${lang}.${k}`).not.toMatch(/connection[ -]?string|passwor|hasł|haseł|credential|poświadczen|Zugangsdaten/i);
      }
    }
  });

  it('the import is done by our team by hand, and the migration page has no support form that does not exist and promises no duration', () => {
    const byHand: Record<'en' | 'pl' | 'de', RegExp> = {
      en: /Our team does the import by hand/,
      pl: /Import robi nasz zespół ręcznie/,
      de: /Den Import macht unser Team von Hand/,
    };
    for (const lang of ['en', 'pl', 'de'] as const) {
      expect(L[lang].mig_s2_p, `${lang}.mig_s2_p`).toMatch(byHand[lang]);
      for (const k of Object.keys(L[lang]).filter((key) => /^(mig_|seo_mig_)/.test(key) || key === 'faq_a9')) {
        expect(L[lang][k], `${lang}.${k}`).not.toMatch(/formularz|Formular|support form|Support-Formular|under an hour|poniżej godziny|unter einer Stunde|\bminutes?\b|\bhours?\b|\bwithin\b|minut|godzin|w ciągu|Minuten|Stunde|innerhalb/i);
      }
    }
  });

  it('the EU disclaimer says it is not a medical device, in every language', () => {
    expect(en.ld_eu_h).toMatch(/not a medical device/i);
    expect(pl.ld_eu_h).toMatch(/nie wyrób medyczny/i);
    expect(de.ld_eu_h).toMatch(/kein Medizinprodukt/i);
  });

  it('no landing copy promises to prevent hypoglycaemia (not a medical device)', () => {
    for (const lang of ['en', 'pl', 'de'] as const) {
      const landing = Object.entries(L[lang]).filter(([k]) => /^(l2_|lp_|lf_|la_|ls_|lm_|ld_|mig_|seo_|faq_)/.test(k));
      for (const [k, v] of landing) expect(v, `${lang}.${k}`).not.toMatch(/prevents? hypo|zapobiega hipo|verhindert Hypo/i);
    }
  });
});
