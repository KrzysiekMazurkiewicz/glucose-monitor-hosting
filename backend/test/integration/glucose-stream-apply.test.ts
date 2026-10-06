import { MongoClient, type Db } from 'mongodb';
import type { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import { applyGlucoseChange, forgetPollMemory, pollGlucose, type GlucoseSnapshot } from '../../src/services/glucose.js';
import { GlucoseStream, type GlucoseFeed, type GlucoseStreamOptions } from '../../src/services/glucose-stream.js';
import { createHarness, type Harness } from '../helpers/harness.js';
import { MongoNightscout } from '../helpers/mongo-nightscout.js';
import { MONGOD_START_TIMEOUT_MS, startReplSet, waitFor } from '../helpers/mongo-replset.js';

/*
 * GLUCOSE_SOURCE=changestream end to end: documents written to a real replica set (mongodb-memory-server) reach glucose_snapshots and the
 * archive through the change stream and applyGlucoseChange, and give the same snapshot as polling the same documents over the Nightscout
 * API (MongoNightscout answers it from the same databases). With a live stream polling is only the periodic check.
 */
const MIN = 60_000;
const DAY = 86_400_000;
let rs: MongoMemoryReplSet;
let writer: MongoClient;
let h: Harness | undefined;
const streams: GlucoseStream[] = [];

beforeAll(async () => {
  rs = await startReplSet();
  writer = new MongoClient(rs.getUri());
  await writer.connect();
}, MONGOD_START_TIMEOUT_MS);
afterEach(async () => {
  for (const s of streams.splice(0)) await s.stop();
  forgetPollMemory();
  await h?.close();
  h = undefined;
});
afterAll(async () => {
  await writer?.close();
  await rs?.stop();
});

const uniq = () => Math.random().toString(36).slice(2, 8);

/** harness whose Nightscout API reads the Mongo databases `ns_<subdomain>` */
async function setup(): Promise<{ hh: Harness; ns: MongoNightscout }> {
  const hh = await createHarness();
  const ns = new MongoNightscout(writer, (sub) => `ns_${sub}`, hh.clock);
  hh.ctx.nightscout = ns;
  h = hh;
  return { hh, ns };
}

/** running instance of this node; API secret encrypted like the saga does, so pollOne can call its (Mongo-backed) API */
async function instance(hh: Harness, status = 'running'): Promise<{ id: string; sub: string; db: Db }> {
  const sub = `s${uniq()}`;
  const acc = (await hh.ctx.db.query(`INSERT INTO accounts(email) VALUES ($1) RETURNING id`, [`apply-${sub}@example.test`])).rows[0].id;
  const s = (await hh.ctx.db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id;
  const id = (await hh.ctx.db.query(
    `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status, mongo_db, mongo_user) VALUES ($1,$2,$3,'x',192,$4,$5,$6,$7) RETURNING id`,
    [acc, s, sub, hh.config.hostId, status, `ns_${sub}`, `u_${sub}`],
  )).rows[0].id as string;
  await hh.ctx.db.query('UPDATE instances SET api_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt('stream-api-secret-123', `instances.api_secret:${id}`)]);
  return { id, sub, db: writer.db(`ns_${sub}`) };
}

const sgv = (t: number, v: number) => ({ type: 'sgv', sgv: v, date: t, dateString: new Date(t).toISOString(), direction: 'Flat', device: 'xDrip-test' });
const iso = (t: number) => new Date(t).toISOString();
const loopDoc = (t: number, o: { iob?: number; battery?: number; pump?: number; reservoir?: number } = {}) => ({
  created_at: iso(t), device: 'openaps://AndroidAPS',
  openaps: { iob: { iob: o.iob ?? 1.2, timestamp: iso(t) }, suggested: { COB: 20, predBGs: { IOB: [140, 142, 144, 146, 148, 150, 152] } }, enacted: { rate: 0.4, duration: 30, timestamp: iso(t) } },
  uploader: { battery: o.battery ?? 60 }, pump: { battery: { percent: o.pump ?? 40 }, reservoir: o.reservoir ?? 80 },
});

/** a day of CGM every 5 min up to `now - 5 min`, a meal bolus, a temp basal and a loop devicestatus */
async function seedDay(db: Db, now: number): Promise<void> {
  const docs = [];
  for (let t = now - DAY + 5 * MIN; t <= now - 5 * MIN; t += 5 * MIN) docs.push(sgv(t, 120 + Math.round(30 * Math.sin(t / 3_600_000))));
  await db.collection('entries').insertMany(docs);
  await db.collection('treatments').insertMany([
    { eventType: 'Meal Bolus', created_at: iso(now - 3 * 60 * MIN), carbs: 45, insulin: 3.5 },
    { eventType: 'Temp Basal', created_at: iso(now - 2 * 60 * MIN), absolute: 0.5, rate: 0.5, duration: 60 },
  ]);
  await db.collection('devicestatus').insertOne(loopDoc(now - 4 * MIN));
}

async function snapshot(hh: Harness, id: string): Promise<GlucoseSnapshot> {
  return (await hh.ctx.db.query('SELECT data FROM glucose_snapshots WHERE instance_id=$1', [id])).rows[0]?.data;
}
const count = async (hh: Harness, table: string, id: string) => Number((await hh.ctx.db.query(`SELECT count(*)::int AS n FROM ${table} WHERE instance_id=$1`, [id])).rows[0].n);
const windowOf = (d: GlucoseSnapshot) => ({ readings: d.readings, treatments: d.treatments, tempBasals: d.tempBasals, loop: d.loop, device: d.device, stats14: d.stats14 });

/** the production wiring of orchestrator/main.ts, with test timings; results of apply are recorded */
function liveStream(ctx: Ctx, o: Partial<GlucoseStreamOptions> = {}): { s: GlucoseStream; results: string[] } {
  const results: string[] = [];
  const s = new GlucoseStream(ctx, {
    client: new MongoClient(rs.getUri()), maxAwaitMs: 50, retryMs: 50, maxRetryMs: 200, quietMs: 7 * DAY, idleMs: 7 * DAY,
    apply: async (c) => { const r = await applyGlucoseChange(ctx, c); results.push(`${c.collection}:${c.op}:${r}`); return r; },
    ...o,
  });
  ctx.glucoseFeed = s;
  streams.push(s);
  s.start();
  return { s, results };
}

describe('change stream → snapshot and archive (applyGlucoseChange)', () => {
  it('a reading written to Mongo is in glucose_snapshots and glucose_readings within 2 s', async () => {
    const { hh } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    await pollGlucose(hh.ctx);
    expect((await snapshot(hh, a.id)).readings).toHaveLength(287); // every 5 min from now - 23 h 55 min to now - 5 min
    const { s } = liveStream(hh.ctx);
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    const t0 = Date.now();
    await a.db.collection('entries').insertOne(sgv(now, 222));
    await waitFor(async () => (await snapshot(hh, a.id)).readings.at(-1)?.[1] === 222, 2_000, 'snapshot');
    await waitFor(async () => (await hh.ctx.db.query('SELECT mgdl FROM glucose_readings WHERE instance_id=$1 AND at=$2', [a.id, new Date(now)])).rows[0]?.mgdl === 222, 2_000, 'archive');
    expect(Date.now() - t0).toBeLessThanOrEqual(2_000);
    expect((await snapshot(hh, a.id)).readings).toHaveLength(288);
  });

  it('restart: what was written while the orchestrator was down arrives once; replaying events duplicates nothing', async () => {
    const { hh } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now - 5 * MIN);
    await pollGlucose(hh.ctx);
    const archived0 = await count(hh, 'glucose_readings', a.id);
    const markers0 = await count(hh, 'ns_treatments', a.id);
    const first = liveStream(hh.ctx);
    await waitFor(() => first.s.streaming(), 5_000, 'stream mode');
    await a.db.collection('entries').insertOne(sgv(now - 4 * MIN, 150));
    await waitFor(() => first.results.length === 1, 2_000, 'first event');
    const tokenAfterFirst = (await hh.ctx.db.query('SELECT resume_token FROM glucose_stream_state WHERE host_id=$1', [hh.config.hostId])).rows[0].resume_token;
    await first.s.stop();
    // orchestrator down: two readings and a meal
    await a.db.collection('entries').insertMany([sgv(now - 3 * MIN, 155), sgv(now - 2 * MIN, 160)]);
    await a.db.collection('treatments').insertOne({ eventType: 'Meal Bolus', created_at: iso(now - 90_000), carbs: 30, insulin: 2.5 });
    const second = liveStream(hh.ctx);
    await waitFor(() => second.results.length === 3, 3_000, 'missed events');
    expect(second.results).toEqual(['entries:insert:applied', 'entries:insert:applied', 'treatments:insert:applied']);
    const after = await snapshot(hh, a.id);
    expect(after.readings.slice(-3).map((r) => r[1])).toEqual([150, 155, 160]);
    expect(after.treatments.filter((x) => x.at === now - 90_000)).toEqual([{ at: now - 90_000, kind: 'meal', carbs: 30 }, { at: now - 90_000, kind: 'insulin', insulin: 2.5 }]);
    expect(await count(hh, 'glucose_readings', a.id)).toBe(archived0 + 3);
    expect(await count(hh, 'ns_treatments', a.id)).toBe(markers0 + 2);
    // replay from an older position (as after a crash between apply and saving the position): same snapshot, same archive
    await second.s.stop();
    await hh.ctx.db.query('UPDATE glucose_stream_state SET resume_token=$2::jsonb WHERE host_id=$1', [hh.config.hostId, JSON.stringify(tokenAfterFirst)]);
    const third = liveStream(hh.ctx);
    await waitFor(() => third.results.length === 3, 3_000, 'replayed events');
    expect(await snapshot(hh, a.id)).toEqual(after);
    expect(await count(hh, 'glucose_readings', a.id)).toBe(archived0 + 3);
    expect(await count(hh, 'ns_treatments', a.id)).toBe(markers0 + 2);
  });

  it('comparison: the same writes through the stream and through pollOne (incremental and full) give the same snapshot and archive', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    const t0 = hh.clock.now().getTime();
    await seedDay(a.db, t0);
    await pollGlucose(hh.ctx);
    const { s, results } = liveStream(hh.ctx);
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    hh.clock.advance(10 * MIN);
    const t1 = hh.clock.now().getTime();
    await a.db.collection('entries').insertMany([sgv(t1 - 10 * MIN, 131), sgv(t1 - 5 * MIN, 137)]);
    await a.db.collection('treatments').insertMany([
      { eventType: 'Meal Bolus', created_at: iso(t1 - 7 * MIN), carbs: 40, insulin: 4.2 },
      { eventType: 'Temp Basal', created_at: iso(t1 - 6 * MIN), absolute: 0.8, rate: 0.8, duration: 30 },
      { eventType: 'Note', created_at: iso(t1 - 4 * MIN), notes: 'school trip' },
      { eventType: 'Exercise', created_at: iso(t1 - 3 * MIN), duration: 25 },
    ]);
    await a.db.collection('devicestatus').insertOne(loopDoc(t1 - 2 * MIN, { iob: 2.4, battery: 55, pump: 30, reservoir: 70 }));
    await waitFor(() => results.length === 7, 3_000, 'seven events');
    expect(results.every((r) => r.endsWith(':applied'))).toBe(true);
    const viaStream = await snapshot(hh, a.id);
    const archive = { readings: await count(hh, 'glucose_readings', a.id), markers: await count(hh, 'ns_treatments', a.id), temps: await count(hh, 'ns_temp_basals', a.id) };
    expect(viaStream.readings.slice(-2).map((r) => r[1])).toEqual([131, 137]);
    expect(viaStream.loop).toMatchObject({ app: 'AAPS', iob: 2.4, at: t1 - 2 * MIN });
    expect(viaStream.device).toMatchObject({ uploaderBattery: 55, pumpBattery: 30, pumpReservoir: 70 });
    await s.stop();
    hh.ctx.glucoseFeed = undefined;

    // 1) incremental poll right after: the stream kept the poll memory consistent, so it is incremental, and it changes nothing
    ns.calls = [];
    await pollGlucose(hh.ctx);
    expect(ns.calls.filter((c) => /count=400&/.test(c))).toEqual([]);
    expect(ns.calls.filter((c) => /count=60&/.test(c))).toHaveLength(1);
    expect(windowOf(await snapshot(hh, a.id))).toEqual(windowOf(viaStream));
    // 2) full poll (memory forgotten = process restart): the same again
    forgetPollMemory();
    ns.calls = [];
    await pollGlucose(hh.ctx);
    expect(ns.calls.filter((c) => /count=400&/.test(c))).toHaveLength(1);
    expect(windowOf(await snapshot(hh, a.id))).toEqual(windowOf(viaStream));
    expect({ readings: await count(hh, 'glucose_readings', a.id), markers: await count(hh, 'ns_treatments', a.id), temps: await count(hh, 'ns_temp_basals', a.id) }).toEqual(archive);
  });

  it('readings with a fraction of a millisecond in `date` (as some uploaders send it) come through the stream: rounded like polling, archived, the next poll stays incremental and equal; documents polling cannot see are skipped', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now - 5 * MIN);
    await pollGlucose(hh.ctx);
    const { s, results } = liveStream(hh.ctx);
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    // Nightscout stores `date` exactly as the uploader sent it; the archive casts times to bigint (a fraction = failed INSERT before hotfix P2)
    await a.db.collection('entries').insertOne({ ...sgv(now - 4 * MIN, 61), date: now - 4 * MIN + 0.6 });
    await a.db.collection('entries').insertOne({ ...sgv(now - 3 * MIN, 58), date: now - 3 * MIN - 0.4 });
    await a.db.collection('treatments').insertOne({ eventType: 'Carb Correction', created_at: iso(now - 2 * MIN), date: now - 2 * MIN + 0.7, carbs: 15 });
    // not visible to the API queries polling uses (sgv.json = type sgv, find[date] numeric, find[created_at]): the stream skips them too
    await a.db.collection('entries').insertOne({ sgv: 70, date: now - 90_000, dateString: iso(now - 90_000) });
    await a.db.collection('entries').insertOne({ type: 'sgv', sgv: 71, date: iso(now - 80_000), dateString: iso(now - 80_000) });
    await a.db.collection('treatments').insertOne({ eventType: 'Carb Correction', date: now - 70_000, carbs: 9 });
    await waitFor(() => results.length === 6, 3_000, 'six events');
    expect(results).toEqual(['entries:insert:applied', 'entries:insert:applied', 'treatments:insert:applied', 'entries:insert:skipped', 'entries:insert:skipped', 'treatments:insert:skipped']);
    const viaStream = await snapshot(hh, a.id);
    expect(viaStream.readings.slice(-2)).toEqual([[now - 4 * MIN + 1, 61, 'Flat'], [now - 3 * MIN, 58, 'Flat']]);
    expect(viaStream.treatments.at(-1)).toEqual({ at: now - 2 * MIN, kind: 'meal', carbs: 15 });
    const archived = (await hh.ctx.db.query('SELECT (extract(epoch FROM at) * 1000)::bigint AS t, mgdl FROM glucose_readings WHERE instance_id=$1 AND at > $2 ORDER BY at', [a.id, new Date(now - 5 * MIN)])).rows;
    expect(archived).toEqual([{ t: now - 4 * MIN + 1, mgdl: 61 }, { t: now - 3 * MIN, mgdl: 58 }]);
    expect((await hh.ctx.db.query('SELECT count(*)::int AS n FROM ns_treatments WHERE instance_id=$1 AND at=$2', [a.id, new Date(now - 2 * MIN)])).rows).toEqual([{ n: 1 }]);
    await s.stop();
    hh.ctx.glucoseFeed = undefined;
    ns.calls = [];
    await pollGlucose(hh.ctx);
    expect(ns.calls.filter((c) => /count=400&/.test(c))).toEqual([]); // incremental: the rounded times match what polling builds
    expect(windowOf(await snapshot(hh, a.id))).toEqual(windowOf(viaStream));
  });

  it('a delete or an edited treatment cannot be merged: `full`, and the next tick fetches that instance in full', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    await pollGlucose(hh.ctx);
    const { s, results } = liveStream(hh.ctx);
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    s.takeFullRefresh();
    await a.db.collection('entries').deleteOne({ date: now - 5 * MIN });
    await a.db.collection('treatments').updateOne({ eventType: 'Meal Bolus' }, { $set: { carbs: 50 } });
    await waitFor(() => results.length === 2, 3_000, 'two events');
    expect(results).toEqual(['entries:delete:full', 'treatments:update:full']);
    ns.calls = [];
    await pollGlucose(hh.ctx);
    expect(ns.calls.filter((c) => /count=400&|count=300&/.test(c))).toHaveLength(2); // full entries and treatments
    const d = await snapshot(hh, a.id);
    expect(d.readings.some(([t]) => t === now - 5 * MIN)).toBe(false);
    expect(d.treatments.find((x) => x.kind === 'meal')?.carbs).toBe(50);
  });
});

describe('applyGlucoseChange: guards', () => {
  it('no snapshot yet, a stopped or purged instance: skipped and nothing is (re)created; an old devicestatus changes nothing', async () => {
    const { hh } = await setup();
    const fresh = await instance(hh);
    const doc = sgv(hh.clock.now().getTime(), 100);
    expect(await applyGlucoseChange(hh.ctx, { instanceId: fresh.id, collection: 'entries', op: 'insert', doc })).toBe('skipped');
    expect(await snapshot(hh, fresh.id)).toBeUndefined();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    await pollGlucose(hh.ctx);
    const before = await snapshot(hh, a.id);
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'devicestatus', op: 'insert', doc: loopDoc(now - 60 * MIN, { battery: 5 }) })).toBe('skipped');
    expect(await snapshot(hh, a.id)).toEqual(before);
    await hh.ctx.db.query(`UPDATE instances SET status='stopped' WHERE id=$1`, [a.id]);
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'insert', doc })).toBe('skipped');
    expect(await snapshot(hh, a.id)).toEqual(before);
    await hh.ctx.db.query('DELETE FROM glucose_snapshots WHERE instance_id=$1', [a.id]);
    await hh.ctx.db.query(`UPDATE instances SET status='deleted' WHERE id=$1`, [a.id]);
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'insert', doc })).toBe('skipped');
    expect(await snapshot(hh, a.id)).toBeUndefined();
    // without a document (deleted before the lookup) or with an unreadable snapshot: full fetch
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'update', doc: null })).toBe('full');
  });

  it('a note with an emoji cut at 120 characters (lone surrogate) is applied like polling applies it, the snapshot keeps being written', async () => {
    const { hh } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    await pollGlucose(hh.ctx);
    const doc = { eventType: 'Note', notes: `${'x'.repeat(119)}🍕 pizza`, created_at: iso(now - 60_000) };
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'treatments', op: 'insert', doc })).toBe('applied');
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'insert', doc: sgv(now, 52) })).toBe('applied');
    const d = await snapshot(hh, a.id);
    expect(d.treatments.filter((x) => x.kind === 'note')).toEqual([{ at: now - 60_000, kind: 'note', text: 'x'.repeat(119) }]);
    expect(d.readings.at(-1)).toEqual([now, 52, 'Flat']);
  });

  it('therapy events from the stream (profile switch, temporary target, loop off) land in the snapshot like polling puts them there', async () => {
    const { hh } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    await pollGlucose(hh.ctx);
    const docs = [
      { eventType: 'Profile Switch', profile: 'zosia_k_60_35', percentage: 120, duration: 0, created_at: iso(now - 3 * MIN) },
      { eventType: 'Temporary Target', targetBottom: 140, targetTop: 160, units: 'mg/dl', duration: 60, reason: 'Activity', created_at: iso(now - 2 * MIN) },
      { eventType: 'OpenAPS Offline', duration: 15, created_at: iso(now - MIN) },
    ];
    for (const doc of docs) expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'treatments', op: 'insert', doc })).toBe('applied');
    const streamed = (await snapshot(hh, a.id)).events;
    expect(streamed).toEqual([
      { at: now - 3 * MIN, kind: 'profile', name: 'zosia_k_60_35', percent: 120, minutes: 0 },
      { at: now - 2 * MIN, kind: 'target', minutes: 60, low: 140, high: 160, reason: 'Activity' },
      { at: now - MIN, kind: 'loop_off', minutes: 15 },
    ]);
    // the same documents fetched by polling give the same list
    await a.db.collection('treatments').insertMany(docs.map((d) => ({ ...d })));
    forgetPollMemory();
    await pollGlucose(hh.ctx);
    expect((await snapshot(hh, a.id)).events).toEqual(streamed);
  });

  it('dense CGM (more than the 400 readings of a full window): the stream keeps the newest 400, like a full fetch', async () => {
    const { hh } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    const docs = [];
    for (let t = now - 450 * MIN; t < now; t += MIN) docs.push(sgv(t, 100 + (t / MIN) % 50));
    await a.db.collection('entries').insertMany(docs);
    await pollGlucose(hh.ctx);
    expect((await snapshot(hh, a.id)).readings).toHaveLength(400);
    expect(await applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'insert', doc: sgv(now, 199) })).toBe('applied');
    await a.db.collection('entries').insertOne(sgv(now, 199));
    const viaStream = await snapshot(hh, a.id);
    expect(viaStream.readings).toHaveLength(400);
    expect(viaStream.readings.at(-1)).toEqual([now, 199, 'Flat']);
    forgetPollMemory();
    await pollGlucose(hh.ctx);
    expect((await snapshot(hh, a.id)).readings).toEqual(viaStream.readings);
  });

  it('an event that arrives while a poll of the same instance is in flight is not overwritten by it', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now - 5 * MIN);
    await pollGlucose(hh.ctx);
    // the next poll fetches entries, then hangs until released: the new reading is written after its fetch
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let fetched!: () => void;
    const hasFetched = new Promise<void>((r) => { fetched = r; });
    const get = ns.get.bind(ns);
    ns.get = async (i, path) => {
      const res = await get(i, path);
      if (path.startsWith('/api/v1/entries')) { fetched(); await gate; }
      return res;
    };
    forgetPollMemory(); // a full poll, so that it rewrites the whole reading list
    const poll = pollGlucose(hh.ctx);
    await hasFetched;
    const doc = sgv(now, 205);
    await a.db.collection('entries').insertOne(doc);
    const applied = applyGlucoseChange(hh.ctx, { instanceId: a.id, collection: 'entries', op: 'insert', doc });
    await new Promise((r) => setTimeout(r, 100));
    release();
    await poll;
    expect(await applied).toBe('applied');
    expect((await snapshot(hh, a.id)).readings.at(-1)).toEqual([now, 205, 'Flat']);
  });
});

describe('pollGlucose with a live stream: polling is only the periodic check', () => {
  it('nothing between checks; statistics every 30 min, full window every hour, a full fetch on request; plain polling when the stream is down', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    const now = hh.clock.now().getTime();
    await seedDay(a.db, now);
    let live = true;
    let pending: 'all' | Set<string> = new Set();
    const feed: GlucoseFeed = { streaming: () => live, takeFullRefresh: () => { const p = pending; pending = new Set(); return p; }, instancesChanged: () => {} };
    hh.ctx.glucoseFeed = feed;
    const logs: Record<string, unknown>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj) => { logs.push(obj as Record<string, unknown>); } };
    const tick = async (advanceMin: number) => { hh.clock.advance(advanceMin * MIN); ns.calls = []; await pollGlucose(hh.ctx); return ns.calls.filter((c) => c.startsWith(a.sub)); };
    expect(await tick(0)).not.toEqual([]); // first tick of the process: full window, statistics, archive
    expect(await tick(1)).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ source: 'stream', skipped: 1, requests: 0 });
    expect(await tick(10)).toEqual([]);
    const stats = await tick(20); // 31 min after the first tick
    expect(stats.some((c) => c.includes('count=4500'))).toBe(true);
    expect(stats.some((c) => c.includes('count=400&'))).toBe(false); // the window itself incremental
    expect(await tick(1)).toEqual([]);
    const hourly = await tick(30); // 62 min
    expect(hourly.some((c) => c.includes('count=400&'))).toBe(true);
    expect(await tick(1)).toEqual([]);
    pending = new Set([a.id]);
    expect((await tick(1)).some((c) => c.includes('count=400&'))).toBe(true);
    live = false; // stream lost or idle: every tick polls, incrementally (N2)
    const plain = await tick(1);
    expect(plain.some((c) => c.includes('count=60&'))).toBe(true);
    expect(logs.at(-1)).toMatchObject({ source: 'poll', skipped: 0 });
    pending = 'all';
    live = true;
    expect((await tick(1)).some((c) => c.includes('count=400&'))).toBe(true);
  });

  it('acceptance (3 instances × 60 ticks of 1 min): requests to the Nightscouts with a live stream vs polling (N2 incremental)', async () => {
    const { hh, ns } = await setup();
    const insts = [await instance(hh), await instance(hh), await instance(hh)];
    const start = hh.clock.now().getTime();
    for (const i of insts) await seedDay(i.db, start);
    const run = async (feed: GlucoseFeed | undefined) => {
      hh.clock.set(start);
      forgetPollMemory();
      hh.ctx.glucoseFeed = feed;
      ns.calls = [];
      for (let t = 0; t < 60; t++) { await pollGlucose(hh.ctx); hh.clock.advance(MIN); }
      return ns.calls.length;
    };
    const live: GlucoseFeed = { streaming: () => true, takeFullRefresh: () => new Set(), instancesChanged: () => {} };
    // the same three instances: once polled every minute, once with the stream doing the minute-to-minute work
    const polling = await run(undefined);
    await hh.ctx.db.query('UPDATE glucose_snapshots SET stats_at=NULL, backfilled_at=NULL');
    const streaming = await run(live);
    console.log('N3 acceptance (3 instances × 60 ticks)', JSON.stringify({ polling, streaming }));
    // polling: 3 requests per instance and tick (+ statistics, archive) = 582 on 5 Oct 2026; stream: the first tick (window, statistics, archive)
    // and the statistics after 30 min = 20 per instance (60); the hourly full window falls on tick 60, just outside
    expect(polling).toBeGreaterThanOrEqual(3 * 60 * 3);
    expect(streaming).toBeLessThanOrEqual(3 * 25);
    expect(streaming * 5).toBeLessThan(polling);
  });

  it('GLUCOSE_SOURCE=poll (no feed): every tick polls and the log line is the same as without change streams', async () => {
    const { hh, ns } = await setup();
    const a = await instance(hh);
    await seedDay(a.db, hh.clock.now().getTime());
    const logs: Record<string, unknown>[] = [];
    hh.ctx.log = { ...hh.ctx.log, info: (obj) => { logs.push(obj as Record<string, unknown>); } };
    await pollGlucose(hh.ctx);
    hh.clock.advance(MIN);
    ns.calls = [];
    await pollGlucose(hh.ctx);
    expect(ns.calls.length).toBeGreaterThanOrEqual(3);
    expect(logs.at(-1)).not.toHaveProperty('source');
    expect(logs.at(-1)).not.toHaveProperty('skipped');
  });
});
