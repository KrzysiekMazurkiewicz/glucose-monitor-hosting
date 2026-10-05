import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/**
 * Migration 037 (regions, server registry, instance region, account and waitlist country) applied the way production gets it:
 * a database that already has migrations up to 036 and instances, then the runner applies 037 on top.
 */
const FILE = '037_regions.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');

let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t037_pre_${suffix}`; // migrations 001-036 and the plan catalog, cloned for every test
let dbName = '';
let db: pg.Pool;
const dirs: string[] = [];

const urlOf = (name: string) => adminUrl.replace(/\/[^/]*$/, `/${name}`);

async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

/** A copy of the migrations directory up to and including migration `n`: the runner then applies exactly those files. */
function migrationsUpTo(n: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'migrations-'));
  dirs.push(dir);
  for (const f of readdirSync(MIGRATIONS_DIR)) if (f.endsWith('.sql') && Number(f.slice(0, 3)) <= n) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
  return dir;
}

/** Lines after the `-- down:` marker of a migration, as statements (the runner does not execute them). */
function downStatements(sql: string): string[] {
  const lines = sql.split('\n');
  const at = lines.findIndex((l) => l.trim() === '-- down:');
  if (at < 0) return [];
  return lines.slice(at + 1).map((l) => (/^--\s*(ALTER|UPDATE|DROP)\b/.test(l.trim()) ? l.trim().replace(/^--\s*/, '') : '')).filter((l) => l.length > 0);
}

beforeAll(async () => {
  adminUrl = inject('pgAdminUrl');
  await adminQuery(`CREATE DATABASE ${TEMPLATE}`);
  const pool = new pg.Pool({ connectionString: urlOf(TEMPLATE), max: 1 });
  try {
    await migrate(pool, migrationsUpTo(36));
    await seedPlans(pool);
  } finally {
    await pool.end();
  }
});

beforeEach(async () => {
  dbName = `t037_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

/** The state before 037: one account with instances on three hosts (live and deleted mixed, free-text host ids), and a waitlist entry. */
async function seedBefore037(): Promise<void> {
  const account = (await db.query(`INSERT INTO accounts(email) VALUES ('owner@example.test') RETURNING id`)).rows[0].id as string;
  const instance = async (subdomain: string, host: string, status: string) => {
    const sub = (await db.query(`INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [account])).rows[0].id as string;
    await db.query(
      `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,$3,'x',192,$4,$5)`,
      [account, sub, subdomain, host, status],
    );
  };
  await instance('live', 'qnap-test-1', 'running');
  await instance('gone', 'qnap-test-1', 'deleted');
  await instance('idle', 'qnap-test-1', 'stopped');
  await instance('old-one', 'old-node', 'deleted');
  await instance('old-two', 'old-node', 'deleted');
  await instance('odd', 'Host/ü 1 (test)', 'provisioning');
  await db.query(`INSERT INTO waitlist(email, consent_at, created_at) VALUES ('wait@example.test', now(), now())`);
}

const upTo037 = () => migrate(db, migrationsUpTo(37));
const instanceRows = async () => (await db.query(`SELECT subdomain, host_id, status FROM instances ORDER BY subdomain COLLATE "C"`)).rows;
const serverRows = async () => (await db.query(`SELECT id, data_region, status, label, location, max_instances FROM servers ORDER BY id COLLATE "C"`)).rows;
const asOf = (id: string, status: string) => ({ id, data_region: 'eu-central', status, label: null, location: null, max_instances: null });
const SERVERS_AFTER = [asOf('Host/ü 1 (test)', 'active'), asOf('old-node', 'retired'), asOf('qnap-test-1', 'active')];

/** The statement must fail with this SQLSTATE (23503 foreign key, 23505 unique, 23514 check) and, when given, name this constraint. */
async function rejected(sql: string, params: unknown[], code: string, constraint?: string): Promise<void> {
  await expect(db.query(sql, params), sql).rejects.toMatchObject({ code, ...(constraint ? { constraint } : {}) });
}

describe('migration 037: upgrade from 036', () => {
  it('seeds the regions, the countries and one server per host that instances already use; nothing is moved', async () => {
    await seedBefore037();
    const before = await instanceRows();
    expect(await upTo037()).toEqual([FILE]);

    expect((await db.query('SELECT key, name, status, is_default FROM regions ORDER BY key')).rows).toEqual([
      { key: 'eu-central', name: 'EU Central', status: 'active', is_default: true },
      { key: 'us-east', name: 'US East', status: 'preparing', is_default: false },
    ]);
    expect((await db.query('SELECT country, region_key FROM region_countries ORDER BY country')).rows).toEqual([
      { country: 'CA', region_key: 'us-east' },
      { country: 'US', region_key: 'us-east' },
    ]);
    // a host with a live (not deleted) instance is active, a host with only deleted ones is retired; none has a limit of its own
    expect(await serverRows()).toEqual(SERVERS_AFTER);

    expect(await instanceRows()).toEqual(before);
    expect((await db.query('SELECT data_region, count(*)::int AS n FROM instances GROUP BY 1')).rows).toEqual([{ data_region: 'eu-central', n: 6 }]);
    expect((await db.query('SELECT count(*)::int AS n FROM accounts WHERE country IS NOT NULL')).rows[0].n).toBe(0);
    expect((await db.query('SELECT count(*)::int AS n FROM waitlist WHERE country IS NOT NULL')).rows[0].n).toBe(0);
  });

  it('an empty database (no instances) gets the regions and an empty registry', async () => {
    expect(await upTo037()).toEqual([FILE]);
    expect((await db.query('SELECT count(*)::int AS n FROM regions')).rows[0].n).toBe(2);
    expect(await serverRows()).toEqual([]);
  });

  it('the runner records it once; docs/schema.sql contains the migration text (generated by npm run schema:dump)', async () => {
    await upTo037();
    expect(await upTo037()).toEqual([]);
    expect((await db.query(`SELECT count(*)::int AS n FROM schema_migrations WHERE name=$1`, [FILE])).rows[0].n).toBe(1);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });
});

describe('migration 037: the composite foreign key and the checks', () => {
  beforeEach(async () => {
    await seedBefore037();
    await upTo037();
  });

  /** SQL and parameters of an instance of the existing account on `host` (in `region`, or in the column default when not given). */
  const insertInstance = (subdomain: string, host: string, region?: string): [string, unknown[]] => [
    `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id${region ? ', data_region' : ''})
     SELECT account_id, subscription_id, $1, 'x', 192, $2${region ? ', $3' : ''} FROM instances WHERE subdomain='live'`,
    region ? [subdomain, host, region] : [subdomain, host],
  ];

  it('an instance needs its host in the registry', async () => {
    await rejected(...insertInstance('ghost', 'not-registered'), '23503', 'instances_host_region_fk');
    await db.query(...insertInstance('on-registered', 'qnap-test-1'));
    expect((await db.query(`SELECT data_region FROM instances WHERE subdomain='on-registered'`)).rows[0].data_region).toBe('eu-central'); // the default region
  });

  it('the database rejects an instance in another region than its server, on insert and on update', async () => {
    await rejected(...insertInstance('wrong-region', 'qnap-test-1', 'us-east'), '23503', 'instances_host_region_fk');
    await rejected(`UPDATE instances SET data_region='us-east' WHERE subdomain='live'`, [], '23503', 'instances_host_region_fk');
    await rejected(...insertInstance('no-such-region', 'qnap-test-1', 'mars'), '23503');
  });

  it('the region of a server that hosts anything cannot change, and the server cannot be deleted; a server that hosts nothing can move', async () => {
    await rejected(`UPDATE servers SET data_region='us-east' WHERE id='qnap-test-1'`, [], '23503', 'instances_host_region_fk');
    await rejected(`UPDATE servers SET data_region='us-east' WHERE id='old-node'`, [], '23503', 'instances_host_region_fk'); // deleted instances still reference it
    await rejected(`DELETE FROM servers WHERE id='qnap-test-1'`, [], '23503', 'instances_host_region_fk');

    await db.query(`INSERT INTO servers(id, data_region) VALUES ('spare', 'eu-central')`);
    await db.query(`UPDATE servers SET data_region='us-east' WHERE id='spare'`);
    await db.query(...insertInstance('in-us', 'spare', 'us-east'));
    await rejected(...insertInstance('in-eu', 'spare', 'eu-central'), '23503', 'instances_host_region_fk');
  });

  it('region keys, region status, the single default region and the server id, status and limit are checked', async () => {
    await rejected(`INSERT INTO regions(key, name) VALUES ('Bad Key', 'x')`, [], '23514');
    await rejected(`INSERT INTO regions(key, name) VALUES ('ab', 'x')`, [], '23514');
    await rejected(`INSERT INTO regions(key, name) VALUES ('ap-south-', 'x')`, [], '23514');
    await rejected(`INSERT INTO regions(key, name, status) VALUES ('ap-south', 'x', 'weird')`, [], '23514');
    await rejected(`INSERT INTO regions(key, name, is_default) VALUES ('ap-south', 'x', true)`, [], '23505', 'regions_one_default');
    await db.query(`INSERT INTO regions(key, name) VALUES ('ap-south', 'AP South')`);
    expect((await db.query(`SELECT status, is_default FROM regions WHERE key='ap-south'`)).rows[0]).toEqual({ status: 'preparing', is_default: false }); // a new region starts closed

    await rejected(`INSERT INTO servers(id, data_region) VALUES ('', 'eu-central')`, [], '23514');
    await rejected(`INSERT INTO servers(id, data_region) VALUES ($1, 'eu-central')`, ['x'.repeat(129)], '23514');
    await rejected(`INSERT INTO servers(id, data_region) VALUES ('s1', 'mars')`, [], '23503');
    await rejected(`INSERT INTO servers(id, data_region, status) VALUES ('s1', 'eu-central', 'draining')`, [], '23514');
    await rejected(`INSERT INTO servers(id, data_region, max_instances) VALUES ('s1', 'eu-central', -1)`, [], '23514');
    await db.query(`INSERT INTO servers(id, data_region, max_instances) VALUES ($1, 'eu-central', 0)`, ['x'.repeat(128)]);
    expect((await db.query(`SELECT status FROM servers WHERE id=$1`, ['x'.repeat(128)])).rows[0].status).toBe('pending'); // a new server starts pending
  });

  it('country codes are two upper case letters on the account, on the waitlist and in the country map', async () => {
    for (const bad of ['pl', 'POL', 'P', '12', '']) {
      await rejected(`UPDATE accounts SET country=$1`, [bad], '23514', 'accounts_country_fmt');
      await rejected(`INSERT INTO waitlist(email, consent_at, created_at, country) VALUES ('w2@example.test', now(), now(), $1)`, [bad], '23514', 'waitlist_country_fmt');
    }
    await rejected(`INSERT INTO region_countries(country, region_key) VALUES ('mx', 'us-east')`, [], '23514');
    await rejected(`INSERT INTO region_countries(country, region_key) VALUES ('MX', 'mars')`, [], '23503');
    await db.query(`UPDATE accounts SET country='PL'`);
    await db.query(`INSERT INTO waitlist(email, consent_at, created_at, country) VALUES ('w2@example.test', now(), now(), 'US')`);
    expect((await db.query(`SELECT count(*)::int AS n FROM accounts WHERE country='PL'`)).rows[0].n).toBe(1);
  });
});

describe('migration 037: re-running and rolling back', () => {
  /** Everything migration 037 creates, as it appears in the catalog. */
  async function shape() {
    const names = async (sql: string) => (await db.query(sql)).rows.map((r) => r.n as string);
    return {
      tables: await names(`SELECT table_name AS n FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('regions','region_countries','servers') ORDER BY 1`),
      columns: await names(`SELECT table_name || '.' || column_name AS n FROM information_schema.columns WHERE table_schema='public' AND ((table_name='instances' AND column_name='data_region') OR (table_name IN ('accounts','waitlist') AND column_name='country')) ORDER BY 1`),
      constraints: await names(`SELECT conname AS n FROM pg_constraint WHERE conname IN ('instances_data_region_fk','instances_host_region_fk','accounts_country_fmt','waitlist_country_fmt') ORDER BY 1`),
      indexes: await names(`SELECT indexname AS n FROM pg_indexes WHERE schemaname='public' AND indexname IN ('instances_region_status_idx','regions_one_default') ORDER BY 1`),
    };
  }
  const APPLIED = {
    tables: ['region_countries', 'regions', 'servers'],
    columns: ['accounts.country', 'instances.data_region', 'waitlist.country'],
    constraints: ['accounts_country_fmt', 'instances_data_region_fk', 'instances_host_region_fk', 'waitlist_country_fmt'],
    indexes: ['instances_region_status_idx', 'regions_one_default'],
  };
  const NONE = { tables: [], columns: [], constraints: [], indexes: [] };

  it('applies a second and third time without error, without duplicating seeds and without overwriting later edits', async () => {
    await seedBefore037();
    await upTo037();
    await db.query(`UPDATE servers SET status='pending', label='Edited', max_instances=5 WHERE id='qnap-test-1'`);
    await db.query(`UPDATE regions SET status='active', name='US East (open)' WHERE key='us-east'`);
    await db.query(`UPDATE region_countries SET region_key='eu-central' WHERE country='CA'`);
    await db.query(`UPDATE accounts SET country='PL'`);

    await db.query(SQL);
    await db.query(SQL);

    expect(await shape()).toEqual(APPLIED);
    expect((await db.query(`SELECT status, label, max_instances FROM servers WHERE id='qnap-test-1'`)).rows[0]).toEqual({ status: 'pending', label: 'Edited', max_instances: 5 });
    expect((await db.query(`SELECT status, name FROM regions WHERE key='us-east'`)).rows[0]).toEqual({ status: 'active', name: 'US East (open)' });
    expect((await db.query('SELECT country, region_key FROM region_countries ORDER BY country')).rows).toEqual([{ country: 'CA', region_key: 'eu-central' }, { country: 'US', region_key: 'us-east' }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM regions`)).rows[0].n).toBe(2);
    expect((await db.query(`SELECT count(*)::int AS n FROM servers`)).rows[0].n).toBe(3);
    expect((await db.query(`SELECT country FROM accounts`)).rows[0].country).toBe('PL');
    expect((await db.query('SELECT count(*)::int AS n FROM instances WHERE data_region <> $1', ['eu-central'])).rows[0].n).toBe(0);
  });

  it('the down block removes everything it created and keeps the old data; applying 037 again restores it, including a host that appeared in between', async () => {
    const down = downStatements(SQL);
    expect(down.length).toBeGreaterThan(0);
    for (const s of down) expect(s).toMatch(/^(ALTER|DROP) /);

    await seedBefore037();
    const before = await instanceRows();
    await upTo037();
    expect(await shape()).toEqual(APPLIED);
    await db.query(`UPDATE accounts SET country='PL'`);

    for (const s of down) await db.query(s);
    expect(await shape()).toEqual(NONE);
    // data of the old shape: the instances are as they were, the account lost only the country
    expect(await instanceRows()).toEqual(before);
    expect((await db.query('SELECT count(*)::int AS n FROM waitlist')).rows[0].n).toBe(1);
    expect((await db.query(`SELECT 1 FROM information_schema.columns WHERE table_name='accounts' AND column_name='country'`)).rows).toEqual([]);

    // old code, old shape: an instance on a new host (no registry, no region)
    const sub = (await db.query(`SELECT id FROM subscriptions LIMIT 1`)).rows[0].id as string;
    const account = (await db.query(`SELECT id FROM accounts LIMIT 1`)).rows[0].id as string;
    await db.query(`INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id, status) VALUES ($1,$2,'brand-new','x',192,'brand-new-host','running')`, [account, sub]);

    await db.query(SQL);
    expect(await shape()).toEqual(APPLIED);
    expect(await serverRows()).toEqual([asOf('Host/ü 1 (test)', 'active'), asOf('brand-new-host', 'active'), asOf('old-node', 'retired'), asOf('qnap-test-1', 'active')]);
    expect((await db.query('SELECT data_region, count(*)::int AS n FROM instances GROUP BY 1')).rows).toEqual([{ data_region: 'eu-central', n: 7 }]);
  });
});
