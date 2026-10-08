import { describe, expect, it } from 'vitest';
import { alertsText } from './alertsText';

/*
 * PR-12 (owner's decision, 8 Oct 2026): once the SMS limit is used up, "very low" still goes by SMS (outside the limit) and the other alarms go by the free
 * channels. The panel message says so in every language; German does not fall back to English.
 */
describe('alertsText: SMS limit used up', () => {
  it('pl, en and de: very low still by SMS, the rest by the free channels, the renewal date', () => {
    const want = {
      pl: [/Bardzo niski cukier dalej idzie SMS-em/, /pozostałe alarmy/],
      en: [/Very low glucose still goes by SMS/, /other alarms/],
      de: [/Sehr niedriger Zucker kommt weiter per SMS/, /übrigen Alarme/],
    } as const;
    for (const [lang, patterns] of Object.entries(want)) {
      const t = alertsText(lang).smsExhausted;
      for (const p of patterns) expect(t, `${lang}: ${p}`).toMatch(p);
      expect(t, lang).toMatch(/push/i);
      expect(t, lang).toMatch(/Telegram/);
      expect(t, lang).toMatch(/e-?mail/i);
      expect(t, lang).toContain('{date}');
    }
    expect(alertsText('de').smsExhausted).not.toBe(alertsText('en').smsExhausted);
  });
});
