import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 061 (instances.reconcile_failures i reconcile_failed_at, AUD-010 / PR-17) nałożona tak, jak dostanie ją produkcja: baza z migracjami
 * sprzed niej i instancje, które już działają. Każda dostaje licznik 0 i brak porażki (sweep traktuje je jak dotąd); ponowne wykonanie SQL
 * niczego nie zmienia; `-- down:` z ponownym nałożeniem.
 */
const FILE = '061_instance_reconcile_failures.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t061_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(60)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t061_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='instances' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);

/** działająca i zatrzymana instancja sprzed wdrożenia */
async function seedBefore061() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const ids: string[] = [];
  for (const [sub, status] of [['anna-cgm', 'running'], ['olek-cgm', 'stopped']] as const) {
    const s = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
    ids.push((await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,'h1',$4) RETURNING id`, [account, s, sub, status])).rows[0].id as string);
  }
  return { ids };
}
const up061 = () => migrate(db, migrationsUpTo(61));
const counters = async () => (await db.query(`SELECT subdomain, reconcile_failures, reconcile_failed_at FROM instances ORDER BY subdomain`)).rows;

describe('migracja 061 z bazy sprzed niej', () => {
  it('dodaje reconcile_failures i reconcile_failed_at; instancje sprzed wdrożenia: 0 porażek, bez daty', async () => {
    await seedBefore061();
    const before = await cols();
    expect(await up061()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c)).sort()).toEqual(['reconcile_failed_at', 'reconcile_failures']);
    expect(await counters()).toEqual([
      { subdomain: 'anna-cgm', reconcile_failures: 0, reconcile_failed_at: null },
      { subdomain: 'olek-cgm', reconcile_failures: 0, reconcile_failed_at: null },
    ]);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia liczników; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore061();
    expect(await up061()).toEqual([FILE]);
    expect(await up061()).toEqual([]);
    const at = new Date('2026-10-08T10:00:00Z');
    await db.query(`UPDATE instances SET reconcile_failures=3, reconcile_failed_at=$2 WHERE id=$1`, [s.ids[1], at]);
    await db.query(SQL);
    expect((await counters())[1]).toEqual({ subdomain: 'olek-cgm', reconcile_failures: 3, reconcile_failed_at: at });
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, a migracja nakłada się ponownie', async () => {
    await seedBefore061();
    const before = await cols();
    await up061();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['ALTER TABLE instances DROP COLUMN IF EXISTS reconcile_failed_at;', 'ALTER TABLE instances DROP COLUMN IF EXISTS reconcile_failures;']);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up061()).toEqual([FILE]);
    expect(await cols()).toContain('reconcile_failures');
  });
});
