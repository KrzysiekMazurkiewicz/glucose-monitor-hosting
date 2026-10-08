import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 049 (znaczniki błędów etapów pobrania glukozy w glucose_snapshots, AUD-015) nałożona tak, jak dostanie ją produkcja: baza
 * z migracjami do 048 i migawką z danymi. Tylko nowe kolumny (NULL), migawka bez zmian; idempotencja i `-- down:` z ponownym nałożeniem.
 */
const FILE = '049_glucose_stage_errors.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t049_pre_${suffix}`;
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

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(48)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t049_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='glucose_snapshots' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);
const NEW = ['archive_error_at', 'backfill_error_at', 'profile_error_at', 'stats_error_at'];

async function seedBefore049() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'kamil','x',192,'h1','running') RETURNING id`, [account, sub])).rows[0].id as string;
  await db.query(
    `INSERT INTO glucose_snapshots(instance_id, data, fetched_at, stats_at, backfilled_at, error, error_at, updated_at) VALUES ($1, $2, '2026-10-07T03:00:00Z', '2026-10-07T02:45:00Z', '2026-10-06T03:00:00Z', NULL, NULL, '2026-10-07T03:00:00Z')`,
    [inst, JSON.stringify({ readings: [[1, 120, 'Flat']], treatments: [], loop: null, device: null, stats14: null })],
  );
  return { inst };
}
const snapshot = async (inst: string, cols = 'data, fetched_at, stats_at, backfilled_at, error_at') => (await db.query(`SELECT ${cols} FROM glucose_snapshots WHERE instance_id=$1`, [inst])).rows[0];
const ALL = 'data, fetched_at, stats_at, backfilled_at, error_at, stats_error_at, profile_error_at, archive_error_at, backfill_error_at';
const up049 = () => migrate(db, migrationsUpTo(49));

describe('migracja 049 z 048', () => {
  it('dodaje tylko cztery znaczniki błędów etapów (NULL); migawka bez zmian', async () => {
    const s = await seedBefore049();
    const before = await cols();
    const prev = await snapshot(s.inst);
    expect(await up049()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c))).toEqual(NEW);
    expect(await snapshot(s.inst, ALL)).toEqual({ ...prev, stats_error_at: null, profile_error_at: null, archive_error_at: null, backfill_error_at: null });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL jest nieszkodliwe; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore049();
    expect(await up049()).toEqual([FILE]);
    expect(await up049()).toEqual([]);
    await db.query(`UPDATE glucose_snapshots SET backfill_error_at='2026-10-07T03:00:00Z' WHERE instance_id=$1`, [s.inst]);
    await db.query(SQL);
    expect((await snapshot(s.inst, ALL)).backfill_error_at).toEqual(new Date('2026-10-07T03:00:00Z'));
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, a migracja nakłada się ponownie', async () => {
    await seedBefore049();
    const before = await cols();
    await up049();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['backfill_error_at', 'archive_error_at', 'profile_error_at', 'stats_error_at'].map((c) => `ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS ${c};`));
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up049()).toEqual([FILE]);
    expect(await cols()).toEqual(expect.arrayContaining(NEW));
  });
});
