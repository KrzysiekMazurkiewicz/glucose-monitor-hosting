import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 045 (klucz obcy alert_state.routed_to, AUD-005) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 044, epizod skierowany do osoby
 * na dyżurze, którą potem usunięto (wiszące routed_to – stan, który dziś blokuje alarmy), drugi epizod z żywą osobą. Runner nakłada 045.
 */
const FILE = '045_alert_state_routed_fk.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t045_pre_${suffix}`;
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
const fk = async () => (await db.query(`SELECT confdeltype FROM pg_constraint WHERE conname='alert_state_routed_to_fkey' AND conrelid='alert_state'::regclass`)).rows;

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(44)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t045_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

async function seedBefore045() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'kamil','x',192,'h1','running') RETURNING id`, [account, sub])).rows[0].id as string;
  const rec = async (chat: string, name: string) => (await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, enabled) VALUES ($1,$2,$3,true) RETURNING id`, [account, chat, name])).rows[0].id as string;
  const ola = await rec('111', 'Ola');
  const tata = await rec('222', 'Tata');
  await db.query(`INSERT INTO alert_state(instance_id, rule, since, routed_to) VALUES ($1,'low',now(),$2),($1,'high',now(),$3),($1,'loop_stale',now(),NULL)`, [inst, ola, tata]);
  await db.query(`INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, only_recipient) VALUES ($1,'low',now(),62,true,false,'sent',$2)`, [inst, ola]);
  // Ola usunięta w trakcie epizodu (dziś: /stop albo panel) – alert_log.only_recipient wyzerowany kluczem obcym, alert_state.routed_to wisi
  await db.query('DELETE FROM alert_recipients WHERE id=$1', [ola]);
  return { inst, ola, tata };
}
const up045 = () => migrate(db, migrationsUpTo(45));
const routed = async (inst: string) => Object.fromEntries((await db.query(`SELECT rule, routed_to FROM alert_state WHERE instance_id=$1`, [inst])).rows.map((r) => [r.rule, r.routed_to]));

describe('migracja 045 z 044', () => {
  it('zeruje tylko wiszące routed_to, dodaje klucz obcy ON DELETE SET NULL; reszta epizodów bez zmian', async () => {
    const s = await seedBefore045();
    expect(await routed(s.inst)).toEqual({ low: s.ola, high: s.tata, loop_stale: null });
    expect(await up045()).toEqual([FILE]);
    expect(await routed(s.inst)).toEqual({ low: null, high: s.tata, loop_stale: null });
    expect(await fk()).toEqual([{ confdeltype: 'n' }]); // n = SET NULL
    // klucz obcy działa: nieistniejący odbiorca odrzucony, usunięcie żywego zeruje wskazanie zamiast zostawiać je wiszące
    await expect(db.query(`UPDATE alert_state SET routed_to=$2 WHERE instance_id=$1 AND rule='low'`, [s.inst, randomUUID()])).rejects.toMatchObject({ code: '23503' });
    await db.query('DELETE FROM alert_recipients WHERE id=$1', [s.tata]);
    expect(await routed(s.inst)).toEqual({ low: null, high: null, loop_stale: null });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL jest nieszkodliwe; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    expect(await up045()).toEqual([FILE]);
    expect(await up045()).toEqual([]);
    await db.query(SQL);
    expect(await fk()).toHaveLength(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` zdejmuje ograniczenie, a migracja nakłada się ponownie', async () => {
    await seedBefore045();
    await up045();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['ALTER TABLE alert_state DROP CONSTRAINT IF EXISTS alert_state_routed_to_fkey;']);
    for (const st of stmts) await db.query(st);
    expect(await fk()).toEqual([]);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up045()).toEqual([FILE]);
    expect(await fk()).toHaveLength(1);
  });
});
