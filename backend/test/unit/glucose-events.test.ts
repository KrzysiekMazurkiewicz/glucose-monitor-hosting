import { describe, expect, it } from 'vitest';
import { buildEvents, eventsView, incrementTreatments, profileBefore, readWindowLists, type TherapyEvent, type TherapyProfile } from '../../src/services/glucose.js';

/* therapy events from Nightscout treatments (karta pętli w „Dziś”): profile switch, temporary target, loop off */

const T0 = Date.UTC(2026, 9, 6, 10, 0, 0);
const MIN = 60_000;
const iso = (t: number) => new Date(t).toISOString();

describe('buildEvents', () => {
  it('reads an AAPS profile switch, temporary targets (mg/dL, mmol, cancel) and the loop being off', () => {
    expect(buildEvents([
      { eventType: 'Profile Switch', profile: 'zosia_k_60_35', percentage: 120, duration: 0, timeshift: 0, created_at: iso(T0) },
      { eventType: 'Temporary Target', targetBottom: 140, targetTop: 160, units: 'mg/dl', duration: 60, reason: 'Activity', created_at: iso(T0 + MIN) },
      { eventType: 'Temporary Target', targetBottom: 4.4, targetTop: 4.4, units: 'mmol', duration: 30, reason: 'Hypo', created_at: iso(T0 + 2 * MIN) },
      { eventType: 'Temporary Target', duration: 0, targetBottom: 0, targetTop: 0, created_at: iso(T0 + 3 * MIN) },
      { eventType: 'OpenAPS Offline', duration: 15, reason: 'pump disconnected', created_at: iso(T0 + 4 * MIN) },
    ])).toEqual([
      { at: T0, kind: 'profile', name: 'zosia_k_60_35', percent: 120, minutes: 0 },
      { at: T0 + MIN, kind: 'target', minutes: 60, low: 140, high: 160, reason: 'Activity' },
      { at: T0 + 2 * MIN, kind: 'target', minutes: 30, low: 79, high: 79, reason: 'Hypo' },
      { at: T0 + 3 * MIN, kind: 'target', minutes: 0 },
      { at: T0 + 4 * MIN, kind: 'loop_off', minutes: 15, reason: 'pump disconnected' },
    ]);
  });

  it('takes the plain profile name: AAPS writes "name (90%)" / "name (90%,1h)" in `profile` and the plain one in `originalProfileName`', () => {
    expect(buildEvents([
      { eventType: 'Profile Switch', profile: 'patrycja_48 (90%)', percentage: 90, duration: 0, created_at: iso(T0) },
      { eventType: 'Profile Switch', profile: 'Dzień (110%,-2h)', originalProfileName: 'Dzień', percentage: 110, duration: 60, created_at: iso(T0 + MIN) },
      { eventType: 'Profile Switch', profile: 'Noc(80%,1.5h)', percentage: 80, created_at: iso(T0 + 2 * MIN) },
      { eventType: 'Profile Switch', profile: 'Sport (jesień)', percentage: 100, created_at: iso(T0 + 3 * MIN) },
    ]).map((e) => e.name)).toEqual(['patrycja_48', 'Dzień', 'Noc', 'Sport (jesień)']);
  });

  it('skips what it cannot show and keeps text storable: no profile name, a target without a range, other event types; long and broken text', () => {
    expect(buildEvents([
      { eventType: 'Profile Switch', percentage: 120, created_at: iso(T0) },
      { eventType: 'Temporary Target', duration: 60, created_at: iso(T0) },
      { eventType: 'Temporary Target', duration: 60, targetBottom: 200, targetTop: 100, created_at: iso(T0) },
      { eventType: 'Note', notes: 'zosia_k_60_35 (120%)', created_at: iso(T0) },
      { eventType: 'Temp Basal', absolute: 1, duration: 30, created_at: iso(T0) },
      { eventType: 'Profile Switch', profile: 'x', created_at: 'not a date' },
    ])).toEqual([]);
    const [p] = buildEvents([{ eventType: 'Profile Switch', profile: `${'P'.repeat(70)}`, percentage: 5000, created_at: iso(T0) }]);
    expect(p).toEqual({ at: T0, kind: 'profile', name: 'P'.repeat(60), percent: 100, minutes: 0 });
    const [o] = buildEvents([{ eventType: 'OpenAPS Offline', notes: 'a\u0000b', created_at: iso(T0) }]);
    expect(o).toEqual({ at: T0, kind: 'loop_off', reason: 'a\uFFFDb' });
  });
});

describe('therapy events in the incremental fetch', () => {
  const since = T0 - 24 * 60 * MIN;
  const ps = { eventType: 'Profile Switch', profile: 'Zosia', percentage: 110, duration: 0, created_at: iso(T0) };
  const tt = { eventType: 'Temporary Target', targetBottom: 140, targetTop: 140, duration: 60, created_at: iso(T0 + MIN) };

  it('a new event is merged, a known one that did not come back means changes in Nightscout (full window), readTherapy off keeps none', () => {
    const prev = { treatments: [], tempBasals: [], events: buildEvents([ps]) };
    expect(incrementTreatments(prev, [tt, ps], { from: T0, since, count: 100, readTherapy: true })).toEqual({ ok: true, value: { treatments: [], tempBasals: [], events: buildEvents([ps, tt]) } });
    expect(incrementTreatments(prev, [tt], { from: T0, since, count: 100, readTherapy: true })).toEqual({ ok: false, reason: 'changed' });
    expect(incrementTreatments({ treatments: [], tempBasals: [], events: [] }, [tt, ps], { from: T0, since, count: 100, readTherapy: false })).toEqual({ ok: true, value: { treatments: [], tempBasals: [], events: [] } });
  });

  it('a stored snapshot with events reads back identically (field order fixed)', () => {
    const events = buildEvents([ps, tt]);
    const stored = JSON.parse(JSON.stringify({ readings: [], treatments: [], tempBasals: [], events: events.map((e) => Object.fromEntries(Object.entries(e).reverse())) }));
    expect(readWindowLists(stored)!.events).toEqual(events);
    expect(Object.keys(readWindowLists(stored)!.events[1]!)).toEqual(['at', 'kind', 'minutes', 'low', 'high']);
  });
});

describe('profileBefore (profile switches older than the 24 h window that still apply)', () => {
  const H = 3_600_000;
  const p = (at: number, name: string, percent: number, minutes = 0): TherapyEvent => ({ at, kind: 'profile', name, percent, minutes });

  it('keeps the last permanent switch and the temporary ones after it that still run at the window start, oldest first', () => {
    const since = T0;
    expect(profileBefore([
      p(since - 72 * H, 'Old', 100),
      p(since - 30 * H, 'Day', 120),
      p(since - 26 * H, 'Day', 80, 30), // ended long before the window
      p(since - 30 * MIN, 'Sport', 70, 60), // still running at the window start
      { at: since - 2 * H, kind: 'target', minutes: 60, low: 140, high: 160 },
      p(since + H, 'In window', 100),
    ], since)).toEqual([p(since - 30 * H, 'Day', 120), p(since - 30 * MIN, 'Sport', 70, 60)]);
  });

  it('without a permanent switch keeps only temporary ones still running; duplicates (carried + aged out) count once', () => {
    expect(profileBefore([p(T0 - 3 * H, 'A', 90, 60), p(T0 - 10 * MIN, 'B', 110, 60)], T0)).toEqual([p(T0 - 10 * MIN, 'B', 110, 60)]);
    expect(profileBefore([p(T0 - 5 * H, 'Day', 100), p(T0 - 5 * H, 'Day', 100)], T0)).toEqual([p(T0 - 5 * H, 'Day', 100)]);
    expect(profileBefore([], T0)).toEqual([]);
  });
});

describe('eventsView (GET /v1/me/glucose items[].events): the profile in use is always there', () => {
  const store: TherapyProfile = { name: 'Default', units: 'mg/dl', timezone: 'Europe/Warsaw', dia: 5, basal: [{ min: 0, value: 0.6 }], carbRatio: [], sens: [], targetLow: [], targetHigh: [], startDate: T0 - 30 * 86_400_000 };
  const target: TherapyEvent = { at: T0, kind: 'target', minutes: 60, low: 140, high: 160 };

  it('profile switches from before the window lead, then the window', () => {
    const before: TherapyEvent = { at: T0 - 50 * 3_600_000, kind: 'profile', name: 'Day', percent: 120, minutes: 0 };
    expect(eventsView({ profileBefore: [before], events: [target] }, store)).toEqual([before, target]);
  });

  it('no profile switch at all: the default profile of the Nightscout profile store at 100 %, like Nightscout shows it', () => {
    expect(eventsView({ profileBefore: [], events: [target] }, store)).toEqual([{ at: store.startDate, kind: 'profile', name: 'Default', percent: 100, minutes: 0 }, target]);
    expect(eventsView({ profileBefore: [], events: [target] }, { ...store, startDate: null })[0]).toMatchObject({ at: 0, name: 'Default' });
    expect(eventsView({ profileBefore: [], events: [target] }, null)).toEqual([target]);
    // switches from before the window not fetched yet (snapshot from before the change): no guess – the default could have the wrong %
    expect(eventsView({ events: [target] }, store)).toEqual([target]);
    expect(eventsView(null, null)).toEqual([]);
  });
});
