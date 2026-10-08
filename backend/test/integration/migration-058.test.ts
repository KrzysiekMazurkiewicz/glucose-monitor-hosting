import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { MIGRATIONS_DIR, migrate } from '../../src/db.js';
import { seedPlans } from '../../src/seed.js';

/*
 * Migracja 058 (provider_cancellations, PR-14 / AUD-009, AUD-056) nałożona tak, jak dostanie ją produkcja: baza z migracjami do 057 i subskrypcja.
 * Tabela jest nowa i pusta; jedno anulowanie na subskrypcję u dostawcy, wstrzymań i wznowień może być kilka; akcje i statusy tylko z listy;
 * ponowne wykonanie SQL nic nie zmienia; `-- down:` z ponownym nałożeniem.
 */
const FILE = '058_provider_cancellations.sql';
const SQL = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
let adminUrl = '';
const suffix = randomUUID().replace(/-/g, '').slice(0, 10);
const TEMPLATE = `t058_pre_${suffix}`;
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
  try { await migrate(pool, migrationsUpTo(57)); await seedPlans(pool); } finally { await pool.end(); }
});
beforeEach(async () => {
  dbName = `t058_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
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

const tableExists = async () => (await db.query(`SELECT to_regclass('public.provider_cancellations') IS NOT NULL AS ok`)).rows[0].ok as boolean;
/** subskrypcja sprzed wdrożenia (konto bez danych osobowych poza wymyślonym adresem) */
async function subscription(): Promise<string> {
  const acc = (await db.query(`INSERT INTO accounts(email) VALUES ('owner-${randomUUID()}@example.test') RETURNING id`)).rows[0].id as string;
  return (await db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode, provider_sub_id) VALUES ($1, (SELECT id FROM plans ORDER BY id LIMIT 1), 'active', 'recurring', 'sub_pre_058') RETURNING id`,
    [acc],
  )).rows[0].id as string;
}
const enqueue = (sub: string, action: string, providerSubId = 'sub_pre_058', status = 'pending') => db.query(
  `INSERT INTO provider_cancellations(subscription_id, provider_sub_id, action, reason, status, next_attempt_at, created_at) VALUES ($1,$2,$3,'test',$4,now(),now())
   ON CONFLICT (provider_sub_id) WHERE action = 'cancel' DO NOTHING`,
  [sub, providerSubId, action, status],
);
const up058 = () => migrate(db, migrationsUpTo(58));

/*
 * Kroki ręczne cofnięcia za 058 (AUD-128, tabela ZGODNOSC_MIGRACJI w 09-rollback.sh: 058 niezgodna). Te same zapytania są w opisie PR-u (sekcja
 * „Wdrożenie”). Stary kod nie wykonuje kolejki provider_cancellations: przed cofnięciem otwarte zlecenia wykonuje się ręcznie w Stripe i zamyka;
 * po powrocie nowy kod dostaje zlecenia za to, co w czasie cofnięcia zrobił stary kod (wznowienie po udanym ponowieniu zakładania, wstrzymanie po
 * nieudanym, anulowanie po purge, wygaśnięciu zamówienia i zastąpieniu subskrypcji). Wywołania u dostawcy są idempotentne, więc powtórka niczego nie psuje.
 */
const BEFORE_ROLLBACK = [
  `SELECT id, subscription_id, provider_sub_id, action, reason, attempts, last_error FROM provider_cancellations WHERE status <> 'done' ORDER BY id;`,
  `UPDATE provider_cancellations SET status = 'done', done_at = now(), last_error = 'recznie w Stripe przed cofnieciem' WHERE status <> 'done';`,
];
const AFTER_RETURN = [
  `INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) SELECT s.id, s.provider_sub_id, 'resume', 'after_rollback', now(), now() FROM subscriptions s WHERE s.status IN ('active', 'past_due') AND s.provider_sub_id IS NOT NULL AND (SELECT c.action FROM provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC, c.id DESC LIMIT 1) = 'pause';`,
  `INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) SELECT s.id, s.provider_sub_id, 'pause', 'after_rollback', now(), now() FROM subscriptions s WHERE s.status = 'failed' AND s.provider_sub_id IS NOT NULL AND COALESCE((SELECT c.action FROM provider_cancellations c WHERE c.provider_sub_id = s.provider_sub_id ORDER BY (c.action = 'cancel') DESC, c.id DESC LIMIT 1), 'resume') = 'resume';`,
  `INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) SELECT DISTINCT s.id, p.id, 'cancel', 'after_rollback', now(), now() FROM subscriptions s CROSS JOIN LATERAL (VALUES (s.provider_sub_id), (s.pending_provider_sub_id), (s.previous_provider_sub_id)) AS p(id) WHERE s.status = 'deleted' AND p.id IS NOT NULL ON CONFLICT (provider_sub_id) WHERE action = 'cancel' DO NOTHING;`,
  `INSERT INTO provider_cancellations (subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) SELECT DISTINCT a.entity_id::uuid, a.meta->>'old', 'cancel', 'after_rollback', now(), now() FROM audit_log a WHERE a.action = 'subscription.provider_replaced' AND a.entity_type = 'subscription' AND a.meta->>'old' IS NOT NULL ON CONFLICT (provider_sub_id) WHERE action = 'cancel' DO NOTHING;`,
];

/** subskrypcja w danym stanie z subskrypcjami u dostawcy (przypiętą, oczekującą, odpiętą) */
async function subIn(status: string, ids: { provider?: string; pending?: string; previous?: string } = {}): Promise<string> {
  const acc = (await db.query(`INSERT INTO accounts(email) VALUES ('owner-${randomUUID()}@example.test') RETURNING id`)).rows[0].id as string;
  return (await db.query(
    `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode, provider_sub_id, pending_provider_sub_id, previous_provider_sub_id)
     VALUES ($1, (SELECT id FROM plans ORDER BY id LIMIT 1), $2, 'recurring', $3, $4, $5) RETURNING id`,
    [acc, status, ids.provider ?? null, ids.pending ?? null, ids.previous ?? null],
  )).rows[0].id as string;
}
const queue = async () => (await db.query(`SELECT provider_sub_id, action, reason, status FROM provider_cancellations ORDER BY id`)).rows;

describe('migracja 058 z 057', () => {
  it('tworzy pustą tabelę: jedno anulowanie na subskrypcję u dostawcy, kilka wstrzymań i wznowień, akcje i statusy tylko z listy', async () => {
    const sub = await subscription();
    expect(await tableExists()).toBe(false);
    expect(await up058()).toEqual([FILE]);
    expect((await db.query('SELECT count(*)::int AS n FROM provider_cancellations')).rows[0].n).toBe(0);
    expect((await enqueue(sub, 'pause')).rowCount).toBe(1);
    expect((await enqueue(sub, 'resume')).rowCount).toBe(1);
    expect((await enqueue(sub, 'pause')).rowCount).toBe(1);
    expect((await enqueue(sub, 'cancel')).rowCount).toBe(1);
    expect((await enqueue(sub, 'cancel', 'sub_pre_058', 'done')).rowCount).toBe(0);
    expect((await enqueue(sub, 'cancel', 'sub_other')).rowCount).toBe(1);
    const row = (await db.query(`SELECT status, attempts, last_error, done_at FROM provider_cancellations WHERE action='cancel' ORDER BY id LIMIT 1`)).rows[0];
    expect(row).toEqual({ status: 'pending', attempts: 0, last_error: null, done_at: null });
    await expect(enqueue(sub, 'refund')).rejects.toThrow(/check constraint/);
    await expect(enqueue(sub, 'pause', 'sub_x', 'retrying')).rejects.toThrow(/check constraint/);
    await expect(db.query(`DELETE FROM subscriptions WHERE id=$1`, [sub])).rejects.toThrow(/foreign key/); // zlecenia to ślad rozliczeń: subskrypcja nie znika z nimi
  });

  it('runner nakłada ją raz; ponowne wykonanie SQL nie rusza wierszy; docs/schema.sql ją zawiera (npm run schema:dump)', async () => {
    const sub = await subscription();
    expect(await up058()).toEqual([FILE]);
    expect(await up058()).toEqual([]);
    await enqueue(sub, 'cancel');
    await db.query(SQL);
    expect((await db.query('SELECT action, status FROM provider_cancellations')).rows).toEqual([{ action: 'cancel', status: 'pending' }]);
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toContain(`-- ===== ${FILE} =====\n${SQL}`);
  });

  it('`-- down:` usuwa tabelę, a migracja nakłada się ponownie', async () => {
    await up058();
    const stmts = downStatements(SQL);
    expect(stmts).toEqual(['DROP TABLE IF EXISTS provider_cancellations;']);
    for (const st of stmts) await db.query(st);
    expect(await tableExists()).toBe(false);
    await db.query(`DELETE FROM schema_migrations WHERE name=$1`, [FILE]);
    expect(await up058()).toEqual([FILE]);
    expect(await tableExists()).toBe(true);
  });
});

describe('kroki ręczne cofnięcia za 058 (AUD-128: 058 niezgodna wstecz)', () => {
  it('przed cofnięciem: SELECT wypisuje otwarte zlecenia (do wykonania w Stripe), UPDATE z tym samym warunkiem je zamyka', async () => {
    await up058();
    const sub = await subIn('active', { provider: 'sub_open' });
    await enqueue(sub, 'cancel', 'sub_open');
    await enqueue(sub, 'pause', 'sub_done', 'done');
    expect((await db.query(BEFORE_ROLLBACK[0]!)).rows.map((r) => [r.provider_sub_id, r.action])).toEqual([['sub_open', 'cancel']]);
    await db.query(BEFORE_ROLLBACK[1]!);
    expect((await db.query(BEFORE_ROLLBACK[0]!)).rows).toEqual([]);
    expect((await queue()).map((r) => r.status)).toEqual(['done', 'done']);
  });

  it('po powrocie: zlecenia za to, co zrobił stary kod; ponowne wykonanie niczego nie dubluje', async () => {
    await up058();
    const resumed = await subIn('active', { provider: 'sub_resumed_by_old_code' });
    await enqueue(resumed, 'pause', 'sub_resumed_by_old_code', 'done'); // wstrzymane przez nowy kod, stary kod zakończył ponowienie bez wznowienia
    await subIn('failed', { provider: 'sub_failed_under_old_code' });
    const stillPaused = await subIn('failed', { provider: 'sub_still_paused' });
    await enqueue(stillPaused, 'pause', 'sub_still_paused', 'done');
    await subIn('deleted', { provider: 'sub_purged', pending: 'sub_purged_pending', previous: 'sub_purged' });
    const replaced = await subIn('active', { provider: 'sub_new' });
    await db.query(`INSERT INTO audit_log(at, actor_type, action, entity_type, entity_id, meta) VALUES (now(), 'provider', 'subscription.provider_replaced', 'subscription', $1, $2)`,
      [replaced, JSON.stringify({ old: 'sub_replaced_old', new: 'sub_new', reason: 'plus_switch' })]);
    await subIn('active', { provider: 'sub_untouched' });
    await subIn('pending_payment');

    for (const q of AFTER_RETURN) await db.query(q);
    const added = (await queue()).filter((r) => r.reason === 'after_rollback').map((r) => `${r.action}:${r.provider_sub_id}`).sort();
    expect(added).toEqual([
      'cancel:sub_purged', 'cancel:sub_purged_pending', 'cancel:sub_replaced_old', 'pause:sub_failed_under_old_code', 'resume:sub_resumed_by_old_code',
    ]);
    for (const q of AFTER_RETURN) await db.query(q);
    expect((await queue()).filter((r) => r.reason === 'after_rollback')).toHaveLength(added.length);
  });
});
