import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 055 (sms_limit_notices, PR-12 / AUD-073) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 054 i konto. Tabela
 * jest nowa i pusta; jeden wiersz na (konto, miesiąc limitu), znika z kontem; ponowne wykonanie SQL nic nie zmienia; `-- down:` z ponownym
 * nałożeniem.
 */
const FILE = '055_sms_limit_notices.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t055_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(54)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t055_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const tableExists = async () => (await db.query(`SELECT to_regclass('public.sms_limit_notices') IS NOT NULL AS ok`)).rows[0].ok as boolean;
const account = async () => (await db.query(`INSERT INTO accounts(email) VALUES ('owner-${randomUUID()}@example.test') RETURNING id`)).rows[0].id as string;
const notice = (acc: string, period: string) => db.query(`INSERT INTO sms_limit_notices(account_id, period, at) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING`, [acc, period]);
const up055 = () => migrate(db, migrationsUpTo(55));

describe('migracja 055 z 054', () => {
  it('tworzy pustą tabelę: jeden wiersz na (konto, miesiąc), znika z kontem', async () => {
    const acc = await account();
    expect(await tableExists()).toBe(false);
    expect(await up055()).toEqual([FILE]);
    expect((await db.query('SELECT count(*)::int AS n FROM sms_limit_notices')).rows[0].n).toBe(0);
    expect((await notice(acc, '2026-10-01')).rowCount).toBe(1);
    expect((await notice(acc, '2026-10-01')).rowCount).toBe(0);
    expect((await notice(acc, '2026-11-01')).rowCount).toBe(1);
    await db.query('DELETE FROM accounts WHERE id=$1', [acc]);
    expect((await db.query('SELECT count(*)::int AS n FROM sms_limit_notices')).rows[0].n).toBe(0);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie rusza wierszy; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up055()).toEqual([FILE]);
    expect(await up055()).toEqual([]);
    await notice(acc, '2026-10-01');
    await db.query(SQL);
    expect((await db.query('SELECT account_id, period FROM sms_limit_notices')).rows).toHaveLength(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa tabelę, a migracja nakłada się ponownie', async () => {
    await up055();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['DROP TABLE IF EXISTS sms_limit_notices;']);
    for (const st of stmts) await db.query(st);
    expect(await tableExists()).toBe(false);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up055()).toEqual([FILE]);
    expect(await tableExists()).toBe(true);
  });
});
