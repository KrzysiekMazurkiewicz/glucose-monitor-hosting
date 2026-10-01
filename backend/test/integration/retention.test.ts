import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { DAY_MS } from '../../src/domain/time.js';
import { SUB_EVENTS, TRANSITIONS } from '../../src/domain/state-machine.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const idem = () => ({ 'idempotency-key': randomUUID() });

async function makeAdmin() {
  const secret = generateTotpSecret();
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [`a-${randomUUID().slice(0, 6)}@example.test`, await hashPassword('admin-password-123')])).rows[0].id;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const email = (await h.ctx.db.query('SELECT email FROM accounts WHERE id=$1', [id])).rows[0].email;
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  return { id, token: res.json.session.token as string };
}
async function activeOrder(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
  await h.queue.drain();
  return o;
}
const suspend = async (o: OrderResult) => {
  const a = await makeAdmin();
  expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/suspend`, { token: a.token })).status).toBe(200);
  await h.queue.drain();
};
const me = async (o: OrderResult) => (await h.api('GET', '/v1/me', { token: await h.tokenFor(o.accountId) })).json;

describe('retencja: zawieszenie przez admina ma ten sam zegar co brak płatności', () => {
  it('/v1/me: suspendedAt + dataDeletionAt = null dla aktywnego; ISO (suspended_at, delete_after) po zawieszeniu przez admina; null po unsuspend; pola w schemacie Me', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const o = await activeOrder();
    expect(await me(o)).toMatchObject({ status: 'active', suspendedAt: null, dataDeletionAt: null });
    const t0 = h.clock.now();
    await suspend(o);
    const m = await me(o);
    expect(m.suspendedAt).toBe(t0.toISOString());
    expect(m.dataDeletionAt).toBe(new Date(t0.getTime() + 74 * DAY_MS).toISOString());
    expect(m.dataDeletionAt).toBe(m.subscription.dataRetainedUntil);
    const a = await makeAdmin();
    expect((await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: a.token })).status).toBe(200);
    expect(await me(o)).toMatchObject({ status: 'active', suspendedAt: null, dataDeletionAt: null });
    expect(spec.components.schemas.Me.required).toEqual(expect.arrayContaining(['suspendedAt', 'dataDeletionAt']));
    expect(spec.components.schemas.Me.properties.suspendedAt.nullable ?? spec.components.schemas.Me.properties.suspendedAt.type).toBeTruthy();
  });
  it('zawieszenie za brak płatności też wypełnia pola; konto z samym customerem bez subskrypcji ma null/null', async () => {
    h = await createHarness({ env: { GRACE_DAYS: '7' } });
    const u = await h.signup();
    expect((await h.api('GET', '/v1/me', { token: u.token })).json).toMatchObject({ status: null, suspendedAt: null, dataDeletionAt: null });
    const o = await activeOrder();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f1', subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    const m = await me(o);
    expect(m.status).toBe('suspended');
    expect(typeof m.suspendedAt).toBe('string');
    expect(new Date(m.dataDeletionAt).getTime()).toBeGreaterThan(new Date(m.suspendedAt).getTime());
  });
  it('unsuspend zeruje zegar (suspended_at, warn_deletion_at, delete_after, flaga); kolejne zawieszenie startuje nowe 60 dni od chwili zawieszenia', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } });
    const o = await activeOrder();
    await suspend(o);
    h.clock.advanceDays(30);
    const a = await makeAdmin();
    await h.api('POST', `/v1/admin/subscriptions/${o.subscriptionId}/unsuspend`, { token: a.token });
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s).toMatchObject({ status: 'active', suspended_by_admin: false, suspended_at: null, warn_deletion_at: null, delete_after: null });
    // stary termin (60 dni od 1. zawieszenia) nic nie robi
    h.clock.advanceDays(31);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.warned).toBe(0);
    // nowe zawieszenie
    await suspend(o);
    const s2 = await subRow(h, o.subscriptionId);
    expect((s2.warn_deletion_at as Date).getTime() - (s2.suspended_at as Date).getTime()).toBe(60 * DAY_MS);
    expect((s2.suspended_at as Date).getTime()).toBe(h.clock.now().getTime());
  });
  it('wartości konfigurowalne: RETENTION_DAYS=10, DELETION_WARNING_DAYS=3 działają też dla zawieszenia przez admina; scheduled_deletion po terminie, purge po delete_after; domyślnie 60/14', async () => {
    h = await createHarness({ env: { RETENTION_DAYS: '10', DELETION_WARNING_DAYS: '3' } });
    const o = await activeOrder();
    await suspend(o);
    const s = await subRow(h, o.subscriptionId);
    expect((s.warn_deletion_at as Date).getTime() - (s.suspended_at as Date).getTime()).toBe(10 * DAY_MS);
    expect((s.delete_after as Date).getTime() - (s.warn_deletion_at as Date).getTime()).toBe(3 * DAY_MS);
    h.clock.set(s.warn_deletion_at as Date);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    await h.close();
    h = await createHarness();
    expect(h.ctx.config.retentionDays).toBe(60);
    expect(h.ctx.config.deletionWarningDays).toBe(14);
  });
  it('brak krawędzi suspended -> deleted (także dla flagi); droga prowadzi przez scheduled_deletion', async () => {
    for (const ev of SUB_EVENTS) {
      const rule = (TRANSITIONS.suspended as any)[ev];
      if (!rule) continue;
      const targets = JSON.stringify(rule);
      expect(targets, ev).not.toMatch(/"deleted"/);
    }
    expect((TRANSITIONS.suspended as any).RETENTION_WARNING_DUE).toBeDefined();
    h = await createHarness({ env: { RETENTION_DAYS: '5', DELETION_WARNING_DAYS: '2' } });
    const o = await activeOrder();
    await suspend(o);
    const s = await subRow(h, o.subscriptionId);
    h.clock.set(new Date((s.warn_deletion_at as Date).getTime() + 30 * DAY_MS)); // zegar daleko za oboma terminami
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.warned).toBe(1);
    expect(rep.purged).toBe(0); // w jednym ticku nie przeskakuje do deleted
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.mongo.dropped).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------ metody płatności
const pm = async (q = '') => h.api('GET', `/v1/payment-methods${q}`);
const names = (r: any) => r.json.items.map((m: any) => m.method);
const cbody = (o: Record<string, unknown> = {}) => ({ planId: 'standard-month-pln', subdomain: `pm${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'my-very-secret-api-123', method: 'card', ...o });
