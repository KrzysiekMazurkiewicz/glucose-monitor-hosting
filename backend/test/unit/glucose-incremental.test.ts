import { describe, expect, it } from 'vitest';
import { HIGH_FOR_MS } from '../../src/services/alerts.js';
import {
  ENTRIES_LOOKBACK_MS, HOLE_MS, HOLE_WATCH_MS, TREATMENTS_LOOKBACK_MS, buildReadings, buildTempBasals, buildTreatments, incrementReadings, incrementTreatments,
  buildEvents, incrementalFrom, mergeReadings, mergeTreatments, newestDocTime, readWindowLists, recentHole, treatmentTime, trimWindow, windowDigest, type Reading, type WindowLists,
} from '../../src/services/glucose.js';

const MIN = 60_000;
const DAY = 86_400_000;
const T0 = Date.parse('2026-03-10T12:00:00Z');
const iso = (t: number) => new Date(t).toISOString();
const sgv = (date: number, v: number, direction = 'Flat') => ({ type: 'sgv', sgv: v, date, dateString: iso(date), direction });

type Doc = Record<string, unknown>;
/** Nightscout order: newest first; documents of the same instant – last inserted first (a fixed order, as an index scan gives) */
const newestFirst = (docs: Doc[], field: string) => docs.map((d, i) => [d, i] as const)
  .sort(([a, i], [b, j]) => ((a[field] as number | string) < (b[field] as number | string) ? 1 : (a[field] as number | string) > (b[field] as number | string) ? -1 : j - i))
  .map(([d]) => d);
/** what the full 24 h fetch makes of the same documents (pollOne, full branch) */
function fullWindow(entries: Doc[], treatments: Doc[], since: number, readTherapy = true): WindowLists {
  const e = newestFirst(entries.filter((d) => (d.date as number) >= since), 'date');
  const t = newestFirst(treatments.filter((d) => (d.created_at as string) >= iso(since)), 'created_at');
  return {
    readings: buildReadings(e).filter(([x]) => x >= since),
    treatments: buildTreatments(t).filter((x) => x.at >= since),
    tempBasals: readTherapy ? buildTempBasals(t).filter((x) => x.at + x.minutes * MIN >= since) : [],
    events: readTherapy ? buildEvents(t).filter((x) => x.at >= since) : [],
  };
}
/** Nightscout's answer to `$gte from` (newest first) */
const entriesFrom = (docs: Doc[], from: number) => newestFirst(docs.filter((d) => (d.date as number) >= from), 'date');
const treatmentsFrom = (docs: Doc[], from: number) => newestFirst(docs.filter((d) => (d.created_at as string) >= iso(from)), 'created_at');

describe('incremental glucose fetch: pure merge functions', () => {
  it('mergeReadings: `from` replaces the range [from, ∞), fresh wins on the same time; without `from` it only upserts', () => {
    const prev: Reading[] = [[T0, 100, 'Flat'], [T0 + 5 * MIN, 105, 'Flat'], [T0 + 10 * MIN, 110, 'Flat']];
    // the newest reading came back with a corrected value, one new reading; the old copy must not stay next to it
    expect(mergeReadings(prev, [[T0 + 10 * MIN, 111, 'Flat'], [T0 + 15 * MIN, 120, 'FortyFiveUp']], { from: T0 + 10 * MIN })).toEqual([
      [T0, 100, 'Flat'], [T0 + 5 * MIN, 105, 'Flat'], [T0 + 10 * MIN, 111, 'Flat'], [T0 + 15 * MIN, 120, 'FortyFiveUp'],
    ]);
    // with `from` a reading deleted in Nightscout (not in the fresh answer) disappears
    expect(mergeReadings(prev, [], { from: T0 + 5 * MIN })).toEqual([[T0, 100, 'Flat']]);
    // upsert (e.g. one change-stream event): older readings stay, same time is replaced
    expect(mergeReadings(prev, [[T0 + 5 * MIN, 99, null]])).toEqual([[T0, 100, 'Flat'], [T0 + 5 * MIN, 99, null], [T0 + 10 * MIN, 110, 'Flat']]);
  });

  it('mergeTreatments keeps every marker of the same instant (no identity), split by `from`', () => {
    const prev = buildTreatments([{ eventType: 'Meal Bolus', carbs: 40, insulin: 4, created_at: iso(T0) }]);
    const fresh = buildTreatments([{ eventType: 'Meal Bolus', carbs: 40, insulin: 4, created_at: iso(T0) }, { eventType: 'Correction Bolus', insulin: 1, created_at: iso(T0) }]);
    expect(mergeTreatments(prev, fresh, { from: T0 })).toEqual([
      { at: T0, kind: 'meal', carbs: 40 }, { at: T0, kind: 'insulin', insulin: 4 }, { at: T0, kind: 'insulin', insulin: 1 },
    ]);
  });

  it('trimWindow cuts exactly like the full fetch: a temp basal that started before the window is gone even if it still runs', () => {
    const since = T0;
    const l: WindowLists = {
      readings: [[since - 1, 100, null], [since, 101, null]],
      treatments: [{ at: since - 1, kind: 'note', text: 'old' }, { at: since, kind: 'meal', carbs: 10 }],
      tempBasals: [{ at: since - 10 * MIN, rate: 1, minutes: 60 }, { at: since, rate: 0.5, minutes: 30 }],
      events: [{ at: since - 1, kind: 'target', minutes: 0 }, { at: since, kind: 'profile', name: 'Zosia', percent: 120, minutes: 0 }],
    };
    expect(trimWindow(l, since)).toEqual({
      readings: [[since, 101, null]], treatments: [{ at: since, kind: 'meal', carbs: 10 }], tempBasals: [{ at: since, rate: 0.5, minutes: 30 }],
      events: [{ at: since, kind: 'profile', name: 'Zosia', percent: 120, minutes: 0 }],
    });
  });

  it('incrementalFrom: newest known document, never later than the previous fetch, never before the window', () => {
    const since = T0 - DAY;
    expect(incrementalFrom(T0 - 4 * MIN, T0 - MIN, since)).toBe(T0 - 4 * MIN);
    // a reading dated in the future (phone clock ahead) must not hide readings arriving with the right time
    expect(incrementalFrom(T0 + 60 * MIN, T0 - MIN, since)).toBe(T0 - MIN);
    expect(incrementalFrom(null, T0 - MIN, since)).toBe(since);
    expect(incrementalFrom(since - DAY, T0 - MIN, since)).toBe(since);
    // look back from the boundary (back-dated documents), never before the window
    expect(incrementalFrom(T0 - 4 * MIN, T0 - MIN, since, 30 * MIN)).toBe(T0 - 34 * MIN);
    expect(incrementalFrom(T0 + 60 * MIN, T0 - MIN, since, 30 * MIN)).toBe(T0 - 31 * MIN);
    expect(incrementalFrom(since + 10 * MIN, T0 - MIN, since, 30 * MIN)).toBe(since);
  });

  it('recentHole: a gap of a missed 5-min reading closed within the alarm windows forces the full window; older gaps and 1-min jitter do not', () => {
    const r = (mins: number[]): Reading[] => mins.map((m) => [T0 + m * MIN, 100, 'Flat']);
    expect(recentHole(r([-30, -25, -20, -15, -10, -5, 0]), T0)).toBe(false);
    expect(recentHole(r([-30, -25, -20, -10, -5, 0]), T0)).toBe(true); // one reading missing 20 min ago
    expect(recentHole(r([-60, -50, -29, -24]), T0)).toBe(true); // closed 29 min ago
    expect(recentHole(r([-60, -50, -31, -26, -21, -16, -11, -6, -1]), T0)).toBe(false); // closed 31 min ago: outside every rule window
    expect(recentHole(r([-8, -4, 0]), T0)).toBe(false);
    expect(recentHole([], T0)).toBe(false);
    expect(HOLE_MS).toBeLessThan(10 * MIN);
    expect(HOLE_WATCH_MS).toBeGreaterThanOrEqual(ENTRIES_LOOKBACK_MS);
  });

  it('the readings lookback covers the longest multi-reading alarm window, so rules never see fewer readings than with the full fetch', () => {
    expect(ENTRIES_LOOKBACK_MS).toBeGreaterThanOrEqual(HIGH_FOR_MS);
    expect(ENTRIES_LOOKBACK_MS).toBeGreaterThanOrEqual(15 * MIN); // fast_drop
  });

  it('incrementReadings: the boundary reading comes back with $gte and is not duplicated; new readings appended; window trimmed', () => {
    const since = T0 - DAY;
    const prev: Reading[] = [[since - 5 * MIN, 90, 'Flat'], [since, 95, 'Flat'], [T0 - 5 * MIN, 100, 'Flat']];
    const r = incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 100)], { from: T0 - 5 * MIN, since: since + MIN, count: 60 });
    expect(r).toEqual({ ok: true, value: [[T0 - 5 * MIN, 100, 'Flat'], [T0, 104, 'Flat']] });
  });

  it('incrementReadings: every doubt is a reason for the full window', () => {
    const since = T0 - DAY;
    const prev: Reading[] = [[T0 - 10 * MIN, 100, 'Flat'], [T0 - 5 * MIN, 102, 'Flat']];
    const o = { from: T0 - 5 * MIN, since, count: 3 };
    expect(incrementReadings(prev, { status: 500 }, o)).toEqual({ ok: false, reason: 'not_array' });
    // as many documents as `count`: there may be more between them and the previous snapshot
    expect(incrementReadings(prev, [sgv(T0 + 5 * MIN, 1), sgv(T0, 1), sgv(T0 - 5 * MIN, 102)], o)).toEqual({ ok: false, reason: 'saturated' });
    // Nightscout did not apply the filter
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 10 * MIN, 100)], o)).toEqual({ ok: false, reason: 'out_of_range' });
    // the newest known reading was deleted or corrected in Nightscout
    expect(incrementReadings(prev, [sgv(T0, 104)], o)).toEqual({ ok: false, reason: 'changed' });
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 103)], o)).toEqual({ ok: false, reason: 'changed' });
    // a document 1 ms below the boundary (the query asks for `from − 1` because of fractions of a ms) is not out of range and is ignored
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 102), sgv(T0 - 5 * MIN - 1, 99)], { ...o, count: 10 })).toEqual({ ok: true, value: [[T0 - 10 * MIN, 100, 'Flat'], [T0 - 5 * MIN, 102, 'Flat'], [T0, 104, 'Flat']] });
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 102), sgv(T0 - 5 * MIN - 2, 99)], { ...o, count: 10 })).toEqual({ ok: false, reason: 'out_of_range' });
    // a fraction of a ms: 0.4 below the boundary rounds onto it and must count as the known reading
    expect(incrementReadings(prev, [sgv(T0, 104), { ...sgv(T0 - 5 * MIN, 102), date: T0 - 5 * MIN - 0.4 }], o)).toMatchObject({ ok: true });
    // more readings in the window than the full fetch would return (it takes the newest N documents): the full fetch decides
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 102)], { ...o, limit: 2 })).toEqual({ ok: false, reason: 'over_limit' });
    expect(incrementReadings(prev, [sgv(T0, 104), sgv(T0 - 5 * MIN, 102)], { ...o, limit: 3 })).toMatchObject({ ok: true });
  });

  it('incrementTreatments: a second document of the same millisecond arriving later is caught ($gte), not duplicated', () => {
    const since = T0 - DAY;
    const meal = { eventType: 'Meal Bolus', carbs: 30, insulin: 3, created_at: iso(T0) };
    const prev = { treatments: buildTreatments([meal]), tempBasals: [], events: [] };
    const second = { eventType: 'Note', notes: 'pizza', created_at: iso(T0) };
    const r = incrementTreatments(prev, [second, meal], { from: T0, since, count: 100, readTherapy: true });
    expect(r).toEqual({ ok: true, value: { treatments: buildTreatments([second, meal]), tempBasals: [], events: [] } });
    // the known marker is gone (deleted in Careportal) ⇒ full window
    expect(incrementTreatments(prev, [second], { from: T0, since, count: 100, readTherapy: true })).toEqual({ ok: false, reason: 'changed' });
  });

  it('incrementTreatments: temp basals only with readTherapy, like the full fetch', () => {
    const since = T0 - DAY;
    const tb = { eventType: 'Temp Basal', absolute: 0.4, duration: 30, created_at: iso(T0) };
    const off = incrementTreatments({ treatments: [], tempBasals: [], events: [] }, [tb], { from: T0 - MIN, since, count: 100, readTherapy: false });
    expect(off).toEqual({ ok: true, value: { treatments: [], tempBasals: [], events: [] } });
    const on = incrementTreatments({ treatments: [], tempBasals: [], events: [] }, [tb], { from: T0 - MIN, since, count: 100, readTherapy: true });
    expect(on).toEqual({ ok: true, value: { treatments: [], tempBasals: [{ at: T0, rate: 0.4, minutes: 30 }], events: [] } });
  });

  it('newestDocTime: the newest document of an answer, markers or not (the treatments boundary in process memory)', () => {
    expect(newestDocTime([{ eventType: 'Temp Basal', created_at: iso(T0) }, { eventType: 'BG Check', created_at: iso(T0 + MIN) }, { notes: 'no time' }], treatmentTime)).toBe(T0 + MIN);
    expect(newestDocTime([], treatmentTime)).toBeNull();
    expect(newestDocTime({ status: 500 }, treatmentTime)).toBeNull();
  });

  it('readWindowLists accepts what pollOne writes after a jsonb round trip (keys reordered); digest ignores key order', () => {
    const lists: WindowLists = {
      readings: [[T0, 100, 'Flat'], [T0 + 5 * MIN, 104, null]],
      treatments: buildTreatments([
        { eventType: 'Meal Bolus', carbs: 30, insulin: 3.04, created_at: iso(T0) },
        { eventType: 'Exercise', duration: 20, created_at: iso(T0 + MIN) },
        { eventType: 'Note', notes: 'school', created_at: iso(T0 + 2 * MIN) },
      ]),
      tempBasals: [{ at: T0, rate: 0.333, minutes: 30 }],
      events: buildEvents([
        { eventType: 'Profile Switch', profile: 'Zosia', percentage: 120, duration: 0, created_at: iso(T0) },
        { eventType: 'Temporary Target', targetBottom: 140, targetTop: 160, units: 'mg/dl', duration: 60, reason: 'Activity', created_at: iso(T0 + MIN) },
      ]),
    };
    // jsonb reorders object keys (shorter first, then bytes); reverse them here so that nothing may depend on key order
    const sortKeys = (x: unknown): unknown => (Array.isArray(x) ? x.map(sortKeys) : x && typeof x === 'object'
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)).reverse().map(([k, v]) => [k, sortKeys(v)]))
      : x);
    const stored = JSON.parse(JSON.stringify(sortKeys({ ...lists, loop: null, device: {}, stats14: null })));
    const back = readWindowLists(stored)!;
    expect(back).toEqual(lists);
    expect(windowDigest(back)).toBe(windowDigest(lists));
    expect(windowDigest({ ...lists, readings: [[T0, 101, 'Flat'], [T0 + 5 * MIN, 104, null]] })).not.toBe(windowDigest(lists));
  });

  it('readWindowLists: anything a builder would not have written ⇒ null (full window)', () => {
    const ok = { readings: [[T0, 100, 'Flat']], treatments: [], tempBasals: [], events: [] };
    expect(readWindowLists(ok)).not.toBeNull();
    expect(readWindowLists(null)).toBeNull();
    expect(readWindowLists({ readings: [], treatments: [] })).toBeNull(); // no tempBasals (older snapshot shape)
    expect(readWindowLists({ readings: [], treatments: [], tempBasals: [] })).toBeNull(); // no events (snapshot from before therapy events)
    expect(readWindowLists({ ...ok, events: [{ at: T0, kind: 'override' }] })).toBeNull();
    expect(readWindowLists({ ...ok, events: [{ at: T0, kind: 'profile', name: 'A', extra: 1 }] })).toBeNull();
    expect(readWindowLists({ ...ok, events: [{ at: T0 + 1, kind: 'target', minutes: 0 }, { at: T0, kind: 'target', minutes: 0 }] })).toBeNull();
    expect(readWindowLists({ ...ok, readings: [[T0, 100, 'Sideways']] })).toBeNull();
    expect(readWindowLists({ ...ok, readings: [[T0, 100.5, 'Flat']] })).toBeNull();
    expect(readWindowLists({ ...ok, readings: [[T0, 100, 'Flat'], [T0, 101, 'Flat']] })).toBeNull();
    expect(readWindowLists({ ...ok, treatments: [{ at: T0, kind: 'meal', carbs: 10, extra: 1 }] })).toBeNull();
    expect(readWindowLists({ ...ok, treatments: [{ at: T0, kind: 'bolus' }] })).toBeNull();
    expect(readWindowLists({ ...ok, treatments: [{ at: T0 + 1, kind: 'note', text: 'a' }, { at: T0, kind: 'note', text: 'b' }] })).toBeNull();
    expect(readWindowLists({ ...ok, tempBasals: [{ at: T0, rate: '1', minutes: 30 }] })).toBeNull();
  });

  it('incremental == full for the same documents (new reading, nothing new, reading leaving the window, duplicate, new treatment)', () => {
    // history: 24 h + 1 h of readings every 5 min, meals and temp basals; previous fetch at P, now N
    const P = T0;
    const curve = (t: number) => 120 + 50 * Math.sin(t / 7_200_000);
    const baseEntries: Doc[] = [];
    for (let t = P - DAY - 60 * MIN; t <= P - MIN; t += 5 * MIN) baseEntries.push(sgv(t, Math.round(curve(t))));
    const baseTreatments: Doc[] = [
      { eventType: 'Meal Bolus', carbs: 45, insulin: 4.5, created_at: iso(P - DAY - 30 * MIN) }, // already outside the window
      { eventType: 'Meal Bolus', carbs: 40, insulin: 4, created_at: iso(P - 20 * 60 * MIN) },
      { eventType: 'Temp Basal', absolute: 0.2, duration: 90, created_at: iso(P - DAY + 30 * MIN) }, // leaves the window soon
      { eventType: 'Exercise', duration: 30, created_at: iso(P - 3 * 60 * MIN) },
      { eventType: 'Temp Basal', absolute: 1.1, duration: 30, created_at: iso(P - 10 * MIN) },
    ];
    const lastAt = (l: WindowLists) => Math.max(l.treatments.at(-1)?.at ?? -Infinity, l.tempBasals.at(-1)?.at ?? -Infinity);

    const scenarios: { name: string; minutes: number; entries?: Doc[]; treatments?: Doc[] }[] = [
      { name: 'nothing new', minutes: 1 },
      { name: 'one new reading', minutes: 5, entries: [sgv(P + 4 * MIN, 150)] },
      { name: 'readings leave the 24 h window (35 min later)', minutes: 35, entries: [5, 10, 15, 20, 25, 30].map((m) => sgv(P + m * MIN - MIN, 140 + m)) },
      { name: 'duplicate of a known reading (same date, same value) and a new one', minutes: 6, entries: [sgv(P - MIN, Math.round(curve(P - MIN))), sgv(P + 4 * MIN, 151)] },
      // a LibreLinkUp historic point (nightscout-connect) or a second uploader: back-dated between two known readings, no hole
      { name: 'reading sent back-dated between known ones (no hole)', minutes: 2, entries: [sgv(P - 8.5 * MIN, 245), sgv(P + MIN, 150)] },
      { name: 'treatment entered with a time 20 min back, after a newer temp basal', minutes: 4, treatments: [{ eventType: 'Carb Correction', carbs: 30, created_at: iso(P - 20 * MIN) }] },
      { name: 'new treatment, a second one in the same millisecond as the newest known', minutes: 3, treatments: [{ eventType: 'Carb Correction', carbs: 15, created_at: iso(P + MIN) }, { eventType: 'Note', notes: 'juice', created_at: iso(P - 10 * MIN) }] },
    ];
    for (const s of scenarios) {
      const N = P + s.minutes * MIN;
      const before = fullWindow(baseEntries, baseTreatments, P - DAY);
      const entries = [...baseEntries.filter((d) => !(s.entries ?? []).some((x) => x.date === d.date)), ...(s.entries ?? [])];
      const treatments = [...baseTreatments, ...(s.treatments ?? [])];
      const since = N - DAY;
      const eFrom = incrementalFrom(before.readings.at(-1)?.[0] ?? null, P, since, ENTRIES_LOOKBACK_MS);
      const tFrom = incrementalFrom(Number.isFinite(lastAt(before)) ? lastAt(before) : null, P, since, TREATMENTS_LOOKBACK_MS);
      const r = incrementReadings(before.readings, entriesFrom(entries, eFrom), { from: eFrom, since, count: 60 });
      const t = incrementTreatments(before, treatmentsFrom(treatments, tFrom), { from: tFrom, since, count: 100, readTherapy: true });
      expect(r.ok && t.ok, s.name).toBe(true);
      const incremental = { readings: r.ok ? r.value : [], ...(t.ok ? t.value : { treatments: [], tempBasals: [] }) };
      expect(incremental, s.name).toEqual(fullWindow(entries, treatments, since));
    }
  });
});
