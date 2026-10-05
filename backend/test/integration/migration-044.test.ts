import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migration 044 (glucose_stream_state, change streams N3) applied the way production gets it: a database migrated up to 043 with data, then
 * the runner adds 044. ADD only: nothing existing changes, the runner records it once, the SQL is idempotent, `-- down:` restores 043.
 */
const FILE = '044_glucose_stream.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t044_pre_${suffix}`;
let dbName = '';
let db: pg.Pool;
const dirs: string[] = [];
const urlOf = (name: string) => adminUrl.replace(/\/[^/]*$/, `/${name}`);
async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}
function migrationsUpTo(n: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  dirs.push(dir);
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith('.sql') && Number(f.slice(0, 3)) <= n) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  return dir;
}
function downStatements(sql: string): string[] {
  const lines = sql.split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  if (at < 0) return [];
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DROP)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}
const tables = async () => (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`)).rows.map((r) => r.table_name as string);

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(43)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t044_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await adminQuery(`CREATE DATABASE ${dbName} TEMPLATE ${TEMPLATE}`);
  db = new pg.Pool({ connectionString: urlOf(dbName), max: 5 });
});
afterEach(async () => {
  db.on('error', () => {});
  await db.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});
afterAll(async () => {
  await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

async function seedBefore044() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status, mongo_db) VALUES ($1,$2,'kamil','x',192,'h1','running','ns_kamil') RETURNING id`, [account, sub])).rows[0].id as string;
  await db.query(`INSERT INTO glucose_snapshots(instance_id, data, fetched_at) VALUES ($1, '{"readings":[[1,100,"Flat"]]}'::jsonb, now())`, [inst]);
  await db.query(`INSERT INTO glucose_readings(instance_id, at, mgdl) VALUES ($1, now(), 100)`, [inst]);
  return { inst };
}
const up044 = () => migrate(db, migrationsUpTo(44));

describe('migration 044 from 043', () => {
  it('adds only glucose_stream_state (empty, mode poll by default); existing data and tables untouched', async () => {
    const s = await seedBefore044();
    const before = await tables();
    expect(await up044()).toEqual([FILE]);
    expect((await tables()).filter((t) => !before.includes(t))).toEqual(['glucose_stream_state']);
    expect((await db.query('SELECT count(*)::int AS n FROM glucose_stream_state')).rows[0].n).toBe(0);
    expect((await db.query('SELECT data FROM glucose_snapshots WHERE instance_id=$1', [s.inst])).rows[0].data).toEqual({ readings: [[1, 100, 'Flat']] });
    expect((await db.query('SELECT count(*)::int AS n FROM glucose_readings')).rows[0].n).toBe(1);
    // the row the stream writes; the token is a JSON document, mode is checked
    await db.query(`INSERT INTO glucose_stream_state(host_id) VALUES ('h1')`);
    expect((await db.query(`SELECT mode, resume_token, idle_count, lost_count FROM glucose_stream_state`)).rows).toEqual([{ mode: 'poll', resume_token: null, idle_count: 0, lost_count: 0 }]);
    await db.query(`UPDATE glucose_stream_state SET resume_token=$1::jsonb, mode='stream'`, [JSON.stringify({ _data: '826AC3FEC4' })]);
    expect((await db.query(`SELECT resume_token FROM glucose_stream_state`)).rows[0].resume_token).toEqual({ _data: '826AC3FEC4' });
    await expect(db.query(`UPDATE glucose_stream_state SET mode='polling'`)).rejects.toMatchObject({ code: '23514' });
    await expect(db.query(`INSERT INTO glucose_stream_state(host_id) VALUES ('h1')`)).rejects.toMatchObject({ code: '23505' });
  });

  it('the runner records it once; running the SQL again is harmless; docs/schema.sql contains it (npm run schema:dump)', async () => {
    expect(await up044()).toEqual([FILE]);
    expect(await up044()).toEqual([]);
    await db.query(`INSERT INTO glucose_stream_state(host_id, idle_count) VALUES ('h1', 3)`);
    await db.query(SQL);
    expect((await db.query(`SELECT idle_count FROM glucose_stream_state`)).rows).toEqual([{ idle_count: 3 }]);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` restores the 043 schema and the migration applies again', async () => {
    await seedBefore044();
    const before = await tables();
    await up044();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['DROP TABLE IF EXISTS glucose_stream_state;']);
    for (const st of stmts) await db.query(st);
    expect(await tables()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up044()).toEqual([FILE]);
    expect(await tables()).toContain('glucose_stream_state');
  });
});
