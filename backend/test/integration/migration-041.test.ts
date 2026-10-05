import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/**
 * Migration 041 (the locale model: account language and formats, recipients, links, cards) applied the way production gets it: a database that already
 * has migration 042 (push subscriptions) but not 041, with accounts, recipients, links and cards in it. The runner records names, so 041 after 042 is
 * applied in its turn. Also: an empty database, the checks, re-running, the `-- down:` block, and both orders against the migration of the alarm channels
 * (043 on the branch claude/p15-integration), which adds alert_recipients.locale as well.
 */
const FILE = '041_locale_model.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');

let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t041_pre_${suffix}`; // migrations 001-042 without 041 and the plan catalog, cloned for every test
let dbName = '';
let db: pg.Pool;
const dirs: string[] = [];

const urlOf = (name: string) => adminUrl.replace(/\/[^/]*$/, `/${name}`);

async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

/** A copy of the migrations directory with the files numbered 001-042; 041 only when asked for: the runner applies exactly those files. */
function migrationsDir(withLocale: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  dirs.push(dir);
  for (const f of readdirSync(MIGRATIONS_DIR)) {
    if (f.endsWith('.sql') && Number(f.slice(0, 3)) <= 42 && (withLocale || f !== FILE)) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  }
  return dir;
}

/** Lines after the `-- down:` marker of a migration, as statements (the runner does not execute them). A one-line conditional `DO $$ … $$;` counts as a statement. */
function downStatements(sql: string): string[] {
  const lines = sql.split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  if (at < 0) return [];
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DROP|DO \$\$)/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}

/**
 * The statements of 043_alert_channels (branch claude/p15-integration) that touch the tables 041 touches, copied: not the whole migration.
 * It makes the recipient a person (chat_id may be NULL) and adds `locale` (NULL = the locale of the account), a unit and the owner flag.
 */
const P15_043 = `
  ALTER TABLE alert_recipients ALTER COLUMN chat_id DROP NOT NULL;
  ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale text;
  ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS units text;
  ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS is_owner boolean NOT NULL DEFAULT false;
  ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_units_chk;
  ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_units_chk CHECK (units IS NULL OR units IN ('mg/dl', 'mmol'));
  CREATE UNIQUE INDEX IF NOT EXISTS alert_recipients_one_owner_idx ON alert_recipients (account_id) WHERE is_owner;
  ALTER TABLE telegram_link_codes ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES alert_recipients(id) ON DELETE CASCADE;
`;

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try {
    await migrate(pool, migrationsDir(false));
    await seedPlans(pool);
  } finally {
    await pool.end();
  }
});

beforeEach(async () => {
  dbName = `t041_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  await adminQuery(`CREATE DATABASE ${dbName} TEMPLATE ${TEMPLATE}`);
  db = new pg.Pool({ connectionString: urlOf(dbName), max: 5 });
});

afterEach(async () => {
  db.on('error', () => {}); // DROP ... WITH (FORCE) can hit a connection that is closing (57P01)
  await db.end();
  await adminQuery(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
});

afterAll(async () => {
  await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`);
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const upTo041 = () => migrate(db, migrationsDir(true));
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];

/** The state before 041: three accounts (en, pl, de), a person with two recipients, an invitation, a share link, a school card and two ICE cards. */
async function seedBefore041() {
  const account = async (email: string, locale: string) => (await db.query(`INSERT INTO accounts(email, locale, timezone) VALUES ($1,$2,'Europe/Warsaw') RETURNING id`, [email, locale])).rows[0].id as string;
  const pl = await account('pl@example.test', 'pl');
  await account('en@example.test', 'en');
  await account('de@example.test', 'de');
  await db.query(`INSERT INTO servers(id, data_region) VALUES ('qnap-test-1', 'eu-central') ON CONFLICT DO NOTHING`);
  const instance = async (subdomain: string) => {
    const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [pl])).rows[0].id as string;
    return (await db.query(
      `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,'qnap-test-1','running') RETURNING id`,
      [pl, sub, subdomain],
    )).rows[0].id as string;
  };
  const first = await instance('first');
  const second = await instance('second');
  await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name) VALUES ($1,'chat-1','Anna'), ($1,'chat-2','Basia')`, [pl]);
  await db.query(`INSERT INTO telegram_link_codes(code, account_id, expires_at) VALUES ('code-1', $1, now() + interval '1 hour')`, [pl]);
  await db.query(
    `INSERT INTO share_links(account_id, instance_id, label, scope, token_hash, token_enc, created_at) VALUES ($1,$2,'Grandma','now','hash-1','enc-1', now())`,
    [pl, first],
  );
  await db.query(`INSERT INTO school_cards(instance_id) VALUES ($1)`, [first]);
  await db.query(`INSERT INTO ice_cards(instance_id, lang) VALUES ($1,'pl'), ($2,'en')`, [first, second]);
  return { account: pl, first, second };
}

const accountsNow = async () => (await db.query(`SELECT email, locale, timezone FROM accounts ORDER BY email COLLATE "C"`)).rows;
const recipientsNow = async () => (await db.query(`SELECT name, chat_id, enabled FROM alert_recipients ORDER BY name`)).rows;

/** The statement must fail with this SQLSTATE (23514 check) and, when given, name this constraint. */
async function rejected(sql: string, params: unknown[], constraint?: string): Promise<void> {
  await expect(db.query(sql, params), sql).rejects.toMatchObject({ code: '23514', ...(constraint ? { constraint } : {}) });
}

/** Everything migration 041 creates, as it appears in the catalog. */
async function shape() {
  const names = async (sql: string) => (await db.query(sql)).rows.map((r) => r.n as string);
  return {
    columns: await names(`SELECT table_name || '.' || column_name AS n FROM information_schema.columns WHERE table_schema='public'
      AND ((table_name='accounts' AND column_name IN ('locale_format','locale_source')) OR (table_name='alert_recipients' AND column_name IN ('locale','locale_format','time_zone'))
        OR (table_name IN ('telegram_link_codes','share_links','school_cards') AND column_name='locale')) ORDER BY 1`),
    constraints: await names(`SELECT conname AS n FROM pg_constraint WHERE conname IN ('accounts_locale_fmt','accounts_locale_format_chk','accounts_locale_source_chk','alert_recipients_locale_fmt',
      'alert_recipients_locale_format_chk','alert_recipients_time_zone_chk','telegram_link_codes_locale_fmt','share_links_locale_fmt','school_cards_locale_fmt') ORDER BY 1`),
    iceLang: (await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid='ice_cards'::regclass AND conname='ice_cards_lang_check'`)).d as string,
  };
}
const APPLIED = {
  columns: ['accounts.locale_format', 'accounts.locale_source', 'alert_recipients.locale', 'alert_recipients.locale_format', 'alert_recipients.time_zone', 'school_cards.locale', 'share_links.locale', 'telegram_link_codes.locale'],
  constraints: ['accounts_locale_fmt', 'accounts_locale_format_chk', 'accounts_locale_source_chk', 'alert_recipients_locale_fmt', 'alert_recipients_locale_format_chk', 'alert_recipients_time_zone_chk', 'school_cards_locale_fmt', 'share_links_locale_fmt', 'telegram_link_codes_locale_fmt'],
  iceLang: "CHECK ((lang ~ '^[a-z]{2,3}$'::text))",
};
const NONE = { columns: [], constraints: [], iceLang: "CHECK ((lang = ANY (ARRAY['pl'::text, 'en'::text])))" };

describe('migration 041: upgrade from a database that has 042', () => {
  it('adds the columns with defaults that keep today\'s behaviour, and changes no row', async () => {
    await seedBefore041();
    const before = { accounts: await accountsNow(), recipients: await recipientsNow() };
    expect(await upTo041()).toEqual([FILE]); // 042 is recorded already: only 041 is applied, after it
    expect((await db.query('SELECT name FROM schema_migrations WHERE name IN ($1,$2) ORDER BY name', ['041_locale_model.sql', '042_push_subscriptions.sql'])).rows.map((r) => r.name)).toEqual(['041_locale_model.sql', '042_push_subscriptions.sql']);

    expect(await accountsNow()).toEqual(before.accounts);
    expect(await recipientsNow()).toEqual(before.recipients);
    // an account chose nothing yet: its language is a default and it has no overrides
    expect((await db.query('SELECT locale, locale_format, locale_source FROM accounts ORDER BY locale')).rows).toEqual([
      { locale: 'de', locale_format: {}, locale_source: 'default' },
      { locale: 'en', locale_format: {}, locale_source: 'default' },
      { locale: 'pl', locale_format: {}, locale_source: 'default' },
    ]);
    // a recipient follows its account, a link and a card have no language of their own: NULL everywhere
    expect((await db.query('SELECT locale, locale_format, time_zone FROM alert_recipients')).rows).toEqual([{ locale: null, locale_format: null, time_zone: null }, { locale: null, locale_format: null, time_zone: null }]);
    for (const table of ['telegram_link_codes', 'share_links', 'school_cards']) {
      expect((await db.query(`SELECT locale FROM ${table}`)).rows, table).toEqual([{ locale: null }]);
    }
    expect((await db.query('SELECT lang FROM ice_cards ORDER BY lang')).rows).toEqual([{ lang: 'en' }, { lang: 'pl' }]);
    expect(await shape()).toEqual(APPLIED);
  });

  it('an empty database (no accounts at all) gets the same shape', async () => {
    expect(await upTo041()).toEqual([FILE]);
    expect(await shape()).toEqual(APPLIED);
    expect((await one('SELECT count(*)::int AS n FROM accounts')).n).toBe(0);
  });

  it('the runner records it once, and docs/schema.sql contains the migration text (generated by npm run schema:dump)', async () => {
    await upTo041();
    expect(await upTo041()).toEqual([]);
    expect((await one(`SELECT count(*)::int AS n FROM schema_migrations WHERE name=$1`, [FILE])).n).toBe(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });
});

describe('migration 041: the checks', () => {
  let ids: Awaited<ReturnType<typeof seedBefore041>>;
  beforeEach(async () => {
    ids = await seedBefore041();
    await upTo041();
  });

  it('the language of an account is a tag: a language of two or three lower case letters and, if any, a region of two upper case letters', async () => {
    for (const bad of ['EN', 'pl-pl', 'p', 'polish', 'pl-POL', 'pl_PL', 'en-', '', 'pl PL']) await rejected('UPDATE accounts SET locale=$1', [bad], 'accounts_locale_fmt');
    for (const ok of ['pl', 'en-US', 'fil', 'fr-CA']) await db.query('UPDATE accounts SET locale=$1', [ok]);
    expect((await one('SELECT count(DISTINCT locale)::int AS n FROM accounts')).n).toBe(1);
  });

  it('the overrides of an account are an object with only hourCycle h12|h23, decimal point|comma and weekStart 1|6|7', async () => {
    const set = (v: unknown) => db.query('UPDATE accounts SET locale_format=$1::jsonb', [JSON.stringify(v)]);
    for (const bad of [[], 'x', 5, null, { hourCycle: 'h24' }, { hourCycle: null }, { decimal: ',' }, { weekStart: 2 }, { weekStart: '1' }, { dateOrder: 'dmy' }, { hourCycle: 'h12', extra: true }]) {
      await expect(set(bad), JSON.stringify(bad)).rejects.toMatchObject({ code: expect.stringMatching(/^23(514|502)$/) }); // a JSON null is the SQL NULL of a NOT NULL column
    }
    for (const ok of [{}, { hourCycle: 'h12' }, { hourCycle: 'h23', decimal: 'comma', weekStart: 7 }, { decimal: 'point', weekStart: 6 }, { weekStart: 1 }]) await set(ok);
    await rejected(`UPDATE accounts SET locale_source='nobody'`, [], 'accounts_locale_source_chk');
    await db.query(`UPDATE accounts SET locale_source='user'`);
  });

  it('a recipient: a tag or none, overrides only next to a locale, a zone of at most 64 characters', async () => {
    const id = (await one('SELECT id FROM alert_recipients ORDER BY name LIMIT 1')).id as string;
    await rejected('UPDATE alert_recipients SET locale=$1 WHERE id=$2', ['PL', id], 'alert_recipients_locale_fmt');
    await rejected('UPDATE alert_recipients SET locale=$1 WHERE id=$2', ['pl-pl', id], 'alert_recipients_locale_fmt');
    await rejected('UPDATE alert_recipients SET locale_format=$1::jsonb WHERE id=$2', [JSON.stringify({ hourCycle: 'h12' }), id], 'alert_recipients_locale_format_chk'); // no locale
    await db.query('UPDATE alert_recipients SET locale=$1, locale_format=$2::jsonb WHERE id=$3', ['de-DE', JSON.stringify({ hourCycle: 'h12', weekStart: 7 }), id]);
    await rejected('UPDATE alert_recipients SET locale_format=$1::jsonb WHERE id=$2', [JSON.stringify({ hourCycle: 'h24' }), id], 'alert_recipients_locale_format_chk');
    await rejected('UPDATE alert_recipients SET locale_format=$1::jsonb WHERE id=$2', [JSON.stringify([]), id], 'alert_recipients_locale_format_chk');
    await rejected('UPDATE alert_recipients SET locale=NULL WHERE id=$1', [id], 'alert_recipients_locale_format_chk'); // dropping the locale while the overrides stay
    await db.query('UPDATE alert_recipients SET locale=NULL, locale_format=NULL WHERE id=$1', [id]);
    await rejected(`UPDATE alert_recipients SET time_zone='' WHERE id=$1`, [id], 'alert_recipients_time_zone_chk');
    await rejected('UPDATE alert_recipients SET time_zone=$1 WHERE id=$2', ['x'.repeat(65), id], 'alert_recipients_time_zone_chk');
    await db.query('UPDATE alert_recipients SET time_zone=$1 WHERE id=$2', ['America/New_York', id]);
    await db.query('UPDATE alert_recipients SET time_zone=$1 WHERE id=$2', ['x'.repeat(64), id]);
  });

  it('the language of an invitation, a share link and a school card is a tag or none', async () => {
    for (const [table, key] of [['telegram_link_codes', 'code'], ['share_links', 'label'], ['school_cards', 'child_name']] as const) {
      const check = `${table}_locale_fmt`;
      await rejected(`UPDATE ${table} SET locale=$1`, ['EN'], check);
      await rejected(`UPDATE ${table} SET locale=$1`, ['pl-pl'], check);
      await db.query(`UPDATE ${table} SET locale=$1`, ['en-US']);
      await db.query(`UPDATE ${table} SET locale=NULL`);
      expect((await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE locale IS NULL`)).rows[0].n, `${table}.${key}`).toBe(1);
    }
  });

  it('an ICE card may be in any language code now: de, uk, fil; the form is still checked', async () => {
    for (const ok of ['de', 'uk', 'fil', 'pl', 'en']) await db.query('UPDATE ice_cards SET lang=$1 WHERE instance_id=$2', [ok, ids.first]);
    for (const bad of ['PL', 'p', 'pl-PL', 'toolong', '', 'p1']) await rejected('UPDATE ice_cards SET lang=$1 WHERE instance_id=$2', [bad, ids.first], 'ice_cards_lang_check');
  });
});

describe('migration 041: re-running and rolling back', () => {
  it('applies a second and third time without error and without overwriting what was written in between', async () => {
    await seedBefore041();
    await upTo041();
    await db.query(`UPDATE accounts SET locale='en-US', locale_format='{"hourCycle":"h12"}'::jsonb, locale_source='user' WHERE email='pl@example.test'`);
    await db.query(`UPDATE alert_recipients SET locale='de', locale_format='{"weekStart":7}'::jsonb, time_zone='Europe/Berlin' WHERE name='Anna'`);
    await db.query(`UPDATE ice_cards SET lang='uk' WHERE lang='pl'`);

    await db.query(SQL);
    await db.query(SQL);

    expect(await shape()).toEqual(APPLIED);
    expect((await one(`SELECT locale, locale_format, locale_source FROM accounts WHERE email='pl@example.test'`))).toEqual({ locale: 'en-US', locale_format: { hourCycle: 'h12' }, locale_source: 'user' });
    expect((await one(`SELECT locale, locale_format, time_zone FROM alert_recipients WHERE name='Anna'`))).toEqual({ locale: 'de', locale_format: { weekStart: 7 }, time_zone: 'Europe/Berlin' });
    expect((await db.query('SELECT lang FROM ice_cards ORDER BY lang')).rows).toEqual([{ lang: 'en' }, { lang: 'uk' }]);
  });

  it('the down block removes everything it created and keeps the old data; applying 041 again restores the shape', async () => {
    const down = downStatements(SQL);
    expect(down.length).toBeGreaterThan(10);
    for (const s of down) expect(s).toMatch(/^(ALTER|UPDATE|DROP|DO) /); // CONTRACT CHANGE (QA R2 / E): `alert_recipients.locale` is dropped by a conditional DO block (only while 043 is not applied)

    await seedBefore041();
    const before = { accounts: await accountsNow(), recipients: await recipientsNow() };
    await upTo041();
    expect(await shape()).toEqual(APPLIED);
    await db.query(`UPDATE ice_cards SET lang='de' WHERE lang='pl'`); // a language the old shape cannot hold

    for (const s of down) await db.query(s);
    expect(await shape()).toEqual(NONE);
    expect(await accountsNow()).toEqual(before.accounts);
    expect(await recipientsNow()).toEqual(before.recipients);
    expect((await db.query('SELECT lang FROM ice_cards ORDER BY lang')).rows).toEqual([{ lang: 'en' }, { lang: 'en' }]); // the card that was German is English again, the others untouched
    await expect(db.query(`UPDATE ice_cards SET lang='de'`)).rejects.toMatchObject({ code: '23514' }); // the old CHECK is back

    await db.query(SQL);
    expect(await shape()).toEqual(APPLIED);
    expect(await accountsNow()).toEqual(before.accounts);
  });
});

describe('migration 041 and 043_alert_channels (branch claude/p15-integration): independent, in either order', () => {
  it('043 first: the recipient locale it wrote stays, the other columns come, and the check accepts what 043 stores', async () => {
    const { account } = await seedBefore041();
    await db.query(P15_043);
    await db.query(`UPDATE alert_recipients SET locale='cs', units='mmol' WHERE name='Anna'`);
    await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, is_owner) VALUES ($1, NULL, 'Owner', true)`, [account]); // a person without a Telegram chat

    expect(await upTo041()).toEqual([FILE]);
    expect(await shape()).toEqual(APPLIED);
    expect((await db.query('SELECT name, locale, locale_format, time_zone, units, is_owner FROM alert_recipients ORDER BY name')).rows).toEqual([
      { name: 'Anna', locale: 'cs', locale_format: null, time_zone: null, units: 'mmol', is_owner: false },
      { name: 'Basia', locale: null, locale_format: null, time_zone: null, units: null, is_owner: false },
      { name: 'Owner', locale: null, locale_format: null, time_zone: null, units: null, is_owner: true },
    ]);
    // both sets of constraints hold at once
    await db.query(`UPDATE alert_recipients SET locale='uk-UA', locale_format='{"decimal":"comma"}'::jsonb WHERE name='Anna'`);
    await rejected(`UPDATE alert_recipients SET units='stone' WHERE name='Anna'`, [], 'alert_recipients_units_chk');
    await rejected(`UPDATE alert_recipients SET locale='UK' WHERE name='Anna'`, [], 'alert_recipients_locale_fmt');
  });

  it('041 first: 043 then adds its columns, the column they share is not added twice and nothing it writes is refused', async () => {
    const { account } = await seedBefore041();
    await upTo041();
    await db.query(`UPDATE alert_recipients SET locale='de', locale_format='{"hourCycle":"h12"}'::jsonb, time_zone='Europe/Berlin' WHERE name='Anna'`);

    await db.query(P15_043);
    await db.query(P15_043); // and again: it is idempotent
    expect(await shape()).toEqual(APPLIED);
    expect((await one(`SELECT locale, locale_format, time_zone FROM alert_recipients WHERE name='Anna'`))).toEqual({ locale: 'de', locale_format: { hourCycle: 'h12' }, time_zone: 'Europe/Berlin' });
    expect((await one(`SELECT data_type FROM information_schema.columns WHERE table_name='alert_recipients' AND column_name='locale'`)).data_type).toBe('text');
    await db.query(`INSERT INTO alert_recipients(account_id, chat_id, name, locale, units, is_owner) VALUES ($1, NULL, 'Owner', 'pl', 'mg/dl', true)`, [account]);
    expect((await one(`SELECT count(*)::int AS n FROM alert_recipients`)).n).toBe(3);
  });

  it('the column they share has one definition: text, nullable, NULL meaning "the locale of the account"', async () => {
    await upTo041();
    expect(await one(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name='alert_recipients' AND column_name='locale'`)).toEqual({ data_type: 'text', is_nullable: 'YES', column_default: null });
  });
});
