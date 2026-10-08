import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 068 (share_links: pin_len, pin_fail_since, pin_locks, pin_blocked_at, AUD-078) nałożona tak, jak dostanie ją produkcja: baza z migracjami sprzed niej
 * i link z 4-cyfrowym PIN-em oraz link bez PIN-u. Linki zostają bez zmian (0 blokad, brak daty blokady, pin_len NULL = 4 cyfry), ponowne wykonanie SQL niczego
 * nie zmienia, CHECK pilnuje długości PIN-u, a `-- down:` z ponownym nałożeniem.
 */
const FILE = '068_share_pin_escalation.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t068_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(67)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t068_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='share_links' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);
const NEW = ['pin_blocked_at', 'pin_fail_since', 'pin_len', 'pin_locks'];

/** dwa linki sprzed migracji: z 4-cyfrowym PIN-em, po trzech błędach (stary licznik), i bez PIN-u */
async function seedBefore068() {
  const account = (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ('owner@example.test', 'x') RETURNING id`)).rows[0].id as string;
  await db.query(`INSERT INTO servers(id, data_region) VALUES ('qnap-test-1', 'eu-central') ON CONFLICT DO NOTHING`);
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const instance = (await db.query(
    `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'jedna','x',192,'qnap-test-1','running') RETURNING id`,
    [account, sub],
  )).rows[0].id as string;
  await db.query(
    `INSERT INTO share_links(account_id, instance_id, label, scope, token_hash, token_enc, pin_hash, created_at, pin_fails) VALUES ($1,$2,'Z PIN-em','report','hash-pin','enc-1','pinhash', now(), 3)`,
    [account, instance],
  );
  await db.query(`INSERT INTO share_links(account_id, instance_id, label, scope, token_hash, token_enc, created_at) VALUES ($1,$2,'Bez PIN-u','now','hash-open','enc-2', now())`, [account, instance]);
  return { account, instance };
}
const up068 = () => migrate(db, migrationsUpTo(68));

describe('migracja 068 z bazy sprzed niej', () => {
  it('dodaje cztery kolumny; istniejące linki bez zmian: pin_len NULL (4 cyfry), 0 blokad, bez daty blokady i doby błędów', async () => {
    await seedBefore068();
    const before = await cols();
    expect(await up068()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c)).sort()).toEqual(NEW);
    const rows = (await db.query('SELECT label, pin_fails, pin_len, pin_fail_since, pin_locks, pin_blocked_at, locked_until FROM share_links ORDER BY label')).rows;
    expect(rows).toEqual([
      { label: 'Bez PIN-u', pin_fails: 0, pin_len: null, pin_fail_since: null, pin_locks: 0, pin_blocked_at: null, locked_until: null },
      { label: 'Z PIN-em', pin_fails: 3, pin_len: null, pin_fail_since: null, pin_locks: 0, pin_blocked_at: null, locked_until: null },
    ]);
  });

  it('CHECK dopuszcza długość PIN-u 4 i 6 (albo NULL), odrzuca resztę', async () => {
    await seedBefore068();
    await up068();
    const set = (v: number | null) => db.query(`UPDATE share_links SET pin_len=$1 WHERE label='Z PIN-em'`, [v]);
    await set(6);
    await set(4);
    await set(null);
    for (const bad of [0, 5, 8]) await expect(set(bad)).rejects.toMatchObject({ code: '23514' });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    await seedBefore068();
    expect(await up068()).toEqual([FILE]);
    expect(await up068()).toEqual([]);
    await db.query(`UPDATE share_links SET pin_len=6, pin_locks=2, pin_fail_since=now(), pin_blocked_at=now() WHERE label='Z PIN-em'`);
    await db.query(SQL);
    expect((await db.query(`SELECT pin_len, pin_locks, pin_blocked_at IS NOT NULL AS blocked FROM share_links WHERE label='Z PIN-em'`)).rows[0]).toEqual({ pin_len: 6, pin_locks: 2, blocked: true });
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny i CHECK, a migracja nakłada się ponownie', async () => {
    await seedBefore068();
    const before = await cols();
    await up068();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      'ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_pin_len_chk;',
      'ALTER TABLE share_links DROP COLUMN IF EXISTS pin_blocked_at;',
      'ALTER TABLE share_links DROP COLUMN IF EXISTS pin_locks;',
      'ALTER TABLE share_links DROP COLUMN IF EXISTS pin_fail_since;',
      'ALTER TABLE share_links DROP COLUMN IF EXISTS pin_len;',
    ]);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up068()).toEqual([FILE]);
    expect(await cols()).toEqual(expect.arrayContaining(NEW));
  });
});
