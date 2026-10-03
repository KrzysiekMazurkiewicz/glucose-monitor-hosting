import { describe, expect, it } from 'vitest';
import { activityResponse, agp, dailyProfiles, dayPart, hypoEvents, insights, mealResponse, nearest, periodStats, slice, type Pt } from '../../src/services/analysis.js';

const MIN = 60_000;
const T0 = Date.parse('2026-03-10T11:00:00Z'); // 12:00 w Warszawie

/** odczyty co 5 min od `from` przez `minutes`, wartość z funkcji minut */
function series(from: number, minutes: number, v: (m: number) => number): Pt[] {
  const out: Pt[] = [];
  for (let m = 0; m <= minutes; m += 5) out.push([from + m * MIN, Math.round(v(m))]);
  return out;
}

describe('analysis', () => {
  it('slice / nearest use the closest reading within the limit', () => {
    const pts = series(T0, 60, (m) => 100 + m);
    expect(slice(pts, T0 + 10 * MIN, T0 + 20 * MIN).map((p) => p[1])).toEqual([110, 115, 120]);
    expect(nearest(pts, T0 + 12 * MIN, 5 * MIN)).toBe(110);
    expect(nearest(pts, T0 + 3 * 3_600_000, 10 * MIN)).toBeNull();
  });

  it('meal response: rise to the peak, its time, value after 2 h and the way back', () => {
    // 110 → szczyt 190 po 60 min → powrót do 120 po ~150 min
    const pts = series(T0 - 30 * MIN, 300, (m) => {
      const t = m - 30;
      if (t <= 0) return 110;
      if (t <= 60) return 110 + (80 * t) / 60;
      return Math.max(110, 190 - ((t - 60) * 80) / 90);
    });
    const r = mealResponse(pts, T0, T0 + 5 * 3_600_000)!;
    expect(r).toMatchObject({ before: 110, peak: 190, peakAfterMin: 60, rise: 80, complete: true });
    expect(r.after2h).toBeGreaterThan(120);
    expect(r.after2h).toBeLessThan(140);
    expect(r.backAfterMin).toBeGreaterThanOrEqual(130);
    expect(r.backAfterMin).toBeLessThanOrEqual(150);
    // za wcześnie na wynik ostateczny, bez odczytu przed posiłkiem – brak wyniku
    expect(mealResponse(pts, T0, T0 + 90 * MIN)).toMatchObject({ complete: false, after2h: null });
    expect(mealResponse(series(T0 + 60 * MIN, 60, () => 150), T0, T0 + 5 * 3_600_000)).toBeNull();
    // po posiłku cukier tylko spada: szczyt (pierwszy odczyt po posiłku) poniżej wartości przed, wzrost 0
    expect(mealResponse(series(T0 - 30 * MIN, 240, (m) => 200 - m), T0, T0 + 5 * 3_600_000)).toMatchObject({ before: 170, peak: 165, peakAfterMin: 5, rise: 0, backAfterMin: 0 });
  });

  it('activity response: drop and a low during or after', () => {
    const pts = series(T0 - 10 * MIN, 240, (m) => Math.max(65, 160 - m));
    const r = activityResponse(pts, T0, 45, T0 + 5 * 3_600_000)!;
    expect(r).toMatchObject({ before: 150, lowest: 65, drop: 85, wentLow: true, complete: true });
  });

  it('hypo events: ≥ 15 min below 70, a gap > 15 min splits, night and severe counted (Warsaw time)', () => {
    const night = Date.parse('2026-03-10T01:00:00Z'); // 02:00 lokalnie
    const pts: Pt[] = [
      ...series(night, 20, () => 60), // 25 min < 70 – epizod nocny
      ...series(night + 60 * MIN, 5, () => 50), // 10 min – za krótko
      ...series(T0, 30, (m) => (m < 15 ? 52 : 120)), // dzień, < 54 przez 15 min – epizod ciężki
    ].sort((a, b) => a[0] - b[0]);
    expect(hypoEvents(pts, 'Europe/Warsaw')).toEqual({ count: 2, night: 1, severe: 1 });
  });

  it('period stats: bands, mean, GMI, SD and sensor activity', () => {
    const from = T0;
    const to = T0 + 24 * 60 * MIN;
    const pts = series(from, 12 * 60, () => 120); // pół doby odczytów
    const s = periodStats(pts, from, to, 'Europe/Warsaw');
    expect(s.bands).toEqual([0, 0, 100, 0, 0]);
    expect(s.mean).toBe(120);
    expect(s.sd).toBe(0);
    expect(s.activePct).toBeGreaterThan(49);
    expect(s.activePct).toBeLessThan(52);
    expect(s.hypos.count).toBe(0);
  });

  it('AGP: percentiles per 30 min of the local day, null where there are too few readings', () => {
    const pts: Pt[] = [];
    for (let d = 0; d < 10; d += 1) pts.push(...series(Date.parse('2026-03-01T23:00:00Z') + d * 86_400_000, 25, () => 100 + d * 10)); // 00:00–00:25 lokalnie
    const a = agp(pts, 'Europe/Warsaw');
    expect(a).toHaveLength(48);
    expect(a[0]).toEqual([100, 120, 145, 170, 190]); // 6 odczytów dziennie × 10 dni: 100…190
    expect(a[1]).toBeNull();
  });

  it('daily profiles: one per local day, hourly means and time in range', () => {
    const to = Date.parse('2026-03-10T22:00:00Z');
    const pts = series(Date.parse('2026-03-09T23:00:00Z'), 120, (m) => (m < 60 ? 100 : 200)); // 10 mar 00:00–02:00 lokalnie
    const days = dailyProfiles(pts, to, 2, 'Europe/Warsaw');
    expect(days.map((d) => d.date)).toEqual(['2026-03-09', '2026-03-10']);
    expect(days[0]!.mean).toBeNull();
    expect(days[1]).toMatchObject({ min: 100, max: 200 });
    expect(days[1]!.hourly[0]).toBe(100);
    expect(days[1]!.hourly[1]).toBe(200);
    expect(days[1]!.tir).toBe(48);
  });

  it('insights: change vs the previous period, high mornings, meal rises, variability; "good" only without warnings', () => {
    const from = Date.parse('2026-03-01T00:00:00Z');
    const to = from + 7 * 86_400_000;
    const pts: Pt[] = [];
    for (let d = 0; d < 7; d += 1) {
      pts.push(...series(from + d * 86_400_000 + 5 * 3_600_000, 120, () => 220)); // 06:00–08:00 lokalnie > 180
      pts.push(...series(from + d * 86_400_000 + 10 * 3_600_000, 600, () => 120));
    }
    const cur = periodStats(pts, from, to, 'Europe/Warsaw');
    const prev = { ...cur, bands: [0, 0, 50, 50, 0] as [number, number, number, number, number], hypos: { count: 3, night: 0, severe: 0 } };
    const list = insights({ cur, prev, agp: agp(pts, 'Europe/Warsaw'), pts, timeZone: 'Europe/Warsaw', meals: [{ part: 'breakfast', rise: 90 }, { part: 'breakfast', rise: 70 }, { part: 'lunch', rise: 20 }] });
    const codes = list.map((i) => i.code);
    expect(codes).toContain('tir_change');
    expect(list.find((i) => i.code === 'hypo_change')).toMatchObject({ tone: 'good', params: { from: 3, to: 0 } });
    expect(list.find((i) => i.code === 'breakfast_high')).toMatchObject({ params: { days: 7, total: 7 } });
    expect(list.find((i) => i.code === 'meal_rise')).toMatchObject({ params: { part: 'breakfast', rise: 80 } });
    expect(list.find((i) => i.code === 'high_time')).toMatchObject({ params: { value: 220 } });
    expect(codes).not.toContain('good');
    expect(insights({ cur: { ...cur, readings: 0 }, prev: null, agp: [], pts: [], timeZone: 'UTC', meals: [] })).toEqual([]);
  });

  it('day parts', () => {
    expect([3, 4, 9, 10, 14, 15, 20, 21].map(dayPart)).toEqual(['night', 'breakfast', 'breakfast', 'lunch', 'lunch', 'dinner', 'dinner', 'night']);
  });
});

import { CURVE_STEPS, mealCards, mealCurve, mealKey, type MealCardInput } from '../../src/services/analysis.js';

describe('meal cards (Karty posiłków)', () => {
  const MIN = 60_000;
  /** a meal at `at`: flat 110 before, rises by `rise` with the peak at `peakMin`, back to 110 at `peakMin * 2` */
  const curvePts = (at: number, rise: number, peakMin: number): Pt[] => {
    const out: Pt[] = [];
    for (let m = -30; m <= 240; m += 5) {
      const v = m <= 0 ? 110 : m <= peakMin ? 110 + (rise * m) / peakMin : m <= peakMin * 2 ? 110 + rise - (rise * (m - peakMin)) / peakMin : 110;
      out.push([at + m * MIN, Math.round(v)]);
    }
    return out;
  };
  const meal = (id: string, title: string | null, at: number, rise: number, peakMin: number, now: number): MealCardInput => {
    const pts = curvePts(at, rise, peakMin);
    const response = mealResponse(pts, at, now);
    return { id, at, title, carbs: 40, part: 'breakfast', response, curve: response ? mealCurve(pts, at, response.before) : null };
  };

  it('the same name groups regardless of case, spaces and trailing punctuation', () => {
    expect(mealKey('  Owsianka   z jabłkiem. ')).toBe('owsianka z jabłkiem');
    expect(mealKey('OWSIANKA Z JABŁKIEM')).toBe(mealKey('owsianka z jabłkiem'));
  });

  it('averages rise, peak time and return per meal; untitled meals are only counted; most eaten first', () => {
    const now = Date.UTC(2026, 9, 2, 20);
    const d = (days: number) => now - days * 86_400_000;
    const { cards, untitled } = mealCards([
      meal('a', 'Owsianka z jabłkiem', d(1), 40, 60, now),
      meal('b', 'owsianka z jabłkiem ', d(2), 50, 60, now),
      meal('c', 'Owsianka z jabłkiem', d(3), 45, 60, now),
      meal('d', 'Bułka z dżemem', d(1), 78, 45, now),
      meal('e', null, d(1), 30, 30, now),
    ]);
    expect(untitled).toBe(1);
    expect(cards.map((c) => [c.title, c.count])).toEqual([['Owsianka z jabłkiem', 3], ['Bułka z dżemem', 1]]);
    const o = cards[0]!;
    expect(o.analysed).toBe(3);
    expect(o.avgRise).toBe(45);
    expect(o.avgPeakAfterMin).toBe(60);
    expect(o.avgBackAfterMin).not.toBeNull();
    expect(o.notBack).toBe(0);
    expect(o.avgCarbs).toBe(40);
    expect(o.curve).toHaveLength(CURVE_STEPS.length);
    expect(o.curve[0]).toBe(0);
    expect(o.curve[4]).toBe(45); // 60 min → the peak
    expect(o.items.map((i) => i.id)).toEqual(['a', 'b', 'c']); // newest first
  });

  it('a meal less than 3 h ago is listed but not in the averages', () => {
    const now = Date.UTC(2026, 9, 2, 20);
    const { cards } = mealCards([meal('x', 'Pizza', now - 60 * MIN, 95, 120, now)]);
    expect(cards[0]).toMatchObject({ count: 1, analysed: 0, avgRise: null });
    expect(cards[0]!.items[0]!.complete).toBe(false);
  });
});
