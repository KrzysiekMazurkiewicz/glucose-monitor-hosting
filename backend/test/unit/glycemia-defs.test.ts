import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_THRESHOLDS_MGDL, GLYCEMIA_DEFS, REPORT_BANDS, defaultThresholds, displayRange, reportBands, type GlucoseKey, type GlycemiaKey,
} from '../../src/domain/glycemia-defs.js';
import { fromDisplay, toDisplay } from '../../src/domain/glucose-units.js';
import { RULE_DEFS } from '../../src/services/alerts.js';
import { buildReadings, buildStats, type Reading } from '../../src/services/glucose.js';
import { readingIssues } from '../../src/services/meds.js';
import { MODE_LIMITS } from '../../src/services/mode-rules.js';
import { THRESHOLD_RANGES } from '../../src/services/ns-settings.js';
import { schoolBody } from '../../src/services/school.js';
import { profileBody } from '../../src/services/therapy.js';

/*
 * The definitions are data for now: every entry is pinned here to the validator, constant or CHECK it describes, so that moving the
 * validators onto the table later cannot move a bound.
 */

const SCHEMA = readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8');
/** `col BETWEEN a AND b` of every CHECK on `col` in the generated schema */
const checks = (col: string) => [...SCHEMA.matchAll(new RegExp(`CHECK \\(${col} BETWEEN (\\d+) AND (\\d+)\\)`, 'g'))].map((m) => [Number(m[1]), Number(m[2])]);
/** `col smallint NOT NULL DEFAULT d CHECK (col BETWEEN a AND b)`: the school card columns */
const column = (col: string) => {
  const m = new RegExp(`${col}\\s+smallint NOT NULL DEFAULT (\\d+) CHECK \\(${col} BETWEEN (\\d+) AND (\\d+)\\)`).exec(SCHEMA);
  return m && { default: Number(m[1]), bounds: [Number(m[2]), Number(m[3])] };
};
const bounds = (k: GlycemiaKey) => [GLYCEMIA_DEFS[k].min, GLYCEMIA_DEFS[k].max];

describe('default thresholds', () => {
  it('are 54/70/180/250 mg/dL, which show as 3.0/3.9/10.0/13.9 mmol/L', () => {
    expect(DEFAULT_THRESHOLDS_MGDL).toEqual({ veryLow: 54, low: 70, high: 180, veryHigh: 250 });
    expect(defaultThresholds('mg/dl')).toEqual({ veryLow: 54, low: 70, high: 180, veryHigh: 250 });
    expect(defaultThresholds('mmol')).toEqual({ veryLow: 3.0, low: 3.9, high: 10.0, veryHigh: 13.9 });
  });

  it('survive mg/dL, mmol/L, mg/dL unchanged', () => {
    for (const mgdl of Object.values(DEFAULT_THRESHOLDS_MGDL)) expect(fromDisplay(toDisplay(mgdl, 'mmol'), 'mmol')).toBe(mgdl);
  });

  it('are what the apps ship as defaults: the alert and school defaults are anchors', () => {
    expect(RULE_DEFS.urgent_low.threshold).toBe(DEFAULT_THRESHOLDS_MGDL.veryLow);
    expect(RULE_DEFS.low.threshold).toBe(DEFAULT_THRESHOLDS_MGDL.low);
    expect(RULE_DEFS.high.threshold).toBe(DEFAULT_THRESHOLDS_MGDL.veryHigh);
    expect(GLYCEMIA_DEFS['school.low'].default).toBe(DEFAULT_THRESHOLDS_MGDL.low);
    expect(GLYCEMIA_DEFS['school.high'].default).toBe(DEFAULT_THRESHOLDS_MGDL.veryHigh);
  });
});

describe('definitions pinned to what they describe', () => {
  it('alert rules: bounds and defaults equal RULE_DEFS', () => {
    const pairs = [['urgent_low', 'alert.urgentLow'], ['low', 'alert.low'], ['high', 'alert.high'], ['fast_drop', 'alert.fastDrop']] as const;
    for (const [rule, key] of pairs) {
      const d = RULE_DEFS[rule];
      expect(GLYCEMIA_DEFS[key], rule).toMatchObject({ min: d.min, max: d.max, default: d.threshold, quantity: d.unit === 'rate' ? 'rate' : 'glucose' });
    }
  });

  it('mode thresholds equal MODE_LIMITS and the CHECKs of the modes tables', () => {
    expect(bounds('mode.low')).toEqual([MODE_LIMITS.low.min, MODE_LIMITS.low.max]);
    expect(bounds('mode.high')).toEqual([MODE_LIMITS.high.min, MODE_LIMITS.high.max]);
    expect(checks('low_threshold')).toContainEqual(bounds('mode.low'));
    expect(checks('high_threshold')).toContainEqual(bounds('mode.high'));
  });

  it('Nightscout thresholds equal THRESHOLD_RANGES in both units (the mmol/L ones are computed, not typed)', () => {
    const ns = { bgLow: 'ns.bgLow', bgTargetBottom: 'ns.bgTargetBottom', bgTargetTop: 'ns.bgTargetTop', bgHigh: 'ns.bgHigh' } as const;
    for (const [field, key] of Object.entries(ns) as [keyof typeof ns, (typeof ns)[keyof typeof ns]][]) {
      expect(bounds(key), field).toEqual([...THRESHOLD_RANGES['mg/dl'][field]]);
      expect(Object.values(displayRange(key, 'mmol')), field).toEqual([...THRESHOLD_RANGES.mmol[field]]);
    }
  });

  it('school card thresholds equal the request schema and the CHECKs, defaults 70 and 250 included', () => {
    const card = { childName: 'A', className: '1', condition: '', lowText: '', highText: '', glucagon: '', contacts: [], lowThreshold: 70, highThreshold: 250 };
    const ok = (o: object) => schoolBody.safeParse({ ...card, ...o }).success;
    const [lowMin, lowMax] = bounds('school.low');
    const [highMin, highMax] = bounds('school.high');
    expect([ok({ lowThreshold: lowMin }), ok({ lowThreshold: lowMax }), ok({ lowThreshold: lowMin - 1 }), ok({ lowThreshold: lowMax + 1 })]).toEqual([true, true, false, false]);
    expect([ok({ highThreshold: highMin }), ok({ highThreshold: highMax }), ok({ highThreshold: highMin - 1 }), ok({ highThreshold: highMax + 1 })]).toEqual([true, true, false, false]);
    expect(column('low_threshold')).toEqual({ default: GLYCEMIA_DEFS['school.low'].default, bounds: [lowMin, lowMax] });
    expect(column('high_threshold')).toEqual({ default: GLYCEMIA_DEFS['school.high'].default, bounds: [highMin, highMax] });
  });

  it('therapy profile: sensitivity and targets equal the request schema', () => {
    const base = { name: 'P', dia: 5, basal: [{ min: 0, value: 1 }], carbRatio: [{ min: 0, value: 10 }], sens: [{ min: 0, value: 45 }], targets: [{ min: 0, low: 100, high: 120 }] };
    const sens = (value: number) => profileBody.safeParse({ ...base, sens: [{ min: 0, value }] }).success;
    const target = (low: number, high: number) => profileBody.safeParse({ ...base, targets: [{ min: 0, low, high }] }).success;
    const [isfMin, isfMax] = bounds('therapy.isf');
    const [tMin, tMax] = bounds('therapy.target');
    expect([sens(isfMin), sens(isfMax), sens(isfMin - 1), sens(isfMax + 1)]).toEqual([true, true, false, false]);
    expect([target(tMin, tMin), target(tMax, tMax), target(tMin - 1, tMin), target(tMax, tMax + 1)]).toEqual([true, true, false, false]);
  });

  it('measurements in Medications: the glucose bounds equal readingIssues in both units', () => {
    const ok = (value: number, unit: 'mg/dl' | 'mmol') => readingIssues({ type: 'glucose', value, unit }).length === 0;
    const { min, max } = displayRange('measurement.glucose', 'mmol');
    expect([ok(GLYCEMIA_DEFS['measurement.glucose'].min, 'mg/dl'), ok(GLYCEMIA_DEFS['measurement.glucose'].max, 'mg/dl')]).toEqual([true, true]);
    expect([ok(GLYCEMIA_DEFS['measurement.glucose'].min - 1, 'mg/dl'), ok(GLYCEMIA_DEFS['measurement.glucose'].max + 1, 'mg/dl')]).toEqual([false, false]);
    expect([min, max]).toEqual([1.1, 44.4]);
    expect([ok(min, 'mmol'), ok(max, 'mmol'), ok(min - 0.1, 'mmol'), ok(max + 0.1, 'mmol')]).toEqual([true, true, false, false]);
  });

  it('a kept CGM reading: the bounds equal buildReadings and the CHECK on glucose_readings', () => {
    const { min, max } = GLYCEMIA_DEFS.reading;
    const kept = (sgv: number) => buildReadings([{ type: 'sgv', sgv, date: 1_700_000_000_000 }]).length === 1;
    expect([kept(min), kept(max), kept(min - 1), kept(max + 1)]).toEqual([true, true, false, false]);
    expect(checks('mgdl')).toEqual([[min, max]]);
  });
});

describe('display ranges', () => {
  it('mg/dL ranges are the canonical bounds', () => {
    for (const key of Object.keys(GLYCEMIA_DEFS) as GlycemiaKey[]) {
      if (GLYCEMIA_DEFS[key].quantity !== 'glucose') continue;
      expect(displayRange(key as GlucoseKey, 'mg/dl'), key).toEqual({ min: GLYCEMIA_DEFS[key].min, max: GLYCEMIA_DEFS[key].max });
    }
  });

  it('mmol/L ranges are the first and the last 0.1 whose canonical value stays inside', () => {
    const expected: Record<GlucoseKey, [number, number]> = {
      reading: [1.1, 33.3],
      'alert.urgentLow': [2.2, 3.6], 'alert.low': [3.1, 5.5], 'alert.high': [7.8, 22.2],
      'mode.low': [3.4, 6.6], 'mode.high': [7.8, 19.4],
      'school.low': [3.1, 5.5], 'school.high': [7.8, 22.2],
      'therapy.isf': [0.3, 33.3], 'therapy.target': [3.4, 15],
      'measurement.glucose': [1.1, 44.4],
      'ns.bgLow': [1.1, 5.5], 'ns.bgTargetBottom': [2.2, 8.3], 'ns.bgTargetTop': [5.6, 16.6], 'ns.bgHigh': [6.7, 33.3],
    };
    for (const [key, [min, max]] of Object.entries(expected) as [GlucoseKey, [number, number]][]) {
      const r = displayRange(key, 'mmol');
      expect([r.min, r.max], key).toEqual([min, max]);
      const { min: cMin, max: cMax } = GLYCEMIA_DEFS[key];
      expect(fromDisplay(r.min, 'mmol') >= cMin && fromDisplay(r.max, 'mmol') <= cMax, `${key} inside`).toBe(true);
      expect(fromDisplay(Math.round((r.min - 0.1) * 10) / 10, 'mmol') < cMin, `${key} min is the first`).toBe(true);
      expect(fromDisplay(Math.round((r.max + 0.1) * 10) / 10, 'mmol') > cMax, `${key} max is the last`).toBe(true);
    }
  });
});

describe('report bands', () => {
  it('mg/dL: <54 | 54-69 | 70-180 | 181-250 | >250', () => {
    expect(reportBands('mg/dl')).toEqual([
      { band: 'veryLow', from: null, to: 53 }, { band: 'low', from: 54, to: 69 }, { band: 'inRange', from: 70, to: 180 },
      { band: 'high', from: 181, to: 250 }, { band: 'veryHigh', from: 251, to: null },
    ]);
  });

  it('mmol/L: <3.0 | 3.0-3.8 | 3.9-10.0 | 10.1-13.9 | >13.9, without the overlap at 10.0 that 181 mg/dL would give', () => {
    expect(reportBands('mmol')).toEqual([
      { band: 'veryLow', from: null, to: 2.9 }, { band: 'low', from: 3.0, to: 3.8 }, { band: 'inRange', from: 3.9, to: 10.0 },
      { band: 'high', from: 10.1, to: 13.9 }, { band: 'veryHigh', from: 14.0, to: null },
    ]);
    expect(toDisplay(181, 'mmol')).toBe(10.0);
  });

  it('are the classification buildStats makes at every edge', () => {
    const from = Date.parse('2026-03-01T00:00:00Z');
    const edges = [53, 54, 69, 70, 180, 181, 250, 251];
    const readings: Reading[] = edges.map((v, i) => [from + 10 * 3_600_000 + i * 300_000, v, null]);
    const { bands } = buildStats(readings, from, from + 86_400_000, 'UTC');
    expect(REPORT_BANDS).toHaveLength(bands.length);
    reportBands('mg/dl').forEach((b, i) => {
      const inBand = edges.filter((v) => (b.from === null || v >= b.from) && (b.to === null || v <= b.to)).length;
      expect(bands[i], b.band).toBe((inBand / edges.length) * 100);
    });
  });

  it('tile the mmol/L grid: each band starts one step above the previous one, none overlaps', () => {
    const bands = reportBands('mmol');
    for (let i = 1; i < bands.length; i += 1) expect(Math.round((bands[i - 1]!.to! + 0.1) * 10) / 10).toBe(bands[i]!.from);
  });
});
