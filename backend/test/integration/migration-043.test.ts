import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 043 (kanały alarmów, P15) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 042 i prawdziwymi danymi alarmów (odbiorcy z czatami, reguły,
 * wiersze kolejki), potem runner nakłada 043. Sprawdza też, że stary kod (te same SQL-e co przed P15) działa na nowym schemacie, ograniczenia i kaskady, idempotencję
 * oraz `-- down:` z ponownym nałożeniem. Test pochodzi z przeglądu QA (qa-p15), przepisany na konwencje repozytorium.
 */
const FILE = '043_alert_channels.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t043_pre_${suffix}`;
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
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DROP|DO \$\$)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try { await migrate(pool, migrationsUpTo(42)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t043_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

async function seedBefore043() {
  await db.query(`INSERT INTO servers(id, data_region, status) VALUES ('h1', 'eu-central', 'active') ON CONFLICT DO NOTHING`);
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
  const inst = (await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'kamil','x',192,'h1','running') RETURNING id`, [account, sub])).rows[0].id as string;
  const rec = async (chat: string, name: string, enabled = true) => (await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, enabled) VALUES ($1,$2,$3,$4) RETURNING id`, [account, chat, name, enabled])).rows[0].id as string;
  const kamil = await rec('111', 'Kamil');
  const ola = await rec('222', 'Ola', false); // zablokowała bota
  // reguły: domyślne, tylko e-mail, bez żadnego kanału
  await db.query(`INSERT INTO alert_rules(instance_id, rule, enabled, telegram, email) VALUES ($1,'low',true,true,false),($1,'high',true,false,true),($1,'fast_drop',true,false,false)`, [inst]);
  // wiersze kolejki z poprzedniego wydania (jeden w trakcie ponowienia)
  const log = (await db.query(
    `INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status, attempts, delivery) VALUES ($1,'low',now(),62,true,false,'queued',1,$2::jsonb) RETURNING id`,
    [inst, JSON.stringify({ tg: { [kamil]: 'ok', [ola]: 'failed' }, names: ['Kamil'] })],
  )).rows[0].id as string;
  await db.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered','Kamil','telegram',now())`, [log]);
  await db.query(`INSERT INTO alert_events(alert_id, action, actor_name, at) VALUES ($1,'ack','Kamil',now())`, [log]);
  await db.query(`INSERT INTO telegram_link_codes(code, account_id, expires_at) VALUES ('abcdefgh1234', $1, now() + interval '1 hour')`, [account]);
  return { account, inst, kamil, ola, log };
}
const up043 = () => migrate(db, migrationsUpTo(43));

describe('migracja 043 z 042', () => {
  it('przenosi czaty do alert_channels, nie rusza danych, domyślnie nie ożywia reguł bez kanału, stary kod (te same SQL-e co w main) działa na nowym schemacie', async () => {
    const s = await seedBefore043();
    expect(await up043()).toEqual([FILE]);
    // czaty -> kanały (Ola zostaje wyłączona jako odbiorca)
    const ch = (await db.query(`SELECT r.name, c.kind, c.address, c.enabled, c.failed_at FROM alert_channels c JOIN alert_recipients r ON r.id=c.recipient_id ORDER BY r.name`)).rows;
    expect(ch).toEqual([{ name: 'Kamil', kind: 'telegram', address: '111', enabled: true, failed_at: null }, { name: 'Ola', kind: 'telegram', address: '222', enabled: true, failed_at: null }]);
    expect((await db.query(`SELECT name, enabled, chat_id, is_owner, locale, units FROM alert_recipients ORDER BY name`)).rows).toEqual([
      { name: 'Kamil', enabled: true, chat_id: '111', is_owner: false, locale: null, units: null },
      { name: 'Ola', enabled: false, chat_id: '222', is_owner: false, locale: null, units: null },
    ]);
    // reguły: bez kanału -> sms/push false; reszta NULL (domyślne z kodu)
    expect((await db.query(`SELECT rule, telegram, email, sms, push FROM alert_rules ORDER BY rule`)).rows).toEqual([
      { rule: 'fast_drop', telegram: false, email: false, sms: false, push: false },
      { rule: 'high', telegram: false, email: true, sms: null, push: null },
      { rule: 'low', telegram: true, email: false, sms: null, push: null },
    ]);
    // wiersze kolejki: kolumny sms/push false, dane bez zmian
    const row = (await db.query(`SELECT status, attempts, telegram, email, sms, push, delivery FROM alert_log WHERE id=$1`, [s.log])).rows[0];
    expect(row).toMatchObject({ status: 'queued', attempts: 1, telegram: true, email: false, sms: false, push: false });
    expect(row.delivery.tg[s.kamil]).toBe('ok');
    expect((await db.query(`SELECT action, channel, via FROM alert_events ORDER BY id`)).rows).toEqual([{ action: 'delivered', channel: 'telegram', via: null }, { action: 'ack', channel: null, via: null }]);
    expect((await db.query(`SELECT recipient_id FROM telegram_link_codes`)).rows).toEqual([{ recipient_id: null }]);
    // SQL starego kodu (alerts.ts z main) na nowym schemacie
    await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name) VALUES ($1,'333','Babcia') ON CONFLICT (account_id, chat_id) DO UPDATE SET enabled=true`, [s.account]);
    await db.query(`INSERT INTO alert_log(instance_id, rule, at, value, telegram, email, status) VALUES ($1,'urgent_low',now(),50,true,false,'queued')`, [s.inst]);
    await db.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered','Babcia','email',now())`, [s.log]);
    await db.query(`INSERT INTO alert_events(alert_id, action, actor_name, at) VALUES ($1,'snooze','Babcia',now())`, [s.log]);
    await db.query(`DELETE FROM alert_recipients WHERE chat_id='333'`);
    // CHECK: kanał sms/push w zdarzeniu 'delivered' dozwolony, 'ack' z kanałem nie
    await expect(db.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'ack','X','sms',now())`, [s.log])).rejects.toMatchObject({ code: '23514' });
    await db.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered','X','sms',now())`, [s.log]);
  });

  it('indeksy i ograniczenia: jeden właściciel na konto, jeden kanał na (odbiorca, rodzaj, adres), kaskady', async () => {
    const s = await seedBefore043();
    await up043();
    const owner = async () => db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, is_owner) VALUES ($1, NULL, 'Wł', true)`, [s.account]);
    await owner();
    await expect(owner()).rejects.toMatchObject({ code: '23505' });
    await expect(db.query(`INSERT INTO alert_channels(recipient_id, kind, address) VALUES ($1,'telegram','111')`, [s.kamil])).rejects.toMatchObject({ code: '23505' });
    await expect(db.query(`INSERT INTO alert_channels(recipient_id, kind, address) VALUES ($1,'fax','1')`, [s.kamil])).rejects.toMatchObject({ code: '23514' });
    await db.query(`INSERT INTO alert_deliveries(alert_id, account_id, recipient_id, channel_id, kind, recipient_name, status, at, updated_at) VALUES ($1,$2,$3,(SELECT id FROM alert_channels LIMIT 1),'telegram','Kamil','sent',now(),now())`, [s.log, s.account, s.kamil]);
    await db.query(`INSERT INTO alert_followups(alert_id, action, actor_name, at) VALUES ($1,'ack','Kamil',now())`, [s.log]);
    // usunięcie alarmu (retencja) kasuje doręczenia i następstwa; usunięcie odbiorcy kasuje kanały i zostawia doręczenia z recipient_id NULL
    await db.query(`DELETE FROM alert_recipients WHERE id=$1`, [s.kamil]);
    expect((await db.query(`SELECT recipient_id, channel_id FROM alert_deliveries`)).rows).toEqual([{ recipient_id: null, channel_id: null }]);
    await db.query(`DELETE FROM alert_log WHERE id=$1`, [s.log]);
    expect((await db.query(`SELECT count(*)::int AS n FROM alert_deliveries`)).rows[0].n).toBe(0);
    expect((await db.query(`SELECT count(*)::int AS n FROM alert_followups`)).rows[0].n).toBe(0);
  });

  it('runner zapisuje ją raz; ponowne wykonanie SQL jest idempotentne (nie dubluje kanałów, nie psuje danych)', async () => {
    const s = await seedBefore043();
    expect(await up043()).toEqual([FILE]);
    expect(await up043()).toEqual([]);
    const before = (await db.query(`SELECT count(*)::int AS n FROM alert_channels`)).rows[0].n;
    await db.query(SQL); // drugi raz, jak po częściowo nieudanym przebiegu
    expect((await db.query(`SELECT count(*)::int AS n FROM alert_channels`)).rows[0].n).toBe(before);
    expect((await db.query(`SELECT sms, push FROM alert_rules WHERE rule='fast_drop'`)).rows).toEqual([{ sms: false, push: false }]);
    expect((await db.query(`SELECT status FROM alert_log WHERE id=$1`, [s.log])).rows).toEqual([{ status: 'queued' }]);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` cofa schemat do stanu 042 (poza chat_id NOT NULL: ręcznie), a ponowne nałożenie 043 działa', async () => {
    const s = await seedBefore043();
    await up043();
    const stmts = downStatements(SQL);
    expect(stmts.length).toBeGreaterThan(10);
    // `alert_recipients.locale` należy też do 041 (model locale: ta sama kolumna, jej kod z niej korzysta): jej zdjęcie to warunkowy blok DO, który przy wdrożonej 041 niczego nie robi,
    // więc mechaniczne wykonanie WSZYSTKICH wierszy (jak tu albo w skrypcie) nie zdejmuje kolumny 041 (QA R2 / E; obie kolejności i oba `-- down:`: migration-041-043.test.ts)
    expect(stmts.filter((st) => /DROP COLUMN IF EXISTS locale\b/.test(st))).toEqual([expect.stringMatching(/^DO \$\$ BEGIN IF NOT EXISTS .* locale_format/)]);
    // odbiorcy bez Telegrama wymagają ręcznego sprzątania przed SET NOT NULL – tu ich nie ma
    for (const st of stmts) await db.query(st);
    await db.query('ALTER TABLE alert_recipients ALTER COLUMN chat_id SET NOT NULL');
    // kolumny dodane przez 043 zniknęły; `locale` (041) zostaje na odbiorcach i w kodach linków
    const cols = (await db.query(`SELECT table_name, column_name FROM information_schema.columns WHERE (table_name, column_name) IN (('alert_recipients','units'),('alert_recipients','is_owner'),('alert_rules','sms'),('alert_rules','push'),('alert_log','sms'),('alert_log','push'),('alert_events','via'),('telegram_link_codes','recipient_id'))`)).rows;
    expect(cols).toEqual([]);
    expect((await db.query(`SELECT table_name FROM information_schema.columns WHERE column_name = 'locale' AND table_name IN ('alert_recipients', 'telegram_link_codes') ORDER BY table_name`)).rows).toEqual([{ table_name: 'alert_recipients' }, { table_name: 'telegram_link_codes' }]);
    expect((await db.query(`SELECT to_regclass('alert_channels') AS a, to_regclass('alert_deliveries') AS b, to_regclass('sms_inbound') AS c, to_regclass('alert_followups') AS d`)).rows[0]).toEqual({ a: null, b: null, c: null, d: null });
    // dane starego wydania nietknięte; stary CHECK z 027 wrócił
    expect((await db.query(`SELECT count(*)::int AS n FROM alert_recipients`)).rows[0].n).toBe(2);
    await expect(db.query(`INSERT INTO alert_events(alert_id, action, actor_name, channel, at) VALUES ($1,'delivered','X','sms',now())`, [s.log])).rejects.toMatchObject({ code: '23514' });
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up043()).toEqual([FILE]);
    expect((await db.query(`SELECT count(*)::int AS n FROM alert_channels`)).rows[0].n).toBe(2);
  });
});
