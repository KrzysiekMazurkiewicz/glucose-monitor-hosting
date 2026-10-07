import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 048 (potwierdzenie adresu e-mail, AUD-001) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 047 i istniejącymi kontami (klient,
 * admin). Istniejące konta są potwierdzone z datą założenia (decyzja D1); konto założone po migracji nie; ponowne wykonanie SQL go nie potwierdza.
 */
const FILE = '048_email_verification.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t048_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(47)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t048_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const tables = async () => (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`)).rows.map((r) => r.table_name as string);
const verifiedAt = async () => Object.fromEntries((await db.query(`SELECT email, email_verified_at FROM accounts ORDER BY email`)).rows.map((r) => [r.email, r.email_verified_at]));

async function seedBefore048() {
  const created = new Date('2026-09-01T10:00:00Z');
  await db.query(`INSERT INTO accounts(email, created_at) VALUES ('old-customer@example.test', $1)`, [created]);
  await db.query(`INSERT INTO accounts(email, role, created_at) VALUES ('old-admin@example.test', 'admin', $1)`, [created]);
  return { created };
}
const up048 = () => migrate(db, migrationsUpTo(48));

describe('migracja 048 z 047', () => {
  it('istniejące konta (klient i admin) potwierdzone z datą założenia; nowe konto niepotwierdzone; tabela tokenów', async () => {
    const s = await seedBefore048();
    expect(await up048()).toEqual([FILE]);
    expect(await verifiedAt()).toEqual({ 'old-admin@example.test': s.created, 'old-customer@example.test': s.created });
    await db.query(`INSERT INTO accounts(email) VALUES ('new@example.test')`);
    expect((await verifiedAt())['new@example.test']).toBeNull();
    expect(await tables()).toContain('email_verifications');
    // token należy do konta: usunięcie konta usuwa jego tokeny
    const id = (await db.query(`SELECT id FROM accounts WHERE email='new@example.test'`)).rows[0].id as string;
    await db.query(`INSERT INTO email_verifications(token_hash, account_id, created_at, expires_at) VALUES ('h1', $1, now(), now() + interval '2 days')`, [id]);
    await db.query(`DELETE FROM accounts WHERE id=$1`, [id]);
    expect((await db.query(`SELECT count(*)::int AS n FROM email_verifications`)).rows[0].n).toBe(0);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie potwierdza kont założonych później; docs/schema.sql ją zawiera', async () => {
    await seedBefore048();
    expect(await up048()).toEqual([FILE]);
    expect(await up048()).toEqual([]);
    await db.query(`INSERT INTO accounts(email) VALUES ('later@example.test')`);
    await db.query(SQL);
    expect((await verifiedAt())['later@example.test']).toBeNull();
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa tabelę i kolumnę, a migracja nakłada się ponownie (i znowu potwierdza konta istniejące w tej chwili)', async () => {
    await seedBefore048();
    const before = await tables();
    await up048();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['DROP TABLE IF EXISTS email_verifications;', 'ALTER TABLE accounts DROP COLUMN IF EXISTS email_verified_at;']);
    for (const st of stmts) await db.query(st);
    expect(await tables()).toEqual(before);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up048()).toEqual([FILE]);
    expect(Object.values(await verifiedAt()).every((v) => v !== null)).toBe(true);
  });
});
