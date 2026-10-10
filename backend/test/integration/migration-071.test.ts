import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 071 (stan telefonów w panelu WWW: ostatnie pobranie danych, zgody telefonu, test z panelu) nałożona tak, jak dostanie ją produkcja:
 * baza z migracjami do 070 i telefon. Pięć kolumn NULL bez backfillu, ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '071_app_device_status.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t071_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(70)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t071_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const COLS = ['live_fetched_at', 'phone_state', 'push_received_at', 'test_requested_at', 'test_sent_at'];
const columns = async () => ((await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_name='app_devices' AND column_name = ANY($1) ORDER BY column_name`, [COLS],
)).rows as { column_name: string }[]).map((r) => r.column_name);
const up071 = () => migrate(db, migrationsUpTo(71));
const account = async () => (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ('owner@example.test', 'x') RETURNING id`)).rows[0].id as string;
async function insertDevice(accountId: string) {
  return (await db.query(
    `INSERT INTO app_devices(account_id, role, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at)
     VALUES ($1,'owner',$2,'android','com.glucarehub.app','pwd',now(),$3,now() + interval '90 days',now(),now()) RETURNING id`,
    [accountId, randomUUID(), randomUUID()],
  )).rows[0].id as string;
}

describe('migracja 071 z bazy sprzed niej', () => {
  it('dodaje pięć kolumn NULL; istniejące telefony bez zmian; phone_state przyjmuje JSON', async () => {
    const acc = await account();
    const before = await insertDevice(acc);
    expect(await columns()).toEqual([]);
    expect(await up071()).toEqual([FILE]);
    expect(await columns()).toEqual(COLS);
    expect((await db.query('SELECT live_fetched_at, phone_state, push_received_at, test_requested_at, test_sent_at FROM app_devices WHERE id=$1', [before])).rows[0])
      .toEqual({ live_fetched_at: null, phone_state: null, push_received_at: null, test_requested_at: null, test_sent_at: null });
    await db.query(`UPDATE app_devices SET phone_state='{"notifications":true}'::jsonb, live_fetched_at=now() WHERE id=$1`, [before]);
    expect((await db.query('SELECT phone_state FROM app_devices WHERE id=$1', [before])).rows[0].phone_state).toEqual({ notifications: true });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up071()).toEqual([FILE]);
    expect(await up071()).toEqual([]);
    const id = await insertDevice(acc);
    await db.query('UPDATE app_devices SET test_requested_at=now() WHERE id=$1', [id]);
    await db.query(SQL);
    expect((await db.query('SELECT test_requested_at IS NOT NULL AS ok FROM app_devices WHERE id=$1', [id])).rows[0].ok).toBe(true);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, a migracja nakłada się ponownie', async () => {
    await up071();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS test_sent_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS test_requested_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS push_received_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS phone_state;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS live_fetched_at;',
    ]);
    for (const st of stmts) await db.query(st);
    expect(await columns()).toEqual([]);
    await db.query(SQL);
    expect(await columns()).toEqual(COLS);
  });
});
