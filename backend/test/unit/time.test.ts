import { describe, expect, it } from 'vitest';
import { FakeClock, addDays, addInterval } from '../../src/domain/time.js';

const d = (s: string) => new Date(s);
const iso = (x: Date) => x.toISOString();

describe('addInterval (UTC calendar arithmetic)', () => {
  it.each([
    ['2026-01-15T10:00:00Z', 'month', 1, null, '2026-02-15T10:00:00.000Z'],
    ['2026-01-31T10:00:00Z', 'month', 1, null, '2026-02-28T10:00:00.000Z'], // koniec miesiąca, rok zwykły
    ['2028-01-31T10:00:00Z', 'month', 1, null, '2028-02-29T10:00:00.000Z'], // rok przestępny
    ['2026-02-28T10:00:00Z', 'month', 1, 31, '2026-03-31T10:00:00.000Z'], // kotwica 31: luty -> marzec wraca do 31
    ['2026-03-31T10:00:00Z', 'month', 1, null, '2026-04-30T10:00:00.000Z'],
    ['2026-04-30T10:00:00Z', 'month', 1, 31, '2026-05-31T10:00:00.000Z'],
    ['2026-12-31T23:30:00Z', 'month', 1, null, '2027-01-31T23:30:00.000Z'], // przełom roku
    ['2026-11-30T10:00:00Z', 'month', 3, 30, '2027-02-28T10:00:00.000Z'],
    ['2028-02-29T10:00:00Z', 'year', 1, null, '2029-02-28T10:00:00.000Z'], // 29 lutego + rok
    ['2028-02-29T10:00:00Z', 'year', 4, 29, '2032-02-29T10:00:00.000Z'],
    ['2026-06-01T00:00:00Z', 'week', 2, null, '2026-06-15T00:00:00.000Z'],
    ['2026-06-01T00:00:00Z', 'day', 14, null, '2026-06-15T00:00:00.000Z'],
  ] as const)('%s + %i %s (anchor %s) = %s', (from, interval, n, anchor, expected) => {
    expect(iso(addInterval(d(from), interval as any, n, anchor as any))).toBe(expected);
  });

  it('sequential monthly renewals from Jan 31 with anchor never drift', () => {
    let cur = d('2026-01-31T08:00:00Z');
    const out: string[] = [];
    for (let i = 0; i < 6; i++) {
      cur = addInterval(cur, 'month', 1, 31);
      out.push(iso(cur).slice(0, 10));
    }
    expect(out).toEqual(['2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31']);
  });

  it('is independent of DST: Europe/Warsaw changes clocks on 2026-03-29, 7 days = exactly 168h of instants', () => {
    const before = d('2026-03-28T12:00:00Z');
    expect(addDays(before, 7).getTime() - before.getTime()).toBe(7 * 24 * 3600 * 1000);
    expect(iso(addInterval(before, 'week', 1))).toBe('2026-04-04T12:00:00.000Z');
    // miesiąc przez zmianę czasu: stały instant UTC
    expect(iso(addInterval(d('2026-03-15T23:30:00Z'), 'month', 1))).toBe('2026-04-15T23:30:00.000Z');
  });

  it('rejects invalid counts', () => {
    expect(() => addInterval(d('2026-01-01T00:00:00Z'), 'month', 0)).toThrow();
    expect(() => addInterval(d('2026-01-01T00:00:00Z'), 'month', 1.5)).toThrow();
  });
});

describe('FakeClock', () => {
  it('advances and sets', () => {
    const c = new FakeClock('2026-01-01T00:00:00Z');
    c.advanceDays(1.5);
    expect(iso(c.now())).toBe('2026-01-02T12:00:00.000Z');
    c.set('2030-06-01T00:00:00Z');
    expect(iso(c.now())).toBe('2030-06-01T00:00:00.000Z');
  });
});
