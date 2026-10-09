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

  it('the hint at the phone number promises a reply "1" / "2" only in the variant for a sender that takes replies (pl, en, de)', () => {
    for (const lang of ['pl', 'en', 'de']) {
      const t = alertsText(lang);
      expect(t.addressSmsHint, lang).toMatch(/[„“"]1[”“"]/);
      expect(t.addressSmsHintNoReplies, lang).not.toMatch(/[„“"]1[”“"]|[„“"]2[”“"]/);
      expect(t.addressSmsHintNoReplies, lang).toMatch(/Telegram/);
      expect(t.addressSmsHintNoReplies, lang).toMatch(/push/i);
      expect(t.addressSmsHintNoReplies, lang).toMatch(/e-?mail/i);
    }
    expect(alertsText('de').addressSmsHint).not.toBe(alertsText('en').addressSmsHint);
    expect(alertsText('de').addressSmsHintNoReplies).not.toBe(alertsText('en').addressSmsHintNoReplies);
  });
});

describe('alertsText: push without devices and the removal questions (AUD-026, AUD-153)', () => {
  const texts = (lang: string) => {
    const A = alertsText(lang);
    return [A.chNoDevices, A.pushNoDevices, A.pushBanner.title, A.pushBanner.other, A.pushBanner.none, A.pushBanner.cta, A.removeAsk.recipientH, A.removeAsk.recipientP, A.removeAsk.ownerP, A.removeAsk.pushH, A.removeAsk.pushP, A.removeAsk.go, A.deliveryError.no_devices];
  };

  it('pl, en and de each have their own text (English does not fall back to Polish, German not to English)', () => {
    const [pl, en, de] = [texts('pl'), texts('en'), texts('de')];
    en.forEach((t, i) => {
      expect(pl[i], `pl #${i}`).toBeTruthy();
      expect(t, `en #${i}`).not.toBe(pl[i]);
      expect(de[i], `de #${i}`).not.toBe(t);
    });
  });

  it('the push question names the number of devices of the account, the person question names the person', () => {
    for (const lang of ['pl', 'en', 'de']) {
      const A = alertsText(lang).removeAsk;
      expect(A.pushP, lang).toContain('{n}');
      expect(A.ownerP, lang).toContain('{n}');
      expect(A.recipientH, lang).toContain('{name}');
      expect(A.recipientP, lang).toContain('{name}');
    }
  });
});

describe('alertsText: the channel removal question and quiet hours without the plan (owner’s decision 9.10.2026)', () => {
  const texts = (lang: string) => {
    const A = alertsText(lang);
    return [A.removeAsk.channelH, A.removeAsk.telegramP, A.removeAsk.smsP, A.removeAsk.emailP, A.removeAsk.lastP, A.quietNoPlan];
  };

  it('pl, en and de each have their own text (English does not fall back to Polish, German not to English)', () => {
    const [pl, en, de] = [texts('pl'), texts('en'), texts('de')];
    en.forEach((t, i) => {
      expect(pl[i], `pl #${i}`).toBeTruthy();
      expect(t, `en #${i}`).not.toBe(pl[i]);
      expect(de[i], `de #${i}`).not.toBe(t);
    });
  });

  it('the channel question names the channel and the person; SMS and e-mail name the (masked) address', () => {
    for (const lang of ['pl', 'en', 'de']) {
      const A = alertsText(lang).removeAsk;
      expect(A.channelH, lang).toContain('{ch}');
      for (const p of [A.channelH, A.telegramP, A.smsP, A.emailP]) expect(p, lang).toContain('{name}');
      expect(A.smsP, lang).toContain('{address}');
      expect(A.emailP, lang).toContain('{address}');
    }
  });
});
