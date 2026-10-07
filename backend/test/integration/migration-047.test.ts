import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 047 (wpłata w drodze i ostatnia sesja zamówienia, AUD-004/AUD-037) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 046
 * i zamówieniem pending_payment. Tylko nowe kolumny (NULL: TTL jak dotąd od created_at), idempotencja i `-- down:` z ponownym nałożeniem.
 */
const FILE = '047_payment_in_flight.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t047_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(46)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t047_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='subscriptions' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);
const NEW = ['checkout_session_at', 'payment_pending_at', 'pending_provider_sub_id'];

async function seedBefore047() {
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode, checkout_session_id) VALUES ($1,'standard-month-eur','pending_payment','recurring','cs_old') RETURNING id`,
    [account],
  )).rows[0].id as string;
  return { sub };
}
const up047 = () => migrate(db, migrationsUpTo(47));

describe('migracja 047 z 046', () => {
  it('dodaje tylko trzy kolumny (NULL); zamówienie bez zmian', async () => {
    const s = await seedBefore047();
    const before = await cols();
    expect(await up047()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c))).toEqual(NEW);
    expect((await db.query(`SELECT status, checkout_session_id, checkout_session_at, payment_pending_at, pending_provider_sub_id FROM subscriptions WHERE id=$1`, [s.sub])).rows)
      .toEqual([{ status: 'pending_payment', checkout_session_id: 'cs_old', checkout_session_at: null, payment_pending_at: null, pending_provider_sub_id: null }]);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL jest nieszkodliwe; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore047();
    expect(await up047()).toEqual([FILE]);
    expect(await up047()).toEqual([]);
    await db.query(`UPDATE subscriptions SET pending_provider_sub_id='sub_sepa' WHERE id=$1`, [s.sub]);
    await db.query(SQL);
    expect((await db.query(`SELECT pending_provider_sub_id FROM subscriptions WHERE id=$1`, [s.sub])).rows[0].pending_provider_sub_id).toBe('sub_sepa');
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, a migracja nakłada się ponownie', async () => {
    await seedBefore047();
    const before = await cols();
    await up047();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['checkout_session_at', 'pending_provider_sub_id', 'payment_pending_at'].map((c) => `ALTER TABLE subscriptions DROP COLUMN IF EXISTS ${c};`));
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up047()).toEqual([FILE]);
    expect(await cols()).toEqual(expect.arrayContaining(NEW));
  });
});
