import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 046 (subscriptions.previous_provider_sub_id, AUD-003) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 045 i subskrypcją
 * przypiętą u dostawcy. Tylko nowa kolumna (NULL), dane bez zmian; idempotencja i `-- down:` z ponownym nałożeniem.
 */
const FILE = '046_previous_provider_sub.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t046_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(45)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t046_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

async function seedBefore046() {
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode, provider_sub_id) VALUES ($1,'standard-month-eur','active','recurring','sub_card_1') RETURNING id`,
    [account],
  )).rows[0].id as string;
  return { sub };
}
const up046 = () => migrate(db, migrationsUpTo(46));

describe('migracja 046 z 045', () => {
  it('dodaje tylko kolumnę previous_provider_sub_id (NULL); przypięcie i reszta subskrypcji bez zmian', async () => {
    const s = await seedBefore046();
    const before = await cols();
    expect(await up046()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c))).toEqual(['previous_provider_sub_id']);
    expect((await db.query(`SELECT provider_sub_id, previous_provider_sub_id, status FROM subscriptions WHERE id=$1`, [s.sub])).rows).toEqual([{ provider_sub_id: 'sub_card_1', previous_provider_sub_id: null, status: 'active' }]);
    // zapis z webhooka: odpięcie i zapamiętanie starej subskrypcji jednym UPDATE
    await db.query(`UPDATE subscriptions SET provider_sub_id=NULL, previous_provider_sub_id='sub_card_1' WHERE id=$1`, [s.sub]);
    expect((await db.query(`SELECT previous_provider_sub_id FROM subscriptions WHERE id=$1`, [s.sub])).rows[0].previous_provider_sub_id).toBe('sub_card_1');
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL jest nieszkodliwe; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore046();
    expect(await up046()).toEqual([FILE]);
    expect(await up046()).toEqual([]);
    await db.query(`UPDATE subscriptions SET previous_provider_sub_id='sub_card_1' WHERE id=$1`, [s.sub]);
    await db.query(SQL);
    expect((await db.query(`SELECT previous_provider_sub_id FROM subscriptions WHERE id=$1`, [s.sub])).rows[0].previous_provider_sub_id).toBe('sub_card_1');
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumnę, a migracja nakłada się ponownie', async () => {
    await seedBefore046();
    const before = await cols();
    await up046();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['ALTER TABLE subscriptions DROP COLUMN IF EXISTS previous_provider_sub_id;']);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up046()).toEqual([FILE]);
    expect(await cols()).toContain('previous_provider_sub_id');
  });
});
