import { describe, expect, it } from 'vitest';
import { alertMessage, breaksQuiet, evaluateRule, inQuiet, telegramAlert, type EvalInput } from '../../src/services/alerts.js';
import type { Reading } from '../../src/services/glucose.js';

const MIN = 60_000;
const NOW = Date.parse('2026-10-03T03:12:00Z');
/** odczyty co 5 min kończące się `agoMin` minut temu; ostatnia wartość = values.at(-1) */
const series = (values: number[], agoMin = 1): Reading[] => values.map((v, i) => [NOW - agoMin * MIN - (values.length - 1 - i) * 5 * MIN, v, 'Flat']);
const input = (o: Partial<EvalInput> = {}): EvalInput => ({ readings: [], loop: null, device: null, sensorLifeDays: 10, ...o });

describe('evaluateRule', () => {
  it('no_data: odczyt starszy niż próg = on (wartość w minutach); nigdy nie było odczytu = off', () => {
    expect(evaluateRule('no_data', 20, input({ readings: series([120], 25) }), NOW)).toEqual({ state: 'on', value: 25 });
    expect(evaluateRule('no_data', 20, input({ readings: series([120], 5) }), NOW)).toEqual({ state: 'off' });
    expect(evaluateRule('no_data', 20, input(), NOW)).toEqual({ state: 'off' });
  });

  it('no_data: pusta migawka po dobie ciszy liczy wiek od ostatniego odczytu z archiwum (nie kończy alarmu)', () => {
    expect(evaluateRule('no_data', 20, input({ lastReadingAt: NOW - 25 * 60 * MIN }), NOW)).toEqual({ state: 'on', value: 1500 });
    expect(evaluateRule('no_data', 20, input({ lastReadingAt: null }), NOW)).toEqual({ state: 'off' }); // ani w migawce, ani w archiwum
    expect(evaluateRule('no_data', 20, input({ readings: series([120], 5), lastReadingAt: NOW - 25 * 60 * MIN }), NOW)).toEqual({ state: 'off' }); // migawka ma pierwszeństwo
  });
  it('niski / bardzo niski z histerezą 5 mg/dL; nieświeży odczyt = bez zmian', () => {
    expect(evaluateRule('urgent_low', 54, input({ readings: series([70, 60, 52]) }), NOW)).toEqual({ state: 'on', value: 52 });
    expect(evaluateRule('low', 70, input({ readings: series([72]) }), NOW)).toEqual({ state: 'hold' });
    expect(evaluateRule('low', 70, input({ readings: series([75]) }), NOW)).toEqual({ state: 'off' });
    expect(evaluateRule('low', 70, input({ readings: series([50], 30) }), NOW)).toEqual({ state: 'hold' });
  });
  it('wysoki: dopiero gdy całe 30 min powyżej progu', () => {
    expect(evaluateRule('high', 250, input({ readings: series([260, 270, 280, 290, 300, 310, 300]) }), NOW)).toEqual({ state: 'on', value: 300 });
    expect(evaluateRule('high', 250, input({ readings: series([200, 230, 260, 270, 280, 290, 300]) }), NOW)).toEqual({ state: 'hold' });
    expect(evaluateRule('high', 250, input({ readings: series([300, 230]) }), NOW)).toEqual({ state: 'off' });
  });
  it('szybki spadek: ≥ 3 mg/dL na minutę w ostatnich 15 min (wartość na 5 min)', () => {
    expect(evaluateRule('fast_drop', 30, input({ readings: series([160, 140, 120, 100]) }), NOW)).toEqual({ state: 'on', value: -20 });
    expect(evaluateRule('fast_drop', 30, input({ readings: series([120, 118, 117, 115]) }), NOW)).toEqual({ state: 'off' });
  });
  it('pętla: tylko gdy kiedyś była; sensor: ten sam start = ten sam klucz; bateria z histerezą', () => {
    const loop = { app: 'AAPS', at: NOW - 40 * MIN, iob: null, cob: null, basalRate: null, basalMinutesLeft: null, forecast: [] };
    expect(evaluateRule('loop_stale', 30, input({ loop }), NOW)).toEqual({ state: 'on', value: 40 });
    expect(evaluateRule('loop_stale', 30, input(), NOW)).toEqual({ state: 'off' });
    const device = { uploaderBattery: 15, pumpBattery: null, pumpReservoir: null, sensorStartedAt: NOW - 9.5 * 86_400_000, siteChangedAt: null, insulinChangedAt: null };
    expect(evaluateRule('sensor_ending', 24, input({ device }), NOW)).toEqual({ state: 'on', value: 12, key: String(device.sensorStartedAt) });
    expect(evaluateRule('sensor_ending', 24, input({ device, sensorLifeDays: 14 }), NOW)).toEqual({ state: 'off' });
    expect(evaluateRule('phone_battery', 20, input({ device }), NOW)).toEqual({ state: 'on', value: 15 });
    expect(evaluateRule('phone_battery', 20, input({ device: { ...device, uploaderBattery: 22 } }), NOW)).toEqual({ state: 'hold' });
  });
});

describe('inQuiet', () => {
  it('przez północ (22:00–07:00), w ciągu dnia i wyłączone', () => {
    const q = { enabled: true, start: 22 * 60, end: 7 * 60 };
    expect(inQuiet(q, 23 * 60)).toBe(true);
    expect(inQuiet(q, 3 * 60)).toBe(true);
    expect(inQuiet(q, 7 * 60)).toBe(false);
    expect(inQuiet({ enabled: true, start: 13 * 60, end: 15 * 60 }, 14 * 60)).toBe(true);
    expect(inQuiet({ ...q, enabled: false }, 23 * 60)).toBe(false);
  });
});

describe('breaksQuiet', () => {
  it('niski przebija ciszę, dopóki rodzic go nie wyciszy; brak danych i bardzo niski zawsze; reszta nigdy', () => {
    expect(breaksQuiet('low', { muteLow: false })).toBe(true);
    expect(breaksQuiet('low', { muteLow: true })).toBe(false);
    for (const muteLow of [false, true]) {
      expect(breaksQuiet('no_data', { muteLow })).toBe(true);
      expect(breaksQuiet('urgent_low', { muteLow })).toBe(true);
      for (const rule of ['high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery'] as const) expect(breaksQuiet(rule, { muteLow })).toBe(false);
    }
  });
});

describe('alertMessage', () => {
  it('wartość w jednostkach osoby, strzałka, zmiana na 5 min; po angielsku też', () => {
    const last: Reading = [NOW, 52, 'FortyFiveDown'];
    expect(alertMessage('urgent_low', { person: 'Zosia', value: 52, units: 'mg/dl', locale: 'pl', last, delta5: -4 })).toEqual({ title: '🔴 Zosia: 52 mg/dL ↘ – bardzo niski cukier', detail: '-4 mg/dL / 5 min' });
    expect(alertMessage('low', { person: 'Zoe', value: 63, units: 'mmol', locale: 'en', last: null }).title).toBe('🟠 Zoe: 3.5 mmol/L – low glucose');
    const t = alertMessage('test', { person: 'Zosia', value: null, units: 'mg/dl', locale: 'pl' });
    expect(t.title).toBe('🧪 TEST · 🟠 Zosia: 64 mg/dL ↘ – niski cukier');
    expect(t.detail).toContain('-4 mg/dL / 5 min');
  });
});

describe('telegramAlert (HTML)', () => {
  const base = { person: 'Patrycja', units: 'mg/dl' as const, locale: 'pl', now: NOW, timeZone: 'Europe/Warsaw' };
  it('niski cukier: kto i co pogrubione, wartość ze strzałką i zmianą, kiedy był odczyt', () => {
    const txt = telegramAlert('low', { ...base, value: 64, last: [NOW - 2 * MIN, 64, 'FortyFiveDown'], delta5: -4 });
    expect(txt.split('\n')).toEqual(['<b>🟠 Patrycja · niski cukier</b>', '<b>64 mg/dL ↘</b> (−4 w 5 min)', 'Odczyt 2 min temu, 05:10']);
  });
  it('koniec alarmu, brak danych, test; imię escapowane', () => {
    expect(telegramAlert('resolved', { ...base, value: 92, ofRule: 'low', last: [NOW, 92, 'Flat'] })).toBe('<b>✅ Patrycja · koniec alarmu: niski cukier</b>\nTeraz <b>92 mg/dL →</b>');
    expect(telegramAlert('no_data', { ...base, value: 25, last: [NOW - 25 * MIN, 120, 'Flat'] })).toContain('brak odczytów od 25 min</b>\nOstatni: 120 mg/dL o 04:47');
    expect(telegramAlert('test', { ...base, value: null })).toContain('<i>Test');
    expect(telegramAlert('low', { ...base, person: '<Ola>', value: 60 })).toContain('&lt;Ola&gt;');
  });
});
