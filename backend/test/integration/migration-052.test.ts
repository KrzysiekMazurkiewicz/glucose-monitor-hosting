import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 052 (alert_followups.action += 'resolved', AUD-065) nałożona tak, jak dostanie ją produkcja: baza z migracjami sprzed 052 i jedno
 * następstwo „Zajmuję się” w kolejce. Po migracji kolejka przyjmuje `resolved` (koniec epizodu), dalej odrzuca nieznane akcje, stary wiersz
 * zostaje; ponowne wykonanie SQL nic nie psuje; `-- down:` z ponownym nałożeniem.
 */
const FILE = '052_alert_followups_resolved.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t052_pre_${suffix}`;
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
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|DELETE|DROP)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(51)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t052_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

async function seedBefore052() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'kamil','x',192,'h1','running') RETURNING id`, [account, sub])).rows[0].id as string;
  const alert = (await db.query(`INSERT INTO alert_log(instance_id, rule, at, telegram, email, status) VALUES ($1,'low','2026-10-07T03:00:00Z',true,false,'sent') RETURNING id`, [inst])).rows[0].id as string;
  await db.query(`INSERT INTO alert_followups(alert_id, action, actor_name, notify, at) VALUES ($1,'ack','Tata',true,'2026-10-07T03:05:00Z')`, [alert]);
  return { alert };
}
const followup = (alert: string, action: string) => db.query(`INSERT INTO alert_followups(alert_id, action, actor_name, notify, at) VALUES ($1,$2,'',false,'2026-10-07T03:40:00Z')`, [alert, action]);
const actions = async () => (await db.query('SELECT action, actor_name FROM alert_followups ORDER BY id')).rows;
const up052 = () => migrate(db, migrationsUpTo(52));

describe('migracja 052 z 051', () => {
  it('kolejka następstw przyjmuje `resolved`, dalej odrzuca nieznane akcje; wiersz w kolejce zostaje', async () => {
    const s = await seedBefore052();
    await expect(followup(s.alert, 'resolved')).rejects.toMatchObject({ code: '23514' });
    expect(await up052()).toEqual([FILE]);
    await followup(s.alert, 'resolved');
    await expect(followup(s.alert, 'bogus')).rejects.toMatchObject({ code: '23514' });
    expect(await actions()).toEqual([{ action: 'ack', actor_name: 'Tata' }, { action: 'resolved', actor_name: '' }]);
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nic nie psuje; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore052();
    expect(await up052()).toEqual([FILE]);
    expect(await up052()).toEqual([]);
    await followup(s.alert, 'resolved');
    await db.query(SQL);
    await expect(followup(s.alert, 'bogus')).rejects.toMatchObject({ code: '23514' });
    expect((await actions()).map((r) => r.action)).toEqual(['ack', 'resolved']);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa wiersze `resolved` i wraca do starej listy akcji, a migracja nakłada się ponownie', async () => {
    const s = await seedBefore052();
    await up052();
    await followup(s.alert, 'resolved');
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      `DELETE FROM alert_followups WHERE action = 'resolved';`,
      'ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;',
      `ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo'));`,
    ]);
    for (const st of stmts) await db.query(st);
    expect((await actions()).map((r) => r.action)).toEqual(['ack']);
    await expect(followup(s.alert, 'resolved')).rejects.toMatchObject({ code: '23514' });
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up052()).toEqual([FILE]);
    await followup(s.alert, 'resolved');
  });
});
