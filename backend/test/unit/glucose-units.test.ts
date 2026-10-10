import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GLUCOSE_UNITS, MGDL_PER_MMOL, displayFractionDigits, fromDisplay, isGlucoseUnit, personUnits, toDisplay } from '../../src/domain/glucose-units.js';
import { buildUnitVectors, formatUnitVectors } from '../helpers/unit-vectors.js';

const VECTORS = new URL('../../../qa/contract/vectors/units.json', import.meta.url);
const WHOLE_MGDL = Array.from({ length: 581 }, (_, i) => 20 + i);
const MMOL_GRID = Array.from({ length: 434 }, (_, i) => (11 + i) / 10);

describe('glucose units: the number core', () => {
  it('holds one constant, the Nightscout one', () => {
    expect(MGDL_PER_MMOL).toBe(18.01559);
  });

  it('knows the two units and nothing else', () => {
    expect([...GLUCOSE_UNITS]).toEqual(['mg/dl', 'mmol']);
    expect(isGlucoseUnit('mg/dl')).toBe(true);
    expect(isGlucoseUnit('mmol')).toBe(true);
    for (const bad of ['mg/dL', 'mmol/L', 'mgdl', '', null, undefined, 18]) expect(isGlucoseUnit(bad), String(bad)).toBe(false);
    expect(displayFractionDigits('mg/dl')).toBe(0);
    expect(displayFractionDigits('mmol')).toBe(1);
  });

  it('keeps the anchors both ways: 54/70/180/250 mg/dL are 3.0/3.9/10.0/13.9 mmol/L', () => {
    const pairs: [number, number][] = [[54, 3.0], [70, 3.9], [180, 10.0], [250, 13.9]];
    for (const [mgdl, mmol] of pairs) {
      expect(toDisplay(mgdl, 'mmol'), `${mgdl} to mmol/L`).toBe(mmol);
      expect(fromDisplay(mmol, 'mmol'), `${mmol} to mg/dL`).toBe(mgdl);
      expect(toDisplay(mgdl, 'mg/dl')).toBe(mgdl);
      expect(fromDisplay(mgdl, 'mg/dl')).toBe(mgdl);
    }
  });

  it('shows what Nightscout shows for every whole mg/dL 20-600 (100 mg/dL is 5.6, not 5.5)', () => {
    for (const v of WHOLE_MGDL) expect(toDisplay(v, 'mmol'), `${v} mg/dL`).toBe(Math.round((v / 18.01559) * 10) / 10);
    expect(toDisplay(100, 'mmol')).toBe(5.6);
    expect(toDisplay(118, 'mmol')).toBe(6.5);
  });

  it('rounds mg/dL to whole numbers and mmol/L to one decimal, ties away from zero, never -0', () => {
    expect(toDisplay(100.4, 'mg/dl')).toBe(100);
    expect(toDisplay(100.5, 'mg/dl')).toBe(101);
    expect(toDisplay(-100.5, 'mg/dl')).toBe(-101);
    expect(toDisplay(45.5, 'mg/dl')).toBe(46); // a sensitivity from the profile
    expect(Object.is(toDisplay(-0.2, 'mg/dl'), 0)).toBe(true);
    expect(Object.is(toDisplay(-0.2, 'mmol'), 0)).toBe(true);
    expect(Object.is(fromDisplay(-0.01, 'mmol'), 0)).toBe(true);
    expect(fromDisplay(2.5, 'mg/dl')).toBe(3);
    expect(fromDisplay(-2.5, 'mg/dl')).toBe(-3);
  });

  it('converts a difference like a level, sign kept', () => {
    expect(toDisplay(-4, 'mmol')).toBe(-0.2);
    expect(toDisplay(4, 'mmol')).toBe(0.2);
    expect(toDisplay(0, 'mmol')).toBe(0);
    expect(toDisplay(-9, 'mmol')).toBe(-0.5);
    for (const d of [1, 2, 3, 5, 7, 11, 40, 100]) expect(toDisplay(-d, 'mmol'), String(d)).toBe(-toDisplay(d, 'mmol'));
  });

  it('turns an entered mmol/L value into whole mg/dL without refusing extra digits (that check belongs to the field)', () => {
    expect(fromDisplay(3.85, 'mmol')).toBe(69);
    expect(fromDisplay(3.95, 'mmol')).toBe(71);
    expect(fromDisplay(0, 'mmol')).toBe(0);
    expect(fromDisplay(16.6, 'mmol')).toBe(299);
    expect(fromDisplay(16.7, 'mmol')).toBe(301);
    expect(fromDisplay(33.3, 'mmol')).toBe(600);
  });

  it('keeps every point of the 0.1 mmol/L grid 1.1-44.4 (434 points) through mg/dL and back', () => {
    expect(MMOL_GRID).toHaveLength(434);
    const moved = MMOL_GRID.filter((m) => toDisplay(fromDisplay(m, 'mmol'), 'mmol') !== m);
    expect(moved).toEqual([]);
  });

  it('drifts for 258 of 581 whole mg/dL values on the way mg/dL, mmol/L, mg/dL, but never for an anchor (why a canonical value changes only on an explicit edit)', () => {
    const drifted = WHOLE_MGDL.filter((v) => fromDisplay(toDisplay(v, 'mmol'), 'mmol') !== v);
    expect(drifted).toHaveLength(258);
    expect(fromDisplay(toDisplay(100, 'mmol'), 'mmol')).toBe(101);
    expect(fromDisplay(toDisplay(300, 'mmol'), 'mmol')).toBe(301);
    for (const anchor of [54, 70, 180, 250]) expect(drifted).not.toContain(anchor);
  });

  it('leaves mg/dL alone: whole numbers in, the same numbers out', () => {
    for (const v of WHOLE_MGDL) {
      expect(toDisplay(v, 'mg/dl')).toBe(v);
      expect(fromDisplay(v, 'mg/dl')).toBe(v);
    }
  });

  it('lets NaN through instead of inventing a value', () => {
    for (const units of GLUCOSE_UNITS) {
      expect(toDisplay(Number.NaN, units)).toBeNaN();
      expect(fromDisplay(Number.NaN, units)).toBeNaN();
    }
  });
});

describe('shared vectors (qa/contract/vectors/units.json)', () => {
  it('equal what the code computes', () => {
    const computed = buildUnitVectors();
    if (process.env.UPDATE_UNIT_VECTORS) writeFileSync(VECTORS, `${formatUnitVectors(computed)}\n`);
    expect(JSON.parse(readFileSync(VECTORS, 'utf8'))).toEqual(JSON.parse(JSON.stringify(computed)));
  });

  it('carry the table of every whole mg/dL 20-600, the 0.1 grid 1.1-44.4 and the four anchors', () => {
    const v = JSON.parse(readFileSync(VECTORS, 'utf8'));
    expect(v.mgdlPerMmol).toBe(18.01559);
    expect(v.toDisplay.mmol).toHaveLength(581);
    expect(v.fromDisplay.mgdl).toHaveLength(434);
    expect(v.thresholds).toEqual({ 'mg/dl': { veryLow: 54, low: 70, high: 180, veryHigh: 250 }, mmol: { veryLow: 3, low: 3.9, high: 10, veryHigh: 13.9 } });
    expect(v.toDisplay.mmol[100 - v.toDisplay.mgdlFrom]).toBe(5.6);
  });
});

describe('personUnits', () => {
  it('jednostka osoby z ustawień instancji, potem ze starszego pola; wszystko inne to mg/dL', () => {
    expect(personUnits({ instanceSettings: { units: 'mmol' } })).toBe('mmol');
    expect(personUnits({ instanceSettings: { units: 'mg/dl' }, units: 'mmol' })).toBe('mg/dl');
    expect(personUnits({ units: 'mmol' })).toBe('mmol');
    expect(personUnits({ instanceSettings: null, units: 'mmol' })).toBe('mmol');
    expect(personUnits({ instanceSettings: { units: 'MMOL' } })).toBe('mg/dl');
    expect(personUnits(null)).toBe('mg/dl');
    expect(personUnits(undefined)).toBe('mg/dl');
  });
});
