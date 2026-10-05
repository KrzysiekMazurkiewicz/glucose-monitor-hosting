import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { ALARM_LANGUAGES, alarmLanguage } from './market';

const L = { en, pl, de } as Record<'en' | 'pl' | 'de', Record<string, string>>;
/** the keys of the "how an alarm looks" sample: text the product itself sends (the Telegram message and its buttons, the e-mail note, the hero's alarm line) */
const SAMPLE_KEYS = ['la_msg', 'la_onit', 'la_snooze', 'la_taken', 'la_email_note', 'l2_vis_alarm_n'] as const;
/** the prose keys that name the button an alarm carries */
const BUTTON_PROSE_KEYS = ['la_escalation', 'la_onit', 'la_p', 'lf_alerts_p', 'lp_chip_onit', 'lp_parents_p'] as const;

describe('the alarm sample shows what the product really sends', () => {
  it('the product writes alarms in Polish and English; a page in any other language gets the English sample', () => {
    expect([...ALARM_LANGUAGES]).toEqual(['en', 'pl']);
    expect(alarmLanguage('pl')).toBe('pl');
    expect(alarmLanguage('en')).toBe('en');
    expect(alarmLanguage('de')).toBe('en');
    expect(alarmLanguage('cs')).toBe('en');
  });

  it('a language the product sends no alarms in holds the English text under the sample keys (so its page shows the English sample); one it does send alarms in has its own', () => {
    for (const lang of ['en', 'pl', 'de'] as const) {
      for (const k of SAMPLE_KEYS) {
        if (!ALARM_LANGUAGES.includes(lang)) expect(L[lang][k], `${lang}.${k}`).toBe(en[k]);
        else if (lang !== 'en') expect(L[lang][k], `${lang}.${k}`).not.toBe(en[k]);
      }
    }
  });

  it('the German page says so in German; the note exists in every language (it is shown only for a language outside ALARM_LANGUAGES)', () => {
    expect(de.la_lang_note).toBe('Alarmtexte derzeit auf Englisch.');
    expect(en.la_lang_note).toMatch(/currently in English/);
    expect(pl.la_lang_note).toMatch(/po angielsku/);
  });

  it('the button is called "On it" like in the bot and the panel (English), "Zajmuję się" in Polish; no page names a button the product does not have', () => {
    expect(en.la_onit).toBe('On it');
    expect(en.la_snooze).toBe('Snooze 15 min');
    expect(pl.la_onit).toBe('Zajmuję się');
    for (const [k, v] of Object.entries(en)) expect(v, `en.${k}`).not.toMatch(/I['’]m on it/);
    for (const [k, v] of Object.entries(de)) expect(v, `de.${k}`).not.toMatch(/Ich kümmere mich/);
    for (const k of BUTTON_PROSE_KEYS) {
      expect(en[k], `en.${k}`).toMatch(/On it/);
      expect(de[k], `de.${k}`).toContain('On it');
      expect(pl[k], `pl.${k}`).toContain('Zajmuję się');
    }
  });
});
