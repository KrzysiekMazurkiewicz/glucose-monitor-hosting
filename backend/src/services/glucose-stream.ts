import { MongoClient, type ChangeStream, type Document } from 'mongodb';
import type { Ctx } from '../ctx.js';

/*
 * Glucose from MongoDB change streams (GLUCOSE_SOURCE=changestream). The orchestrator learns about a new reading when Nightscout writes it to
 * Mongo, instead of asking every instance over HTTP every minute. One deployment-level `client.watch()` on MONGO_ADMIN_URI (root: the
 * changeStream and find privileges on every database), filtered to insert/update/replace/delete on entries, treatments and devicestatus of the
 * instance databases (`ns_*`, services/instance-spec.ts). Each event goes to the injected `apply` (the same snapshot logic as polling); then
 * its `_id` is saved in glucose_stream_state (migration 044), so a restart resumes after the last applied event. Replaying an event is
 * harmless (merge by time, archive ON CONFLICT DO NOTHING), losing one is not: the token is written only after `apply` succeeded.
 *
 * Fail-safe, never a start error: no replica set, a lost connection or an error in `apply` switch the node back to polling (`streaming()` =
 * false, every instance gets a full 24 h fetch) and the stream retries with a growing pause. An event that `apply` keeps failing on (a
 * document the database refuses) is skipped after APPLY_ATTEMPTS tries: warn without the document, its position saved, a full fetch of
 * that one instance – otherwise it would hold the stream of every instance forever. A resume token the server rejects (oplog rolled over)
 * is dropped: full fetch, new stream from now.
 * Heartbeat: 5 minutes (STREAM_QUIET_MS) without an event from any running instance = warn; 10 minutes (STREAM_IDLE_MS, two CGM intervals)
 * = warn + metric (idle_count) + polling until events come back (the cursor is reopened once, in case it died silently). The switch waits
 * for the second window because one CGM uploading every ~5 min is regularly a few seconds late: at 5 min the mode would flap all night.
 * Polling stays as the check: with a live stream pollGlucose still runs the hourly full window and the 30-minute statistics.
 */

export const WATCHED_COLLECTIONS = ['entries', 'treatments', 'devicestatus'] as const;
export type WatchedCollection = (typeof WATCHED_COLLECTIONS)[number];
export type ChangeOp = 'insert' | 'update' | 'replace' | 'delete';
export type StreamMode = 'stream' | 'poll' | 'idle';
/** heartbeat: this long without an event from a running instance = a warning (the plan's 5 minutes) */
export const STREAM_QUIET_MS = 5 * 60_000;
/** this long = polling until events come back (idle_count + 1); two CGM intervals, so one late upload does not switch the mode */
export const STREAM_IDLE_MS = 10 * 60_000;
/** an event `apply` fails on this many times in a row is skipped (full fetch of its instance), the stream goes on */
export const APPLY_ATTEMPTS = 3;

export interface GlucoseChange {
  instanceId: string;
  collection: WatchedCollection;
  op: ChangeOp;
  /** document after the change (insert, replace, update via updateLookup); null for delete or when it was gone before the lookup */
  doc: Record<string, unknown> | null;
}
/**
 * Applies one change to the snapshot and the archive. `full` = it cannot be merged without the old document (a delete, an edited
 * treatment): the instance gets a full 24 h fetch in the next care tick (takeFullRefresh). Anything else = applied or not relevant.
 */
export type ApplyChange = (change: GlucoseChange) => Promise<void | 'applied' | 'skipped' | 'full'>;

/** What polling asks the stream (`ctx.glucoseFeed`); absent = GLUCOSE_SOURCE=poll. */
export interface GlucoseFeed {
  /** true: change events keep the snapshots fresh, polling is only the periodic check; false: poll as without the stream */
  streaming(): boolean;
  /** instances that need a full 24 h fetch in the next care tick (`all` after a lost stream or a reset position); emptied by the call */
  takeFullRefresh(): 'all' | Set<string>;
  /** an instance was created, started or purged: reload the database → instance map before the next event */
  instancesChanged(): void;
}

/** insert/update/replace/delete on the watched collections of instance databases; nothing else leaves the server */
export function changePipeline(): Document[] {
  return [{ $match: { operationType: { $in: ['insert', 'update', 'replace', 'delete'] }, 'ns.db': { $regex: '^ns_' }, 'ns.coll': { $in: [...WATCHED_COLLECTIONS] } } }];
}

/**
 * The server cannot resume from the stored position: 280 ChangeStreamFatalError ("resume token was not found", oplog rolled over),
 * 286 ChangeStreamHistoryLost, 260 InvalidResumeToken, 9 FailedToParse / 14 TypeMismatch (token damaged). Only meaningful for an error on the
 * first batch of a stream opened with a token; any other error keeps the token and retries.
 */
export function positionLost(e: unknown): boolean {
  return [280, 286, 260, 9, 14].includes(Number((e as { code?: unknown })?.code));
}

/**
 * The stream of an orchestrator with GLUCOSE_SOURCE=changestream (not started yet), or null: `poll`, or INSTANCE_RUNTIME=fake (no real
 * Mongo; a warning, polling). `apply` comes from the caller (services/glucose.ts applyGlucoseChange) so that this module stays free of
 * the snapshot logic.
 */
export function createGlucoseStream(ctx: Ctx, apply: ApplyChange, client?: MongoClient): GlucoseStream | null {
  if (ctx.config.glucoseSource !== 'changestream') return null;
  if (ctx.config.instanceRuntime === 'fake') {
    ctx.log.warn({ glucoseSource: 'changestream', instanceRuntime: 'fake' }, 'GLUCOSE_SOURCE=changestream needs the real Mongo (INSTANCE_RUNTIME=docker): the orchestrator polls');
    return null;
  }
  return new GlucoseStream(ctx, { client: client ?? new MongoClient(ctx.config.mongoAdminUri, { serverSelectionTimeoutMS: 5_000 }), apply });
}

class NotReplicaSet extends Error {
  constructor() {
    super('mongod is not a replica set member (change streams need one: ops/mongo/REPLSET-QNAP.md)');
  }
}

/** connection strings never reach the log */
const scrub = (e: unknown) => String((e as Error)?.message ?? e).replace(/mongodb(\+srv)?:\/\/\S+/g, 'mongodb://***').slice(0, 300);

export interface GlucoseStreamOptions {
  /** MONGO_ADMIN_URI client (root); the stream connects it and closes it in stop() */
  client: MongoClient;
  apply: ApplyChange;
  /** warning after this long without events (STREAM_QUIET_MS) */
  quietMs?: number;
  /** polling after this long without events (STREAM_IDLE_MS) */
  idleMs?: number;
  /** first pause after an error; doubles up to maxRetryMs */
  retryMs?: number;
  maxRetryMs?: number;
  /** how long one getMore waits for events; also the rhythm of the idle checks */
  maxAwaitMs?: number;
  /** while nothing relevant happens, the cursor's post-batch token is saved at most this often (keeps the position inside the oplog) */
  tokenEveryMs?: number;
  /** database → instance map reloaded at least this often (and at once after instancesChanged() or for an unknown database) */
  mapEveryMs?: number;
}

export class GlucoseStream implements GlucoseFeed {
  private readonly o: Required<Omit<GlucoseStreamOptions, 'client' | 'apply'>>;
  private mode: StreamMode = 'poll';
  private reason = 'starting';
  private full: 'all' | Set<string> = new Set();
  /** database name → instance id: running instances of this node with a database */
  private map = new Map<string, string>();
  private mapStale = true;
  private mapAt = 0;
  private lastEventAt = 0;
  /** the 5-minute warning of the current quiet period was logged */
  private quietWarned = false;
  /** consecutive `apply` failures on the same event (JSON of its _id) */
  private failing: { key: string; count: number } | null = null;
  private tokenSavedAt = 0;
  private tokenJson: string | null = null;
  private stopped = false;
  private loop: Promise<void> | undefined;
  private cursor: ChangeStream | undefined;
  private wake: (() => void) | undefined;

  constructor(private readonly ctx: Ctx, private readonly opts: GlucoseStreamOptions) {
    this.o = {
      quietMs: opts.quietMs ?? STREAM_QUIET_MS, idleMs: opts.idleMs ?? STREAM_IDLE_MS, retryMs: opts.retryMs ?? 5_000, maxRetryMs: opts.maxRetryMs ?? 5 * 60_000,
      maxAwaitMs: opts.maxAwaitMs ?? 1_000, tokenEveryMs: opts.tokenEveryMs ?? 60_000, mapEveryMs: opts.mapEveryMs ?? 60_000,
    };
  }

  streaming(): boolean {
    return this.mode === 'stream';
  }

  /** current state (tests, logs) */
  state(): { mode: StreamMode; reason: string; instances: number } {
    return { mode: this.mode, reason: this.reason, instances: this.map.size };
  }

  takeFullRefresh(): 'all' | Set<string> {
    const out = this.full;
    this.full = new Set();
    return out;
  }

  instancesChanged(): void {
    this.mapStale = true;
  }

  /** runs in the background until stop(); never throws */
  start(): void {
    this.loop ??= this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.cursor?.close().catch(() => {});
    await this.loop;
    await this.opts.client.close().catch(() => {});
  }

  private now(): number {
    return this.ctx.clock.now().getTime();
  }

  private async run(): Promise<void> {
    let pause = this.o.retryMs;
    while (!this.stopped) {
      try {
        await this.session();
        pause = this.o.retryMs;
      } catch (e) {
        if (this.stopped) break;
        await this.lost(e, pause).catch(() => {});
        await this.sleep(pause);
        pause = Math.min(pause * 2, this.o.maxRetryMs);
      }
    }
  }

  /** one open cursor: returns after stop() or to reopen it (idle), throws when the stream is lost */
  private async session(): Promise<void> {
    const hello = await this.opts.client.db('admin').command({ hello: 1 });
    if (!hello.setName) throw new NotReplicaSet();
    await this.reloadMap();
    let token = await this.loadToken();
    if (token === null) this.requestFull('all');
    let cursor = this.open(token);
    let first: Awaited<ReturnType<ChangeStream['tryNext']>>;
    try {
      first = await cursor.tryNext();
    } catch (e) {
      await cursor.close().catch(() => {});
      if (token === null || !positionLost(e)) throw e;
      // stored position no longer in the oplog (or damaged): everything since then is fetched in full, the new stream starts now
      this.ctx.log.warn({ metric: 'glucose_stream_reset', err: scrub(e) }, 'glucose stream: stored resume position rejected by the server, full fetch of every instance and a new stream from now');
      await this.saveToken(null, false);
      this.requestFull('all');
      token = null;
      cursor = this.open(null);
      first = await cursor.tryNext();
    }
    // after the heartbeat reopened the cursor the node stays on polling until the next event (handle() switches back)
    if (this.mode !== 'idle') {
      this.lastEventAt = this.now();
      this.quietWarned = false;
      await this.setMode('stream', token === null ? 'started without a stored position' : 'resumed');
    }
    let ev = first;
    while (!this.stopped) {
      if (ev) await this.handle(ev);
      else if (await this.idle(cursor)) break;
      if (this.stopped) break;
      ev = await cursor.tryNext();
    }
    await cursor.close().catch(() => {});
  }

  private open(token: unknown): ChangeStream {
    const cursor = this.opts.client.watch(changePipeline(), {
      fullDocument: 'updateLookup', maxAwaitTimeMS: this.o.maxAwaitMs, ...(token !== null ? { resumeAfter: token } : {}),
    });
    this.cursor = cursor;
    return cursor;
  }

  private async handle(ev: Document): Promise<void> {
    const db = String(ev.ns?.db ?? '');
    let instanceId = this.map.get(db);
    if (!instanceId && (this.mapStale || this.now() - this.mapAt >= 10_000)) {
      await this.reloadMap();
      instanceId = this.map.get(db);
    }
    if (!instanceId) {
      // the position moves on with the cursor's post-batch token (idle()); replaying an ignored event after a restart only ignores it again
      this.ctx.log.debug?.({ db, collection: ev.ns?.coll, op: ev.operationType }, 'glucose stream: change in a database without a running instance on this node, ignored');
      return;
    }
    // the same JSON Nightscout's API returns (ObjectId and Date as strings), so the build functions see what polling sees
    const doc = ev.fullDocument ? (JSON.parse(JSON.stringify(ev.fullDocument)) as Record<string, unknown>) : null;
    const change: GlucoseChange = { instanceId, collection: ev.ns.coll as WatchedCollection, op: ev.operationType as ChangeOp, doc };
    let result: Awaited<ReturnType<ApplyChange>>;
    try {
      result = await this.opts.apply(change);
      this.failing = null;
    } catch (e) {
      const key = JSON.stringify(ev._id);
      this.failing = this.failing?.key === key ? { key, count: this.failing.count + 1 } : { key, count: 1 };
      if (this.failing.count < APPLY_ATTEMPTS) throw e; // stream lost: polling meanwhile, the same event again after the pause
      // the same event failed APPLY_ATTEMPTS times: skip it so that the other instances keep their stream; polling fetches this one in full
      this.ctx.log.warn(
        { metric: 'glucose_stream_skipped', db, collection: change.collection, op: change.op, attempts: this.failing.count, err: scrub(e) },
        'glucose stream: a change could not be applied several times, skipped; full fetch of that instance in the next tick',
      );
      this.failing = null;
      result = 'full';
    }
    if (result === 'full') this.requestFull(instanceId);
    this.lastEventAt = this.now();
    this.quietWarned = false;
    if (this.mode !== 'stream') {
      this.ctx.log.info({ metric: 'glucose_stream_back' }, 'glucose stream: change events again, polling back to the periodic check');
      await this.setMode('stream', 'events');
    }
    await this.saveToken(ev._id, true);
  }

  /** nothing arrived in maxAwaitMs: post-batch token, map, heartbeat; true = reopen the cursor */
  private async idle(cursor: ChangeStream): Promise<boolean> {
    const now = this.now();
    if (now - this.tokenSavedAt >= this.o.tokenEveryMs && cursor.resumeToken) await this.saveToken(cursor.resumeToken, false);
    if (this.mapStale || now - this.mapAt >= this.o.mapEveryMs) await this.reloadMap();
    if (this.mode === 'stream' && this.map.size > 0 && now - this.lastEventAt >= this.o.quietMs && now - this.lastEventAt < this.o.idleMs && !this.quietWarned) {
      this.quietWarned = true;
      this.ctx.log.warn(
        { metric: 'glucose_stream_quiet', quietMs: now - this.lastEventAt, runningInstances: this.map.size },
        'glucose stream: no change event from running instances for 5 minutes (polling takes over at 10 minutes)',
      );
    }
    if (this.mode === 'stream' && this.map.size > 0 && now - this.lastEventAt >= this.o.idleMs) {
      this.ctx.log.warn(
        { metric: 'glucose_stream_idle', idleMs: now - this.lastEventAt, runningInstances: this.map.size },
        'glucose stream: no change event from running instances for 10 minutes, polling Nightscout until events come back',
      );
      await this.ctx.db.query('UPDATE glucose_stream_state SET idle_count = idle_count + 1 WHERE host_id=$1', [this.ctx.config.hostId]);
      await this.setMode('idle', 'no events for 10 minutes');
      if (cursor.resumeToken) await this.saveToken(cursor.resumeToken, false);
      return true;
    }
    return false;
  }

  private async lost(e: unknown, retryInMs: number): Promise<void> {
    const notRs = e instanceof NotReplicaSet;
    const reason = notRs ? 'not a replica set' : 'stream error';
    const wasLive = this.mode !== 'poll';
    if (wasLive || this.reason !== reason) {
      this.ctx.log.warn(
        { metric: 'glucose_stream_lost', reason, err: scrub(e), retryInMs, ...(notRs ? { runbook: 'backend/ops/mongo/REPLSET-QNAP.md' } : {}) },
        'glucose stream unavailable: the orchestrator polls Nightscout (fail-safe)',
      );
    }
    if (wasLive) {
      // events between the last applied one and the reconnect are fetched by polling right away
      this.requestFull('all');
      await this.ctx.db.query('UPDATE glucose_stream_state SET lost_count = lost_count + 1 WHERE host_id=$1', [this.ctx.config.hostId]);
    }
    await this.setMode('poll', reason);
  }

  private requestFull(what: 'all' | string): void {
    if (what === 'all') this.full = 'all';
    else if (this.full !== 'all') this.full.add(what);
  }

  private async reloadMap(): Promise<void> {
    const rows = (await this.ctx.db.query(
      `SELECT id, mongo_db FROM instances WHERE host_id=$1 AND status='running' AND mongo_db IS NOT NULL`,
      [this.ctx.config.hostId],
    )).rows as { id: string; mongo_db: string }[];
    this.map = new Map(rows.map((r) => [r.mongo_db, r.id]));
    this.mapStale = false;
    this.mapAt = this.now();
  }

  private async loadToken(): Promise<unknown> {
    const row = (await this.ctx.db.query('SELECT resume_token FROM glucose_stream_state WHERE host_id=$1', [this.ctx.config.hostId])).rows[0];
    const token = row?.resume_token ?? null;
    this.tokenJson = token === null ? null : JSON.stringify(token);
    return token;
  }

  private async saveToken(token: unknown, event: boolean): Promise<void> {
    const json = token === null || token === undefined ? null : JSON.stringify(token);
    if (json === this.tokenJson && !event) return;
    const now = new Date(this.now());
    await this.ctx.db.query(
      `INSERT INTO glucose_stream_state(host_id, resume_token, token_at, last_event_at, updated_at) VALUES ($1, $2::jsonb, $3, $4, $3)
       ON CONFLICT (host_id) DO UPDATE SET resume_token=EXCLUDED.resume_token, token_at=EXCLUDED.token_at,
         last_event_at=COALESCE(EXCLUDED.last_event_at, glucose_stream_state.last_event_at), updated_at=EXCLUDED.updated_at`,
      [this.ctx.config.hostId, json, now, event ? now : null],
    );
    this.tokenJson = json;
    this.tokenSavedAt = this.now();
  }

  private async setMode(mode: StreamMode, reason: string): Promise<void> {
    if (this.mode === mode && this.reason === reason) return;
    this.mode = mode;
    this.reason = reason;
    const now = new Date(this.now());
    await this.ctx.db.query(
      `INSERT INTO glucose_stream_state(host_id, mode, mode_reason, mode_since, updated_at) VALUES ($1, $2, $3, $4, $4)
       ON CONFLICT (host_id) DO UPDATE SET mode=EXCLUDED.mode, mode_reason=EXCLUDED.mode_reason, mode_since=EXCLUDED.mode_since, updated_at=EXCLUDED.updated_at`,
      [this.ctx.config.hostId, mode, reason, now],
    );
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        resolve();
      }
      this.wake = done;
    });
  }
}
