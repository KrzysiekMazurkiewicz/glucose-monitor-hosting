import { describe, expect, it } from 'vitest';
import { buildReadings, buildTempBasals, buildTreatments } from '../../src/services/glucose.js';

const T0 = Date.parse('2026-03-10T12:00:00Z');

describe('times from Nightscout are whole milliseconds (the archives cast them to bigint)', () => {
  it('buildReadings, buildTreatments and buildTempBasals round a fractional `date` / `mills`', () => {
    expect(buildReadings([{ type: 'sgv', sgv: 120, date: T0 + 0.25, direction: 'Flat' }, { type: 'sgv', sgv: 121, date: T0 + 300_000.5 }]))
      .toEqual([[T0, 120, 'Flat'], [T0 + 300_001, 121, null]]);
    expect(buildTreatments([{ eventType: 'Meal Bolus', carbs: 30, mills: T0 + 0.6 }])).toEqual([{ at: T0 + 1, kind: 'meal', carbs: 30 }]);
    expect(buildTempBasals([{ eventType: 'Temp Basal', absolute: 0.5, duration: 30, mills: T0 + 0.4 }])).toEqual([{ at: T0, rate: 0.5, minutes: 30 }]);
    for (const [t] of buildReadings([{ sgv: 100, date: T0 + 123.456 }])) expect(Number.isInteger(t)).toBe(true);
  });

  it('whole-millisecond and ISO times are unchanged', () => {
    expect(buildReadings([{ sgv: 100, date: T0 }, { sgv: 101, dateString: new Date(T0 + 300_000).toISOString() }])).toEqual([[T0, 100, null], [T0 + 300_000, 101, null]]);
  });
});
