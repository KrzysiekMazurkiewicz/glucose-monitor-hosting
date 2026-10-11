import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 073 (SMS zapasowy, B11) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 072, konto i doręczenie alarmu. Konta dostają
 * sms_fallback_min = 3, doręczenia przyjmują status `waiting` z `due_at`; ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '073_sms_fallback.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t073_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(72)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t073_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const up073 = () => migrate(db, migrationsUpTo(73));
const account = async () => (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ($1, 'x') RETURNING id`, [`owner-${randomUUID()}@example.test`])).rows[0].id as string;
const columns = async () => ((await db.query(
  `SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE (table_name, column_name) IN (('accounts','sms_fallback_min'),('alert_deliveries','due_at')) ORDER BY 1`,
)).rows as { c: string }[]).map((r) => r.c);
/** alarm w alert_log (do kluczy obcych następstw i zdarzeń): instancja konta, reguła low */
async function alarm(accountId: string): Promise<string> {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const sub = (await db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [accountId],
  )).rows[0].id as string;
  const inst = (await db.query(
    `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,'h1','running') RETURNING id`,
    [accountId, sub, `z${randomUUID().replace(/-/g, '').slice(0, 10)}`],
  )).rows[0].id as string;
  return (await db.query(
    `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'low',now(),62,true,false,'sent') RETURNING id`, [inst],
  )).rows[0].id as string;
}
/** doręczenie SMS; `dueAt` tylko po migracji (kolumna z 073) */
const delivery = (alertId: string, accountId: string, status: string, dueAt?: Date) => dueAt
  ? db.query(`INSERT INTO alert_deliveries(alert_id, account_id, kind, recipient_name, status, at, updated_at, due_at) VALUES ($1,$2,'sms','Anna',$3,now(),now(),$4)`, [alertId, accountId, status, dueAt])
  : db.query(`INSERT INTO alert_deliveries(alert_id, account_id, kind, recipient_name, status, at, updated_at) VALUES ($1,$2,'sms','Anna',$3,now(),now())`, [alertId, accountId, status]);

describe('migracja 073 z bazy sprzed niej', () => {
  it('konta dostają 3 min, doręczenia przyjmują `waiting` z `due_at` dopiero po niej; zła liczba minut odrzucona', async () => {
    const acc = await account();
    const id = await alarm(acc);
    await delivery(id, acc, 'sent');
    await expect(delivery(id, acc, 'waiting')).rejects.toThrow(/alert_deliveries_status_check/);
    expect(await columns()).toEqual([]);
    expect(await up073()).toEqual([FILE]);
    expect(await columns()).toEqual(['accounts.sms_fallback_min', 'alert_deliveries.due_at']);
    expect((await db.query('SELECT sms_fallback_min FROM accounts WHERE id=$1', [acc])).rows[0].sms_fallback_min).toBe(3);
    await delivery(id, acc, 'waiting', new Date());
    await expect(db.query('UPDATE accounts SET sms_fallback_min=31 WHERE id=$1', [acc])).rejects.toThrow(/accounts_sms_fallback_min_check/);
    await db.query('UPDATE accounts SET sms_fallback_min=0 WHERE id=$1', [acc]);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up073()).toEqual([FILE]);
    expect(await up073()).toEqual([]);
    await db.query('UPDATE accounts SET sms_fallback_min=10 WHERE id=$1', [acc]);
    await db.query(SQL);
    expect((await db.query('SELECT sms_fallback_min FROM accounts WHERE id=$1', [acc])).rows[0].sms_fallback_min).toBe(10);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` zamienia czekające SMS-y na pominięte, przywraca CHECK i zdejmuje kolumny; migracja nakłada się ponownie', async () => {
    const acc = await account();
    const id = await alarm(acc);
    await up073();
    await delivery(id, acc, 'waiting', new Date());
    const stmts = downStatements(SQL);
    expect(stmts[0]).toBe(`UPDATE alert_deliveries SET status = 'skipped', error = 'fallback_rollback' WHERE status = 'waiting';`);
    for (const st of stmts) await db.query(st);
    expect((await db.query('SELECT status, error FROM alert_deliveries')).rows).toEqual([{ status: 'skipped', error: 'fallback_rollback' }]);
    await expect(delivery(id, acc, 'waiting')).rejects.toThrow(/alert_deliveries_status_check/);
    expect(await columns()).toEqual([]);
    await db.query(SQL);
    expect(await columns()).toEqual(['accounts.sms_fallback_min', 'alert_deliveries.due_at']);
  });
});
