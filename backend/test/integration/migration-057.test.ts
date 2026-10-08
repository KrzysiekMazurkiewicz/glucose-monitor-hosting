import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 057 (email_verifications.code_hash i code_failures, AUD-001 dokończenie) nałożona tak, jak dostanie ją produkcja: baza z migracjami
 * sprzed niej i link „potwierdź adres” wysłany przed wdrożeniem. Ten link ma code_hash NULL (bez kodu) i 0 złych kodów, a dalej potwierdza adres;
 * ponowne wykonanie SQL niczego nie zmienia; `-- down:` z ponownym nałożeniem.
 */
const FILE = '057_email_verification_code.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t057_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(56)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t057_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='email_verifications' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);

/** konto zarejestrowane przed wdrożeniem z niekliknętym linkiem (token w bazie jako skrót) */
async function seedBefore057() {
  const account = (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ('pending@example.test', 'x') RETURNING id`)).rows[0].id as string;
  await db.query(`INSERT INTO email_verifications(token_hash, account_id, created_at, expires_at) VALUES ('h-old', $1, now(), now() + interval '2 days')`, [account]);
  return { account };
}
const up057 = () => migrate(db, migrationsUpTo(57));

describe('migracja 057 z bazy sprzed niej', () => {
  it('dodaje code_hash i code_failures; link sprzed wdrożenia: bez kodu, 0 złych kodów, nietknięty', async () => {
    const s = await seedBefore057();
    const before = await cols();
    expect(await up057()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c)).sort()).toEqual(['code_failures', 'code_hash']);
    const row = (await db.query('SELECT account_id, code_hash, code_failures, used_at FROM email_verifications WHERE token_hash=$1', ['h-old'])).rows[0];
    expect(row).toEqual({ account_id: s.account, code_hash: null, code_failures: 0, used_at: null });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia liczników; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    await seedBefore057();
    expect(await up057()).toEqual([FILE]);
    expect(await up057()).toEqual([]);
    await db.query(`UPDATE email_verifications SET code_hash='c', code_failures=3 WHERE token_hash='h-old'`);
    await db.query(SQL);
    expect((await db.query(`SELECT code_hash, code_failures FROM email_verifications WHERE token_hash='h-old'`)).rows[0]).toEqual({ code_hash: 'c', code_failures: 3 });
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, a migracja nakłada się ponownie', async () => {
    await seedBefore057();
    const before = await cols();
    await up057();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_failures;', 'ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_hash;']);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up057()).toEqual([FILE]);
    expect(await cols()).toContain('code_hash');
  });
});
