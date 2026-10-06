import { MongoClient } from 'mongodb';
import type { MongoMemoryReplSet } from 'mongodb-memory-server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import { GlucoseStream, changePipeline, createGlucoseStream, positionLost, type GlucoseChange, type GlucoseStreamOptions } from '../../src/services/glucose-stream.js';
import { createHarness, type Harness } from '../helpers/harness.js';
import { MONGOD_START_TIMEOUT_MS, startReplSet, startStandalone, waitFor } from '../helpers/mongo-replset.js';

/*
 * The change-stream engine (GLUCOSE_SOURCE=changestream) against a real one-member replica set (mongodb-memory-server, mongod 7.0.x) and the
 * real Postgres of the harness. `apply` is a recorder here; the snapshot logic it calls in production has its own tests.
 */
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
  await h?.close();
  h = undefined;
});
afterAll(async () => {
  await writer?.close();
  await rs?.stop();
});

interface Logged { level: string; obj: Record<string, unknown>; msg?: string }
function capture(ctx: Ctx): { ctx: Ctx; logs: Logged[] } {
  const logs: Logged[] = [];
  const at = (level: string) => (obj: unknown, msg?: string) => { logs.push({ level, obj: obj as Record<string, unknown>, msg }); };
  return { ctx: { ...ctx, log: { info: at('info'), warn: at('warn'), error: at('error'), debug: at('debug') } }, logs };
}

/** running instance of this node with a Mongo database `ns_<tag>` */
async function instance(hh: Harness, tag: string, status = 'running'): Promise<{ id: string; db: string }> {
  const acc = (await hh.ctx.db.query(`INSERT INTO accounts(email) VALUES ($1) RETURNING id`, [`stream-${tag}@example.test`])).rows[0].id;
  const sub = (await hh.ctx.db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id;
  const db = `ns_${tag}`;
  const id = (await hh.ctx.db.query(
    `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status, mongo_db, mongo_user) VALUES ($1,$2,$3,'x',192,$4,$5,$6,$7) RETURNING id`,
    [acc, sub, tag, hh.config.hostId, status, db, `u_${tag}`],
  )).rows[0].id as string;
  return { id, db };
}

const uniq = () => Math.random().toString(36).slice(2, 8);
const label = (c: GlucoseChange) => `${c.instanceId}:${c.collection}:${c.op}:${(c.doc?.sgv ?? c.doc?.carbs ?? c.doc?.device ?? '-') as string}`;

function stream(ctx: Ctx, apply: GlucoseStreamOptions['apply'], o: Partial<GlucoseStreamOptions> = {}): GlucoseStream {
  const s = new GlucoseStream(ctx, { client: new MongoClient(rs.getUri()), apply, maxAwaitMs: 50, retryMs: 50, maxRetryMs: 200, ...o });
  streams.push(s);
  s.start();
  return s;
}

async function stateRow(hh: Harness) {
  return (await hh.ctx.db.query('SELECT * FROM glucose_stream_state WHERE host_id=$1', [hh.config.hostId])).rows[0];
}

describe('glucose stream (change streams, real replica set)', () => {
  it('a write to an instance database reaches apply within 2 s; the position is saved after apply; the stream starts with a full fetch', async () => {
    h = await createHarness();
    const a = await instance(h, `a${uniq()}`);
    const seen: GlucoseChange[] = [];
    const s = stream(h.ctx, async (c) => { seen.push(c); });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    expect(s.takeFullRefresh()).toBe('all'); // no stored position yet: nothing is known about the time before the stream
    const t0 = Date.now();
    await writer.db(a.db).collection('entries').insertOne({ type: 'sgv', sgv: 123, date: Date.now(), direction: 'Flat' });
    await waitFor(() => seen.length === 1, 2_000, 'apply');
    expect(Date.now() - t0).toBeLessThanOrEqual(2_000);
    expect(seen[0]).toMatchObject({ instanceId: a.id, collection: 'entries', op: 'insert', doc: { sgv: 123, type: 'sgv' } });
    const row = await waitFor(async () => { const r = await stateRow(h!); return r?.resume_token && r.last_event_at ? r : null; }, 2_000, 'token row');
    expect(row).toMatchObject({ mode: 'stream' });
    expect(JSON.stringify(row.resume_token)).toMatch(/_data/);
  });

  it('treatments and devicestatus, update with the full document (updateLookup), delete without; other collections, databases and drops never arrive', async () => {
    h = await createHarness();
    const a = await instance(h, `b${uniq()}`);
    const seen: string[] = [];
    const s = stream(h.ctx, async (c) => { seen.push(label(c)); });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    const db = writer.db(a.db);
    await db.collection('food').insertOne({ name: 'apple' });
    await db.collection('profile').insertOne({ defaultProfile: 'x' });
    await writer.db('admin_like').collection('entries').insertOne({ sgv: 1 });
    await db.collection('treatments').insertOne({ eventType: 'Meal Bolus', carbs: 30, created_at: new Date().toISOString() });
    await db.collection('devicestatus').insertOne({ device: 'openaps://AndroidAPS', created_at: new Date().toISOString() });
    const e = await db.collection('entries').insertOne({ type: 'sgv', sgv: 140, date: Date.now() });
    await db.collection('entries').updateOne({ _id: e.insertedId }, { $set: { sgv: 141 } });
    await db.collection('entries').deleteOne({ _id: e.insertedId });
    await db.collection('food').drop();
    await waitFor(() => seen.length >= 5, 3_000, 'five events');
    await new Promise((r) => setTimeout(r, 200));
    expect(seen).toEqual([
      `${a.id}:treatments:insert:30`, `${a.id}:devicestatus:insert:openaps://AndroidAPS`, `${a.id}:entries:insert:140`, `${a.id}:entries:update:141`, `${a.id}:entries:delete:-`,
    ]);
    expect(changePipeline()[0]).toEqual({ $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] }, 'ns.db': { $regex: '^ns_' }, 'ns.coll': { $in: ['entries', 'treatments', 'devicestatus'] } } });
  });

  it('apply answers `full` (e.g. a delete): that instance gets a full fetch in the next tick, the stream goes on', async () => {
    h = await createHarness();
    const a = await instance(h, `l${uniq()}`);
    const b = await instance(h, `m${uniq()}`);
    const seen: string[] = [];
    const s = stream(h.ctx, async (c) => { seen.push(label(c)); return c.op === 'delete' ? 'full' : 'applied'; });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    expect(s.takeFullRefresh()).toBe('all');
    const e = await writer.db(a.db).collection('entries').insertOne({ sgv: 150, date: Date.now() });
    await writer.db(a.db).collection('entries').deleteOne({ _id: e.insertedId });
    await writer.db(b.db).collection('entries').insertOne({ sgv: 151, date: Date.now() });
    await waitFor(() => seen.length === 3, 3_000, 'three events');
    expect(s.takeFullRefresh()).toEqual(new Set([a.id]));
    expect(s.takeFullRefresh()).toEqual(new Set());
    expect(s.streaming()).toBe(true);
  });

  it('a database without a running instance is ignored with a debug log; instancesChanged() maps a new instance before its first event', async () => {
    h = await createHarness();
    const a = await instance(h, `c${uniq()}`);
    const stopped = await instance(h, `d${uniq()}`, 'stopped');
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    const s = stream(ctx, async (c) => { seen.push(label(c)); }, { mapEveryMs: 3_600_000 });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    await writer.db(stopped.db).collection('entries').insertOne({ sgv: 99, date: Date.now() });
    await writer.db(`ns_unknown${uniq()}`).collection('entries').insertOne({ sgv: 98, date: Date.now() });
    await writer.db(a.db).collection('entries').insertOne({ sgv: 97, date: Date.now() });
    await waitFor(() => seen.length === 1, 3_000, 'event of the running instance');
    expect(seen).toEqual([`${a.id}:entries:insert:97`]);
    expect(logs.filter((l) => l.level === 'debug').map((l) => l.obj.db)).toEqual([stopped.db, expect.stringMatching(/^ns_unknown/)]);
    // new instance (provisioning): its first event is applied
    const b = await instance(h, `e${uniq()}`);
    s.instancesChanged();
    await writer.db(b.db).collection('entries').insertOne({ sgv: 96, date: Date.now() });
    await waitFor(() => seen.length === 2, 3_000, 'event of the new instance');
    expect(seen[1]).toBe(`${b.id}:entries:insert:96`);
    expect(s.state().instances).toBe(2);
  });

  it('restart: writes made while the orchestrator was down are applied after the stored position, each exactly once', async () => {
    h = await createHarness();
    const a = await instance(h, `f${uniq()}`);
    const seen: string[] = [];
    const apply = async (c: GlucoseChange) => { seen.push(label(c)); };
    const s1 = stream(h.ctx, apply);
    await waitFor(() => s1.streaming(), 5_000, 'stream mode');
    await writer.db(a.db).collection('entries').insertOne({ sgv: 101, date: Date.now() });
    await waitFor(() => seen.length === 1, 2_000, 'first event');
    await waitFor(async () => (await stateRow(h!))?.last_event_at, 2_000, 'saved position');
    await s1.stop();
    streams.splice(streams.indexOf(s1), 1);
    for (const sgv of [102, 103, 104]) await writer.db(a.db).collection('entries').insertOne({ sgv, date: Date.now() });
    const s2 = stream(h.ctx, apply);
    await waitFor(() => seen.length === 4, 3_000, 'missed events');
    await new Promise((r) => setTimeout(r, 300));
    expect(seen).toEqual([101, 102, 103, 104].map((v) => `${a.id}:entries:insert:${v}`));
    expect(s2.streaming()).toBe(true);
    expect(s2.takeFullRefresh()).toEqual(new Set()); // resumed from a stored position: no full fetch needed
    // and after another restart without new writes: nothing is replayed
    await s2.stop();
    streams.splice(streams.indexOf(s2), 1);
    const s3 = stream(h.ctx, apply);
    await waitFor(() => s3.streaming(), 5_000, 'stream mode');
    await new Promise((r) => setTimeout(r, 300));
    expect(seen).toHaveLength(4);
  });

  it('apply fails: the event is not lost (position not advanced), polling gets a full fetch, the stream comes back and applies it', async () => {
    h = await createHarness();
    const a = await instance(h, `g${uniq()}`);
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    let failOnce = true;
    const s = stream(ctx, async (c) => {
      if (c.doc?.sgv === 111 && failOnce) { failOnce = false; throw new Error('postgres down'); }
      seen.push(label(c));
    });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    s.takeFullRefresh();
    await writer.db(a.db).collection('entries').insertOne({ sgv: 111, date: Date.now() });
    await waitFor(() => seen.length === 1, 3_000, 'retried event');
    expect(seen).toEqual([`${a.id}:entries:insert:111`]);
    expect(s.takeFullRefresh()).toBe('all');
    await waitFor(() => s.streaming(), 3_000, 'stream again');
    expect(logs.find((l) => l.obj.metric === 'glucose_stream_lost')).toMatchObject({ level: 'warn', obj: { reason: 'stream error', err: 'postgres down' } });
    expect((await stateRow(h)).lost_count).toBe(1);
  });

  it('stored position rejected by the server (oplog rolled over): full fetch of every instance, a new stream from now, events flow', async () => {
    h = await createHarness();
    const a = await instance(h, `h${uniq()}`);
    // a real token moved to a cluster time before the oplog start
    const probe = writer.watch([], {});
    const next = probe.next();
    await writer.db(a.db).collection('probe').insertOne({ x: 1 });
    const real = ((await next)._id as { _data: string })._data;
    await probe.close();
    const old = { _data: `${real.slice(0, 2)}0000000100000001${real.slice(18)}` };
    await h.ctx.db.query(`INSERT INTO glucose_stream_state(host_id, resume_token, mode) VALUES ($1, $2::jsonb, 'stream')`, [h.config.hostId, JSON.stringify(old)]);
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    const s = stream(ctx, async (c) => { seen.push(label(c)); });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    expect(s.takeFullRefresh()).toBe('all');
    expect(logs.find((l) => l.obj.metric === 'glucose_stream_reset')?.level).toBe('warn');
    await writer.db(a.db).collection('entries').insertOne({ sgv: 120, date: Date.now() });
    await waitFor(() => seen.length === 1, 2_000, 'event after reset');
    const row = await waitFor(async () => { const r = await stateRow(h!); return r.resume_token && JSON.stringify(r.resume_token) !== JSON.stringify(old) ? r : null; }, 2_000, 'new token');
    expect(row.mode).toBe('stream');
    expect(positionLost({ code: 280 })).toBe(true);
    expect(positionLost({ code: 6 })).toBe(false); // HostUnreachable: keep the position, retry
  });

  it('heartbeat: 5 minutes without an event from running instances = warn; 10 minutes = warn + idle_count + polling; the next event switches back', async () => {
    h = await createHarness();
    const a = await instance(h, `i${uniq()}`);
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    const s = stream(ctx, async (c) => { seen.push(label(c)); });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    h.clock.advance(4 * 60_000);
    await new Promise((r) => setTimeout(r, 200));
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_quiet')).toEqual([]);
    h.clock.advance(60_000);
    await waitFor(() => logs.some((l) => l.obj.metric === 'glucose_stream_quiet'), 3_000, 'quiet warning');
    await new Promise((r) => setTimeout(r, 200));
    // 5 minutes: a warning (once), the stream stays the source – one CGM a few seconds late must not flip the mode
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_quiet')).toEqual([expect.objectContaining({ level: 'warn', obj: expect.objectContaining({ runningInstances: 1 }) })]);
    expect(s.streaming()).toBe(true);
    expect((await stateRow(h)).idle_count).toBe(0);
    h.clock.advance(5 * 60_000);
    await waitFor(() => s.state().mode === 'idle', 3_000, 'idle mode');
    expect(s.streaming()).toBe(false); // pollGlucose polls every instance again
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_idle')).toEqual([expect.objectContaining({ level: 'warn', obj: expect.objectContaining({ runningInstances: 1 }) })]);
    expect(await stateRow(h)).toMatchObject({ mode: 'idle', idle_count: 1 });
    // still quiet: one warning, not one per check
    h.clock.advance(10 * 60_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_idle')).toHaveLength(1);
    await writer.db(a.db).collection('entries').insertOne({ sgv: 130, date: Date.now() });
    await waitFor(() => s.streaming(), 3_000, 'stream again');
    expect(seen).toEqual([`${a.id}:entries:insert:130`]);
    expect(logs.find((l) => l.obj.metric === 'glucose_stream_back')?.level).toBe('info');
    expect(await stateRow(h)).toMatchObject({ mode: 'stream', idle_count: 1 });
  });

  it('one uploader a few seconds late every time: a quiet warning now and then, never a switch to polling', async () => {
    h = await createHarness();
    const a = await instance(h, `n${uniq()}`);
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    const s = stream(ctx, async (c) => { seen.push(label(c)); });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    for (let i = 1; i <= 3; i++) {
      h.clock.advance(5 * 60_000 + 7_000); // Dexcom every 5 min, the upload 7 s late
      await waitFor(() => logs.filter((l) => l.obj.metric === 'glucose_stream_quiet').length === i, 3_000, `quiet warning ${i}`);
      await writer.db(a.db).collection('entries').insertOne({ sgv: 100 + i, date: Date.now() });
      await waitFor(() => seen.length === i, 3_000, `reading ${i}`);
      expect(s.streaming()).toBe(true);
    }
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_idle')).toEqual([]);
    expect(await stateRow(h)).toMatchObject({ mode: 'stream', idle_count: 0 });
  });

  it('an event apply can never store (e.g. a text the database refuses) is skipped after 3 tries; the next reading of another person still comes through the stream', async () => {
    h = await createHarness();
    const a = await instance(h, `p${uniq()}`);
    const b = await instance(h, `q${uniq()}`);
    const { ctx, logs } = capture(h.ctx);
    const seen: string[] = [];
    let tries = 0;
    const s = stream(ctx, async (c) => {
      if (typeof c.doc?.notes === 'string') {
        tries++;
        await ctx.db.query('SELECT $1::text', [c.doc.notes]); // Postgres refuses U+0000 in text: the same error every time
      }
      seen.push(label(c));
    });
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    s.takeFullRefresh();
    await writer.db(a.db).collection('treatments').insertOne({ eventType: 'Note', notes: 'a\u0000b', created_at: new Date().toISOString() });
    await writer.db(b.db).collection('entries').insertOne({ sgv: 222, date: Date.now() });
    await waitFor(() => seen.length === 1, 5_000, 'reading of the other person');
    expect(seen).toEqual([`${b.id}:entries:insert:222`]);
    expect(tries).toBe(3);
    const skipped = logs.filter((l) => l.obj.metric === 'glucose_stream_skipped');
    expect(skipped).toEqual([{ level: 'warn', obj: { metric: 'glucose_stream_skipped', db: a.db, collection: 'treatments', op: 'insert', attempts: 3, err: expect.stringMatching(/0x00|byte sequence/) }, msg: expect.any(String) }]);
    expect(JSON.stringify(skipped)).not.toContain('a\\u0000b'); // no document content in the log
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_lost')).toHaveLength(2); // tries 1 and 2: stream lost, polling meanwhile
    await waitFor(() => s.streaming(), 3_000, 'stream again');
    const full = s.takeFullRefresh();
    expect(full === 'all' || full.has(a.id)).toBe(true); // that instance is fetched in full by polling
    // the position moved past the skipped event: a restart does not try it again
    await s.stop();
    streams.splice(streams.indexOf(s), 1);
    tries = 0;
    const again = stream(ctx, async (c) => { if (typeof c.doc?.notes === 'string') tries++; seen.push(label(c)); });
    await waitFor(() => again.streaming(), 5_000, 'stream mode after restart');
    await new Promise((r) => setTimeout(r, 300));
    expect(tries).toBe(0);
  });

  it('no running instance: silence is not an alarm', async () => {
    h = await createHarness();
    await instance(h, `j${uniq()}`, 'stopped');
    const { ctx, logs } = capture(h.ctx);
    const s = stream(ctx, async () => {});
    await waitFor(() => s.streaming(), 5_000, 'stream mode');
    h.clock.advance(30 * 60_000);
    await new Promise((r) => setTimeout(r, 300));
    expect(s.streaming()).toBe(true);
    expect(logs.filter((l) => l.obj.metric === 'glucose_stream_idle')).toEqual([]);
  });
});

describe('glucose stream without a replica set (standalone mongod, as the stack runs today)', () => {
  it('fail-safe: one warning, mode poll, streaming() false, no exception; stop() ends it', async () => {
    const standalone = await startStandalone();
    try {
      h = await createHarness();
      await instance(h, `k${uniq()}`);
      const { ctx, logs } = capture(h.ctx);
      const s = new GlucoseStream(ctx, { client: new MongoClient(standalone.getUri()), apply: async () => { throw new Error('never called'); }, retryMs: 30, maxRetryMs: 60 });
      s.start();
      await waitFor(() => logs.some((l) => l.obj.metric === 'glucose_stream_lost'), 5_000, 'warning');
      await new Promise((r) => setTimeout(r, 300)); // several retries
      expect(s.streaming()).toBe(false);
      expect(logs.filter((l) => l.obj.metric === 'glucose_stream_lost')).toEqual([
        { level: 'warn', obj: expect.objectContaining({ reason: 'not a replica set', runbook: 'backend/ops/mongo/REPLSET-QNAP.md' }), msg: 'glucose stream unavailable: the orchestrator polls Nightscout (fail-safe)' },
      ]);
      expect(s.takeFullRefresh()).toEqual(new Set()); // it never streamed: polling simply goes on
      expect(await stateRow(h)).toMatchObject({ mode: 'poll', mode_reason: 'not a replica set', lost_count: 0, resume_token: null });
      await s.stop();
    } finally {
      await standalone.stop();
    }
  }, MONGOD_START_TIMEOUT_MS);
});

describe('createGlucoseStream (orchestrator start)', () => {
  it('poll: no stream; changestream with INSTANCE_RUNTIME=fake: a warning and polling; changestream with Docker: a stream (started by the caller)', async () => {
    h = await createHarness();
    expect(createGlucoseStream(h.ctx, async () => {})).toBeNull();
    await h.close();
    h = await createHarness({ env: { GLUCOSE_SOURCE: 'changestream', INSTANCE_RUNTIME: 'fake' } });
    const fake = capture(h.ctx);
    expect(createGlucoseStream(fake.ctx, async () => {})).toBeNull();
    expect(fake.logs).toEqual([{ level: 'warn', obj: { glucoseSource: 'changestream', instanceRuntime: 'fake' }, msg: 'GLUCOSE_SOURCE=changestream needs the real Mongo (INSTANCE_RUNTIME=docker): the orchestrator polls' }]);
    await h.close();
    h = await createHarness({ env: { GLUCOSE_SOURCE: 'changestream' } });
    const s = createGlucoseStream(h.ctx, async () => {}, new MongoClient(rs.getUri()));
    expect(s).toBeInstanceOf(GlucoseStream);
    expect(s!.streaming()).toBe(false); // not started yet: polling until the stream runs
    await s!.stop();
  });
});
