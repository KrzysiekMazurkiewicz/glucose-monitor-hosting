import { describe, expect, it } from 'vitest';
import { DEFAULT_BUILD_WINDOW, crossesMidnight, fromFieldProblems, isHHMM, timezoneOptions, validateWindow } from './buildWindow';

describe('build window rules', () => {
  it('the default is 02:00–05:00 Europe/Warsaw, every day, enabled', () => {
    expect(DEFAULT_BUILD_WINDOW).toEqual({ enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] });
    expect(validateWindow(DEFAULT_BUILD_WINDOW)).toEqual({});
  });

  it.each([['00:00', true], ['23:59', true], ['24:00', false], ['2:00', false], ['12:60', false], ['ab:cd', false], ['', false]])('HH:MM %j → %s', (v, ok) => {
    expect(isHHMM(v)).toBe(ok);
  });

  it('start ≠ end; a window through midnight is valid', () => {
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, start: '03:00', end: '03:00' })).toEqual({ end: 'same' });
    const overnight = { ...DEFAULT_BUILD_WINDOW, start: '22:00', end: '06:00' };
    expect(validateWindow(overnight)).toEqual({});
    expect(crossesMidnight(overnight)).toBe(true);
    expect(crossesMidnight(DEFAULT_BUILD_WINDOW)).toBe(false);
  });

  it('missing / malformed times, days outside 1..7, repeated days, no days and unknown zones are all reported by field', () => {
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, start: '', end: '25:00' })).toEqual({ start: 'required', end: 'format' });
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, days: [] })).toEqual({ days: 'empty' });
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, days: [0, 8] })).toEqual({ days: 'invalid' });
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, days: [1, 1] })).toEqual({ days: 'invalid' });
    expect(validateWindow({ ...DEFAULT_BUILD_WINDOW, timezone: 'Mars/Olympus' })).toEqual({ timezone: 'invalid' });
  });

  it('server field errors map onto the same codes; unknown fields are ignored', () => {
    expect(fromFieldProblems([{ field: 'start', code: 'format' }, { field: 'days', code: 'whatever' }, { field: 'other', code: 'x' }])).toEqual({ start: 'format', days: 'invalid' });
    expect(fromFieldProblems(undefined)).toEqual({});
  });

  it('the zone list has Europe/Warsaw and UTC up front, Europe/* separately, and always the current value', () => {
    const o = timezoneOptions('Europe/Warsaw');
    expect(o.common.slice(0, 2)).toEqual(['Europe/Warsaw', 'UTC']);
    expect(o.europe).toContain('Europe/Madrid');
    expect(o.europe).not.toContain('Europe/Warsaw');
    expect(timezoneOptions('Asia/Tokyo').common.concat(timezoneOptions('Asia/Tokyo').europe)).toContain('Asia/Tokyo');
  });
});
