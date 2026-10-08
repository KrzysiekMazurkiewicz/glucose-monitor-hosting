import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 056 (potwierdzanie kanałów odbiorców, AUD-006) nałożona tak, jak dostanie ją produkcja: baza z migracjami sprzed niej, odbiorcy z niepotwierdzonym
 * e-mailem i SMS-em, kanał z adresem potwierdzonego konta i Telegram. Niepotwierdzone e-mail / SMS dostają okres przejściowy (verify_grace – alarmy idą dalej),
 * adres konta jest potwierdzony od razu, Telegram bez zmian; ponowne wykonanie SQL nie daje okresu przejściowego kanałom dodanym później; `-- down:` z ponownym nałożeniem.
 */
const FILE = '056_alert_channel_verification.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t056_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(55)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t056_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const cols = async () => (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name='alert_channels' AND table_schema='public' ORDER BY column_name`)).rows.map((r) => r.column_name as string);
const tables = async () => (await db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)).rows.map((r) => r.table_name as string);

async function seedBefore056() {
  const account = (await db.query(`INSERT INTO accounts(email, email_verified_at) VALUES ('Owner@Example.test', now()) RETURNING id`)).rows[0].id as string;
  const rec = async (name: string) => (await db.query(`INSERT INTO alert_recipients(account_id, name, enabled) VALUES ($1,$2,true) RETURNING id`, [account, name])).rows[0].id as string;
  const ch = async (recipient: string, kind: string, address: string, verified: boolean) =>
    (await db.query(`INSERT INTO alert_channels(recipient_id, kind, address, verified_at) VALUES ($1,$2,$3,$4) RETURNING id`, [recipient, kind, address, verified ? new Date('2026-09-01T00:00:00Z') : null])).rows[0].id as string;
  const babcia = await rec('Babcia');
  const ola = await rec('Ola');
  const ja = await rec('Ja');
  return {
    babciaEmail: await ch(babcia, 'email', 'babcia@example.test', false),
    babciaTelegram: await ch(babcia, 'telegram', '111', true),
    olaSms: await ch(ola, 'sms', '+48600100200', false),
    jaEmail: await ch(ja, 'email', 'owner@example.test', false),
    ja,
  };
}
const channel = async (id: string) => (await db.query('SELECT verified_at, verify_grace, verify_sent_at, verify_deadline, unsubscribed_at, enabled FROM alert_channels WHERE id=$1', [id])).rows[0];
const up056 = () => migrate(db, migrationsUpTo(56));

describe('migracja 056 z poprzednich', () => {
  it('niepotwierdzony e-mail i SMS: okres przejściowy (alarmy dalej, bez prośby i terminu); adres potwierdzonego konta potwierdzony od razu; Telegram bez zmian', async () => {
    const s = await seedBefore056();
    const before = await cols();
    expect(await up056()).toEqual([FILE]);
    expect((await cols()).filter((c) => !before.includes(c))).toEqual(['unsubscribed_at', 'verify_deadline', 'verify_grace', 'verify_sent_at']);
    expect(await tables()).toContain('alert_channel_verifications');
    for (const id of [s.babciaEmail, s.olaSms]) expect(await channel(id)).toEqual({ verified_at: null, verify_grace: true, verify_sent_at: null, verify_deadline: null, unsubscribed_at: null, enabled: true });
    const ja = await channel(s.jaEmail);
    expect(ja.verified_at).toBeInstanceOf(Date);
    expect(ja.verify_grace).toBe(false);
    expect(await channel(s.babciaTelegram)).toMatchObject({ verified_at: new Date('2026-09-01T00:00:00Z'), verify_grace: false });
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie daje okresu przejściowego kanałom dodanym później; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const s = await seedBefore056();
    expect(await up056()).toEqual([FILE]);
    expect(await up056()).toEqual([]);
    const later = (await db.query(`INSERT INTO alert_channels(recipient_id, kind, address) VALUES ($1,'sms','+48600100300') RETURNING id`, [s.ja])).rows[0].id as string;
    await db.query(SQL);
    expect(await channel(later)).toMatchObject({ verified_at: null, verify_grace: false });
    expect((await channel(s.babciaEmail)).verify_grace).toBe(true);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa kolumny, tabelę i indeks, a migracja nakłada się ponownie', async () => {
    await seedBefore056();
    const before = await cols();
    await up056();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual([
      'DROP INDEX IF EXISTS email_outbox_alert_to_idx;',
      'DROP TABLE IF EXISTS alert_channel_verifications;',
      'ALTER TABLE alert_channels DROP COLUMN IF EXISTS unsubscribed_at;',
      'ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_deadline;',
      'ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_sent_at;',
      'ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_grace;',
    ]);
    for (const st of stmts) await db.query(st);
    expect(await cols()).toEqual(before);
    expect(await tables()).not.toContain('alert_channel_verifications');
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up056()).toEqual([FILE]);
    expect(await cols()).toContain('verify_grace');
  });
});
