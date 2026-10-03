import { describe, expect, it } from 'vitest';
import { addDays, nextShift, nightLines, shiftAt, summarizeNight, weekdayOf, whoOn, zonedTime } from '../../src/services/shifts.js';
import { shareStatus } from '../../src/services/share.js';

const C = { dayStart: 7 * 60, nightStart: 22 * 60 };
const TZ = 'Europe/Warsaw';

describe('dyżury – czas', () => {
  it('godzina w strefie → UTC, także po zmianie czasu (lato +2, zima +1)', () => {
    expect(zonedTime('2026-01-15', 7 * 60, TZ).toISOString()).toBe('2026-01-15T06:00:00.000Z');
    expect(zonedTime('2026-07-15', 22 * 60, TZ).toISOString()).toBe('2026-07-15T20:00:00.000Z');
    expect(zonedTime('2026-03-29', 7 * 60, TZ).toISOString()).toBe('2026-03-29T05:00:00.000Z'); // dzień zmiany na czas letni
  });

  it('dzień tygodnia (0 = poniedziałek) i dodawanie dni', () => {
    expect(weekdayOf('2026-01-12')).toBe(0);
    expect(weekdayOf('2026-01-18')).toBe(6);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('dyżur dzienny, nocny przed północą i nocny po północy (należy do poprzedniego dnia)', () => {
    const day = shiftAt(C, Date.parse('2026-01-15T10:00:00Z'), TZ); // 11:00 czwartek
    expect(day).toMatchObject({ slot: 'day', day: '2026-01-15' });
    expect(day.until.toISOString()).toBe('2026-01-15T21:00:00.000Z');
    expect(nextShift(C, day, TZ)).toMatchObject({ slot: 'night', day: '2026-01-15' });
    const late = shiftAt(C, Date.parse('2026-01-15T22:30:00Z'), TZ); // 23:30
    expect(late).toMatchObject({ slot: 'night', day: '2026-01-15' });
    const early = shiftAt(C, Date.parse('2026-01-16T03:00:00Z'), TZ); // 4:00 piątek
    expect(early).toMatchObject({ slot: 'night', day: '2026-01-15' });
    expect(early.until.toISOString()).toBe('2026-01-16T06:00:00.000Z');
    expect(nextShift(C, early, TZ)).toMatchObject({ slot: 'day', day: '2026-01-16' });
  });

  it('kto ma dyżur: zamiana na ten dzień wygrywa z grafikiem; pusty = wszyscy', () => {
    const week: { day: string | null; night: string | null }[] = Array.from({ length: 7 }, () => ({ day: 'kamil', night: 'ola' }));
    week[3] = { day: null, night: 'ola' };
    const r = { week, overrides: [{ day: '2026-01-16', slot: 'day' as const, recipientId: 'babcia' }] };
    expect(whoOn(r, '2026-01-15', 'day')).toEqual({ recipientId: null, overridden: false }); // czwartek – pusty
    expect(whoOn(r, '2026-01-15', 'night')).toEqual({ recipientId: 'ola', overridden: false });
    expect(whoOn(r, '2026-01-16', 'day')).toEqual({ recipientId: 'babcia', overridden: true });
  });
});

describe('raport z nocy', () => {
  const t0 = Date.parse('2026-01-15T21:00:00Z');
  it('minimum z godziną, maksimum, średnia, czas w zakresie, minuty poniżej 70 i alarmy', () => {
    const pts: [number, number][] = [[t0, 120], [t0 + 300_000, 68], [t0 + 600_000, 74], [t0 + 900_000, 200]];
    const s = summarizeNight(pts, [{ acked_by: 'Kamil' }, { acked_by: null }]);
    expect(s).toMatchObject({ readings: 4, min: [t0 + 300_000, 68], max: 200, mean: 116, tir: 50, lowMin: 5, alarms: 2, ackedBy: ['Kamil'] });
    const lines = nightLines(s, { units: 'mg/dl', locale: 'pl', timeZone: TZ });
    expect(lines[0]).toBe('Noc z alarmami albo poza zakresem.');
    expect(lines[1]).toBe('Minimum 68 mg/dL o 22:05, maksimum 200 mg/dL, średnio 116 mg/dL.');
    expect(lines[3]).toBe('Alarmy: 2, potwierdził(a): Kamil.');
  });
  it('spokojna noc i brak odczytów', () => {
    const calm = summarizeNight([[t0, 110], [t0 + 300_000, 120]], []);
    expect(nightLines(calm, { units: 'mmol', locale: 'en', timeZone: TZ })[0]).toBe('A calm night.');
    expect(nightLines(summarizeNight([], []), { units: 'mg/dl', locale: 'pl', timeZone: TZ })).toEqual(['Brak odczytów z nocy.']);
  });
});

describe('Udostępnianie – stan', () => {
  const NOW = Date.parse('2026-10-03T10:00:00Z');
  it('70–180 w zakresie, poniżej / powyżej, stary odczyt, brak odczytów', () => {
    expect(shareStatus([NOW - 60_000, 120, 'Flat'], NOW)).toBe('ok');
    expect(shareStatus([NOW - 60_000, 69, 'Flat'], NOW)).toBe('low');
    expect(shareStatus([NOW - 60_000, 181, 'Flat'], NOW)).toBe('high');
    expect(shareStatus([NOW - 21 * 60_000, 120, 'Flat'], NOW)).toBe('stale');
    expect(shareStatus(undefined, NOW)).toBe('none');
  });
});
