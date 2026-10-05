import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MGDL_PER_MMOL, toDisplay, type GlucoseUnit } from '../../src/domain/glucose-units.js';
import { UNIT_LABELS, formatDate, formatGlucose, formatGlucoseDelta, formatGlucoseRange, formatNumber, formatTime } from '../../src/i18n/format.js';
import { resolveLocale, type DecimalStyle, type HourCycle } from '../../src/i18n/locale.js';

/*
 * The strings are exact, and the same on Node 24 and 26 whatever the ICU version: qa/contract/vectors/locale.json is the contract the
 * app and the backend share, and every vector below is checked against it. A non-breaking space looks like a plain one in a failure
 * message, so a mismatch spells the characters out.
 */

interface Expected { [tag: string]: string }
interface Vectors {
  time: { name: string; timeZone: string; at: string; h23: Expected; h12: Expected }[];
  number: { name: string; value: number; fractionDigits: number; expected: Expected }[];
  decimalOverride: { name: string; value: number; fractionDigits: number; decimal: DecimalStyle; expected: Expected }[];
  glucose: {
    level: { name: string; mgdl: number; units: GlucoseUnit; unit?: boolean; decimal?: DecimalStyle; expected: Expected }[];
    delta: { name: string; deltaMgdl: number; units: GlucoseUnit; unit?: boolean; minus?: 'unicode' | 'ascii'; decimal?: DecimalStyle; expected: Expected }[];
    range: { name: string; lowMgdl: number; highMgdl: number; units: GlucoseUnit; unit?: boolean; decimal?: DecimalStyle; expected: Expected }[];
  };
}
const vectors = JSON.parse(readFileSync(new URL('../../../qa/contract/vectors/locale.json', import.meta.url), 'utf8')) as Vectors;

const visible = (text: string) => text.replace(/(?! )\s|[\u2212\u2013\u00b1]/g, (c) => `\\u${c.codePointAt(0)!.toString(16).padStart(4, '0')}`);
function same(label: string, actual: string, expected: string): void {
  expect(visible(actual), `${label}: got ${visible(actual)}, the vector says ${visible(expected)}`).toBe(visible(expected));
}
const locale = (tag: string, hourCycle?: HourCycle, decimal?: DecimalStyle) => resolveLocale([{ locale: tag, format: { ...(hourCycle ? { hourCycle } : {}), ...(decimal ? { decimal } : {}) } }]);

describe('the shared vectors', () => {
  for (const c of vectors.time) {
    it(`write ${c.name} (${c.timeZone}) in 24 h and in 12 h for every region`, () => {
      for (const [tag, expected] of Object.entries(c.h23)) same(`${tag} 24 h`, formatTime(Date.parse(c.at), locale(tag, 'h23'), c.timeZone), expected);
      for (const [tag, expected] of Object.entries(c.h12)) same(`${tag} 12 h`, formatTime(Date.parse(c.at), locale(tag, 'h12'), c.timeZone), expected);
    });
  }

  for (const c of vectors.number) {
    it(`write ${c.name} with exactly ${c.fractionDigits} fraction digits`, () => {
      for (const [tag, expected] of Object.entries(c.expected)) same(tag, formatNumber(c.value, locale(tag), { digits: c.fractionDigits }), expected);
    });
  }

  for (const c of vectors.decimalOverride) {
    it(`write numbers for a person who chose a decimal ${c.decimal}: ${c.name}`, () => {
      for (const [tag, expected] of Object.entries(c.expected)) same(`${tag} ${c.decimal}`, formatNumber(c.value, locale(tag, undefined, c.decimal), { digits: c.fractionDigits }), expected);
    });
  }

  for (const c of vectors.glucose.level) {
    it(`write the glucose level: ${c.name}`, () => {
      for (const [tag, expected] of Object.entries(c.expected)) same(tag, formatGlucose(c.mgdl, c.units, locale(tag, undefined, c.decimal), c.unit === undefined ? {} : { unit: c.unit }), expected);
    });
  }

  for (const c of vectors.glucose.delta) {
    it(`write the glucose change: ${c.name}`, () => {
      const options = { ...(c.unit === undefined ? {} : { unit: c.unit }), ...(c.minus ? { minus: c.minus } : {}) };
      for (const [tag, expected] of Object.entries(c.expected)) same(tag, formatGlucoseDelta(c.deltaMgdl, c.units, locale(tag, undefined, c.decimal), options), expected);
    });
  }

  for (const c of vectors.glucose.range) {
    it(`write the glucose range: ${c.name}`, () => {
      for (const [tag, expected] of Object.entries(c.expected)) same(tag, formatGlucoseRange(c.lowMgdl, c.highMgdl, c.units, locale(tag, undefined, c.decimal), c.unit === undefined ? {} : { unit: c.unit }), expected);
    });
  }
});

describe('formatTime', () => {
  const warsaw = 'Europe/Warsaw';
  const pl = locale('pl-PL');
  const us = locale('en-US');

  it('writes midnight as 00:05 and never 24:05, in every region', () => {
    const at = Date.parse('2026-10-04T22:05:00Z'); // 00:05 in Warsaw on 5 Oct
    for (const tag of Object.keys(vectors.time[0]!.h23)) expect(formatTime(at, locale(tag, 'h23'), warsaw), tag).toBe('00:05');
  });

  it('puts exactly one plain space (U+0020) between the time and the day period, not a no-break or a narrow one', () => {
    const at = Date.parse('2026-10-05T17:07:00Z');
    for (const tag of ['en-US', 'en-GB', 'en-CA', 'pl-PL', 'de-DE', 'cs-CZ', 'uk-UA']) {
      const text = formatTime(at, locale(tag, 'h12'), 'UTC');
      expect(text, tag).toMatch(/^5:07 \S+$/);
      expect(text.includes('\u202f') || text.includes('\u00a0'), tag).toBe(false);
    }
  });

  it('follows the zone, daylight saving time included', () => {
    // Warsaw: the clocks go forward on 29 Mar 2026 at 01:00 UTC and back on 25 Oct 2026 at 01:00 UTC
    expect(formatTime(Date.parse('2026-03-29T00:59:00Z'), pl, warsaw)).toBe('01:59');
    expect(formatTime(Date.parse('2026-03-29T01:00:00Z'), pl, warsaw)).toBe('03:00');
    expect(formatTime(Date.parse('2026-10-25T00:30:00Z'), pl, warsaw)).toBe('02:30');
    expect(formatTime(Date.parse('2026-10-25T01:30:00Z'), pl, warsaw)).toBe('02:30');
    expect(formatTime(Date.parse('2026-10-25T02:00:00Z'), pl, warsaw)).toBe('03:00');
    expect(formatTime(Date.parse('2026-10-05T20:07:00Z'), us, 'America/New_York')).toBe('4:07 PM');
  });

  it('takes a Date as well as epoch milliseconds, and uses the zone of the person, not the one of the process', () => {
    const at = new Date('2026-01-15T04:10:00Z');
    expect(formatTime(at, pl, warsaw)).toBe('05:10');
    expect(formatTime(at.getTime(), pl, warsaw)).toBe('05:10');
    expect(formatTime(at, pl, 'UTC')).toBe('04:10');
  });

  it('is total: a zone Intl does not know is the fallback zone, an instant that is no time is a dash', () => {
    const at = Date.parse('2026-01-15T04:10:00Z');
    expect(formatTime(at, pl, 'Nope/Zone')).toBe('05:10');
    expect(formatTime(at, pl, '')).toBe('05:10');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 8.64e15 + 1, new Date(Number.NaN)]) expect(formatTime(bad, pl, warsaw), String(bad)).toBe('\u2013');
  });
});

describe('formatDate', () => {
  const at = Date.parse('2026-10-05T22:30:00Z'); // 6 Oct 00:30 in Warsaw, 5 Oct 18:30 in New York

  it('writes the long, short and day-month forms in the words and the order of the region', () => {
    expect(formatDate(at, locale('pl-PL'), 'Europe/Warsaw', 'long')).toBe('6 października 2026');
    expect(formatDate(at, locale('en-GB'), 'Europe/Warsaw', 'long')).toBe('6 October 2026');
    expect(formatDate(at, locale('en-US'), 'America/New_York', 'long')).toBe('October 5, 2026');
    expect(formatDate(at, locale('pl-PL'), 'Europe/Warsaw', 'short')).toBe('06.10.2026');
    expect(formatDate(at, locale('en-GB'), 'Europe/Warsaw', 'short')).toBe('06/10/2026');
    expect(formatDate(at, locale('en-US'), 'America/New_York', 'short')).toBe('10/05/2026');
    expect(formatDate(at, locale('pl-PL'), 'Europe/Warsaw', 'dayMonth')).toBe('06.10');
    expect(formatDate(at, locale('en-US'), 'America/New_York', 'dayMonth')).toBe('10/05');
  });

  it('is total: an unknown zone is the fallback zone, an instant that is no time is a dash, an unknown style is the short one', () => {
    expect(formatDate(at, locale('pl-PL'), 'Nope/Zone', 'short')).toBe('06.10.2026');
    expect(formatDate(Number.NaN, locale('pl-PL'), 'Europe/Warsaw', 'long')).toBe('\u2013');
    expect(formatDate(at, locale('pl-PL'), 'Europe/Warsaw', 'weird' as never)).toBe('06.10.2026');
  });

  it('does not take the overrides of a person: a date follows the region', () => {
    expect(formatDate(at, locale('pl-PL', 'h12', 'point'), 'Europe/Warsaw', 'short')).toBe('06.10.2026');
  });
});

describe('formatNumber', () => {
  it('lets Intl decide the digits when none are asked for, groups by default and not on request', () => {
    expect(formatNumber(1234.567, locale('en-GB'))).toBe('1,234.567');
    expect(formatNumber(1234.567, locale('pl-PL'))).toBe('1234,567');
    expect(formatNumber(1234567.5, locale('pl-PL'))).toBe('1\u00a0234\u00a0567,5');
    expect(formatNumber(1234567.5, locale('pl-PL'), { group: false })).toBe('1234567,5');
    expect(formatNumber(0.5, locale('de-DE'), { digits: 2 })).toBe('0,50');
    expect(formatNumber(3, locale('en-GB'), { digits: 1 })).toBe('3.0');
  });

  it('keeps the digits within what Intl allows and ignores a count that is no number', () => {
    expect(formatNumber(1.5, locale('en-GB'), { digits: 99 })).toBe('1.50000000000000000000');
    expect(formatNumber(1.5, locale('en-GB'), { digits: -3 })).toBe('2');
    expect(formatNumber(1.25, locale('en-GB'), { digits: Number.NaN })).toBe('1.25');
  });

  it('does not touch the group of a region when the person chose what the region has anyway', () => {
    expect(formatNumber(12345.6, locale('de-DE', undefined, 'comma'), { digits: 1 })).toBe('12.345,6');
    expect(formatNumber(12345.6, locale('de-DE'), { digits: 1 })).toBe('12.345,6');
  });
});

describe('glucose', () => {
  const pl = locale('pl-PL');
  const gb = locale('en-GB');

  it('writes the unit labels as they are in every language: mg/dL and mmol/L', () => {
    expect(UNIT_LABELS).toEqual({ 'mg/dl': 'mg/dL', mmol: 'mmol/L' });
  });

  it('shows what toDisplay shows for every whole mg/dL from 20 to 600, in both separators (nothing here divides by the factor)', () => {
    const bad: string[] = [];
    for (let v = 20; v <= 600; v++) {
      const grid = toDisplay(v, 'mmol').toFixed(1);
      if (formatGlucose(v, 'mmol', gb, { unit: false }) !== grid) bad.push(`${v} gb`);
      if (formatGlucose(v, 'mmol', pl, { unit: false }) !== grid.replace('.', ',')) bad.push(`${v} pl`);
      if (formatGlucose(v, 'mg/dl', pl, { unit: false }) !== String(v)) bad.push(`${v} mg/dl`);
    }
    expect(bad).toEqual([]);
    expect(MGDL_PER_MMOL).toBe(18.01559);
    expect(formatGlucose(100, 'mmol', gb)).toBe('5.6 mmol/L');
  });

  it('writes a change with the sign of the value that is SHOWN: up +, down U+2212, nothing U+00B1, ties away from zero', () => {
    const bad: string[] = [];
    for (let d = -100; d <= 100; d++) {
      for (const units of ['mg/dl', 'mmol'] as const) {
        const shown = toDisplay(d, units);
        const text = formatGlucoseDelta(d, units, gb, { unit: false });
        const expected = `${shown > 0 ? '+' : shown < 0 ? '\u2212' : '\u00b1'}${Math.abs(shown).toFixed(units === 'mmol' ? 1 : 0)}`;
        if (text !== expected) bad.push(`${d} ${units}: ${visible(text)} vs ${visible(expected)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('is total: a value that is no number is a dash, an unknown unit is mg/dL', () => {
    expect(formatGlucose(Number.NaN, 'mmol', pl)).toBe('\u2013');
    expect(formatGlucoseDelta(Number.POSITIVE_INFINITY, 'mmol', pl)).toBe('\u2013');
    expect(formatGlucoseRange(70, Number.NaN, 'mg/dl', pl)).toBe('\u2013');
    expect(formatGlucose(118, 'mgdl' as never, pl)).toBe('118 mg/dL');
  });

  it('writes the numbers the way the alert tests have always expected them (the legacy texts: 6,5 mmol/L, -4 mg/dL, \u22124, 70\u2013180)', () => {
    expect(formatGlucose(118, 'mmol', pl)).toBe('6,5 mmol/L');
    expect(formatGlucose(118, 'mmol', gb)).toBe('6.5 mmol/L');
    expect(formatGlucoseDelta(-4, 'mg/dl', pl, { minus: 'ascii' })).toBe('-4 mg/dL');
    expect(formatGlucoseDelta(-4, 'mg/dl', pl, { unit: false })).toBe('\u22124');
    expect(formatGlucoseDelta(-4, 'mmol', pl, { unit: false })).toBe('\u22120,2');
    expect(formatGlucoseRange(70, 180, 'mg/dl', pl)).toBe('70\u2013180 mg/dL');
  });

  it('puts a plain space (U+0020) before the unit', () => {
    expect(formatGlucose(118, 'mmol', pl).includes('\u00a0')).toBe(false);
    expect(formatGlucose(118, 'mmol', pl).charCodeAt(3)).toBe(0x20);
  });
});
