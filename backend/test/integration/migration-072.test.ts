import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 072 („Wycisz ten alarm” i przełącznik zmian alarmów z aplikacji) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 071,
 * konto i następstwo akcji. CHECK następstw przyjmuje `mute`, alert_events przyjmuje `mute` już przed nią (043 zdjęła CHECK akcji), kolumna
 * accounts.app_alerts_edit dostaje true dla istniejących kont; ponowne wykonanie bez zmian, `-- down:` i ponowne nałożenie.
 */
const FILE = '072_alert_mute_app_edit.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t072_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(71)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t072_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const up072 = () => migrate(db, migrationsUpTo(72));
const account = async () => (await db.query(`INSERT INTO accounts(email, password_hash) VALUES ($1, 'x') RETURNING id`, [`owner-${randomUUID()}@example.test`])).rows[0].id as string;
const hasColumn = async () => (await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name='accounts' AND column_name='app_alerts_edit'`)).rowCount === 1;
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
const followup = (alertId: string, action: string) =>
  db.query(`INSERT INTO alert_followups(alert_id, action, actor_name, at) VALUES ($1,$2,'Anna',now()) RETURNING id`, [alertId, action]);
const muteEvent = (alertId: string) => db.query(`INSERT INTO alert_events(alert_id, action, actor_name, at, via) VALUES ($1,'mute','Anna',now(),'push')`, [alertId]);

describe('migracja 072 z bazy sprzed niej', () => {
  it('następstwa przyjmują `mute` dopiero po niej; zdarzenia `mute` przyjmowały już wcześniej; istniejące konta mają app_alerts_edit = true', async () => {
    const acc = await account();
    const id = await alarm(acc);
    await expect(followup(id, 'mute')).rejects.toThrow(/alert_followups_action_check/);
    await muteEvent(id);
    expect(await hasColumn()).toBe(false);
    expect(await up072()).toEqual([FILE]);
    await followup(id, 'mute');
    await expect(followup(id, 'other')).rejects.toThrow(/alert_followups_action_check/);
    expect((await db.query('SELECT app_alerts_edit FROM accounts WHERE id=$1', [acc])).rows[0].app_alerts_edit).toBe(true);
    const later = await account();
    expect((await db.query('SELECT app_alerts_edit FROM accounts WHERE id=$1', [later])).rows[0].app_alerts_edit).toBe(true);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie zmienia danych; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const acc = await account();
    expect(await up072()).toEqual([FILE]);
    expect(await up072()).toEqual([]);
    await db.query('UPDATE accounts SET app_alerts_edit=false WHERE id=$1', [acc]);
    await db.query(SQL);
    expect((await db.query('SELECT app_alerts_edit FROM accounts WHERE id=$1', [acc])).rows[0].app_alerts_edit).toBe(false);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` kasuje następstwa `mute`, przywraca CHECK i zdejmuje kolumnę; migracja nakłada się ponownie', async () => {
    const acc = await account();
    const id = await alarm(acc);
    await up072();
    await followup(id, 'mute');
    await followup(id, 'ack');
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      `DELETE FROM alert_followups WHERE action = 'mute';`,
      'ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;',
      `ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo', 'resolved'));`,
      'ALTER TABLE accounts DROP COLUMN IF EXISTS app_alerts_edit;',
    ]);
    for (const st of stmts) await db.query(st);
    expect((await db.query('SELECT action FROM alert_followups ORDER BY id')).rows).toEqual([{ action: 'ack' }]);
    await expect(followup(id, 'mute')).rejects.toThrow(/alert_followups_action_check/);
    expect(await hasColumn()).toBe(false);
    await db.query(SQL);
    await followup(id, 'mute');
    expect(await hasColumn()).toBe(true);
  });
});
