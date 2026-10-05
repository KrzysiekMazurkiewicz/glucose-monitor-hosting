import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { createHarness, type Harness } from '../helpers/harness.js';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { registerHost } from '../helpers/servers.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); await registerHost(h.ctx.db, 'n'); }); // the raw instance INSERTs below use host 'n'
afterEach(async () => { await h.close(); });

describe('schema constraints (real Postgres)', () => {
  it('has all required tables', async () => {
    const t = (await h.ctx.db.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)).rows.map((r) => r.table_name);
    for (const x of ['accounts', 'subscriptions', 'instances', 'payments', 'webhook_events', 'audit_log', 'plans', 'waitlist', 'email_outbox']) expect(t).toContain(x);
  });
  it('webhook_events UNIQUE(provider,event_id); instances.subdomain UNIQUE; plans accept price 0', async () => {
    const q = (s: string, p: unknown[] = []) => h.ctx.db.query(s, p);
    await q(`INSERT INTO webhook_events(provider,event_id,type,payload,received_at) VALUES ('stripe','e1','t','{}',now())`);
    await expect(q(`INSERT INTO webhook_events(provider,event_id,type,payload,received_at) VALUES ('stripe','e1','t','{}',now())`)).rejects.toMatchObject({ code: '23505' });
    await q(`INSERT INTO webhook_events(provider,event_id,type,payload,received_at) VALUES ('other','e1','t','{}',now())`);
    expect((await q(`SELECT price_minor FROM plan_prices WHERE legacy_id='standard-month-eur'`)).rows[0].price_minor).toBe(349);
    expect((await q(`SELECT price_minor FROM plan_prices WHERE plan_id='plus' AND interval='year' AND currency='EUR'`)).rows[0].price_minor).toBe(0);
    await expect(q(`INSERT INTO plan_prices(plan_id, interval, currency, price_minor) VALUES ('standard','year','USD',-1)`)).rejects.toMatchObject({ code: '23514' });
    await expect(q(`INSERT INTO plan_prices(plan_id, interval, currency, price_minor) VALUES ('plus','month','EUR',1000)`)).rejects.toMatchObject({ code: '23514' });
  });
  it('subscription invariants: billing_mode enum, scheduled_deletion requires delete_after, several live subscriptions per account (migration 006)', async () => {
    const acc = (await h.ctx.db.query(`INSERT INTO accounts(email) VALUES ('s@x.co') RETURNING id`)).rows[0].id;
    const ins = (status: string, mode = 'recurring', extra = '') => h.ctx.db.query(`INSERT INTO subscriptions(account_id,plan_id,status,billing_mode${extra ? ',delete_after' : ''}) VALUES ($1,'standard-month-eur',$2,$3${extra ? ',now()' : ''})`, [acc, status, mode]);
    await expect(ins('active', 'weird')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('scheduled_deletion')).rejects.toMatchObject({ code: '23514' });
    await ins('active');
    await expect(ins('active', 'manual_renewal')).resolves.toBeDefined(); // od migracji 006 konto może mieć wiele subskrypcji (wiele instancji)
  });
  it('subdomain format is enforced by the database as a last line of defence', async () => {
    const acc = (await h.ctx.db.query(`INSERT INTO accounts(email) VALUES ('d@x.co') RETURNING id`)).rows[0].id;
    const sub = (await h.ctx.db.query(`INSERT INTO subscriptions(account_id,plan_id,status,billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id;
    const ins = (sd: string) => h.ctx.db.query(`INSERT INTO instances(account_id,subscription_id,subdomain,api_secret_enc,mem_limit_mb,host_id) VALUES ($1,$2,$3,'x',192,'n')`, [acc, sub, sd]);
    await expect(ins('Bad_Name')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('a.b')).rejects.toMatchObject({ code: '23514' });
    await ins('fine-name');
    await expect(ins('fine-name')).rejects.toMatchObject({ code: '23505' });
  });
  it('canonical_host i legacy_host są unikalne, gdy nie są NULL', async () => {
    const q = (s: string, p: unknown[] = []) => h.ctx.db.query(s, p);
    const acc = (await q(`INSERT INTO accounts(email) VALUES ('hosts@x.co') RETURNING id`)).rows[0].id as string;
    const sub = (await q(`INSERT INTO subscriptions(account_id,plan_id,status,billing_mode) VALUES ($1,'standard-month-eur','active','recurring') RETURNING id`, [acc])).rows[0].id as string;
    const ins = (sd: string) => q(
      `INSERT INTO instances(account_id, subscription_id, subdomain, api_secret_enc, mem_limit_mb, host_id) VALUES ($1,$2,$3,'x',192,'n')`,
      [acc, sub, sd],
    );
    await ins('host-a');
    await ins('host-b');
    await q(`UPDATE instances SET canonical_host=NULL WHERE subdomain IN ('host-a','host-b')`);
    await q(`UPDATE instances SET canonical_host='shared.example.com' WHERE subdomain='host-a'`);
    await expect(q(`UPDATE instances SET canonical_host='shared.example.com' WHERE subdomain='host-b'`)).rejects.toMatchObject({ code: '23505' });
    await q(`UPDATE instances SET canonical_host=NULL, legacy_host='old.example.com', legacy_until=now() WHERE subdomain='host-a'`);
    await expect(q(`UPDATE instances SET legacy_host='old.example.com', legacy_until=now() WHERE subdomain='host-b'`)).rejects.toMatchObject({ code: '23505' });
    await q(`UPDATE instances SET legacy_host=NULL, legacy_until=NULL WHERE subdomain='host-a'`);
    const nulls = (await q(`SELECT count(*)::int AS n FROM instances WHERE subdomain IN ('host-a','host-b') AND canonical_host IS NULL AND legacy_host IS NULL`)).rows[0].n;
    expect(nulls).toBe(2);
  });
  it('audit_log and email_outbox contain no health data / secrets after a full customer journey', async () => {
    const { placeOrder, payRecurring } = await import('../helpers/harness.js');
    const o = await placeOrder(h, { subdomain: 'audit-clean' });
    await payRecurring(h, o); await h.queue.drain();
    await h.api('POST', '/v1/me/cancel', { token: o.token });
    const { runSchedulerTick } = await import('../../src/orchestrator/scheduler.js');
    await runSchedulerTick(h.ctx);
    const dump = JSON.stringify([(await h.ctx.db.query('SELECT * FROM audit_log')).rows, (await h.ctx.db.query('SELECT * FROM email_outbox')).rows]);
    for (const needle of ['my-very-secret-api-123', 'mmol', 'api_secret', 'mongodb://', 'password', 'sgv', 'glucose']) expect(dump.toLowerCase()).not.toContain(needle.toLowerCase());
  });
  it('migrations are idempotent (re-run applies nothing)', async () => {
    const { migrate } = await import('../../src/db.js');
    expect(await migrate(h.ctx.db)).toEqual([]);
  });
});

describe('OpenAPI matches the real routes', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  it('is OpenAPI 3.1 and documents every registered route (and nothing else)', () => {
    expect(spec.openapi).toMatch(/^3\.1/);
    const real = new Set(h.app.routeTable.filter((r) => r.url !== '/healthz' || true).map((r) => `${r.method} ${r.url.replace(/:([A-Za-z]+)/g, '{$1}')}`));
    const documented = new Set<string>();
    for (const [path, item] of Object.entries<any>(spec.paths)) for (const m of Object.keys(item)) if (['get', 'post', 'delete', 'put', 'patch'].includes(m)) documented.add(`${m.toUpperCase()} ${path}`);
    expect([...real].filter((x) => !documented.has(x)).sort()).toEqual([]); // trasa bez dokumentacji
    expect([...documented].filter((x) => !real.has(x)).sort()).toEqual([]); // dokumentacja bez trasy
  });
  it('every non-2xx response is application/problem+json; every $ref resolves; Idempotency-Key documented on checkout', () => {
    const refs: string[] = [];
    JSON.stringify(spec, (_k, v) => { if (typeof v === 'string' && v.startsWith('#/')) refs.push(v); return v; });
    for (const r of refs) {
      let cur: any = spec;
      for (const part of r.slice(2).split('/')) cur = cur?.[part];
      expect(cur, `unresolved ${r}`).toBeDefined();
    }
    const co = spec.paths['/v1/checkout'].post;
    expect(JSON.stringify(co.parameters)).toContain('IdempotencyKey');
    for (const [, item] of Object.entries<any>(spec.paths)) for (const [, op] of Object.entries<any>(item)) for (const [code, resp] of Object.entries<any>(op.responses ?? {}))
      if (!code.startsWith('2') && !code.startsWith('3') && !/#\/components\/responses\/(Problem|RateLimited|InternalError)$/.test(resp.$ref ?? '')) expect(Object.keys(resp.content ?? {})).toContain('application/problem+json');
  });
});
