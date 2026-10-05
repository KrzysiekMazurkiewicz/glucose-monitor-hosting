import { describe, expect, it } from 'vitest';
import { hba1cFromMmolMol, hba1cToMmolMol, readingIssues } from '@/api/medsRules';
import type { MedsReadingItemDto } from '@/api/types';
import en from '@/i18n/locales/en.json';
import de from '@/i18n/locales/de.json';
import pl from '@/i18n/locales/pl.json';
import {
  addDays, dayBounds, dayKey, fmtHba1c, fmtReading, fmtWhen, glucoseConverted, groupByDay, isDay, rangeFor, toNum, tzOffsetMs, utcToZonedInput, zonedToUtc,
} from './medsModel';

/* Leki i pomiary: the pure logic – time zones across the daylight saving changes, ranges, grouping by the person's day, formatting, number input. */

const WAW = 'Europe/Warsaw';
const HOUR = 3_600_000;
const iso = (s: string) => new Date(s).toISOString();

describe('time zone of the person', () => {
  it('the offset follows winter and summer time', () => {
    expect(tzOffsetMs(Date.UTC(2026, 0, 15, 12), WAW)).toBe(HOUR);
    expect(tzOffsetMs(Date.UTC(2026, 6, 15, 12), WAW)).toBe(2 * HOUR);
    expect(tzOffsetMs(Date.UTC(2026, 6, 15, 12), 'UTC')).toBe(0);
  });

  it('a typed local time becomes the UTC instant, also around the spring change (the missing hour moves forward)', () => {
    expect(zonedToUtc('2026-01-15T10:00', WAW)?.toISOString()).toBe('2026-01-15T09:00:00.000Z');
    expect(zonedToUtc('2026-07-15T10:00', WAW)?.toISOString()).toBe('2026-07-15T08:00:00.000Z');
    expect(zonedToUtc('2026-03-29T01:30', WAW)?.toISOString()).toBe('2026-03-29T00:30:00.000Z'); // CET
    expect(zonedToUtc('2026-03-29T03:30', WAW)?.toISOString()).toBe('2026-03-29T01:30:00.000Z'); // CEST
    expect(zonedToUtc('2026-03-29T02:30', WAW)?.toISOString()).toBe('2026-03-29T01:30:00.000Z'); // 02:30 does not exist: it is 03:30
  });

  it('the hour that happens twice in autumn is the first occurrence; the clock shown for both instants is the same', () => {
    expect(zonedToUtc('2026-10-25T02:30', WAW)?.toISOString()).toBe('2026-10-25T00:30:00.000Z');
    expect(utcToZonedInput('2026-10-25T00:30:00Z', WAW)).toBe('2026-10-25T02:30');
    expect(utcToZonedInput('2026-10-25T01:30:00Z', WAW)).toBe('2026-10-25T02:30');
    expect(utcToZonedInput('2026-10-25T02:30:00Z', WAW)).toBe('2026-10-25T03:30');
  });

  it('a time that goes to the screen and back is the same instant (round trip over a year, every 7 h 13 min)', () => {
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += (7 * 60 + 13) * 60_000) {
      const minute = Math.floor(t / 60_000) * 60_000;
      const back = zonedToUtc(utcToZonedInput(minute, WAW), WAW)!.getTime();
      // inside the repeated autumn hour the second occurrence maps to the first one (an hour earlier): that is the documented rule
      expect(back === minute || back === minute - HOUR, new Date(minute).toISOString()).toBe(true);
    }
  });

  it('rejects impossible dates and times instead of rolling them over', () => {
    expect(zonedToUtc('2026-02-30T10:00', WAW)).toBeNull();
    expect(zonedToUtc('2026-13-01T10:00', WAW)).toBeNull();
    expect(zonedToUtc('2026-01-15T24:00', WAW)).toBeNull();
    expect(zonedToUtc('2026-01-15T10:61', WAW)).toBeNull();
    expect(zonedToUtc('2026-01-15 10:00', WAW)).toBeNull();
    expect(zonedToUtc('', WAW)).toBeNull();
  });

  it('a day is 24 hours long, 23 at the spring change and 25 at the autumn one', () => {
    const len = (day: string) => { const b = dayBounds(day, WAW); return (b.to.getTime() - b.from.getTime()) / HOUR; };
    expect(len('2026-10-13')).toBe(24);
    expect(len('2026-03-29')).toBe(23);
    expect(len('2026-10-25')).toBe(25);
    expect(dayBounds('2026-10-13', WAW).from.toISOString()).toBe('2026-10-12T22:00:00.000Z');
  });

  it('the calendar day of an instant is the person\'s day, not the UTC one', () => {
    expect(dayKey('2026-10-13T21:59:00Z', WAW)).toBe('2026-10-13');
    expect(dayKey('2026-10-13T22:01:00Z', WAW)).toBe('2026-10-14');
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(isDay('2026-02-28')).toBe(true);
    expect(isDay('2026-02-30')).toBe(false);
    expect(isDay('')).toBe(false);
  });
});

describe('date ranges', () => {
  const now = Date.parse('2026-10-13T10:00:00Z'); // 12:00 in Warsaw

  it('today starts at local midnight and ends now (plus the 5 minutes the API allows); 7 and 30 days start on the first local day', () => {
    expect(rangeFor('today', now, WAW)).toEqual({ from: '2026-10-12T22:00:00.000Z', to: '2026-10-13T10:05:00.000Z' });
    expect(rangeFor('7d', now, WAW)).toEqual({ from: '2026-10-06T22:00:00.000Z', to: '2026-10-13T10:05:00.000Z' });
    expect(rangeFor('30d', now, WAW)).toEqual({ from: '2026-09-13T22:00:00.000Z', to: '2026-10-13T10:05:00.000Z' });
  });

  it('a custom range runs from the start of the first day to the end of the last one, in the person\'s zone, also across a time change', () => {
    expect(rangeFor('custom', now, WAW, { from: '2026-10-01', to: '2026-10-03' })).toEqual({ from: '2026-09-30T22:00:00.000Z', to: '2026-10-03T21:59:59.999Z' });
    expect(rangeFor('custom', now, WAW, { from: '2026-03-28', to: '2026-03-30' })).toEqual({ from: '2026-03-27T23:00:00.000Z', to: '2026-03-30T21:59:59.999Z' });
    expect(rangeFor('custom', now, WAW, { from: '2026-10-13', to: '2026-10-13' })).toEqual({ from: '2026-10-12T22:00:00.000Z', to: '2026-10-13T21:59:59.999Z' });
  });

  it('says why a custom range is impossible', () => {
    expect(rangeFor('custom', now, WAW, { from: '2026-10-05', to: '2026-10-01' })).toBe('order');
    expect(rangeFor('custom', now, WAW, { from: '2025-01-01', to: '2026-10-01' })).toBe('long');
    // 366 calendar days (13 Oct 2025 to 13 Oct 2026, both included) are allowed, one more is not
    expect(rangeFor('custom', now, WAW, { from: '2025-10-13', to: '2026-10-13' })).toEqual({ from: '2025-10-12T22:00:00.000Z', to: '2026-10-13T21:59:59.999Z' });
    expect(rangeFor('custom', now, WAW, { from: '2025-10-12', to: '2026-10-13' })).toBe('long');
    expect(rangeFor('custom', now, WAW, { from: '', to: '2026-10-01' })).toBe('invalid');
    expect(rangeFor('custom', now, WAW, { from: '2026-02-30', to: '2026-03-01' })).toBe('invalid');
    expect(rangeFor('custom', now, WAW)).toBe('invalid');
  });

  it('groups the newest-first entries by the person\'s day', () => {
    const items = [
      { at: iso('2026-10-14T08:00:00Z'), n: 1 }, { at: iso('2026-10-13T22:01:00Z'), n: 2 }, // 00:01 on the 14th, local
      { at: iso('2026-10-13T21:59:00Z'), n: 3 }, { at: iso('2026-10-12T10:00:00Z'), n: 4 },
    ];
    expect(groupByDay(items, WAW).map((g) => [g.day, g.items.map((i) => i.n)])).toEqual([['2026-10-14', [1, 2]], ['2026-10-13', [3]], ['2026-10-12', [4]]]);
    expect(groupByDay(items, 'UTC').map((g) => g.day)).toEqual(['2026-10-14', '2026-10-13', '2026-10-12']);
    expect(groupByDay([], WAW)).toEqual([]);
  });
});

describe('numbers and formatting', () => {
  it('a number may be typed with a comma or a dot; empty is null and garbage is NaN', () => {
    expect(toNum('5,6')).toBe(5.6);
    expect(toNum(' 5.6 ')).toBe(5.6);
    expect(toNum('')).toBeNull();
    expect(toNum('   ')).toBeNull();
    expect(Number.isNaN(toNum('abc')!)).toBe(true);
    expect(Number.isNaN(toNum('1,2,3')!)).toBe(true);
  });

  const reading = (over: Partial<MedsReadingItemDto>): MedsReadingItemDto => ({
    id: 'r', source: 'meds', kind: 'reading', type: 'glucose', at: '2026-10-13T10:00:00.000Z', value: 100, value2: null, unit: 'mg/dl', valueMgdl: 100, note: null, ...over,
  });

  it('a reading is shown exactly as it was entered, with its unit', () => {
    expect(fmtReading(reading({ value: 5.6, unit: 'mmol', valueMgdl: 100.9 }), 'pl')).toBe('5,6 mmol/L');
    expect(fmtReading(reading({ value: 5.6, unit: 'mmol', valueMgdl: 100.9 }), 'en')).toBe('5.6 mmol/L');
    expect(fmtReading(reading({ value: 100 }), 'pl')).toBe('100 mg/dL');
    expect(fmtReading(reading({ type: 'weight', value: 72.4, unit: 'kg', valueMgdl: null }), 'pl')).toBe('72,4 kg');
    expect(fmtReading(reading({ type: 'blood_pressure', value: 120, value2: 80, unit: 'mmhg', valueMgdl: null }), 'pl')).toBe('120/80 mmHg');
    expect(fmtReading(reading({ type: 'ketones', value: 0.6, unit: 'mmol/l', valueMgdl: null }), 'pl')).toBe('0,6 mmol/L');
    expect(fmtReading(reading({ type: 'temperature', value: 36.6, unit: 'c', valueMgdl: null }), 'pl')).toBe('36,6 °C');
  });

  it('glucose entered in the other unit gets one conversion beside it, never instead of it', () => {
    expect(glucoseConverted(reading({ value: 5.6, unit: 'mmol', valueMgdl: 100.9 }), 'mg/dl', 'pl')).toBe('101 mg/dL');
    expect(glucoseConverted(reading({ value: 100 }), 'mmol', 'pl')).toBe('5,6 mmol/L');
    expect(glucoseConverted(reading({ value: 5.6, unit: 'mmol', valueMgdl: 100.9 }), 'mmol', 'pl')).toBeNull();
    expect(glucoseConverted(reading({ value: 100 }), 'mg/dl', 'pl')).toBeNull();
    expect(glucoseConverted(reading({ type: 'weight', value: 70, unit: 'kg', valueMgdl: null }), 'mmol', 'pl')).toBeNull();
  });

  it('HbA1c in % with the IFCC value, and back', () => {
    expect(fmtHba1c(7.2, 'pl')).toBe('7,2 % (55 mmol/mol)');
    expect(fmtHba1c(5.7, 'en')).toBe('5.7 % (39 mmol/mol)');
    expect(hba1cToMmolMol(6.5)).toBe(48);
    expect(hba1cFromMmolMol(48)).toBe(6.5);
    expect(hba1cFromMmolMol(hba1cToMmolMol(8.1))).toBeCloseTo(8.1, 0);
  });

  it('"last taken": relative for two days, then the day; always the person\'s clock', () => {
    const now = Date.parse('2026-10-13T10:00:00Z');
    expect(fmtWhen('2026-10-13T07:00:00Z', now, WAW, 'pl')).toMatch(/^3 .+ \(09:00\)$/); // "3 godz. temu (09:00)"; the wording is the ICU data's
    expect(fmtWhen('2026-10-13T09:50:00Z', now, WAW, 'pl')).toMatch(/^10 .+ \(11:50\)$/);
    expect(fmtWhen('2026-10-13T10:02:00Z', now, WAW, 'pl')).toBe('12:02'); // a little ahead of this browser's clock
    expect(fmtWhen('2026-10-09T06:30:00Z', now, WAW, 'pl')).toMatch(/, 08:30$/);
    expect(fmtWhen('2026-10-13T07:00:00Z', now, WAW, 'en')).toMatch(/^3 .+ \(09:00\)$/);
  });

  it('the rules for readings are the backend\'s (one source for the forms and the mock)', () => {
    expect(readingIssues({ type: 'glucose', value: 5.6, unit: 'mmol' })).toEqual([]);
    expect(readingIssues({ type: 'glucose', value: 5.65, unit: 'mmol' }).map((i) => i.code)).toEqual(['decimals']);
    expect(readingIssues({ type: 'blood_pressure', value: 120, value2: 80, unit: 'mmhg' })).toEqual([]);
  });
});

describe('messages of the problems of this screen', () => {
  const codes = [
    'screen_not_entitled', 'medication_not_found', 'intake_not_found', 'measurement_not_found', 'medication_archived', 'medication_in_use', 'too_many_medications',
    'intake_duplicate', 'measurement_duplicate', 'meds_at_out_of_range', 'meds_range_too_long',
  ];
  it('every code the screen can get has a message in all three languages', () => {
    const L = { en, pl, de } as Record<string, Record<string, string>>;
    for (const lang of ['en', 'pl', 'de']) for (const c of codes) expect(L[lang]![`problem_${c}`], `${lang}.problem_${c}`).toBeTruthy();
  });
});
