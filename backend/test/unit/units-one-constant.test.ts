import { describe, expect, it } from 'vitest';
import { alertMessage, telegramAlert } from '../../src/services/alerts.js';
import { buildProfile } from '../../src/services/glucose.js';
import { profileDoc } from '../../src/services/ns-sync.js';
import { nightLines, summarizeNight } from '../../src/services/shifts.js';

/*
 * Every conversion in the services goes through the one Nightscout factor (18.01559, src/domain/glucose-units.ts). The values below are
 * the ones where the factors used before (a bare 18 in the alert texts, 18.016 in the profile, the CSV and the measurements) gave
 * another last digit; the old result is in each comment. These are the "CONTRACT CHANGE" values of step UB1.
 */

const TZ = 'Europe/Warsaw';
const NOW = Date.parse('2026-01-15T04:12:00Z');

describe('alert texts in mmol/L (was a bare 18)', () => {
  it('118 mg/dL is 6.5 mmol/L, as Nightscout shows it (was 6.6)', () => {
    expect(alertMessage('low', { person: 'Zoe', value: 118, units: 'mmol', locale: 'en', last: null }).title).toBe('🟠 Zoe: 6.5 mmol/L – low glucose');
    const last: [number, number, 'Flat'] = [NOW - 120_000, 118, 'Flat'];
    const txt = telegramAlert('low', { person: 'Patrycja', units: 'mmol', locale: 'pl', now: NOW, timeZone: TZ, value: 118, last });
    expect(txt.split('\n')[1]).toBe('<b>6,5 mmol/L →</b>');
  });

  it('keeps mg/dL as it was', () => {
    expect(alertMessage('low', { person: 'Zoe', value: 118, units: 'mg/dl', locale: 'en', last: null }).title).toBe('🟠 Zoe: 118 mg/dL – low glucose');
  });
});

describe('night report in mmol/L (was a bare 18)', () => {
  it('181 mg/dL is 10.0 mmol/L, 118 is 6.5 (were 10.1 and 6.6)', () => {
    const t0 = Date.parse('2026-01-15T21:00:00Z');
    const s = summarizeNight([[t0, 118], [t0 + 300_000, 181], [t0 + 600_000, 118]], []);
    const lines = nightLines(s, { units: 'mmol', locale: 'pl', timeZone: TZ });
    expect(lines[1]).toBe('Minimum 6,5 mmol/L o 22:00, maksimum 10,0 mmol/L, średnio 7,7 mmol/L.');
  });
});

describe('Nightscout profile in mmol/L (was 18.016)', () => {
  const at = new Date('2026-03-10T10:00:00Z');
  const base = { name: 'P', units: 'mmol' as const, timezone: TZ, dia: 5, basal: [{ min: 0, value: 1 }], carbRatio: [{ min: 0, value: 10 }], startDate: null };

  it('written: a sensitivity of 345 mg/dL is 19.2 mmol/L (was 19.1), 572 is 31.8 (was 31.7)', () => {
    const doc = profileDoc({ ...base, sens: [{ min: 0, value: 345 }, { min: 60, value: 572 }], targetLow: [{ min: 0, value: 118 }], targetHigh: [{ min: 0, value: 181 }] }, at) as { store: { P: { sens: { value: number }[]; target_low: { value: number }[]; target_high: { value: number }[] } } };
    expect(doc.store.P.sens.map((b) => b.value)).toEqual([19.2, 31.8]);
    expect(doc.store.P.target_low[0]!.value).toBe(6.5);
    expect(doc.store.P.target_high[0]!.value).toBe(10);
  });

  it('read back: 1.6 / 2.2 / 6.0 mmol/L are 28.82 / 39.63 / 108.09 mg/dL (were 28.83 / 39.64 / 108.1)', () => {
    const p = buildProfile([{
      startDate: '2026-03-01T00:00:00Z', defaultProfile: 'P', units: 'mmol',
      store: { P: { units: 'mmol', basal: [{ time: '00:00', value: 1 }], sens: [{ time: '00:00', value: 1.6 }, { time: '06:00', value: 2.2 }], target_low: [{ time: '00:00', value: 6 }], target_high: [{ time: '00:00', value: 7 }] } },
    }])!;
    expect(p.sens.map((b) => b.value)).toEqual([28.82, 39.63]);
    expect(p.targetLow[0]!.value).toBe(108.09);
  });
});
