import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 069 (app_devices: telefony z aplikacją mobilną, plan-mobile.md B3a) nałożona tak, jak dostanie ją produkcja: baza z migracjami sprzed niej
 * i konto. Nowa tabela, CHECK roli i odbiorcy, jedna żywa sesja na instalację aplikacji, ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '069_app_devices.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t069_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(68)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t069_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const tableExists = async () => (await db.query(`SELECT to_regclass('public.app_devices') IS NOT NULL AS ok`)).rows[0].ok as boolean;
const up069 = () => migrate(db, migrationsUpTo(69));
const account = async () => (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ('owner@example.test', 'x') RETURNING id`)).rows[0].id as string;

async function insertDevice(accountId: string, o: { install?: string; role?: string; recipient?: string | null; hash?: string } = {}) {
  return db.query(
    `INSERT INTO app_devices(account_id, role, recipient_id, install_id, platform, app_id, auth_method, authenticated_at, refresh_hash, refresh_expires_at, created_at, last_seen_at)
     VALUES ($1,$2,$3,$4,'android','com.glucarehub.app','pwd',now(),$5,now() + interval '90 days',now(),now()) RETURNING id`,
    [accountId, o.role ?? 'owner', o.recipient ?? null, o.install ?? randomUUID(), o.hash ?? randomUUID()],
  );
}

describe('migracja 069 z bazy sprzed niej', () => {
  it('tworzy app_devices; CHECK pilnuje roli, platformy i odbiorcy; jedna żywa sesja na instalację', async () => {
    const acc = await account();
    expect(await tableExists()).toBe(false);
    expect(await up069()).toEqual([FILE]);
    expect(await tableExists()).toBe(true);
    const install = randomUUID();
    await insertDevice(acc, { install });
    await expect(insertDevice(acc, { install })).rejects.toMatchObject({ code: '23505' }); // druga żywa sesja tej instalacji
    await db.query('UPDATE app_devices SET revoked_at=now() WHERE install_id=$1', [install]);
    await insertDevice(acc, { install }); // po odłączeniu wolno
    await expect(insertDevice(acc, { role: 'caregiver' })).rejects.toMatchObject({ code: '23514' }); // opiekun bez odbiorcy
    await expect(insertDevice(acc, { role: 'admin' })).rejects.toMatchObject({ code: '23514' });
    await expect(db.query(`UPDATE app_devices SET platform='web'`)).rejects.toMatchObject({ code: '23514' });
    const hash = randomUUID();
    await insertDevice(acc, { hash });
    await expect(insertDevice(acc, { hash })).rejects.toMatchObject({ code: '23505' }); // skrót tokenu odświeżania unikalny
  });

  it('usunięcie konta usuwa jego telefony (ON DELETE CASCADE)', async () => {
    const acc = await account();
    await up069();
    await insertDevice(acc);
    await db.query('DELETE FROM accounts WHERE id=$1', [acc]);
    expect((await db.query('SELECT count(*)::int AS n FROM app_devices')).rows[0].n).toBe(0);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up069()).toEqual([FILE]);
    expect(await up069()).toEqual([]);
    await insertDevice(acc);
    await db.query(SQL);
    expect((await db.query('SELECT count(*)::int AS n FROM app_devices')).rows[0].n).toBe(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa tabelę, a migracja nakłada się ponownie', async () => {
    await up069();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['DROP TABLE IF EXISTS app_devices;']);
    for (const st of stmts) await db.query(st);
    expect(await tableExists()).toBe(false);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]).catch(() => undefined);
    await db.query(SQL);
    expect(await tableExists()).toBe(true);
  });
});
