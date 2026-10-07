import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 050 (alert_state.acked_at, AUD-007) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 049, jeden epizod potwierdzony
 * („Zajmuję się”) i jeden bez potwierdzenia. Potwierdzony dostaje acked_at = chwila migracji (pełna ważność od wdrożenia), reszta NULL;
 * ponowne wykonanie SQL nie przesuwa późniejszych potwierdzeń; `-- down:` z ponownym nałożeniem.
 */
const FILE = '050_alert_ack_expiry.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t050_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(49)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t050_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='alert_state' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);

async function seedBefore050() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'kamil','x',192,'h1','running') RETURNING id`, [account, sub])).rows[0].id as string;
  await db.query(`INSERT INTO alert_state(instance_id, rule, since, acked_by) VALUES ($1, 'urgent_low', '2026-10-07T03:00:00Z', 'Tata'), ($1, 'high', '2026-10-07T01:00:00Z', NULL)`, [inst]);
  return { inst };
}
const states = async (inst: string) => Object.fromEntries((await db.query('SELECT rule, acked_by, acked_at FROM alert_state WHERE instance_id=$1', [inst])).rows.map((r) => [r.rule, { acked_by: r.acked_by, acked_at: r.acked_at }]));
const up050 = () => migrate(db, migrationsUpTo(50));

describe('migracja 050 z 049', () => {
  it('dodaje acked_at; trwające potwierdzenie dostaje czas migracji, epizod bez potwierdzenia NULL', async () => {
    const s = await seedBefore050();
    const before = await cols();
    const t0 = (await db.query('SELECT now() AS t')).rows[0].t as Date;
    expect(await up050()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c))).toEqual(['acked_at']);
    const st = await states(s.inst);
    expect(st.high).toEqual({ acked_by: null, acked_at: null });
    expect(st.urgent_low.acked_by).toBe('Tata');
    expect(st.urgent_low.acked_at.getTime()).toBeGreaterThanOrEqual(t0.getTime() - 1_000);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie przesuwa potwierdzeń; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore050();
    expect(await up050()).toEqual([FILE]);
    expect(await up050()).toEqual([]);
    await db.query(`UPDATE alert_state SET acked_by='Ola', acked_at='2026-10-07T04:00:00Z' WHERE instance_id=$1 AND rule='high'`, [s.inst]);
    await db.query(SQL);
    expect((await states(s.inst)).high).toEqual({ acked_by: 'Ola', acked_at: new Date('2026-10-07T04:00:00Z') });
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumnę, a migracja nakłada się ponownie', async () => {
    await seedBefore050();
    const before = await cols();
    await up050();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['ALTER TABLE alert_state DROP COLUMN IF EXISTS acked_at;']);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up050()).toEqual([FILE]);
    expect(await cols()).toContain('acked_at');
  });
});
