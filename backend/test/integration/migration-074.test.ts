import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 074 (telefony opiekunów, B8) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 073, konto z odbiorcą i telefonem opiekuna (rola
 * `caregiver` istnieje od 069). Kod parowania: jeden niewykorzystany na odbiorcę, skrót unikalny, kaskada z odbiorcą, telefon z kodu – SET NULL;
 * ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '074_app_pairing_codes.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t074_pre_${suffix}`;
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
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DELETE|DROP)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(73)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t074_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const up074 = () => migrate(db, migrationsUpTo(74));
const tables = async () => ((await db.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_name = 'app_pairing_codes'`)).rows as { t: string }[]).map((r) => r.t);
async function family() {
  const acc = (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ($1, 'x') RETURNING id`, [`owner-${randomUUID()}@example.test`])).rows[0].id as string;
  const rec = (await db.query(`INSERT INTO alert_recipients(account_id, name) VALUES ($1, 'Babcia') RETURNING id`, [acc])).rows[0].id as string;
  const dev = (await db.query(
    `INSERT INTO app_devices(account_id, role, recipient_id, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at)
     VALUES ($1,'caregiver',$2,$3,'android','com.glucarehub.app','pairing',now(),$4,now() + interval '365 days',now(),now()) RETURNING id`,
    [acc, rec, randomUUID(), randomUUID()],
  )).rows[0].id as string;
  return { acc, rec, dev };
}
const code = (f: { acc: string; rec: string }, hash: string, used = false, dev: string | null = null) => db.query(
  `INSERT INTO app_pairing_codes(account_id, recipient_id, code_hash, created_at, expires_at, used_at, device_id) VALUES ($1,$2,$3,now(),now() + interval '1 hour',CASE WHEN $4 THEN now() END,$5)`,
  [f.acc, f.rec, hash, used, dev],
);

describe('migracja 074 z bazy sprzed niej', () => {
  it('jeden niewykorzystany kod na odbiorcę, unikalny skrót; kaskada z odbiorcą, telefon z kodu – SET NULL', async () => {
    const f = await family();
    expect(await tables()).toEqual([]);
    expect(await up074()).toEqual([FILE]);
    expect(await tables()).toEqual(['app_pairing_codes']);
    await code(f, 'h1', true, f.dev);
    await code(f, 'h2');
    await expect(code(f, 'h3')).rejects.toThrow(/app_pairing_codes_open_idx/);
    await expect(code(f, 'h1', true)).rejects.toThrow(/app_pairing_codes_hash_idx/);
    await db.query('DELETE FROM app_devices WHERE id=$1', [f.dev]);
    expect((await db.query(`SELECT device_id FROM app_pairing_codes WHERE code_hash='h1'`)).rows[0].device_id).toBeNull();
    await db.query('DELETE FROM alert_recipients WHERE id=$1', [f.rec]);
    expect((await db.query('SELECT count(*)::int AS n FROM app_pairing_codes')).rows[0].n).toBe(0);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const f = await family();
    expect(await up074()).toEqual([FILE]);
    expect(await up074()).toEqual([]);
    await code(f, 'h1');
    await db.query(SQL);
    expect((await db.query('SELECT count(*)::int AS n FROM app_pairing_codes')).rows[0].n).toBe(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` zdejmuje tabelę i indeks telefonów odbiorcy (telefony zostają); migracja nakłada się ponownie', async () => {
    const f = await family();
    await up074();
    await code(f, 'h1');
    for (const st of downStatements(SQL)) await db.query(st);
    expect(await tables()).toEqual([]);
    expect((await db.query(`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname = 'app_devices_recipient_live_idx'`)).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM app_devices WHERE id=$1', [f.dev])).rows[0].n).toBe(1);
    await db.query(SQL);
    expect(await tables()).toEqual(['app_pairing_codes']);
  });
});
