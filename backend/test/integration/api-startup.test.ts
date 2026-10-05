import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, inject, it } from 'vitest';
import { prepareDatabase } from '../../src/api/startup.js';
import type { Ctx } from '../../src/ctx.js';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { createHarness, placeOrder, type Harness } from '../helpers/harness.js';

/**
 * The database steps of the API start (src/api/startup.ts, called by src/api/main.ts): the host of the process lands in the server registry
 * also with AUTO_MIGRATE=false, where a failure is logged and the start goes on; with migrations (the default) a failure stops the start, as before.
 */
let h: Harness;
const cleanup: Array<() => Promise<void>> = [];
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
  await h.close();
});

type Logged = { fields: Record<string, unknown>; msg: string };

/** the harness context as the API process would run it: its own HOST_ID and database, and a log that records errors */
function apiProcess(o: { hostId?: string; db?: pg.Pool } = {}) {
  const errors: Logged[] = [];
  const ctx: Pick<Ctx, 'db' | 'config' | 'clock' | 'log'> = {
    db: o.db ?? h.ctx.db,
    clock: h.ctx.clock,
    config: { ...h.ctx.config, hostId: o.hostId ?? h.config.hostId },
    log: { info() {}, warn() {}, error: (fields, msg) => { errors.push({ fields: fields as Record<string, unknown>, msg: msg ?? '' }); } },
  };
  return { ctx, errors };
}

const serverIds = async (db: pg.Pool) => (await db.query('SELECT id, status FROM servers ORDER BY id')).rows as Array<{ id: string; status: string }>;

/** a database of its own with the migrations up to `n` (0 = empty), dropped after the test */
async function databaseUpTo(n: number): Promise<pg.Pool> {
  const adminUrl = inject('pgAdminUrl');
  const name = `tstart_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const admin = async (sql: string) => {
    const c = new pg.Client({ connectionString: adminUrl });
    await c.connect();
    try { await c.query(sql); } finally { await c.end(); }
  };
  await admin(`CREATE DATABASE ${name}`);
  const db = new pg.Pool({ connectionString: adminUrl.replace(/\/[^/]*$/, `/${name}`), max: 2 });
  cleanup.push(async () => {
    db.on('error', () => {});
    await db.end();
    await admin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  });
  if (n > 0) {
    const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
    cleanup.push(async () => rmSync(dir, { recursive: true, force: true }));
    for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith('.sql') && Number(f.slice(0, 3)) <= n) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    await migrate(db, dir);
  }
  return db;
}

/** a database that does not answer: nothing listens on port 1 */
function unreachable(): pg.Pool {
  const db = new pg.Pool({ connectionString: 'postgres://nobody:nothing@127.0.0.1:1/none', connectionTimeoutMillis: 2000 });
  db.on('error', () => {});
  cleanup.push(() => db.end());
  return db;
}

describe('API start with AUTO_MIGRATE=false', () => {
  it('registers the host of the process in the server registry, so an order can be placed on it', async () => {
    await h.ctx.db.query('DELETE FROM servers');
    const p = apiProcess();
    await prepareDatabase(p.ctx, false);
    expect(await serverIds(h.ctx.db)).toEqual([{ id: h.config.hostId, status: 'active' }]);
    expect(p.errors).toEqual([]);
    expect((await placeOrder(h)).instanceId).toBeTruthy();
  });

  it('a database with an older schema (no server registry yet, migrations up to 036): the start goes on with one error in the log; a later start with migrations registers the host', async () => {
    const db = await databaseUpTo(36);
    const p = apiProcess({ db, hostId: 'api-host' });
    await expect(prepareDatabase(p.ctx, false)).resolves.toBeUndefined();
    expect(p.errors).toHaveLength(1);
    expect(p.errors[0]!.msg).toMatch(/could not be registered.*orders are refused/);
    expect(p.errors[0]!.fields).toMatchObject({ hostId: 'api-host', err: expect.stringMatching(/servers/) });
    // the default path (AUTO_MIGRATE unset, what the deploy files use): migrations 037+ first, then the host
    await prepareDatabase(p.ctx, true);
    expect(await serverIds(db)).toEqual([{ id: 'api-host', status: 'active' }]);
    expect(p.errors).toHaveLength(1);
  });

  it('a database that does not answer: the start goes on with one error in the log', async () => {
    const p = apiProcess({ db: unreachable() });
    await expect(prepareDatabase(p.ctx, false)).resolves.toBeUndefined();
    expect(p.errors).toHaveLength(1);
    expect(p.errors[0]!.fields).toMatchObject({ hostId: h.config.hostId });
  });
});

describe('API start with migrations (AUTO_MIGRATE unset)', () => {
  it('a host that cannot be registered or a database that does not answer stops the start, as before', async () => {
    await expect(prepareDatabase(apiProcess({ hostId: '' }).ctx, true)).rejects.toThrow(/HOST_ID/);
    await expect(prepareDatabase(apiProcess({ db: unreachable() }).ctx, true)).rejects.toThrow();
  });

  it('an empty database is migrated and the host registered', async () => {
    const db = await databaseUpTo(0);
    const p = apiProcess({ db, hostId: 'fresh-host' });
    await prepareDatabase(p.ctx, true);
    expect(await serverIds(db)).toEqual([{ id: 'fresh-host', status: 'active' }]);
    expect(p.errors).toEqual([]);
  });
});
