import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { PaymentProviderError } from '../../src/ports.js';
import { StripeFixtures, stripeEvent } from '../../src/fakes/fake-payments.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/**
 * POST /v1/me/payment-method: klient z automatycznym odnawianiem (karta) po nieudanej płatności albo przy zmianie karty dostaje adres portalu płatności
 * dostawcy. Do tej pory front dla takiego klienta wołał nieistniejącą trasę (atrapa „nie ma w backendzie”), więc „Zapłać teraz” kończyło się błędem
 * i klient z kartą, któremu nie przeszła płatność, nie miał jak zapłacić ani zmienić karty.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

async function paidCard(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: `sub_${o.subdomain}` });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}
async function failInvoice(o: OrderResult) {
  await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: `in_f_${Math.random()}`, subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur' }), { created: h.clock.now() }));
  await h.queue.drain();
}
const open = async (o: OrderResult, query = '') => h.api('POST', `/v1/me/payment-method${query}`, { token: await h.tokenFor(o.accountId) });

describe('portal płatności dla odnawiania automatycznego', () => {
  it('aktywna karta: 200 z adresem portalu w kształcie odpowiedzi renew; portal dla klienta tej subskrypcji z adresem powrotu na stronę rozliczeń', async () => {
    const o = await paidCard();
    const r = await open(o);
    expect(r.status).toBe(200);
    expect(r.json.subscriptionId).toBe(o.subscriptionId);
    expect(r.json.payment).toMatchObject({ provider: 'stripe', billingMode: 'recurring', method: 'card', blikMode: null, amountMinor: 349, currency: 'EUR' });
    expect(r.json.payment.checkoutUrl).toMatch(/^https:\/\/billing\.fake\.invalid\/portal\//);
    expect(h.payments.portals).toHaveLength(1);
    const customer = (await h.ctx.db.query(`SELECT provider_customer_id FROM accounts WHERE id=$1`, [o.accountId])).rows[0].provider_customer_id;
    expect(h.payments.portals[0]).toMatchObject({ customerId: customer });
    expect(h.payments.portals[0]!.returnUrl).toMatch(/\/dashboard\/billing$/);
  });

  it('po nieudanej płatności (past_due) i po zawieszeniu za brak płatności klient nadal może otworzyć portal', async () => {
    const o = await paidCard();
    h.clock.advanceDays(30);
    await failInvoice(o);
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    expect((await open(o)).status).toBe(200);
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx); await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect((await open(o)).status).toBe(200);
  });

  it('każde wywołanie to świeża sesja: adresu portalu nie powtarzamy z cache idempotencji', async () => {
    const o = await paidCard();
    const a = await open(o);
    const b = await open(o);
    expect(a.json.payment.checkoutUrl).not.toBe(b.json.payment.checkoutUrl);
    expect(h.payments.portals).toHaveLength(2);
  });

  it('subskrypcja płacona ręcznie (BLIK): 409 not_recurring, bez sesji u dostawcy', async () => {
    const o = await paidCard();
    await h.ctx.db.query(`UPDATE subscriptions SET billing_mode='manual_renewal' WHERE id=$1`, [o.subscriptionId]);
    const r = await open(o);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('not_recurring');
    expect(h.payments.portals).toHaveLength(0);
  });

  it('plan darmowy: 409 free_plan; niezapłacone zamówienie: 409 renewal_not_allowed (nie mylące „płatna ręcznie”)', async () => {
    const u = await h.signup();
    const free = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'trial-14d', subdomain: `pm${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
    });
    expect(free.status).toBe(202);
    const r1 = await h.api('POST', '/v1/me/payment-method', { token: u.token });
    expect(r1.status).toBe(409);
    expect(r1.json.code).toBe('free_plan');

    const pending = await placeOrder(h); // checkout bez płatności: pending_payment
    const r2 = await open(pending);
    expect(r2.status).toBe(409);
    expect(r2.json.code).toBe('renewal_not_allowed');
    expect(h.payments.portals).toHaveLength(0);
  });

  it('konto zawieszone przez admina: 409 suspended_by_admin (płatność niczego nie odblokuje)', async () => {
    const o = await paidCard();
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended', suspended_by_admin=true, suspended_at=$2, delete_after=$3 WHERE id=$1`, [o.subscriptionId, h.clock.now(), new Date(h.clock.now().getTime() + 60 * 86_400_000)]);
    const r = await open(o);
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('suspended_by_admin');
    expect(h.payments.portals).toHaveLength(0);
  });

  it('cudza subskrypcja w zapytaniu: 404, a własna osoba klienta nie miesza się z cudzą', async () => {
    const mine = await paidCard();
    const theirs = await paidCard();
    const r = await open(mine, `?subscriptionId=${theirs.subscriptionId}`);
    expect(r.status).toBe(404);
    expect(r.json.code).toBe('subscription_not_found');
    expect(h.payments.portals).toHaveLength(0);
    const own = await open(mine, `?subscriptionId=${mine.subscriptionId}`);
    expect(own.status).toBe(200);
    expect(own.json.subscriptionId).toBe(mine.subscriptionId);
  });

  it('bez sesji 401', async () => {
    await paidCard();
    const r = await h.api('POST', '/v1/me/payment-method', {});
    expect(r.status).toBe(401);
    expect(h.payments.portals).toHaveLength(0);
  });

  it('portal nieskonfigurowany u dostawcy albo brak obsługi w dostawcy: 502 payment_provider_error, nic nie zapisane', async () => {
    const o = await paidCard();
    const original = h.payments.createPortalSession;
    h.payments.createPortalSession = async () => { throw new PaymentProviderError('Stripe invalid_request_error', { type: 'invalid_request_error' }); };
    const rejected = await open(o);
    expect(rejected.status).toBe(502);
    expect(rejected.json.code).toBe('payment_provider_error');
    (h.payments as { createPortalSession?: unknown }).createPortalSession = undefined;
    const unsupported = await open(o);
    expect(unsupported.status).toBe(502);
    expect(unsupported.json.code).toBe('payment_provider_error');
    h.payments.createPortalSession = original;
    expect((await open(o)).status).toBe(200);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('audyt: zapis payment_method.portal_opened bez adresu portalu i bez danych osobowych', async () => {
    const o = await paidCard();
    const r = await open(o);
    const rows = (await h.ctx.db.query(`SELECT actor_id, entity_id, meta FROM audit_log WHERE action='payment_method.portal_opened'`)).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: o.accountId, entity_id: o.subscriptionId });
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(r.json.payment.checkoutUrl);
    expect(dump).not.toContain(o.email);
  });
});
