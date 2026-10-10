import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 070 (token podglądu telefonu do cukru na blokadzie i widżetu, plan-mobile.md A9) nałożona tak, jak dostanie ją produkcja: baza z migracjami
 * do 069 i telefon. Cztery kolumny NULL bez backfillu, skrót tokenu unikalny, ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '070_app_live_token.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t070_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(69)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t070_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const columns = async () => ((await db.query(
  `SELECT column_name FROM information_schema.columns WHERE table_name='app_devices' AND column_name IN ('live_token_hash','live_token_at','live_pushed_at','live_push_reading_at') ORDER BY column_name`,
)).rows as { column_name: string }[]).map((r) => r.column_name);
const up070 = () => migrate(db, migrationsUpTo(70));
const account = async () => (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ('owner@example.test', 'x') RETURNING id`)).rows[0].id as string;
async function insertDevice(accountId: string) {
  return (await db.query(
    `INSERT INTO app_devices(account_id, role, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at)
     VALUES ($1,'owner',$2,'android','com.glucarehub.app','pwd',now(),$3,now() + interval '90 days',now(),now()) RETURNING id`,
    [accountId, randomUUID(), randomUUID()],
  )).rows[0].id as string;
}

describe('migracja 070 z bazy sprzed niej', () => {
  it('dodaje cztery kolumny NULL; istniejące telefony bez tokenu; skrót tokenu unikalny, NULL-e wolno powtarzać', async () => {
    const acc = await account();
    const before = await insertDevice(acc);
    expect(await columns()).toEqual([]);
    expect(await up070()).toEqual([FILE]);
    expect(await columns()).toEqual(['live_push_reading_at', 'live_pushed_at', 'live_token_at', 'live_token_hash']);
    expect((await db.query('SELECT live_token_hash, live_token_at, live_pushed_at, live_push_reading_at FROM app_devices WHERE id=$1', [before])).rows[0]).toEqual({ live_token_hash: null, live_token_at: null, live_pushed_at: null, live_push_reading_at: null });
    const other = await insertDevice(acc); // dwa telefony bez tokenu
    await db.query(`UPDATE app_devices SET live_token_hash='abc', live_token_at=now() WHERE id=$1`, [before]);
    await expect(db.query(`UPDATE app_devices SET live_token_hash='abc' WHERE id=$1`, [other])).rejects.toMatchObject({ code: '23505' });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up070()).toEqual([FILE]);
    expect(await up070()).toEqual([]);
    const id = await insertDevice(acc);
    await db.query(`UPDATE app_devices SET live_token_hash='h1', live_token_at=now() WHERE id=$1`, [id]);
    await db.query(SQL);
    expect((await db.query('SELECT live_token_hash FROM app_devices WHERE id=$1', [id])).rows[0].live_token_hash).toBe('h1');
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa indeks i kolumny, a migracja nakłada się ponownie', async () => {
    await up070();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      'DROP INDEX IF EXISTS app_devices_live_token_idx;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS live_push_reading_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS live_pushed_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_at;',
      'ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_hash;',
    ]);
    for (const st of stmts) await db.query(st);
    expect(await columns()).toEqual([]);
    await db.query(SQL);
    expect(await columns()).toEqual(['live_push_reading_at', 'live_pushed_at', 'live_token_at', 'live_token_hash']);
  });
});
