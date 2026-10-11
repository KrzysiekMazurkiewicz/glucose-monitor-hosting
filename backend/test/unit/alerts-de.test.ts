import { describe, expect, it } from 'vitest';
import { alertLang, alertLocaleTag, decimalComma, T } from '../../src/i18n/alert-lang.js';
import { renderMail } from '../../src/infra/mail-templates.js';
import { smsCodeText } from '../../src/services/alert-verify.js';
import { alertMessage, modeNote, ruleLabel, smsText, telegramAlert } from '../../src/services/alerts.js';
import type { Reading } from '../../src/services/glucose.js';
import { nightLines } from '../../src/services/shifts.js';

/*
 * Treść alarmów po niemiecku (polecenie właściciela 11.10.2026): odbiorca albo konto z `de` dostaje alarm po niemiecku we wszystkich kanałach,
 * a inne języki bez tłumaczeń (cs, uk) – po angielsku, jak dotąd.
 */

const MIN = 60_000;
const NOW = Date.parse('2026-10-03T03:12:00Z');

describe('alertLang', () => {
  it('polski, niemiecki (także z regionem), reszta po angielsku', () => {
    expect(alertLang('pl')).toBe('pl');
    expect(alertLang('pl-PL')).toBe('pl');
    expect(alertLang('de')).toBe('de');
    expect(alertLang('de-AT')).toBe('de');
    expect(alertLang('DE-ch')).toBe('de');
    expect(alertLang('en-US')).toBe('en');
    expect(alertLang('cs')).toBe('en');
    expect(alertLang('uk')).toBe('en');
    expect(alertLang('dex')).toBe('en');
    expect(alertLang(null)).toBe('en');
    expect(alertLang('')).toBe('en');
  });

  it('tekst, zapis godzin i przecinek dziesiętny w języku alarmu', () => {
    expect(T('de', 'pl', 'en', 'de')).toBe('de');
    expect(T('en', 'pl', 'en', 'de')).toBe('en');
    expect(alertLocaleTag('de')).toBe('de-DE');
    expect(decimalComma('de')).toBe(true);
    expect(decimalComma('en')).toBe(false);
  });
});

describe('alarm po niemiecku', () => {
  const last: Reading = [NOW - 2 * MIN, 64, 'FortyFiveDown'];

  it('tytuł i szczegóły (push, e-mail): wartość w jednostce osoby z przecinkiem, nazwa reguły', () => {
    expect(alertMessage('urgent_low', { person: 'Zosia', value: 52, units: 'mg/dl', locale: 'de', last: [NOW, 52, 'FortyFiveDown'], delta5: -4 }))
      .toEqual({ title: '🔴 Zosia: 52 mg/dL ↘ – sehr niedriger Zucker', detail: '-4 mg/dL / 5 min' });
    expect(alertMessage('low', { person: 'Zoe', value: 63, units: 'mmol', locale: 'de-AT', last: null }).title).toBe('🟠 Zoe: 3,5 mmol/L – niedriger Zucker');
    expect(alertMessage('no_data', { person: 'Zosia', value: 25, units: 'mg/dl', locale: 'de' }))
      .toEqual({ title: '⚠️ Zosia: seit 25 Min. keine Messwerte', detail: 'Prüfe Handy und Sensor (Empfang, Akku, App).' });
    expect(alertMessage('no_data', { person: 'Zosia', value: 25, units: 'mg/dl', locale: 'de', fetchFailed: true }).detail).toContain('Wir können keine Daten von Nightscout abrufen');
    expect(alertMessage('loop_stale', { person: 'Zosia', value: 30, units: 'mg/dl', locale: 'de' }).title).toBe('⚙️ Zosia: der Loop meldet sich seit 30 Min. nicht');
    expect(alertMessage('phone_battery', { person: 'Zosia', value: 15, units: 'mg/dl', locale: 'de' }).title).toBe('🔋 Zosia: das Uploader-Handy hat noch 15 %');
    expect(alertMessage('test', { person: 'Zosia', value: null, units: 'mg/dl', locale: 'de' }).title).toBe('🧪 TEST · 🟠 Zosia: 64 mg/dL ↘ – niedriger Zucker');
  });

  it('Telegram: kto i co, wartość ze zmianą, kiedy był odczyt; koniec alarmu; tryb', () => {
    const base = { person: 'Patrycja', units: 'mg/dl' as const, locale: 'de', now: NOW, timeZone: 'Europe/Berlin' };
    expect(telegramAlert('low', { ...base, value: 64, last, delta5: -4 }).split('\n'))
      .toEqual(['<b>🟠 Patrycja · niedriger Zucker</b>', '<b>64 mg/dL ↘</b> (−4 in 5 Min.)', 'Messwert vor 2 Min., 05:10']);
    expect(telegramAlert('resolved', { ...base, value: 92, ofRule: 'low', last: [NOW, 92, 'Flat'] })).toBe('<b>✅ Patrycja · Alarm vorbei: niedriger Zucker</b>\nJetzt <b>92 mg/dL →</b>');
    expect(telegramAlert('resolved', { ...base, value: 92, ofRule: 'no_data', last: [NOW, 92, 'Flat'] })).toContain('Es kommen wieder Messwerte.');
    expect(telegramAlert('no_data', { ...base, value: 25, last: [NOW - 25 * MIN, 120, 'Flat'] })).toContain('seit 25 Min. keine Messwerte</b>\nZuletzt: 120 mg/dL um 04:47');
    expect(telegramAlert('high', { ...base, value: 260, last: [NOW, 260, 'Flat'] })).toContain('Seit mindestens 30 Min. über der Schwelle.');
    expect(telegramAlert('test', { ...base, value: null })).toContain('<i>Test – so sieht ein Alarm aus. Die Tasten unten funktionieren.</i>');
    expect(telegramAlert('low', { ...base, units: 'mmol', value: 64, last, delta5: -4 })).toContain('(−0,2 in 5 Min.)');
    expect(telegramAlert('low', { ...base, value: 64, last, mode: { name: 'Sport', until: null } })).toContain('🏷 Modus: Sport');
    expect(modeNote('de', 'Sport', new Date(NOW + 60 * MIN), 'Europe/Berlin', NOW)).toBe('Modus: Sport bis 06:12');
  });

  it('SMS: bez wartości, odpowiedź 1 / 2, dyżur i eskalacja', () => {
    const o = { person: 'Zosia', value: 52, locale: 'de', brand: 'GlucareHub' };
    expect(smsText('urgent_low', o)).toBe('GlucareHub: Zosia – sehr niedriger Zucker. Antworte 1 = ich kümmere mich, 2 = schlummern.');
    expect(smsText('low', { ...o, onCall: true, replies: false })).toBe('GlucareHub: Zosia – niedriger Zucker. Du hast Bereitschaft.');
    expect(smsText('low', { ...o, escalated: true, replies: false })).toBe('GlucareHub: Zosia – niedriger Zucker. Keine Reaktion der Bereitschaft – Alarm an alle.');
    expect(smsText('no_data', { ...o, value: 25, replies: false })).toBe('GlucareHub: Zosia – seit 25 Min. keine Messwerte.');
    expect(smsText('resolved', { ...o, ofRule: 'urgent_low' })).toBe('GlucareHub: Zosia – Alarm vorbei: sehr niedriger Zucker.');
    expect(smsText('test', o)).toBe('GlucareHub TEST: Zosia – niedriger Zucker (Beispiel). Antworte 1 = ich kümmere mich, 2 = schlummern.');
  });

  it('nazwy reguł w środku zdania: rzeczowniki wielką literą', () => {
    expect(ruleLabel('loop_stale', 'de')).toBe('Loop läuft nicht');
    expect(ruleLabel('phone_battery', 'de-AT')).toBe('Handy-Akku schwach');
    expect(ruleLabel('urgent_low', 'cs')).toBe('very low glucose');
  });

  it('język bez tłumaczeń (cs) dostaje angielski, jak dotąd', () => {
    expect(alertMessage('low', { person: 'Zoe', value: 63, units: 'mg/dl', locale: 'cs', last: null }).title).toBe('🟠 Zoe: 63 mg/dL – low glucose');
    expect(smsText('low', { person: 'Zoe', value: 63, locale: 'uk', brand: 'GlucareHub', replies: false })).toBe('GlucareHub: Zoe – low glucose.');
  });
});

describe('raport z nocy po niemiecku', () => {
  const night = { readings: 96, min: [NOW, 62] as [number, number], max: 210, mean: 128, tir: 81, lowMin: 25, alarms: 2, ackedBy: ['Anna'] };

  it('minimum z godziną, zakres, czas poniżej 70, kto potwierdził alarmy', () => {
    expect(nightLines(night, { units: 'mg/dl', locale: 'de', timeZone: 'Europe/Berlin' })).toEqual([
      'Eine Nacht mit Alarmen oder außerhalb des Zielbereichs.',
      'Minimum 62 mg/dL um 05:12, Maximum 210 mg/dL, Mittelwert 128 mg/dL.',
      'Im Zielbereich 70–180: 81 % · unter 70: etwa 25 Minuten.',
      'Alarme: 2, bestätigt von: Anna.',
    ]);
    expect(nightLines({ ...night, readings: 0 }, { units: 'mg/dl', locale: 'de', timeZone: 'Europe/Berlin' })).toEqual(['Keine Messwerte aus der Nacht.']);
    expect(nightLines({ ...night, alarms: 0, lowMin: 0, max: 180, ackedBy: [] }, { units: 'mmol', locale: 'de', timeZone: 'Europe/Berlin' })[1]).toBe('Minimum 3,4 mmol/L um 05:12, Maximum 10,0 mmol/L, Mittelwert 7,1 mmol/L.');
  });
});

describe('kod SMS i maile odbiorcy po niemiecku', () => {
  it('kod potwierdzający', () => {
    expect(smsCodeText('123456', 'de', 'GlucareHub')).toBe('GlucareHub: Bestätigungscode 123456. Gib ihn der Person, die diese Nummer für Benachrichtigungen eingetragen hat. Wenn dich niemand darum gebeten hat, ignoriere diese Nachricht.');
  });

  it('mail alarmu: treść z serwera, „Ich kümmere mich”, wypis', () => {
    const m = renderMail({ template: 'glucose_alert', payload: { locale: 'de', title: '🔴 Zosia: 52 mg/dL – sehr niedriger Zucker', detail: '-4 mg/dL / 5 min', ackUrl: 'https://app.example.test/#/alerts/act?token=x', link: 'https://app.example.test/dashboard/alerts', unsubscribeUrl: 'https://app.example.test/#/alerts/unsubscribe?token=y' } }, 'GlucareHub');
    expect(m.subject).toBe('🔴 Zosia: 52 mg/dL – sehr niedriger Zucker');
    expect(m.text).toContain('Kümmerst du dich darum? Klicke auf „Ich kümmere mich“');
    expect(m.text).toContain('Das ist eine zusätzliche Benachrichtigung – lass die Alarme deiner CGM-App eingeschaltet.');
    expect(m.html).toContain('✋ Ich kümmere mich');
    expect(m.text).toContain('Du möchtest diese Benachrichtigungen nicht? Abmelden');
  });

  it('potwierdzenie adresu odbiorcy i limit SMS (data po niemiecku)', () => {
    const v = renderMail({ template: 'alert_channel_verification', payload: { locale: 'de', link: 'https://app.example.test/#/alerts/confirm?token=z' } }, 'GlucareHub');
    expect(v.subject).toBe('Bestätige deine Adresse, um GlucareHub-Benachrichtigungen zu bekommen');
    expect(v.html).toContain('Adresse bestätigen');
    const s = renderMail({ template: 'sms_limit_reached', payload: { locale: 'de', limit: 50, resetsAt: '2026-11-01T00:00:00Z' } }, 'GlucareHub');
    expect(s.subject).toBe('GlucareHub: SMS-Limit für diesen Monat aufgebraucht');
    expect(s.text).toContain('Bis 1. November 2026 gehen Alarme nicht per SMS');
  });

  it('pozostałe maile konta po niemiecku na razie po angielsku (bez zmian)', () => {
    expect(renderMail({ template: 'password_changed', payload: { locale: 'de' } }, 'GlucareHub').subject).toBe('Your GlucareHub password was changed');
  });
});
