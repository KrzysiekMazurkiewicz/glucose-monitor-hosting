import { describe, expect, it } from 'vitest';
import {
  MMOL_TO_MGDL,
  convertDisplay,
  disablesLowAlarm,
  effectiveTimeago,
  mgdlToDisplay,
  parseNumber,
  toMgdl,
  validateInstanceSettings,
} from './instanceSettings';

const codes = (s: Parameters<typeof validateInstanceSettings>[0], u: 'mg/dl' | 'mmol') => validateInstanceSettings(s, u).map((i) => `${i.field.replace('instanceSettings.', '')}:${i.code}`);

describe('validateInstanceSettings – the same four codes as the backend (422 invalid_instance_settings)', () => {
  it('accepts the Nightscout defaults and an empty object', () => {
    expect(codes({}, 'mg/dl')).toEqual([]);
    expect(codes({ bgLow: 55, bgTargetBottom: 80, bgTargetTop: 180, bgHigh: 260 }, 'mg/dl')).toEqual([]);
    expect(codes({ bgLow: 3.1, bgTargetBottom: 4.4, bgTargetTop: 10, bgHigh: 14.4 }, 'mmol')).toEqual([]);
  });

  it('out_of_range: a value inside neither the range nor the "wrong unit" zone (mmol 33.4–49, mg/dl 20–…)', () => {
    expect(codes({ bgHigh: 33.4 }, 'mmol')).toEqual(['bgHigh:out_of_range']);
    expect(codes({ bgHigh: 49 }, 'mmol')).toEqual(['bgHigh:out_of_range']);
    expect(codes({ bgHigh: 33.3 }, 'mmol')).toEqual([]);
    expect(codes({ bgTargetTop: 16.7 }, 'mmol')).toEqual(['bgTargetTop:out_of_range']); // the range ends at 16.6
    expect(codes({ bgTargetTop: 16.6, bgHigh: 33.3 }, 'mmol')).toEqual([]);
    expect(codes({ bgLow: 101 }, 'mg/dl')).toEqual(['bgLow:out_of_range']);
    expect(codes({ bgHigh: 601 }, 'mg/dl')).toEqual(['bgHigh:out_of_range']);
    expect(codes({ bgLow: 20 }, 'mg/dl')).toEqual([]);
  });

  it('wrong_units: mmol and value ≥ 50, or mg/dl and value < 20', () => {
    expect(codes({ bgHigh: 50 }, 'mmol')).toEqual(['bgHigh:wrong_units']);
    expect(codes({ bgHigh: 180 }, 'mmol')).toEqual(['bgHigh:wrong_units']);
    expect(codes({ bgHigh: 10 }, 'mg/dl')).toEqual(['bgHigh:wrong_units']);
    expect(codes({ bgLow: 19.9 }, 'mg/dl')).toEqual(['bgLow:wrong_units']);
  });

  it('threshold_order is reported on bgLow (and only when every value is individually valid)', () => {
    expect(codes({ bgLow: 90, bgTargetBottom: 80 }, 'mg/dl')).toEqual(['bgLow:threshold_order']);
    expect(codes({ bgTargetTop: 100, bgHigh: 120 }, 'mg/dl')).toEqual([]); // 100 < 120, and 80 < 100 from the defaults
    expect(codes({ bgHigh: 120, bgTargetTop: 130 }, 'mg/dl')).toEqual(['bgLow:threshold_order']);
    expect(codes({ bgHigh: 601, bgTargetTop: 130 }, 'mg/dl')).toEqual(['bgHigh:out_of_range']);
    // missing values come from the Nightscout defaults 55 / 80 / 180 / 260
    expect(codes({ bgTargetBottom: 50 }, 'mg/dl')).toEqual(['bgLow:threshold_order']);
  });

  it('timeago_order on alarmTimeagoWarn: missing / true = 15 and 30; false = off (no comparison)', () => {
    expect(codes({ alarmTimeagoWarn: 60 }, 'mg/dl')).toEqual(['alarmTimeagoWarn:timeago_order']); // urgent defaults to 30
    expect(codes({ alarmTimeagoWarn: 30 }, 'mg/dl')).toEqual(['alarmTimeagoWarn:timeago_order']); // equal is not enough
    expect(codes({ alarmTimeagoWarn: 15, alarmTimeagoUrgent: 30 }, 'mg/dl')).toEqual([]);
    expect(codes({ alarmTimeagoWarn: true, alarmTimeagoUrgent: true }, 'mg/dl')).toEqual([]);
    expect(codes({ alarmTimeagoUrgent: 10 }, 'mg/dl')).toEqual(['alarmTimeagoWarn:timeago_order']); // warn defaults to 15
    expect(codes({ alarmTimeagoWarn: 60, alarmTimeagoUrgent: false }, 'mg/dl')).toEqual([]);
    expect(codes({ alarmTimeagoWarn: false, alarmTimeagoUrgent: 5 }, 'mg/dl')).toEqual([]);
  });

  it('effectiveTimeago fills in the defaults', () => {
    expect(effectiveTimeago(undefined, 15)).toBe(15);
    expect(effectiveTimeago(true, 30)).toBe(30);
    expect(effectiveTimeago(false, 30)).toBeNull();
    expect(effectiveTimeago(45, 30)).toBe(45);
  });

  it('disablesLowAlarm: alarmLow:false or alarmUrgentLow:false', () => {
    expect(disablesLowAlarm(undefined)).toBe(false);
    expect(disablesLowAlarm({})).toBe(false);
    expect(disablesLowAlarm({ alarmLow: true, alarmUrgentLow: true })).toBe(false);
    expect(disablesLowAlarm({ alarmLow: false })).toBe(true);
    expect(disablesLowAlarm({ alarmUrgentLow: false })).toBe(true);
    expect(disablesLowAlarm({ alarmHigh: false })).toBe(false);
  });
});

describe('unit conversion', () => {
  it('uses the Nightscout / backend constant 18.01559', () => {
    expect(MMOL_TO_MGDL).toBe(18.01559);
    expect(toMgdl(10, 'mmol')).toBe(180);
    expect(toMgdl(180, 'mg/dl')).toBe(180);
  });

  it('converts a field value both ways', () => {
    expect(convertDisplay('180', 'mg/dl', 'mmol')).toBe('10.0');
    expect(convertDisplay('10', 'mmol', 'mg/dl')).toBe('180');
    expect(convertDisplay('3,1', 'mmol', 'mg/dl')).toBe('56');
    expect(convertDisplay('abc', 'mg/dl', 'mmol')).toBeNull();
    expect(convertDisplay('7', 'mmol', 'mmol')).toBe('7');
    expect(mgdlToDisplay(260, 'mmol')).toBe('14.4');
    expect(mgdlToDisplay(55, 'mg/dl')).toBe('55');
  });

  it('converted defaults are valid in the target unit (the wizard never produces a 422 after a unit switch)', () => {
    const mg = { bgLow: 55, bgTargetBottom: 80, bgTargetTop: 180, bgHigh: 260 };
    const mm = Object.fromEntries(Object.entries(mg).map(([k, v]) => [k, Number(mgdlToDisplay(v, 'mmol'))]));
    expect(codes(mm, 'mmol')).toEqual([]);
  });

  it('parseNumber accepts a decimal comma', () => {
    expect(parseNumber('5,5')).toBe(5.5);
    expect(parseNumber(' 7 ')).toBe(7);
    expect(parseNumber('')).toBeNull();
    expect(parseNumber('1e3')).toBeNull();
  });
});
