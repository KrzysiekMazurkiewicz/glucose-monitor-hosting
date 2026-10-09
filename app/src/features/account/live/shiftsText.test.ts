import { describe, expect, it } from 'vitest';
import { shiftsText } from './shiftsText';

/*
 * The texts of Opieka › Dyżury say what the backend does: the roster may hold any recipient, but an alarm is taken over only on an URGENT channel (push, SMS,
 * Telegram); a person with only an e-mail does not take it over, and the alarm e-mail goes to the account owner whatever the schedule says. These guards keep the old
 * claims ("on-call is about Telegram", "every channel", e-mail listed as a duty channel) from coming back in any language.
 */
const LANGS = ['pl', 'en', 'de'] as const;
const STALE = [
  /dotyczą Telegrama/, /Na jej kanałach \(push, SMS, Telegram, e-mail\)/, /push, SMS, Telegram albo e-mail/, /z każdym kanałem/,
  /on-call is about Telegram/i, /on-call works with every channel/i, /on Telegram/, /Telegram with the/, /push, SMS, Telegram or e-mail/,
];
const flat = (lang: string) => Object.values(shiftsText(lang)).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v): v is string => typeof v === 'string');

describe('shiftsText: channels of on-call', () => {
  it('no language still carries the old claims about Telegram only, every channel or e-mail as a duty channel', () => {
    for (const lang of LANGS) for (const text of flat(lang)) for (const stale of STALE) expect(text, `${lang}: ${stale}`).not.toMatch(stale);
  });

  it('the texts about the channels name push, SMS and Telegram and say that an e-mail does not take an alarm over', () => {
    for (const lang of LANGS) {
      const t = shiftsText(lang);
      for (const key of ['needTelegramP', 'esc1Hint', 'note'] as const) {
        expect(t[key], `${lang}.${key}`).toMatch(/push/i);
        expect(t[key], `${lang}.${key}`).toMatch(/SMS/);
        expect(t[key], `${lang}.${key}`).toMatch(/Telegram/);
        expect(t[key], `${lang}.${key}`).toMatch(/e-?mail/i);
      }
      expect(t.needTelegramP, lang).toMatch(/(nie jest kanałem pilnym|not an urgent channel|kein dringender Kanal)/);
      expect(t.needTelegramOff, lang).toMatch(/push/i);
      expect(t.reportOn, lang).toMatch(/push/i); // the night report goes by the free channels: push and Telegram
      expect(t.reportOn, lang).toMatch(/Telegram/);
    }
  });

  it('German has its own wording for every text that was corrected (a draft, but not the English fallback)', () => {
    const en = shiftsText('en');
    const de = shiftsText('de');
    for (const key of ['needTelegramP', 'needTelegramOff', 'enabledOff', 'esc1Hint', 'esc2', 'reportOn', 'note'] as const) expect(de[key], key).not.toBe(en[key]);
  });
});

describe('shiftsText: people outside the schedule (owner’s decision 9.10.2026)', () => {
  it('the note names the people and says their alarms go to everyone at once, in each language of its own', () => {
    for (const lang of LANGS) {
      const t = shiftsText(lang).noPlan;
      expect(t, lang).toContain('{names}');
      expect(t, lang).toMatch(/(od razu do wszystkich|to all recipients at once|sofort an alle)/);
    }
    expect(shiftsText('en').noPlan).not.toBe(shiftsText('pl').noPlan);
    expect(shiftsText('de').noPlan).not.toBe(shiftsText('en').noPlan);
  });
});
