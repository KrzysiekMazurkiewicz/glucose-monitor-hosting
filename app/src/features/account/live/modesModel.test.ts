import { describe, expect, it } from 'vitest';
import type { ModesDto } from '@/api/types';
import { MODE_LIMITS, MODE_PRESETS } from '@/api/mock/modes';
import {
  DURATIONS, defaultDuration, effectiveOf, fmtGlucose, fmtStamp, fmtUntil, highOptions, lowOptions, nameProblem, nameTaken, presetValues, sameName, snoozeOptions,
} from './modesModel';

const bounds: ModesDto['bounds'] = {
  low: { ...MODE_LIMITS.low }, high: { ...MODE_LIMITS.high }, snoozeMin: { ...MODE_LIMITS.snoozeMin }, nameMax: 40, maxModes: 12, minDurationMin: 5, maxDurationMin: 10_080, defaultSnoozeMin: 15,
};
const base: ModesDto['base'] = { low: { threshold: 70, enabled: true }, high: { threshold: 250, enabled: true } };

describe('nameProblem (the same rule as the backend)', () => {
  it('accepts letters (also Polish and German), digits, space and _ . , + / ( ) -', () => {
    for (const ok of ['Sport', 'Choroba 2', 'Żółć', 'Müdigkeit', 'bieg (5 km)', 'a_b.c,d+e/f-g', '7 dni']) expect(nameProblem(ok, 40), ok).toBeNull();
  });
  it('rejects empty, too long and characters that could carry markup', () => {
    expect(nameProblem('', 40)).toBe('empty');
    expect(nameProblem('   ', 40)).toBe('empty');
    expect(nameProblem('x'.repeat(41), 40)).toBe('long');
    expect(nameProblem('x'.repeat(40), 40)).toBeNull();
    for (const bad of ['<b>x</b>', 'a&b', 'a"b', "a'b", 'a\nb', '-start', ' _x', 'a;b', 'a|b']) expect(nameProblem(bad, 40), bad).toBe('chars');
  });
  it('trims before checking, like the server', () => {
    expect(nameProblem('  Sport  ', 40)).toBeNull();
    expect(nameProblem(`  ${'x'.repeat(40)}  `, 40)).toBeNull();
  });
});

describe('fmtGlucose', () => {
  it('mg/dL as is, mmol/L with one decimal and the language decimal separator', () => {
    expect(fmtGlucose(90, 'mg/dl', 'pl')).toBe('90 mg/dL');
    expect(fmtGlucose(90, 'mmol', 'pl')).toBe('5,0 mmol/L');
    expect(fmtGlucose(90, 'mmol', 'en')).toBe('5.0 mmol/L');
    expect(fmtGlucose(250, 'mmol', 'de')).toBe('13,9 mmol/L');
  });
});

describe('fmtUntil: the end of a mode in the person’s own time zone', () => {
  const warsaw = 'Europe/Warsaw';
  it('the time alone when the end is on the same day (in the person’s zone), a date with the time otherwise', () => {
    const now = Date.parse('2026-10-05T10:00:00Z'); // 12:00 in Warsaw (CEST)
    expect(fmtUntil('2026-10-05T16:00:00Z', warsaw, now, 'pl')).toBe('18:00');
    expect(fmtUntil('2026-10-06T16:00:00Z', warsaw, now, 'pl')).toMatch(/^6 paź\.? 18:00$/);
    expect(fmtUntil('2026-10-06T16:00:00Z', warsaw, now, 'en')).toMatch(/^Oct 6 18:00$/);
  });
  it('"same day" is judged in the person’s zone, not in UTC: 23:30 UTC is already tomorrow in Warsaw', () => {
    const now = Date.parse('2026-10-05T21:30:00Z'); // 23:30 in Warsaw
    expect(fmtUntil('2026-10-05T22:30:00Z', warsaw, now, 'pl')).toMatch(/^6 paź\.? 00:30$/); // 00:30 the next day there
    expect(fmtUntil('2026-10-05T21:45:00Z', warsaw, now, 'pl')).toBe('23:45');
  });
  it('midnight is 00:xx, never 24:xx', () => {
    expect(fmtUntil('2026-10-05T22:05:00Z', warsaw, Date.parse('2026-10-05T21:00:00Z'), 'en')).toMatch(/00:05$/);
  });
  it('daylight saving: 01:30 UTC on 2027-03-28 is 03:30 in Warsaw (the clocks jumped), and 2026-10-25 01:30 UTC is 02:30 (after the fall back)', () => {
    expect(fmtUntil('2027-03-28T01:30:00Z', warsaw, Date.parse('2027-03-28T00:30:00Z'), 'pl')).toBe('03:30');
    expect(fmtUntil('2026-10-25T01:30:00Z', warsaw, Date.parse('2026-10-25T00:30:00Z'), 'pl')).toBe('02:30');
  });
  it('an unknown time zone falls back to UTC instead of throwing', () => {
    expect(fmtUntil('2026-10-05T16:00:00Z', 'Nowhere/Land', Date.parse('2026-10-05T10:00:00Z'), 'pl')).toBe('16:00');
  });
  it('fmtStamp gives a date and a time in the zone', () => {
    expect(fmtStamp('2026-10-05T16:00:00Z', warsaw, 'en')).toMatch(/Oct 5.*18:00/);
  });
});

describe('select options stay within the server bounds and always include the saved value', () => {
  it('low 60–120 step 5, high 140–350 step 10, snooze 5–30 step 5', () => {
    expect(lowOptions(bounds, null)).toEqual([60, 65, 70, 75, 80, 85, 90, 95, 100, 105, 110, 115, 120]);
    expect(highOptions(bounds, null)[0]).toBe(140);
    expect(highOptions(bounds, null).at(-1)).toBe(350);
    expect(highOptions(bounds, null)).toHaveLength(22);
    expect(snoozeOptions(bounds, null)).toEqual([5, 10, 15, 20, 25, 30]);
  });
  it('a value saved earlier (for instance through the API) is added in place, sorted, and not duplicated', () => {
    expect(lowOptions(bounds, 63)).toContain(63);
    expect(lowOptions(bounds, 63).indexOf(63)).toBe(lowOptions(bounds, 63).indexOf(65) - 1);
    expect(lowOptions(bounds, 90).filter((x) => x === 90)).toHaveLength(1);
    expect(snoozeOptions(bounds, 12)).toEqual([5, 10, 12, 15, 20, 25, 30]);
  });
});

describe('effectiveOf: the preview of what the engine will apply', () => {
  it('the low threshold only rises above the person’s own, the high one is the mode’s value, the snooze defaults to 15', () => {
    expect(effectiveOf(base, bounds, { lowThreshold: 90, highThreshold: null, snoozeMin: null })).toEqual({ low: 90, high: 250, snoozeMin: 15 });
    expect(effectiveOf(base, bounds, { lowThreshold: 60, highThreshold: 200, snoozeMin: 10 })).toEqual({ low: 70, high: 200, snoozeMin: 10 });
    expect(effectiveOf(base, bounds, { lowThreshold: null, highThreshold: 300, snoozeMin: null })).toEqual({ low: 70, high: 300, snoozeMin: 15 });
    expect(effectiveOf({ ...base, low: { threshold: 100, enabled: true } }, bounds, { lowThreshold: 90, highThreshold: null, snoozeMin: null }).low).toBe(100);
  });
});

describe('durations, presets and names', () => {
  it('the offered durations are all within the server bounds and the defaults are among them', () => {
    for (const m of DURATIONS) expect(m >= bounds.minDurationMin && m <= bounds.maxDurationMin, String(m)).toBe(true);
    for (const k of ['day', 'illness', 'activity'] as const) expect(DURATIONS as readonly number[]).toContain(defaultDuration(k));
    expect(defaultDuration('illness')).toBe(3 * 1440); // "turns itself off after 3 days" of the mock-up
    expect(defaultDuration('activity')).toBe(120);
  });
  it('a preset becomes the values of a new mode under the given name', () => {
    expect(presetValues(MODE_PRESETS[0]!, 'Sport')).toEqual({ name: 'Sport', kind: 'activity', lowThreshold: 90, highThreshold: null, snoozeMin: null });
  });
  it('names compare without regard to case and spaces at the ends; an edit does not clash with itself', () => {
    expect(sameName(' Sport ', 'sport')).toBe(true);
    expect(sameName('Sport', 'Sport 2')).toBe(false);
    const modes = [{ id: 'a', name: 'Sport' }, { id: 'b', name: 'Choroba' }] as never[];
    expect(nameTaken(modes, 'SPORT')).toBe(true);
    expect(nameTaken(modes, 'sport', 'a')).toBe(false);
    expect(nameTaken(modes, 'sport', 'b')).toBe(true);
  });
});
