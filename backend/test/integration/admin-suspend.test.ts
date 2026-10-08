import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { issueToken } from '../../src/services/auth.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { DAY_MS } from '../../src/domain/time.js';

let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
const PROVIDER_SUB = (o: OrderResult) => `sub_${o.subdomain}`;

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}
async function activeOrder(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: PROVIDER_SUB(o) });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}
async function adminSuspended(): Promise<{ o: OrderResult; admin: Awaited<ReturnType<typeof makeAdmin>> }> {
  const o = await activeOrder();
  const admin = await makeAdmin();
  const r = await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
  expect(r.status).toBe(200);
  await h.queue.drain();
  expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
  return { o, admin };
}
const paid = (o: OrderResult, invoiceId: string, created: Date, periodEnd: Date, eventId?: string) =>
  stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId, subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount: 349, currency: 'eur', periodStart: new Date(created.getTime() - 86400000), periodEnd }), { created, id: eventId });
const deliver = async (ev: ReturnType<typeof stripeEvent>) => { await h.postWebhook(ev); await h.queue.drain(); };
const payRows = async (id: string) => (await h.ctx.db.query(`SELECT status FROM payments WHERE provider_payment_id=$1`, [id])).rows.map((r: any) => r.status);
const evStatus = async () => (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.paid' ORDER BY id DESC LIMIT 1`)).rows[0]?.status;

describe('suspended_by_admin: schema', () => {
  it('subscriptions.suspended_by_admin is boolean NOT NULL DEFAULT false; existing flows leave it false', async () => {
    const c = (await h.ctx.db.query(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name='subscriptions' AND column_name='suspended_by_admin'`)).rows[0];
    expect(c).toEqual({ data_type: 'boolean', is_nullable: 'NO', column_default: 'false' });
    const o = await activeOrder();
    expect((await subRow(h, o.subscriptionId)).suspended_by_admin).toBe(false);
  });
  it('docs/schema.sql documents the column (generated from migrations)', () => {
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toMatch(/ADD COLUMN suspended_by_admin boolean NOT NULL DEFAULT false/);
  });
});

describe('ADMIN_SUSPEND sets the flag; payments cannot lift it', () => {
  it('admin suspend => suspended_by_admin=true, status suspended, container stopped', async () => {
    const { o } = await adminSuspended();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(s.suspended_by_admin).toBe(true);
    expect((await instRow(h, o.instanceId)).status).toBe('stopped');
  });

  it('payment on an admin-suspended account => status unchanged, payment recorded, period extended, container still stopped', async () => {
    const { o } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    h.clock.advanceDays(3);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_admin_held', h.clock.now(), end));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(s.suspended_by_admin).toBe(true);
    expect(await payRows('in_admin_held')).toEqual(['succeeded']);
    expect(s.current_period_end.toISOString()).toBe(end.toISOString());
    expect(s.next_billing_at.toISOString()).toBe(end.toISOString());
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    expect((await instRow(h, o.instanceId)).status).toBe('stopped');
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='service_restored'`)).toBe(0);
    expect(await evStatus()).toBe('processed');
    // suspended_at / delete_after (retencja) nie zostały wyzerowane przez płatność
    expect(s.suspended_at).not.toBeNull();
    expect(s.delete_after).not.toBeNull();
  });

  it('LATE (stale) payment with a future period on an admin-suspended account => same: recorded + extended, status/container unchanged', async () => {
    const { o } = await adminSuspended();
    // nowsze zdarzenie dostawcy ustawia last_event_at w przyszłości, potem przychodzi starsza wpłata
    const t = h.clock.now();
    await deliver(stripeEvent('customer.subscription.updated', { id: PROVIDER_SUB(o), object: 'subscription', status: 'active', metadata: { gh_subscription_id: o.subscriptionId } }, { created: new Date(t.getTime() + 100_000) }));
    const before = await subRow(h, o.subscriptionId);
    expect(before.last_event_at.getTime()).toBe(t.getTime() + 100_000);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_admin_late', new Date(t.getTime() + 50_000), end));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(s.suspended_by_admin).toBe(true);
    expect(await payRows('in_admin_late')).toEqual(['succeeded']);
    expect(s.current_period_end.toISOString()).toBe(end.toISOString());
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    expect(await evStatus()).toBe('skipped_stale');
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND meta->>'reason' LIKE '%late_event'`, [o.subscriptionId])).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='service_restored'`)).toBe(0);
  });

  it('manual_renewal payment (payment_intent.succeeded) on an admin-suspended account => status unchanged, payment recorded, container stopped', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_first', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    const admin = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    await h.queue.drain();
    const before = await subRow(h, o.subscriptionId);
    h.clock.advanceDays(2);
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_held', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('suspended');
    expect(await payRows('pi_held')).toEqual(['succeeded']);
    expect(s.current_period_end.getTime()).toBeGreaterThan(before.current_period_end.getTime());
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
  });

  it('the same payment delivered twice still has the effect once (idempotent)', async () => {
    const { o } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    const ev = paid(o, 'in_admin_dup', new Date(h.clock.now().getTime() + 1000), end, 'evt_admin_dup');
    await deliver(ev); await deliver(ev);
    expect(await payRows('in_admin_dup')).toEqual(['succeeded']);
    expect((await subRow(h, o.subscriptionId)).version).toBe(before.version + 1);
  });

  it('REGRESSION: payment on an account suspended by past_due/grace expiry (no admin flag) still restores active + container', async () => {
    const o = await activeOrder();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_reg', subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    const mid = await subRow(h, o.subscriptionId);
    expect(mid.status).toBe('suspended');
    expect(mid.suspended_by_admin).toBe(false);
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    await deliver(paid(o, 'in_reg_ok', h.clock.now(), new Date(h.clock.now().getTime() + 31 * DAY_MS)));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.suspended_by_admin).toBe(false);
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true);
  });
});

describe('unsuspend (admin, 2FA, audited)', () => {
  it('unsuspend => active, suspended_by_admin=false, dunning cleared, container running again, audit entry, then payments work normally', async () => {
    const { o, admin } = await adminSuspended();
    const r = await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ id: o.subscriptionId, status: 'active' });
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.suspended_by_admin).toBe(false);
    expect(s.suspended_at).toBeNull();
    expect(s.delete_after).toBeNull();
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true);
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE actor_type='admin' AND actor_id=$1 AND entity_id=$2 AND action='subscription.ADMIN_RESUME' AND meta->>'reason'='unsuspend' AND meta->>'from'='suspended' AND meta->>'to'='active'`, [admin.id, o.subscriptionId])).toBe(1);
    const view = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(view).toMatchObject({ status: 'active', suspensionReason: null });
  });
  it('unsuspend on a subscription that is not suspended by admin => 409 problem+json, nothing changes', async () => {
    const o = await activeOrder();
    const admin = await makeAdmin();
    const r = await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('not_suspended_by_admin');
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await h.api('POST', `/v1/admin/subscriptions/${randomUUID()}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } })).status).toBe(404);
  });
  it('requires an admin session WITH 2FA: anonymous 401, customer 403, password-only admin token 403', async () => {
    const { o, admin } = await adminSuspended();
    const url = `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`;
    expect((await h.api('POST', url)).status).toBe(401);
    expect((await h.api('POST', url, { token: o.token })).status).toBe(403);
    const row = (await h.ctx.db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [admin.id])).rows[0];
    const weak = issueToken(h.ctx, row, false).token;
    const r = await h.api('POST', url, { token: weak });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('admin_2fa_required');
    expect((await subRow(h, o.subscriptionId)).suspended_by_admin).toBe(true);
  });
  it('legacy POST …/resume also lifts an admin suspension (same ADMIN_RESUME event) and clears the flag', async () => {
    const { o, admin } = await adminSuspended();
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/resume`, { token: admin.token, body: { reason: 'Powód testowy' } })).json.status).toBe('active');
    expect((await subRow(h, o.subscriptionId)).suspended_by_admin).toBe(false);
  });
});

describe('scheduler vs admin suspension (retention logic preserved)', () => {
  it('admin suspension is NOT indefinite: same clock as non-payment – scheduled_deletion (+warning mail) at suspended_at + RETENTION_DAYS, purge only after delete_after (>= warning window)', async () => {
    const { o } = await adminSuspended();
    const s0 = await subRow(h, o.subscriptionId);
    const warnAt = s0.warn_deletion_at as Date;
    const deleteAfter = s0.delete_after as Date;
    expect(warnAt.getTime() - (s0.suspended_at as Date).getTime()).toBe(60 * DAY_MS);
    expect(deleteAfter.getTime() - warnAt.getTime()).toBe(14 * DAY_MS);
    h.clock.set(new Date(warnAt.getTime() - 1000));
    let rep = await runSchedulerTick(h.ctx);
    expect(rep.warned).toBe(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    h.clock.set(warnAt); // dokładnie po 60 dniach: jak dla konta bez płatności
    rep = await runSchedulerTick(h.ctx);
    expect(rep.warned).toBe(1);
    expect(rep.purged).toBe(0);
    const s1 = await subRow(h, o.subscriptionId);
    expect(s1.status).toBe('scheduled_deletion'); // droga przez scheduled_deletion, nigdy suspended -> deleted
    expect(s1.suspended_by_admin).toBe(true);
    expect(s1.deletion_warned_at).not.toBeNull();
    expect((s1.delete_after as Date).getTime()).toBeGreaterThanOrEqual(warnAt.getTime() + 14 * DAY_MS);
    expect(h.mongo.dropped).toHaveLength(0);
    expect(await h.ctx.db.query(`SELECT 1 FROM email_outbox WHERE template='deletion_warning' AND to_email=$1`, [o.email]).then((r) => r.rowCount)).toBe(1);
    // purge dopiero po delete_after
    h.clock.set(new Date((s1.delete_after as Date).getTime() - 1000));
    expect((await runSchedulerTick(h.ctx)).purged).toBe(0);
    h.clock.set(s1.delete_after as Date);
    expect((await runSchedulerTick(h.ctx)).purged).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
  });
  it('payment during admin suspension does not shorten or cancel the clock (suspended_at/delete_after intact) and does not revive; the clock still runs to scheduled_deletion', async () => {
    const { o } = await adminSuspended();
    const s0 = await subRow(h, o.subscriptionId);
    h.clock.set(new Date((s0.warn_deletion_at as Date).getTime() - DAY_MS));
    await deliver(paid(o, 'in_hold_pay', h.clock.now(), new Date(h.clock.now().getTime() + 31 * DAY_MS)));
    const s1 = await subRow(h, o.subscriptionId);
    expect(s1.status).toBe('suspended');
    expect((s1.delete_after as Date).toISOString()).toBe((s0.delete_after as Date).toISOString());
    expect((s1.suspended_at as Date).toISOString()).toBe((s0.suspended_at as Date).toISOString());
    h.clock.set(s0.warn_deletion_at as Date);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.warned).toBe(1);
    expect(rep.purged).toBe(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.mongo.dropped).toHaveLength(0);
  });
  it('control: the same timeline WITHOUT the flag is moved to scheduled_deletion at warn_deletion_at (unchanged behaviour)', async () => {
    const o = await activeOrder();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_ctl', subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    const s0 = await subRow(h, o.subscriptionId);
    h.clock.set(s0.warn_deletion_at as Date);
    expect((await runSchedulerTick(h.ctx)).warned).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
  });
  it('after retention moved an admin-suspended account to scheduled_deletion, payment still does not revive it; unsuspend does', async () => {
    const { o } = await adminSuspended();
    const s0 = await subRow(h, o.subscriptionId);
    h.clock.set(s0.warn_deletion_at as Date);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    await deliver(paid(o, 'in_sd_pay', h.clock.now(), new Date(h.clock.now().getTime() + 31 * DAY_MS)));
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    const admin = await makeAdmin(); // JWT z poprzedniego logowania wygasł po przesunięciu zegara
    const un = await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    expect(un.json.status).toBe('active');
    await h.queue.drain();
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true);
    expect((await subRow(h, o.subscriptionId)).suspended_by_admin).toBe(false);
  });
});

describe('customer API: suspensionReason, renew/checkout refused for admin suspension', () => {
  const PROBLEM = 'application/problem+json';
  it('GET /v1/me/subscription: suspensionReason is null unless status=suspended; "admin" for admin suspension; "payment" otherwise; status/shape otherwise unchanged', async () => {
    const o = await activeOrder();
    const tok = () => h.tokenFor(o.accountId);
    const get = async () => (await h.api('GET', '/v1/me/subscription', { token: await tok() })).json;
    const active = await get();
    expect(active.status).toBe('active');
    expect(active.suspensionReason).toBeNull();
    const admin = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    const v = await get();
    expect(v.status).toBe('suspended');
    expect(v.suspensionReason).toBe('admin');
    expect(Object.keys(v).sort()).toEqual([...Object.keys(active)].sort()); // to samo pole istnieje w każdym stanie
    // /v1/me niesie ten sam widok
    expect((await h.api('GET', '/v1/me', { token: await tok() })).json.subscription.suspensionReason).toBe('admin');
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    expect((await get()).suspensionReason).toBeNull();
    // zawieszenie z braku płatności
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_sr', subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await get())).toMatchObject({ status: 'past_due', suspensionReason: null });
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    expect(await get()).toMatchObject({ status: 'suspended', suspensionReason: 'payment' });
  });
  it('scheduled_deletion (client status suspended) also reports the reason', async () => {
    const { o } = await adminSuspended();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at as Date);
    await runSchedulerTick(h.ctx);
    const v = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(v).toMatchObject({ status: 'suspended', deletionScheduled: true, suspensionReason: 'admin' });
  });
  it('POST /v1/me/renew for suspensionReason=admin => 409 application/problem+json …/suspended-by-admin, no payment session created', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_a', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    const admin = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    const r = await h.api('POST', '/v1/me/renew', { token: await h.tokenFor(o.accountId), headers: { 'idempotency-key': 'renew-admin-0001' }, body: { method: 'blik' } });
    expect(r.status).toBe(409);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json).toMatchObject({ type: 'https://glucarehub.com/problems/suspended-by-admin', status: 409, code: 'suspended_by_admin', suspensionReason: 'admin' });
    expect(h.payments.checkouts.filter((c) => c.kind === 'renewal')).toHaveLength(0);
    // klucz idempotencji nie zostaje zablokowany po błędzie
    expect((await h.api('POST', '/v1/me/renew', { token: await h.tokenFor(o.accountId), headers: { 'idempotency-key': 'renew-admin-0001' }, body: { method: 'blik' } })).status).toBe(409);
  });
  it('POST /v1/checkout for an admin-suspended account => 409 problem+json suspended-by-admin (also with an otherwise invalid plan), nothing created', async () => {
    const { o } = await adminSuspended();
    const before = await n('SELECT count(*)::int AS n FROM subscriptions');
    const body = { planId: 'standard-month-eur', subdomain: 'another-try', apiSecret: 'my-very-secret-api-123', method: 'card', settings: {} };
    const r = await h.api('POST', '/v1/checkout', { token: await h.tokenFor(o.accountId), headers: { 'idempotency-key': randomUUID() }, body });
    expect(r.status).toBe(409);
    expect(r.headers['content-type']).toContain(PROBLEM);
    expect(r.json).toMatchObject({ type: 'https://glucarehub.com/problems/suspended-by-admin', code: 'suspended_by_admin', suspensionReason: 'admin' });
    expect(await n('SELECT count(*)::int AS n FROM subscriptions')).toBe(before);
    expect(h.payments.checkouts.filter((c) => c.subscriptionId === o.subscriptionId && c.kind !== 'initial')).toHaveLength(0);
  });
  it('renew for a payment-suspended (no admin flag) account is NOT affected (regression: still allowed for manual_renewal)', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_b', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    h.clock.advanceDays(45);
    await runSchedulerTick(h.ctx);
    h.clock.advanceDays(10);
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const r = await h.api('POST', '/v1/me/renew', { token: await h.tokenFor(o.accountId), headers: { 'idempotency-key': 'renew-pay-00001' }, body: { method: 'blik' } });
    expect(r.status).toBe(201);
  });
  it('data export (backups list), support contact path and GDPR deletion stay available while suspended by admin', async () => {
    const { o } = await adminSuspended();
    const tok = await h.tokenFor(o.accountId);
    expect((await h.api('GET', '/v1/me/backups', { token: tok })).status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: tok })).status).toBe(200);
    expect((await h.api('GET', '/v1/me/subscription', { token: tok })).status).toBe(200);
    const del = await h.api('DELETE', '/v1/me', { token: tok, body: { confirm: 'DELETE' } });
    expect(del.status).toBe(202);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
  });
  it('admin account list exposes suspendedByAdmin (no secrets)', async () => {
    const { o, admin } = await adminSuspended();
    const items = (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items;
    expect(items.find((x: any) => x.id === o.accountId).subscription.suspendedByAdmin).toBe(true);
  });
});

describe('OpenAPI documents suspensionReason and unsuspend', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
  it('Subscription.suspensionReason: nullable enum [payment, admin] and real responses conform to it', async () => {
    const p = spec.components.schemas.Subscription.properties.suspensionReason;
    expect(p.type).toEqual(['string', 'null']);
    expect(p.enum).toEqual(['payment', 'admin', null]);
    expect(Object.keys(spec.components.schemas.Subscription.properties)).not.toContain('suspendedReason');
    const { o } = await adminSuspended();
    const v = (await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json;
    expect(p.enum).toContain(v.suspensionReason);
    // każde pole widoku jest opisane w schemacie (i odwrotnie) – dryf kontraktu wykryty w obie strony
    expect(Object.keys(v).sort()).toEqual(Object.keys(spec.components.schemas.Subscription.properties).sort());
  });
  it('unsuspend route is documented as admin+bearer with 401/403/404/409 problem responses; renew and checkout document the 409', () => {
    const op = spec.paths['/v1/admin/subscriptions/{id}/unsuspend'].post;
    expect(op.tags).toContain('admin');
    expect(op.security).toEqual([{ bearer: [] }, { cookieAuth: [] }]);
    for (const c of ['200', '401', '403', '404', '409']) expect(op.responses[c]).toBeDefined();
    expect(spec.paths['/v1/me/renew'].post.responses['409']).toBeDefined();
    expect(spec.paths['/v1/me/renew'].post.description).toContain('suspended-by-admin');
    expect(spec.paths['/v1/checkout'].post.description).toContain('suspended-by-admin');
    expect(spec.components.schemas.Problem.properties.code.description).toContain('suspended_by_admin');
    expect(spec.components.schemas.Problem.properties.suspensionReason).toBeDefined();
  });
});

describe('payment.received_on_admin_suspended (audit do ręcznego zwrotu) + paidWhileAdminSuspended', () => {
  const ACTION = 'payment.received_on_admin_suspended';
  const audits = async (subId: string) => (await h.ctx.db.query(`SELECT * FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [ACTION, subId])).rows;
  const flag = async (admin: { token: string }, accountId: string) =>
    (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items.find((x: any) => x.id === accountId).subscription.paidWhileAdminSuspended;

  it('regular invoice.paid on flagged account => status suspended, exactly one audit entry with the required meta (no e-mail, no health data)', async () => {
    const { o, admin } = await adminSuspended();
    expect(await flag(admin, o.accountId)).toBe(false); // przed wpłatą
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_ras_1', new Date(h.clock.now().getTime() + 1000), end, 'evt_ras_1'));
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const rows = await audits(o.subscriptionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].entity_type).toBe('subscription');
    expect(rows[0].actor_type).toBe('provider');
    expect(rows[0].meta).toMatchObject({ paymentId: 'in_ras_1', amountMinor: 349, currency: 'EUR', providerEventId: 'evt_ras_1', periodEnd: end.toISOString(), late: false });
    expect(typeof rows[0].meta.eventRowId).toBe('number');
    const dump = JSON.stringify(rows).toLowerCase();
    expect(dump).not.toContain('@'); // brak e-maila
    for (const needle of ['mmol', 'glucose', 'sgv', 'api_secret', 'password']) expect(dump).not.toContain(needle);
    expect(await flag(admin, o.accountId)).toBe(true);
  });

  it('LATE (stale) payment on flagged account => status suspended, exactly one audit entry (late=true)', async () => {
    const { o, admin } = await adminSuspended();
    const t = h.clock.now();
    await deliver(stripeEvent('customer.subscription.updated', { id: PROVIDER_SUB(o), object: 'subscription', status: 'active', metadata: { gh_subscription_id: o.subscriptionId } }, { created: new Date(t.getTime() + 100_000) }));
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_ras_late', new Date(t.getTime() + 50_000), end, 'evt_ras_late'));
    expect(await evStatus()).toBe('skipped_stale');
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const rows = await audits(o.subscriptionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toMatchObject({ paymentId: 'in_ras_late', amountMinor: 349, currency: 'EUR', providerEventId: 'evt_ras_late', late: true });
    expect(await flag(admin, o.accountId)).toBe(true);
  });

  it('manual_renewal payment_intent.succeeded on flagged account => one audit entry', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_ras_first', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    const admin = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: admin.token, body: { reason: 'Powód testowy' } });
    await h.queue.drain();
    expect(await audits(o.subscriptionId)).toHaveLength(0); // wpłata sprzed zawieszenia nie jest śladem
    h.clock.advanceDays(2);
    await deliver(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_ras_held', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const rows = await audits(o.subscriptionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toMatchObject({ paymentId: 'pi_ras_held', amountMinor: 1499, currency: 'PLN' });
  });

  it('duplicate delivery of the same event, and the same payment in a different event => still one audit entry', async () => {
    const { o } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    const at = new Date(h.clock.now().getTime() + 1000);
    const ev = paid(o, 'in_ras_dup', at, end, 'evt_ras_dup');
    await deliver(ev); await deliver(ev);
    await deliver(paid(o, 'in_ras_dup', at, end, 'evt_ras_dup_other'));
    expect(await payRows('in_ras_dup')).toEqual(['succeeded']);
    expect(await audits(o.subscriptionId)).toHaveLength(1);
  });

  it('PARALLEL duplicates (8 workers on one event + two different events with the same payment) => one audit entry', async () => {
    const { processWebhookEvent } = await import('../../src/services/webhooks.js');
    const { o } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    const at = new Date(h.clock.now().getTime() + 1000);
    await h.postWebhook(paid(o, 'in_ras_par', at, end, 'evt_ras_par_a'));
    await h.postWebhook(paid(o, 'in_ras_par', at, end, 'evt_ras_par_b'));
    const ids = (await h.ctx.db.query(`SELECT id FROM webhook_events WHERE event_id IN ('evt_ras_par_a','evt_ras_par_b') ORDER BY id`)).rows.map((r: any) => r.id);
    await Promise.all([...ids, ids[0], ids[0], ids[0], ids[0], ids[0], ids[0], ids[0]].map((id) => processWebhookEvent(h.ctx, id)));
    await h.queue.drain();
    expect(await payRows('in_ras_par')).toEqual(['succeeded']);
    expect(await audits(o.subscriptionId)).toHaveLength(1);
  });

  it('account WITHOUT the flag => no such audit entry, flag false, status logic unchanged', async () => {
    const o = await activeOrder();
    const admin = await makeAdmin();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_ras_none', new Date(h.clock.now().getTime() + 1000), end, 'evt_ras_none'));
    expect(await payRows('in_ras_none')).toEqual(['succeeded']);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await audits(o.subscriptionId)).toHaveLength(0);
    expect(await flag(admin, o.accountId)).toBe(false);
  });

  it('after unsuspend the historic entry stays (support still needs it for the refund) and the flag remains true', async () => {
    const { o, admin } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_ras_hist', new Date(h.clock.now().getTime() + 1000), end, 'evt_ras_hist'));
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    expect(await audits(o.subscriptionId)).toHaveLength(1);
    expect(await flag(admin, o.accountId)).toBe(true);
  });

  it('OpenAPI: AdminAccount.subscription.paidWhileAdminSuspended is boolean and the real response conforms (both directions)', async () => {
    const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
    const props = spec.components.schemas.AdminAccount.properties.subscription.properties;
    expect(props.paidWhileAdminSuspended.type).toBe('boolean');
    const { o, admin } = await adminSuspended();
    const item = (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items.find((x: any) => x.id === o.accountId);
    expect(typeof item.subscription.paidWhileAdminSuspended).toBe('boolean');
    expect(Object.keys(item.subscription).sort()).toEqual(Object.keys(props).sort());
    expect(Object.keys(item).sort()).toEqual(Object.keys(spec.components.schemas.AdminAccount.properties).sort());
  });
});

describe('mark-refunded: paidWhileAdminSuspended shows only UNREFUNDED payments', () => {
  const ACTION = 'payment.received_on_admin_suspended';
  const audits = async (subId: string, action = ACTION) => (await h.ctx.db.query(`SELECT * FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, subId])).rows;
  const flag = async (admin: { token: string }, accountId: string) =>
    (await h.api('GET', '/v1/admin/accounts', { token: admin.token })).json.items.find((x: any) => x.id === accountId).subscription.paidWhileAdminSuspended;
  const payUuid = async (providerPaymentId: string) => (await h.ctx.db.query(`SELECT id FROM payments WHERE provider_payment_id=$1`, [providerPaymentId])).rows[0].id as string;
  const payRow = async (providerPaymentId: string) => (await h.ctx.db.query(`SELECT * FROM payments WHERE provider_payment_id=$1`, [providerPaymentId])).rows[0];
  const heldPayment = async (invoiceId: string) => {
    const { o, admin } = await adminSuspended();
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, invoiceId, new Date(h.clock.now().getTime() + 1000), end, `evt_${invoiceId}`));
    return { o, admin, pid: await payUuid(invoiceId) };
  };

  it('migration 003: payments.refund_handled_at timestamptz NULL, documented in docs/schema.sql', async () => {
    const c = (await h.ctx.db.query(`SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name='payments' AND column_name='refund_handled_at'`)).rows[0];
    expect(c).toEqual({ data_type: 'timestamp with time zone', is_nullable: 'YES' });
    expect(readFileSync(new URL('../../docs/schema.sql', import.meta.url), 'utf8')).toMatch(/ADD COLUMN refund_handled_at timestamptz NULL/);
  });

  it('after mark-refunded: flag false, received_on_admin_suspended audit stays, payment.refund_marked audit written, marker set', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_1');
    expect(await flag(admin, o.accountId)).toBe(true);
    expect((await payRow('in_mr_1')).refund_handled_at).toBeNull();
    h.clock.advance(60_000); // krócej niż TTL sesji admina (2 h)
    const r = await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ id: pid, alreadyMarked: false });
    expect(await flag(admin, o.accountId)).toBe(false);
    expect(await audits(o.subscriptionId)).toHaveLength(1);
    const marked = await audits(o.subscriptionId, 'payment.refund_marked');
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatchObject({ actor_type: 'admin', actor_id: admin.id, entity_type: 'subscription' });
    expect(marked[0].meta.paymentId).toBe('in_mr_1');
    expect((await payRow('in_mr_1')).refund_handled_at.toISOString()).toBe(r.json.refundHandledAt);
    expect((await payRow('in_mr_1')).status).toBe('succeeded'); // księgowość płatności nietknięta
  });

  it('repeat mark-refunded is idempotent: same marker, alreadyMarked=true, no second refund_marked audit', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_idem');
    const r1 = await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    h.clock.advance(60_000);
    const r2 = await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    expect(r2.status).toBe(200);
    expect(r2.json.alreadyMarked).toBe(true);
    expect(r2.json.refundHandledAt).toBe(r1.json.refundHandledAt);
    expect((await payRow('in_mr_idem')).refund_handled_at.toISOString()).toBe(r1.json.refundHandledAt);
    expect(await audits(o.subscriptionId, 'payment.refund_marked')).toHaveLength(1);
    // równolegle
    const rs = await Promise.all([1, 2, 3, 4].map(() => h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token })));
    expect(rs.every((x) => x.status === 200 && x.json.refundHandledAt === r1.json.refundHandledAt)).toBe(true);
    expect(await audits(o.subscriptionId, 'payment.refund_marked')).toHaveLength(1);
  });

  it('parallel first marks: one marker, one refund_marked audit', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_par');
    const rs = await Promise.all([1, 2, 3, 4].map(() => h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token })));
    expect(rs.every((x) => x.status === 200)).toBe(true);
    expect(rs.filter((x) => x.json.alreadyMarked === false)).toHaveLength(1);
    expect(await audits(o.subscriptionId, 'payment.refund_marked')).toHaveLength(1);
  });

  it('without 2FA / without token / as customer: refused, nothing changes', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_auth');
    const url = `/v1/admin/payments/${pid}/mark-refunded`;
    expect((await h.api('POST', url)).status).toBe(401);
    expect((await h.api('POST', url, { token: o.token })).status).toBe(403);
    const row = (await h.ctx.db.query('SELECT id, role, token_version FROM accounts WHERE id=$1', [admin.id])).rows[0];
    const r = await h.api('POST', url, { token: issueToken(h.ctx, row, false).token });
    expect(r.status).toBe(403);
    expect(r.json.code).toBe('admin_2fa_required');
    expect((await payRow('in_mr_auth')).refund_handled_at).toBeNull();
    expect(await flag(admin, o.accountId)).toBe(true);
    expect(await audits(o.subscriptionId, 'payment.refund_marked')).toHaveLength(0);
  });

  it('404 for a missing payment (and non-uuid id => validation error, not 500); 409 for a payment NOT received on an admin-suspended account', async () => {
    const admin = await makeAdmin();
    expect((await h.api('POST', `/v1/admin/payments/${randomUUID()}/mark-refunded`, { token: admin.token })).status).toBe(404);
    const bad = await h.api('POST', `/v1/admin/payments/not-a-uuid/mark-refunded`, { token: admin.token });
    expect(bad.status).toBeLessThan(500);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    const o = await activeOrder(); // zwykła płatność bez flagi admina
    const pid = (await h.ctx.db.query(`SELECT id FROM payments WHERE subscription_id=$1`, [o.subscriptionId])).rows[0].id;
    const r = await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('payment_not_received_on_admin_suspended');
    expect((await h.ctx.db.query(`SELECT refund_handled_at FROM payments WHERE id=$1`, [pid])).rows[0].refund_handled_at).toBeNull();
    expect(await audits(o.subscriptionId, 'payment.refund_marked')).toHaveLength(0);
  });

  it('a payment made BEFORE the admin suspension is not refundable via this action (409) even on a now-suspended account', async () => {
    const { o, admin } = await adminSuspended();
    const pid = (await h.ctx.db.query(`SELECT id FROM payments WHERE subscription_id=$1 ORDER BY created_at LIMIT 1`, [o.subscriptionId])).rows[0].id;
    expect((await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token })).status).toBe(409);
  });

  it('flag stays true while ANY payment is unrefunded; goes false only after all are marked', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_a');
    const end = new Date((await subRow(h, o.subscriptionId)).current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_mr_b', new Date(h.clock.now().getTime() + 5000), end, 'evt_in_mr_b'));
    const pid2 = await payUuid('in_mr_b');
    expect(await audits(o.subscriptionId)).toHaveLength(2);
    await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    expect(await flag(admin, o.accountId)).toBe(true);
    await h.api('POST', `/v1/admin/payments/${pid2}/mark-refunded`, { token: admin.token });
    expect(await flag(admin, o.accountId)).toBe(false);
  });

  it('after unsuspend: account active, received_on_admin_suspended audit stays; flag still true until marked, false after', async () => {
    const { o, admin, pid } = await heldPayment('in_mr_unsusp');
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: admin.token, body: { reason: 'Powód testowy' } })).status).toBe(200);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await audits(o.subscriptionId)).toHaveLength(1);
    expect(await flag(admin, o.accountId)).toBe(true);
    expect((await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token })).status).toBe(200);
    expect(await flag(admin, o.accountId)).toBe(false);
    expect(await audits(o.subscriptionId)).toHaveLength(1);
  });

  it('payment on a past_due account WITHOUT the admin flag creates no such audit entry (account restored to active)', async () => {
    const o = await activeOrder();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_pd', subscriptionId: o.subscriptionId, providerSubId: PROVIDER_SUB(o), amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    await deliver(paid(o, 'in_pd_ok', new Date(h.clock.now().getTime() + 1000), new Date(h.clock.now().getTime() + 31 * DAY_MS), 'evt_pd_ok'));
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await audits(o.subscriptionId)).toHaveLength(0);
  });

  it('payment on a flagged account does NOT restart the container (fake runtime stays stopped, no start calls), regular and late', async () => {
    const { o } = await adminSuspended();
    const c = () => h.runtime.containers.get(`ns-${o.subdomain}`)!;
    expect(c().running).toBe(false);
    const before = await subRow(h, o.subscriptionId);
    const end = new Date(before.current_period_end.getTime() + 31 * DAY_MS);
    await deliver(paid(o, 'in_rt_1', new Date(h.clock.now().getTime() + 1000), end, 'evt_rt_1'));
    expect(c().running).toBe(false);
    const t = h.clock.now();
    await deliver(stripeEvent('customer.subscription.updated', { id: PROVIDER_SUB(o), object: 'subscription', status: 'active', metadata: { gh_subscription_id: o.subscriptionId } }, { created: new Date(t.getTime() + 100_000) }));
    await deliver(paid(o, 'in_rt_2', new Date(t.getTime() + 50_000), new Date(end.getTime() + 31 * DAY_MS), 'evt_rt_2'));
    expect(await evStatus()).toBe('skipped_stale');
    await h.queue.drain();
    expect(c().running).toBe(false);
    expect((await instRow(h, o.instanceId)).status).toBe('stopped');
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
  });

  it('OpenAPI documents mark-refunded (admin, bearer, 200/401/403/404/409, problem codes) and the real route exists', async () => {
    const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
    const op = spec.paths['/v1/admin/payments/{id}/mark-refunded'].post;
    expect(op.tags).toContain('admin');
    expect(op.security).toEqual([{ bearer: [] }, { cookieAuth: [] }]);
    for (const code of ['200', '401', '403', '404', '409']) expect(op.responses[code]).toBeDefined();
    expect(op.description).toContain('payment.refund_marked');
    expect(op.description).toContain('2FA');
    expect(spec.components.schemas.Problem.properties.code.description).toContain('payment_not_received_on_admin_suspended');
    expect(h.app.routeTable.some((r: any) => r.method === 'POST' && r.url === '/v1/admin/payments/:id/mark-refunded')).toBe(true);
    const { pid, admin } = await heldPayment('in_mr_spec');
    const r = await h.api('POST', `/v1/admin/payments/${pid}/mark-refunded`, { token: admin.token });
    const props = spec.components.schemas.AdminPaymentRefund.properties;
    expect(Object.keys(r.json).sort()).toEqual(Object.keys(props).sort());
    expect(typeof r.json.alreadyMarked).toBe('boolean');
  });
});
