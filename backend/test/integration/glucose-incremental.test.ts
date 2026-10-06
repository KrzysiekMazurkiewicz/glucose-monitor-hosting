import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { evaluateAlerts } from '../../src/services/alerts.js';
import { ENTRIES_LOOKBACK_MS, FULL_EVERY_MS, TREATMENTS_LOOKBACK_MS, forgetPollMemory, pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';
import { ScriptedNightscout } from '../helpers/scripted-nightscout.js';

/*
 * Incremental Nightscout fetch (GL1) end to end: pollGlucose on a scripted Nightscout, the snapshot in glucose_snapshots, the archive
 * and the alarm engine. The reference for "identical" is the full 24 h fetch of the same data: a twin instance whose process memory
 * is forgotten before every tick (forgetPollMemory), so it always takes the full-window branch – the code path from before GL1.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; forgetPollMemory(); });

const MIN = 60_000;
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();
const curve = (t: number) => 125 + 55 * Math.sin(t / 9_000_000) + 12 * Math.sin(t / 1_700_000);

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `gi${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const aapsStatus = (at: number, battery = 80) => ({
  created_at: iso(at), device: 'openaps://AndroidAPS', uploader: { battery }, pump: { battery: { percent: 50 }, reservoir: 120 },
  openaps: { iob: { iob: 1.1, timestamp: iso(at) }, suggested: { COB: 12, predBGs: { IOB: [140, 138, 136, 135, 134, 133, 132] } }, enacted: { rate: 0.6, duration: 30, timestamp: iso(at) } },
});

/**
 * A CGM phone with AAPS behind every given subdomain (identical documents): a reading every 5 min (uploaded 30 s after its
 * time) followed by a devicestatus; `paused` = no uploads (sensor gap). 24 h + 1 h of history at the start.
 */
class Phone {
  next: number;
  paused = false;
  value: (t: number) => number = curve;
  /** a permanent profile switch that leaves the 24 h window 30 min after the start (it must stay as the profile from before the window) */
  edgeProfileAt: number;
  constructor(private ns: ScriptedNightscout, private subs: string[], now: number) {
    this.edgeProfileAt = now - DAY + 30 * MIN;
    const first = Math.floor((now - DAY - 60 * MIN) / (5 * MIN)) * 5 * MIN;
    for (const s of subs) this.ns.addReadings(s, first, now - MIN, curve);
    this.next = Math.floor((now - MIN) / (5 * MIN)) * 5 * MIN + 5 * MIN;
    for (const s of subs) {
      this.ns.addDeviceStatus(s, aapsStatus(now - 2 * MIN));
      this.ns.addTreatment(s, { eventType: 'Sensor Start', created_at: iso(now - 2 * DAY) });
      this.ns.addTreatment(s, { eventType: 'Meal Bolus', carbs: 50, insulin: 5, created_at: iso(now - 25 * 60 * MIN) }); // outside the window
      this.ns.addTreatment(s, { eventType: 'Meal Bolus', carbs: 40, insulin: 4, created_at: iso(now - 9 * 60 * MIN) });
      this.ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.3, duration: 120, created_at: iso(now - DAY + 20 * MIN) }); // leaves the window
      this.ns.addTreatment(s, { eventType: 'Exercise', duration: 40, created_at: iso(now - 5 * 60 * MIN) });
      this.ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 1.2, duration: 30, created_at: iso(now - 40 * MIN) });
      // therapy events (karta pętli): a profile switch with a percentage and a temporary target in the window
      this.ns.addTreatment(s, { eventType: 'Profile Switch', profile: 'zosia_k_60_35', percentage: 120, duration: 0, created_at: iso(now - 3 * 60 * MIN) });
      this.ns.addTreatment(s, { eventType: 'Temporary Target', targetBottom: 140, targetTop: 140, units: 'mg/dl', duration: 60, reason: 'Activity', created_at: iso(now - 70 * MIN) });
      // profile switches older than the window: Nightscout keeps the last permanent one until a newer one
      this.ns.addTreatment(s, { eventType: 'Profile Switch', profile: 'Dzień', percentage: 100, duration: 0, created_at: iso(now - 30 * 60 * MIN) });
      this.ns.addTreatment(s, { eventType: 'Profile Switch', profile: 'Noc', percentage: 90, duration: 0, created_at: iso(this.edgeProfileAt) });
    }
  }
  upload(now: number) {
    for (; this.next <= now - 30_000; this.next += 5 * MIN) {
      if (this.paused) continue;
      for (const s of this.subs) {
        this.ns.addReadings(s, this.next, this.next, this.value);
        this.ns.addDeviceStatus(s, aapsStatus(this.next + 20_000));
      }
    }
  }
  treatment(doc: Record<string, unknown>) { for (const s of this.subs) this.ns.addTreatment(s, doc); }
}

const snapshot = async (hh: Harness, instanceId: string) =>
  (await hh.ctx.db.query('SELECT data FROM glucose_snapshots WHERE instance_id=$1', [instanceId])).rows[0]?.data;
const archive = async (hh: Harness, instanceId: string) => ({
  readings: (await hh.ctx.db.query('SELECT at, mgdl FROM glucose_readings WHERE instance_id=$1 ORDER BY at', [instanceId])).rows,
  treatments: (await hh.ctx.db.query('SELECT at, kind, carbs, insulin, minutes, text FROM ns_treatments WHERE instance_id=$1 ORDER BY at, kind', [instanceId])).rows,
  tempBasals: (await hh.ctx.db.query('SELECT at, rate, duration_min FROM ns_temp_basals WHERE instance_id=$1 ORDER BY at', [instanceId])).rows,
});
const alerts = async (hh: Harness, instanceId: string) => ({
  log: (await hh.ctx.db.query('SELECT rule, at, value, status FROM alert_log WHERE instance_id=$1 ORDER BY id', [instanceId])).rows,
  state: (await hh.ctx.db.query('SELECT rule, since, key FROM alert_state WHERE instance_id=$1 ORDER BY rule', [instanceId])).rows,
});
/** Nightscout requests of one subdomain since call index `from`, without the subdomain prefix */
const callsOf = (ns: ScriptedNightscout, subdomain: string, from = 0) =>
  ns.calls.slice(from).filter((c) => c.startsWith(`${subdomain} `)).map((c) => c.slice(subdomain.length + 1));
const kindOf = (path: string) => (path.includes('count=60&') || path.includes('count=200&') ? 'incremental'
  : path.includes('count=400&') || path.includes('count=300&') ? 'full' : path.startsWith('/api/v1/devicestatus') ? 'devicestatus' : 'other');

/** pollGlucose for everyone; the reference twins forget their memory first (= full window, the pre-GL1 path) */
async function tick(hh: Harness, phone: Phone | null, fullTwins: string[], minutes = 1) {
  hh.clock.advance(minutes * MIN);
  phone?.upload(hh.clock.now().getTime());
  for (const id of fullTwins) forgetPollMemory(id);
  const r = await pollGlucose(hh.ctx);
  expect(r.failed).toBe(0);
  return r;
}

async function setup(n = 1, env?: Record<string, string>) {
  h = await createHarness(env ? { env } : {});
  const ns = new ScriptedNightscout(h.clock);
  h.ctx.nightscout = ns;
  const people = [];
  for (let i = 0; i < n; i++) people.push(await trial(h));
  return { hh: h, ns, people };
}

describe('glucose: incremental Nightscout fetch (GL1)', () => {
  it('first tick: full 24 h window; next tick: readings from 30 min and treatments from 3 h before the newest known ones ($gte, count 60 / 200), devicestatus', async () => {
    const { hh, ns, people: [a] } = await setup();
    const phone = new Phone(ns, [a!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [], 0);
    const now1 = hh.clock.now().getTime();
    const first = callsOf(ns, a!.subdomain);
    expect(first).toContain(`/api/v1/entries/sgv.json?count=400&find[date][$gte]=${now1 - DAY}`);
    expect(first).toContain(`/api/v1/treatments.json?count=300&find[created_at][$gte]=${encodeURIComponent(iso(now1 - DAY))}`);
    expect(first).toContain('/api/v1/devicestatus.json?count=5');
    const s1 = await snapshot(hh, a!.instanceId);
    const lastReading = s1.readings.at(-1)[0] as number;
    const lastMarker = Math.max(s1.treatments.at(-1).at, s1.tempBasals.at(-1).at);

    const mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(callsOf(ns, a!.subdomain, mark)).toEqual([
      `/api/v1/entries/sgv.json?count=60&find[date][$gte]=${lastReading - ENTRIES_LOOKBACK_MS - 1}`, // − 1: fractions of a ms (entriesQueryFrom)
      `/api/v1/treatments.json?count=200&find[created_at][$gte]=${encodeURIComponent(iso(lastMarker - TREATMENTS_LOOKBACK_MS))}`,
      '/api/v1/devicestatus.json?count=5',
    ]);
    // the boundary reading came back and was not duplicated
    const s2 = await snapshot(hh, a!.instanceId);
    expect(new Set(s2.readings.map((r: number[]) => r[0])).size).toBe(s2.readings.length);
  });

  it('profile switches from before the window: fetched with the 30 min statistics and at once for a snapshot without them (written before this change), not every tick', async () => {
    const { hh, ns, people: [a] } = await setup();
    const t0 = hh.clock.now().getTime();
    const phone = new Phone(ns, [a!.subdomain], t0);
    const isBefore = (p: string) => p.includes(`find[eventType]=${encodeURIComponent('Profile Switch')}`);
    const expected = [{ at: t0 - 30 * 60 * MIN, kind: 'profile', name: 'Dzień', percent: 100, minutes: 0 }];
    await tick(hh, phone, [], 0);
    expect(callsOf(ns, a!.subdomain).filter(isBefore)).toEqual([
      `/api/v1/treatments.json?count=10&find[eventType]=${encodeURIComponent('Profile Switch')}&find[created_at][$lt]=${encodeURIComponent(iso(t0 - DAY))}`,
    ]);
    expect((await snapshot(hh, a!.instanceId)).profileBefore).toEqual(expected);
    let mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(callsOf(ns, a!.subdomain, mark).filter(isBefore)).toEqual([]);
    await hh.ctx.db.query(`UPDATE glucose_snapshots SET data = data - 'profileBefore' WHERE instance_id=$1`, [a!.instanceId]);
    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(callsOf(ns, a!.subdomain, mark).filter(isBefore)).toHaveLength(1);
    expect(callsOf(ns, a!.subdomain, mark).map(kindOf)).toContain('incremental'); // the window itself stays incremental
    expect((await snapshot(hh, a!.instanceId)).profileBefore).toEqual(expected);
  });

  it('full window again: an hour after the last full one, after a failed fetch and after a restart (empty process memory)', async () => {
    const { hh, ns, people: [a] } = await setup();
    const phone = new Phone(ns, [a!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [], 0);
    const kinds = (from: number) => callsOf(ns, a!.subdomain, from).map(kindOf);
    let mark = ns.calls.length;
    for (let i = 0; i < 58; i++) await tick(hh, phone, []);
    expect(kinds(mark).filter((k) => k === 'full')).toEqual([]);
    mark = ns.calls.length;
    await tick(hh, phone, [], 2); // 60 min after the first tick
    expect(kinds(mark).filter((k) => k === 'full')).toHaveLength(2);
    expect(FULL_EVERY_MS).toBe(60 * MIN);

    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
    // Nightscout unreachable once ⇒ error stored, next tick full
    ns.failing.add(a!.subdomain);
    hh.clock.advance(MIN);
    expect(await pollGlucose(hh.ctx)).toEqual({ polled: 0, failed: 1 });
    ns.failing.delete(a!.subdomain);
    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(kinds(mark)).toEqual(['full', 'full', 'devicestatus']);
    // restart of the orchestrator = empty memory ⇒ full
    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
    forgetPollMemory();
    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(kinds(mark)).toEqual(['full', 'full', 'devicestatus']);
    // an error written by another process (error_at after fetched_at) ⇒ full as well
    await hh.ctx.db.query('UPDATE glucose_snapshots SET error=$2, error_at=$3 WHERE instance_id=$1', [a!.instanceId, 'elsewhere', hh.clock.now()]);
    mark = ns.calls.length;
    await tick(hh, phone, []);
    expect(kinds(mark)).toEqual(['full', 'full', 'devicestatus']);
  });

  it('snapshot, archive and alarms identical to the full fetch over 75 ticks: new readings, nothing new, readings leaving the window, duplicates, treatments, devicestatus, a low and a data gap', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    const t0 = hh.clock.now().getTime();
    // a low between minute 10 and 25 (urgent low at the bottom), then a 25 min sensor gap (no_data), then back to normal
    phone.value = (t) => (t > t0 + 10 * MIN && t < t0 + 25 * MIN ? 48 + (t - t0 - 10 * MIN) / MIN : curve(t));
    let incrementalTicks = 0;
    for (let i = 0; i <= 75; i++) {
      const mark = ns.calls.length;
      if (i === 5) phone.treatment({ eventType: 'Meal Bolus', carbs: 30, insulin: 3, created_at: iso(hh.clock.now().getTime() + 30_000) });
      if (i === 8) {
        // a second document in the same millisecond as the newest known marker (another app, same instant)
        const last = (await snapshot(hh, a!.instanceId)).treatments.at(-1).at as number;
        phone.treatment({ eventType: 'Note', notes: 'juice', created_at: iso(last) });
      }
      if (i === 12) {
        // the uploader re-sends the newest reading unchanged (Nightscout upserts it – nothing changes)
        const [t, v] = (await snapshot(hh, a!.instanceId)).readings.at(-1);
        for (const s of [a!.subdomain, b!.subdomain]) ns.addEntry(s, { sgv: v, date: t, dateString: iso(t), direction: 'Flat' });
      }
      if (i === 15) {
        // a second source with the same date and another value replaces the newest reading
        const [t] = (await snapshot(hh, a!.instanceId)).readings.at(-1);
        for (const s of [a!.subdomain, b!.subdomain]) ns.addEntry(s, { sgv: 111, date: t, dateString: iso(t), direction: 'Flat' });
      }
      if (i === 30) phone.paused = true;
      if (i === 55) phone.paused = false;
      if (i === 50) phone.treatment({ eventType: 'Temp Basal', absolute: 0, duration: 60, created_at: iso(hh.clock.now().getTime()) });
      if (i === 20) phone.treatment({ eventType: 'Temporary Target', targetBottom: 7, targetTop: 8, units: 'mmol', duration: 30, reason: 'Eating Soon', created_at: iso(hh.clock.now().getTime()) });
      if (i === 40) phone.treatment({ eventType: 'OpenAPS Offline', duration: 15, reason: 'pump disconnected', created_at: iso(hh.clock.now().getTime()) });
      if (i === 45) phone.treatment({ eventType: 'Profile Switch', profile: 'zosia_k_60_35', percentage: 90, duration: 120, created_at: iso(hh.clock.now().getTime()) });
      await tick(hh, phone, [b!.instanceId], i === 0 ? 0 : 1);
      if (callsOf(ns, a!.subdomain, mark).filter((k) => kindOf(k) === 'incremental').length === 2) incrementalTicks++;
      await evaluateAlerts(hh.ctx);
      const [sa, sb] = [await snapshot(hh, a!.instanceId), await snapshot(hh, b!.instanceId)];
      expect(sa, `tick ${i}`).toEqual(sb);
      expect(await archive(hh, a!.instanceId), `tick ${i}`).toEqual(await archive(hh, b!.instanceId));
      expect(await alerts(hh, a!.instanceId), `tick ${i}`).toEqual(await alerts(hh, b!.instanceId));
      expect(callsOf(ns, b!.subdomain, mark).map(kindOf).filter((k) => k === 'incremental')).toEqual([]);
    }
    // the comparison is not vacuous: A really went incremental (except the hourly full and 30 min after the data gap closed), and the alarms fired
    expect(incrementalTicks).toBeGreaterThan(40);
    // the switch that left the window during the run is the profile from before the window (rolled over, then fetched again)
    expect((await snapshot(hh, a!.instanceId)).profileBefore).toEqual([{ at: phone.edgeProfileAt, kind: 'profile', name: 'Noc', percent: 90, minutes: 0 }]);
    const rules = (await alerts(hh, a!.instanceId)).log.map((r: { rule: string }) => r.rule);
    expect(rules).toEqual(expect.arrayContaining(['low', 'urgent_low', 'no_data']));
  });

  it('signal lost, current reading first, the missing ones back-dated a tick later: full window while the hole is fresh, so they are seen at once (alarms like the full fetch)', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [b!.instanceId], 0);
    await tick(hh, phone, [b!.instanceId]);
    const lostFrom = phone.next;
    phone.paused = true;
    for (let i = 0; i < 20; i++) await tick(hh, phone, [b!.instanceId]);
    phone.paused = false;
    const kinds = (from: number) => callsOf(ns, a!.subdomain, from).map(kindOf).filter((k) => k !== 'other');
    let mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId], 5); // the current reading closes the hole – incremental still sees it
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
    const closedBy = (await snapshot(hh, a!.instanceId)).readings.at(-1)[0] as number;
    // the uploader sends the missing readings back-dated
    for (let t = lostFrom; t < closedBy; t += 5 * MIN) for (const s of [a!.subdomain, b!.subdomain]) ns.addReadings(s, t, t, curve);
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark).slice(0, 1)).toEqual(['full']);
    expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    expect((await snapshot(hh, a!.instanceId)).readings.filter((r: number[]) => r[0] >= lostFrom && r[0] < closedBy)).toHaveLength((closedBy - lostFrom) / (5 * MIN));
    // hole filled ⇒ incremental again
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
  });

  it('readings sent back-dated more than 30 min after a hole (or into an old hole) and deleted older readings wait for the hourly full window – documented gap', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    const both = [a!.subdomain, b!.subdomain];
    // a hole 3 h ago, filled later by the uploader
    const hole = Math.floor((hh.clock.now().getTime() - 3 * 60 * MIN) / (5 * MIN)) * 5 * MIN;
    const gone = hole - 60 * MIN;
    for (const s of both) ns.remove(s, 'entries', (d) => d.date === hole);
    await tick(hh, phone, [b!.instanceId], 0);
    for (let i = 0; i < 30; i++) await tick(hh, phone, [b!.instanceId]);
    for (const s of both) {
      ns.addEntry(s, { sgv: 77, date: hole, dateString: iso(hole), direction: 'Flat' });
      ns.remove(s, 'entries', (d) => d.date === gone);
    }
    await tick(hh, phone, [b!.instanceId]);
    const has = async (id: string, t: number) => (await snapshot(hh, id)).readings.some((r: number[]) => r[0] === t);
    expect([await has(b!.instanceId, hole), await has(b!.instanceId, gone)]).toEqual([true, false]);
    // incremental `date >= newest known` sees neither the back-dated reading nor the deletion of an older one
    expect([await has(a!.instanceId, hole), await has(a!.instanceId, gone)]).toEqual([false, true]);
    for (let i = 0; i < 28; i++) await tick(hh, phone, [b!.instanceId]);
    expect(await has(a!.instanceId, hole)).toBe(false);
    await tick(hh, phone, [b!.instanceId]); // 60 min after the first full window
    expect([await has(a!.instanceId, hole), await has(a!.instanceId, gone)]).toEqual([true, false]);
    expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
  });

  it('readings delivered late but newer than the newest known (phone back in range) are caught at once', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [b!.instanceId], 0);
    phone.paused = true;
    for (let i = 0; i < 20; i++) await tick(hh, phone, [b!.instanceId]);
    // the phone uploads the cached 20 minutes at once
    const last = (await snapshot(hh, a!.instanceId)).readings.at(-1)[0] as number;
    for (let t = last + 5 * MIN; t <= hh.clock.now().getTime() - MIN; t += 5 * MIN) {
      for (const s of [a!.subdomain, b!.subdomain]) ns.addReadings(s, t, t, curve);
    }
    phone.paused = false;
    const mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(callsOf(ns, a!.subdomain, mark).map(kindOf)).toEqual(['incremental', 'incremental', 'devicestatus']);
    expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    expect((await snapshot(hh, a!.instanceId)).readings.at(-1)[0]).toBeGreaterThan(last + 15 * MIN);
  });

  it('loop with temp basals every 5 min: carbs entered with a time 20 min back appear in the snapshot and the archive (Diary) in the same minute as with the full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const both = [a!.subdomain, b!.subdomain];
    const t0 = hh.clock.now().getTime();
    for (let t = t0 - DAY + MIN; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 140, date: t, dateString: iso(t), direction: 'Flat' });
    for (let t = t0 - DAY + 90_000; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.8, duration: 30, created_at: iso(t) });
    await tick(hh, null, [b!.instanceId], 0);
    const seen: Record<string, number> = {};
    const meal = async (id: string) => ((await snapshot(hh, id)).treatments as { kind: string; carbs?: number }[]).some((x) => x.kind === 'meal' && x.carbs === 30);
    for (let m = 1; m <= 15; m++) {
      const now = hh.clock.now().getTime() + MIN;
      if (m % 5 === 0) {
        for (const s of both) {
          ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.9, duration: 30, created_at: iso(now - 20_000) });
          ns.addEntry(s, { sgv: 141, date: now - 30_000, dateString: iso(now - 30_000), direction: 'Flat' });
        }
      }
      // the parent logs "ate 20 min ago, 30 g" – older than the newest temp basal already in the snapshot
      if (m === 7) for (const s of both) ns.addTreatment(s, { eventType: 'Carb Correction', carbs: 30, created_at: iso(now - 20 * MIN), enteredBy: 'loop://iPhone' });
      await tick(hh, null, [b!.instanceId]);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
      expect(await archive(hh, a!.instanceId), `minute ${m}`).toEqual(await archive(hh, b!.instanceId));
      for (const [k, id] of [['A', a!.instanceId], ['B', b!.instanceId]] as const) if (seen[k] === undefined && (await meal(id))) seen[k] = m;
    }
    expect(seen).toEqual({ A: 7, B: 7 });
  });

  it('a reading sent back-dated between known ones (LibreLinkUp historic point, no hole) inside the high window: high alarm in the same minute as the full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const both = [a!.subdomain, b!.subdomain];
    const t0 = hh.clock.now().getTime();
    let t = Math.floor((t0 - DAY) / (5 * MIN)) * 5 * MIN + 40_000;
    for (; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 150, date: t, dateString: iso(t), direction: 'Flat' });
    await tick(hh, null, [b!.instanceId], 0);
    // high for 45 min (262–265, every 5 min); at minute 20 a historic point 245 dated 8 min back arrives 6 min later
    const pending: { at: number; deliver: number }[] = [];
    const firstHigh: Record<string, number> = {};
    for (let m = 1; m <= 50; m++) {
      const now = hh.clock.now().getTime() + MIN;
      for (; t <= now - 20_000; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 262 + (m % 4), date: t, dateString: iso(t), direction: 'Flat' });
      if (m === 20) pending.push({ at: now - 8 * MIN, deliver: now + 6 * MIN });
      for (const p of pending.filter((x) => x.deliver <= now)) {
        for (const s of both) ns.addEntry(s, { sgv: 245, date: p.at, dateString: iso(p.at), direction: 'Flat' });
        pending.splice(pending.indexOf(p), 1);
      }
      await tick(hh, null, [b!.instanceId]);
      await evaluateAlerts(hh.ctx);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
      for (const [k, id] of [['A', a!.instanceId], ['B', b!.instanceId]] as const) {
        if (firstHigh[k] === undefined && (await alerts(hh, id)).log.some((r: { rule: string }) => r.rule === 'high')) firstHigh[k] = m;
      }
    }
    expect(firstHigh.B).toBeDefined();
    expect(firstHigh.A).toBe(firstHigh.B);
    expect(await alerts(hh, a!.instanceId)).toEqual(await alerts(hh, b!.instanceId));
  });

  it('fast_drop with a back-dated point at the start of the 15-min window (no hole): alarm in the same minute as the full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    for (const p of [a!, b!]) await hh.ctx.db.query(`INSERT INTO alert_rules(instance_id, rule, enabled, threshold, telegram, email) VALUES ($1,'fast_drop',true,20,true,false)`, [p.instanceId]);
    const both = [a!.subdomain, b!.subdomain];
    const t0 = hh.clock.now().getTime();
    let t = Math.floor((t0 - DAY) / (5 * MIN)) * 5 * MIN + 40_000;
    for (; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 200, date: t, dateString: iso(t), direction: 'Flat' });
    await tick(hh, null, [b!.instanceId], 0);
    const start = t;
    const firstDrop: Record<string, number> = {};
    for (let m = 1; m <= 30; m++) {
      const now = hh.clock.now().getTime() + MIN;
      // current readings fall 1.5 mg/dL/min – below the 2.0 threshold on their own
      for (; t <= now - 20_000; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: Math.round(200 - (1.5 * (t - start)) / MIN), date: t, dateString: iso(t), direction: 'FortyFiveDown' });
      // a historic point between two current readings (no hole), still 200, delivered at minute 12
      if (m === 12) for (const s of both) ns.addEntry(s, { sgv: 200, date: start + 150_000 + 5 * MIN, dateString: iso(start + 150_000 + 5 * MIN), direction: 'Flat' });
      await tick(hh, null, [b!.instanceId]);
      await evaluateAlerts(hh.ctx);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
      for (const [k, id] of [['A', a!.instanceId], ['B', b!.instanceId]] as const) {
        if (firstDrop[k] === undefined && (await alerts(hh, id)).log.some((r: { rule: string }) => r.rule === 'fast_drop')) firstDrop[k] = m;
      }
    }
    expect(firstDrop.B).toBeDefined();
    expect(firstDrop.A).toBe(firstDrop.B);
  });

  it('every doubt ⇒ full window in the same tick: gap larger than count, Nightscout ignoring the filter, newest reading deleted, snapshot changed outside', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [b!.instanceId], 0);
    await tick(hh, phone, [b!.instanceId]);
    const same = async () => expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    // without the 14-day statistics / profile requests (every 30 min, unchanged by GL1)
    const kinds = (from: number) => callsOf(ns, a!.subdomain, from).map(kindOf).filter((k) => k !== 'other');

    // 60+ new readings since the last tick (e.g. a second uploader every 30 s while the instance was skipped): count reached ⇒ full
    const now = hh.clock.now().getTime();
    for (const s of [a!.subdomain, b!.subdomain]) {
      for (let t = now + 15_000; t <= now + 35 * MIN; t += 30_000) ns.addEntry(s, { sgv: Math.round(curve(t)), date: t, dateString: iso(t), direction: 'Flat' });
    }
    let mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId], 36);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus', 'full']);
    await same();

    // Nightscout returns the newest `count` documents without applying find[...]: both streams fall back to the full window
    ns.ignoreFilters.add(a!.subdomain);
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus', 'full', 'full']);
    expect((await snapshot(hh, a!.instanceId)).readings).toEqual((await snapshot(hh, b!.instanceId)).readings);
    // (a filter-less full window also lets in a temp basal created before the window – as before GL1; the next tick trims it)
    ns.ignoreFilters.delete(a!.subdomain);
    await tick(hh, phone, [b!.instanceId]);
    await same();

    // the newest reading deleted in Nightscout
    await tick(hh, phone, [b!.instanceId], 5);
    const newest = (await snapshot(hh, a!.instanceId)).readings.at(-1)[0] as number;
    for (const s of [a!.subdomain, b!.subdomain]) ns.remove(s, 'entries', (d) => d.date === newest);
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus', 'full']);
    await same();
    expect((await snapshot(hh, a!.instanceId)).readings.some((r: number[]) => r[0] === newest)).toBe(false);

    // someone rewrote the snapshot (not what this process wrote) ⇒ full, the rewrite does not survive
    await hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings,0,1}', '42') WHERE instance_id=$1`, [a!.instanceId]);
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark)).toEqual(['full', 'full', 'devicestatus']);
    await same();
  });

  it('dense stream (1-minute CGM, more than 400 readings a day): the full fetch is itself cut to 400, so it stays full every tick', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const now = hh.clock.now().getTime();
    for (const s of [a!.subdomain, b!.subdomain]) {
      ns.addReadings(s, now - DAY, now - MIN, curve, 1);
      ns.addDeviceStatus(s, aapsStatus(now - MIN));
    }
    for (let i = 0; i < 5; i++) {
      for (const s of [a!.subdomain, b!.subdomain]) ns.addReadings(s, hh.clock.now().getTime(), hh.clock.now().getTime(), curve);
      const mark = ns.calls.length;
      await tick(hh, null, [b!.instanceId], i === 0 ? 0 : 1);
      expect(callsOf(ns, a!.subdomain, mark).map(kindOf).slice(0, 1)).toEqual(['full']);
      expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    }
    expect((await snapshot(hh, a!.instanceId)).readings).toHaveLength(400);
  });

  it('stream just under the 400-a-day limit, then a second uploader every minute: the snapshot stays identical to the full fetch (400, not more)', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const both = [a!.subdomain, b!.subdomain];
    const fallbacks: Record<string, number>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj: any, msg?: string) => { if (msg === 'glucose poll: nightscout requests') fallbacks.push(obj.fallbacks); } };
    const t0 = hh.clock.now().getTime();
    // 399 readings in the last 24 h (every ~3.6 min)
    for (let k = 0; k < 399; k++) {
      const t = t0 - DAY + MIN + Math.floor((k * (DAY - 2 * MIN)) / 399);
      for (const s of both) ns.addEntry(s, { sgv: 140, date: t, dateString: iso(t), direction: 'Flat' });
    }
    await tick(hh, null, [b!.instanceId], 0);
    for (let m = 1; m <= 20; m++) {
      const now = hh.clock.now().getTime() + MIN;
      for (const s of both) ns.addEntry(s, { sgv: 141, date: now - 20_000, dateString: iso(now - 20_000), direction: 'Flat' });
      await tick(hh, null, [b!.instanceId]);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
    }
    expect((await snapshot(hh, a!.instanceId)).readings).toHaveLength(400);
    expect(fallbacks.some((f) => f.over_limit === 1)).toBe(true);
  });

  it('loop with reading therapy switched off (temp basals give no markers), last meal 20 h ago: 3 requests per tick, no full-window fallbacks, snapshot = full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const both = [a!.subdomain, b!.subdomain];
    for (const p of [a!, b!]) await hh.ctx.db.query('INSERT INTO instance_prefs(instance_id, read_therapy) VALUES ($1, false) ON CONFLICT (instance_id) DO UPDATE SET read_therapy=false', [p.instanceId]);
    const lines: Record<string, any>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj: any, msg?: string) => { if (msg === 'glucose poll: nightscout requests') lines.push(obj); } };
    const t0 = hh.clock.now().getTime();
    for (let t = t0 - DAY + MIN; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 140, date: t, dateString: iso(t), direction: 'Flat' });
    for (const s of both) ns.addTreatment(s, { eventType: 'Meal Bolus', carbs: 40, insulin: 4, created_at: iso(t0 - 20 * 60 * MIN) });
    for (let t = t0 - DAY + 90_000; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.8, duration: 30, created_at: iso(t) });
    await tick(hh, null, [b!.instanceId], 0);
    const mark = ns.calls.length;
    for (let m = 1; m <= 10; m++) {
      const now = hh.clock.now().getTime() + MIN;
      if (m % 5 === 0) for (const s of both) ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.9, duration: 30, created_at: iso(now - 20_000) });
      await tick(hh, null, [b!.instanceId]);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
    }
    // 10 ticks × (readings + treatments + devicestatus); before: the boundary stayed at the meal and every tick saturated (+1 full)
    expect(callsOf(ns, a!.subdomain, mark).map(kindOf)).toEqual(Array.from({ length: 10 }, () => ['incremental', 'incremental', 'devicestatus']).flat());
    expect(lines.slice(1).map((l) => l.fallbacks)).toEqual(Array.from({ length: 10 }, () => ({})));
  });

  it('notes with an emoji cut at 120 units and a lone surrogate arrive incrementally: snapshot written, = full fetch, the next tick stays incremental (hotfix P1)', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [b!.instanceId], 0);
    await tick(hh, phone, [b!.instanceId]);
    const now = hh.clock.now().getTime();
    phone.treatment({ eventType: 'Note', notes: `${'x'.repeat(119)}🍕 pizza`, created_at: iso(now - 30_000) });
    phone.treatment({ eventType: 'Note', notes: `broken uploader ${String.fromCharCode(0xd83c)} here`, created_at: iso(now - 10_000) }); // a lone high surrogate
    const kinds = (from: number) => callsOf(ns, a!.subdomain, from).map(kindOf).filter((k) => k !== 'other');
    let mark = ns.calls.length;
    expect((await tick(hh, phone, [b!.instanceId])).polled).toBe(2);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
    const notes = ((await snapshot(hh, a!.instanceId)).treatments as { kind: string; text?: string }[]).filter((x) => x.kind === 'note').map((x) => x.text);
    expect(notes).toEqual(['x'.repeat(119), `broken uploader ${String.fromCharCode(0xfffd)} here`]);
    expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    expect(await archive(hh, a!.instanceId)).toEqual(await archive(hh, b!.instanceId));
    // the stored snapshot is exactly what this process wrote (digest over the clipped text) ⇒ no full-window fallback next tick
    mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(kinds(mark)).toEqual(['incremental', 'incremental', 'devicestatus']);
  });

  it('readings with a fraction of a millisecond in `date` (hotfix P2), exact 5-min cadence: incremental without fallbacks, snapshot and archive = full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const both = [a!.subdomain, b!.subdomain];
    const lines: Record<string, any>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj: any, msg?: string) => { if (msg === 'glucose poll: nightscout requests') lines.push(obj); } };
    // the uploader sends `date` with a fraction (.6 rounds up, .4 down): the reading 30 min before the newest one sits
    // right at the incremental boundary, on either side of it after rounding
    const frac = (t: number) => (Math.floor(t / (5 * MIN)) % 2 ? 0.6 : 0.4);
    const add = (t: number, v: number) => { for (const s of both) ns.addEntry(s, { sgv: v, date: t + frac(t), direction: 'Flat' }); };
    const t0 = hh.clock.now().getTime();
    let t = Math.floor((t0 - DAY) / (5 * MIN)) * 5 * MIN + 5 * MIN;
    for (; t <= t0 - MIN; t += 5 * MIN) add(t, Math.round(curve(t)));
    await tick(hh, null, [b!.instanceId], 0);
    const mark = ns.calls.length;
    for (let m = 1; m <= 30; m++) {
      const now = hh.clock.now().getTime() + MIN;
      for (; t <= now - 20_000; t += 5 * MIN) add(t, Math.round(curve(t)));
      expect((await tick(hh, null, [b!.instanceId])).failed).toBe(0);
      expect(await snapshot(hh, a!.instanceId), `minute ${m}`).toEqual(await snapshot(hh, b!.instanceId));
      expect(await archive(hh, a!.instanceId), `minute ${m}`).toEqual(await archive(hh, b!.instanceId));
    }
    const kinds = callsOf(ns, a!.subdomain, mark).map(kindOf).filter((k) => k !== 'other');
    expect(kinds).toEqual(Array.from({ length: 30 }, () => ['incremental', 'incremental', 'devicestatus']).flat());
    expect(lines.slice(1).map((l) => l.fallbacks)).toEqual(Array.from({ length: 30 }, () => ({})));
  });

  it('a reading dated in the future (phone clock ahead) does not hide the next readings', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [b!.instanceId], 0);
    const future = hh.clock.now().getTime() + 2 * 60 * MIN;
    for (const s of [a!.subdomain, b!.subdomain]) ns.addReadings(s, future, future, () => 222);
    for (let i = 0; i < 12; i++) {
      await tick(hh, phone, [b!.instanceId]);
      expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    }
    const readings = (await snapshot(hh, a!.instanceId)).readings as number[][];
    expect(readings.at(-1)![0]).toBe(future);
    expect(readings.filter((r) => r[0] > future - 2 * 60 * MIN && r[0] < future).length).toBeGreaterThanOrEqual(2);
  });

  it('reading therapy switched on ⇒ full window: temp basals of the last 24 h appear at once, as with the full fetch', async () => {
    const { hh, ns, people: [a, b] } = await setup(2);
    const phone = new Phone(ns, [a!.subdomain, b!.subdomain], hh.clock.now().getTime());
    for (const p of [a!, b!]) await hh.ctx.db.query('INSERT INTO instance_prefs(instance_id, read_therapy) VALUES ($1, false) ON CONFLICT (instance_id) DO UPDATE SET read_therapy=false', [p.instanceId]);
    await tick(hh, phone, [b!.instanceId], 0);
    await tick(hh, phone, [b!.instanceId]);
    expect((await snapshot(hh, a!.instanceId)).tempBasals).toEqual([]);
    await hh.ctx.db.query('UPDATE instance_prefs SET read_therapy=true WHERE instance_id = ANY($1::uuid[])', [[a!.instanceId, b!.instanceId]]);
    const mark = ns.calls.length;
    await tick(hh, phone, [b!.instanceId]);
    expect(callsOf(ns, a!.subdomain, mark).map(kindOf).slice(0, 2)).toEqual(['full', 'full']);
    expect((await snapshot(hh, a!.instanceId)).tempBasals.length).toBeGreaterThan(0);
    expect(await snapshot(hh, a!.instanceId)).toEqual(await snapshot(hh, b!.instanceId));
    expect(await archive(hh, a!.instanceId)).toEqual(await archive(hh, b!.instanceId));
  });

  it('metric: one log line per tick with the Nightscout requests split into full / incremental / devicestatus / stats / backfill', async () => {
    const { hh, ns, people: [a] } = await setup();
    const lines: Record<string, any>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj: unknown, msg?: string) => { if (msg === 'glucose poll: nightscout requests') lines.push(obj as Record<string, any>); } };
    const phone = new Phone(ns, [a!.subdomain], hh.clock.now().getTime());
    await tick(hh, phone, [], 0);
    await tick(hh, phone, []);
    expect(lines).toHaveLength(2);
    // first tick: 2 full + devicestatus + 14-day stats (1 entries + 4 device ages) + profile + 90-day archive (2)
    expect(lines[0]).toMatchObject({ task: 'glucose', instances: 1, polled: 1, failed: 0, requests: 12, full: 2, incremental: 0, devicestatus: 1, stats: 7, backfill: 2, fallbacks: {} });
    expect(lines[1]).toMatchObject({ requests: 3, full: 0, incremental: 2, devicestatus: 1, stats: 0, backfill: 0 });
    // readings of the last 30 min (lookback, ~7 at a 5-min CGM) + treatments of 3 h before the newest one + devicestatus – instead of ~300
    expect(lines[1]!.docs).toBeLessThan(15);
    expect(lines.reduce((s, l) => s + l.requests, 0)).toBe(ns.calls.length);
  });

  it('acceptance (10 instances × 60 ticks): requests and documents before / after', async () => {
    const run = async (incremental: boolean) => {
      const { hh, ns, people } = await setup(10, { NODE_MEMORY_MB: '6000' });
      const sum: Record<string, number> = { requests: 0, full: 0, incremental: 0, devicestatus: 0, stats: 0, backfill: 0, docs: 0, fallbacks: 0 };
      hh.ctx.log = {
        ...hh.ctx.log,
        info: (obj: any, msg?: string) => {
          if (msg !== 'glucose poll: nightscout requests') return;
          for (const k of Object.keys(sum)) sum[k]! += k === 'fallbacks' ? Object.values(obj.fallbacks as Record<string, number>).reduce((s, x) => s + x, 0) : obj[k];
        },
      };
      const phone = new Phone(ns, people.map((p) => p.subdomain), hh.clock.now().getTime());
      for (let i = 0; i < 60; i++) {
        if (i === 20) phone.treatment({ eventType: 'Meal Bolus', carbs: 30, insulin: 3, created_at: iso(hh.clock.now().getTime()) });
        if (!incremental) forgetPollMemory();
        const r = await tick(hh, phone, [], i === 0 ? 0 : 1);
        expect(r.polled).toBe(10);
      }
      expect(sum.requests).toBe(ns.calls.length);
      await hh.close();
      h = undefined;
      return sum;
    };
    const before = await run(false);
    const after = await run(true);
    console.log('GL1 acceptance (10 instances × 60 ticks)', JSON.stringify({ before, after }));
    // 3 requests per instance per tick stay (entries, treatments, devicestatus every tick – alarm latency unchanged) …
    expect(before).toMatchObject({ full: 1200, incremental: 0, devicestatus: 600, stats: 140, backfill: 20 });
    expect(after).toMatchObject({ full: 10 * 2, incremental: 1180, devicestatus: 600, stats: 140, backfill: 20, fallbacks: 0 });
    expect(after.requests).toBe(before.requests);
    // … but the full window (the expensive part) runs once instead of 60 times per instance, and Nightscout returns far fewer documents
    expect(after.docs).toBeLessThan(before.docs / 5);
  });

  it('documents before / after for clients older than 14 days (the 14-day statistics every 30 min stay as they are): steady state, 2 instances × 60 ticks', async () => {
    const run = async (incremental: boolean) => {
      const { hh, ns, people } = await setup(2);
      const both = people.map((p) => p.subdomain);
      const t0 = hh.clock.now().getTime();
      await hh.ctx.db.query('UPDATE instances SET created_at=$2 WHERE id = ANY($1::uuid[])', [people.map((p) => p.instanceId), new Date(t0 - 30 * DAY)]);
      for (let t = t0 - 15 * DAY; t <= t0 - MIN; t += 5 * MIN) for (const s of both) ns.addEntry(s, { sgv: 140, date: t, dateString: iso(t), direction: 'Flat' });
      for (let t = t0 - 2 * DAY; t <= t0 - MIN; t += 10 * MIN) for (const s of both) ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.8, duration: 30, created_at: iso(t) });
      const sum: Record<string, number> = { requests: 0, full: 0, incremental: 0, stats: 0, docs: 0 };
      let steady = false;
      hh.ctx.log = { ...hh.ctx.log, info: (obj: any, msg?: string) => { if (steady && msg === 'glucose poll: nightscout requests') for (const k of Object.keys(sum)) sum[k]! += obj[k]; } };
      let next = Math.floor((t0 - MIN) / (5 * MIN)) * 5 * MIN + 5 * MIN;
      for (let m = 0; m <= 60; m++) {
        steady = m >= 1; // without the first tick (90-day archive backfill); ticks 1..60 hold one hourly full window and two 14-day statistics
        hh.clock.advance(m === 0 ? 0 : MIN);
        const now = hh.clock.now().getTime();
        for (; next <= now - 20_000; next += 5 * MIN) {
          for (const s of both) {
            ns.addEntry(s, { sgv: 141, date: next, dateString: iso(next), direction: 'Flat' });
            ns.addDeviceStatus(s, { created_at: iso(next), uploader: { battery: 70 } });
          }
        }
        if (m % 10 === 0) for (const s of both) ns.addTreatment(s, { eventType: 'Temp Basal', absolute: 0.9, duration: 30, created_at: iso(now - 5_000) });
        if (!incremental) forgetPollMemory();
        expect((await pollGlucose(hh.ctx)).polled).toBe(2);
      }
      await hh.close();
      h = undefined;
      return sum;
    };
    const before = await run(false);
    const after = await run(true);
    console.log('GL1 documents, clients older than 14 days (2 instances × 60 ticks)', JSON.stringify({ before, after, change: `${Math.round((after.docs / before.docs - 1) * 100)}%` }));
    expect(after.requests).toBe(before.requests);
    expect(after.docs).toBeLessThan(before.docs / 2);
  });
});
