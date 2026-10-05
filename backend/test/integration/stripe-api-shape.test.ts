import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LegacyStripeFixtures } from '../../src/fakes/fake-payments.js';
import { STRIPE_API_VERSION, StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import { StripeFixtures, createHarness, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/**
 * Zdarzenia w kształcie API przypiętego w SDK (2026-09-30.endive) oraz starszym (sprzed 2025-03-31.basil), bo kształt webhooka zależy
 * od wersji API ustawionej przy endpoincie w Stripe, a nie od SDK. Każde zdarzenie idzie pełną ścieżką: podpis → zapis → kolejka → handler.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const DAY = 86400000;
const n = async (sql: string, params: unknown[] = []) => Number((await h.ctx.db.query(sql, params)).rows[0].n);
const deliver = async (type: string, obj: object, at = h.clock.now(), id?: string) => {
  const res = await h.postWebhook(stripeEvent(type, obj as Record<string, unknown>, { created: at, id }));
  expect(res.status).toBe(200);
  await h.queue.drain();
};
const lastEvent = async (type: string) => (await h.ctx.db.query(`SELECT status, last_error FROM webhook_events WHERE type=$1 ORDER BY id DESC LIMIT 1`, [type])).rows[0];
const payment = async (providerPaymentId: string) => (await h.ctx.db.query(`SELECT status, refund_handled_at, kind FROM payments WHERE provider_payment_id=$1`, [providerPaymentId])).rows[0];
const stripMeta = <T extends Record<string, any>>(inv: T): T => {
  const c = structuredClone(inv) as any;
  if (c.parent?.subscription_details) c.parent.subscription_details.metadata = {};
  if (c.subscription_details) c.subscription_details.metadata = {};
  c.metadata = {};
  return c;
};

describe(`karta, subskrypcja: pełny cykl w kształcie ${STRIPE_API_VERSION}`, () => {
  it('checkout → pierwsza faktura → odnowienie → zmiana okresu → nieudana płatność → wpłata → anulowanie', async () => {
    const o = await placeOrder(h);
    const t0 = h.clock.now();
    await deliver('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_e1', subscriptionId: o.subscriptionId, providerSubId: 'sub_e1', invoiceId: 'in_e1' }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ provider_sub_id: 'sub_e1', status: 'pending_payment', payment_method: 'card' });

    const end1 = new Date(t0.getTime() + 31 * DAY);
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_e1', subscriptionId: o.subscriptionId, providerSubId: 'sub_e1', amount: 349, currency: 'eur', periodStart: t0, periodEnd: end1, reason: 'subscription_create' }));
    let s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.current_period_end.toISOString()).toBe(end1.toISOString());
    expect(await payment('in_e1')).toMatchObject({ status: 'succeeded', kind: 'initial' });
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)?.running).toBe(true);

    h.clock.set(end1);
    const end2 = new Date(end1.getTime() + 28 * DAY);
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_e2', subscriptionId: o.subscriptionId, providerSubId: 'sub_e1', amount: 349, currency: 'eur', periodStart: end1, periodEnd: end2 }));
    s = await subRow(h, o.subscriptionId);
    expect(s.current_period_end.toISOString()).toBe(end2.toISOString());
    expect(await payment('in_e2')).toMatchObject({ status: 'succeeded', kind: 'renewal' });

    h.clock.advance(60_000);
    const end3 = new Date(end2.getTime() + 2 * DAY);
    await deliver('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: 'sub_e1', subscriptionId: o.subscriptionId, status: 'active', cancelAtPeriodEnd: true, periodEnd: end3 }));
    s = await subRow(h, o.subscriptionId);
    expect(s.cancel_at_period_end).toBe(true);
    expect(s.current_period_end.toISOString()).toBe(end2.toISOString());

    h.clock.set(end3);
    await deliver('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_e3', subscriptionId: o.subscriptionId, providerSubId: 'sub_e1', amount: 349, currency: 'eur' }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_failed'`)).toBe(1);

    h.clock.advance(3_600_000);
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_e3', subscriptionId: o.subscriptionId, providerSubId: 'sub_e1', amount: 349, currency: 'eur', periodStart: end3, periodEnd: new Date(end3.getTime() + 31 * DAY) }));
    s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.grace_until).toBeNull();

    h.clock.advance(3_600_000);
    await deliver('customer.subscription.deleted', StripeFixtures.subscriptionDeleted({ providerSubId: 'sub_e1', subscriptionId: o.subscriptionId }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    const statuses = (await h.ctx.db.query(`SELECT DISTINCT status FROM webhook_events`)).rows.map((r) => r.status);
    expect(statuses).toEqual(['processed']);
  });
});

describe.each([
  ['endive (SDK)', StripeFixtures, STRIPE_API_VERSION],
  ['sprzed basil', LegacyStripeFixtures, LegacyStripeFixtures.apiVersion],
] as const)('powiązanie z subskrypcją, kształt %s', (_name, F, apiVersion) => {
  const send = async (type: string, obj: object, at = h.clock.now()) => {
    expect((await h.postWebhook(stripeEvent(type, obj as Record<string, unknown>, { created: at, apiVersion }))).status).toBe(200);
    await h.queue.drain();
  };
  async function active(): Promise<OrderResult> {
    const o = await placeOrder(h);
    await send('invoice.paid', F.invoicePaid({ invoiceId: `in_a_${o.subdomain}`, subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY), reason: 'subscription_create' }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: `sub_${o.subdomain}` });
    return o;
  }

  it('faktura bez metadata gh_* trafia do subskrypcji po id subskrypcji u dostawcy', async () => {
    const o = await active();
    h.clock.advanceDays(30);
    const end = new Date(h.clock.now().getTime() + 31 * DAY);
    await send('invoice.paid', stripMeta(F.invoicePaid({ invoiceId: 'in_nometa', subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: end })));
    expect(await lastEvent('invoice.paid')).toMatchObject({ status: 'processed' });
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(end.toISOString());
    h.clock.advance(60_000);
    await send('invoice.payment_failed', stripMeta(F.invoiceFailed({ invoiceId: 'in_nometa_f', subscriptionId: o.subscriptionId, providerSubId: `sub_${o.subdomain}`, amount: 349, currency: 'eur' })));
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
  });

  it('customer.subscription.updated nie przedłuża current_period_end (ani przy active, ani przy past_due)', async () => {
    const o = await active();
    const paidUntil = (await subRow(h, o.subscriptionId)).current_period_end.toISOString();
    const end = new Date(h.clock.now().getTime() + 45 * DAY);
    h.clock.advance(60_000);
    await send('customer.subscription.updated', F.subscriptionUpdated({ providerSubId: `sub_${o.subdomain}`, subscriptionId: o.subscriptionId, status: 'active', periodEnd: end }));
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(paidUntil);
    h.clock.advance(60_000);
    await send('customer.subscription.updated', F.subscriptionUpdated({ providerSubId: `sub_${o.subdomain}`, subscriptionId: o.subscriptionId, status: 'past_due', periodEnd: end }));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.current_period_end.toISOString()).toBe(paidUntil);
  });

  it('PaymentIntent faktury subskrypcji nie jest liczony drugi raz', async () => {
    const o = await active();
    const obj = F === LegacyStripeFixtures
      ? LegacyStripeFixtures.invoicePaymentIntentSucceeded({ piId: 'pi_inv', invoiceId: `in_a_${o.subdomain}`, amount: 349, currency: 'eur' })
      : StripeFixtures.invoicePaymentIntentSucceeded({ piId: 'pi_inv', amount: 349, currency: 'eur' });
    await send('payment_intent.succeeded', obj);
    expect((await lastEvent('payment_intent.succeeded')).status).toBe('ignored');
    expect(await n(`SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1`, [o.subscriptionId])).toBe(1);
  });
});

describe('przejście na płatny plan i Plus: subskrypcja u dostawcy z parent.subscription_details', () => {
  async function standardPaid() {
    const admin = await h.signup();
    await h.ctx.db.query(`UPDATE accounts SET role='admin' WHERE id=$1`, [admin.accountId]);
    await h.ctx.db.query(`UPDATE plans SET is_active=true, active=true WHERE id='plus'`);
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=12000 WHERE plan_id='plus' AND currency='EUR'`);
    const o = await placeOrder(h);
    await deliver('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_std', subscriptionId: o.subscriptionId, providerSubId: 'sub_std_old' }));
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_std', subscriptionId: o.subscriptionId, providerSubId: 'sub_std_old', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY), reason: 'subscription_create' }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    return o;
  }

  it('Standard → Plus roczny: wpłata nowej subskrypcji przełącza plan i anuluje starą u dostawcy (bez podwójnego obciążenia)', async () => {
    const o = await standardPaid();
    const r = await h.api('POST', '/v1/me/upgrade', { token: o.token, headers: { 'idempotency-key': 'up-plus-1' }, body: { planId: 'plus', interval: 'year', currency: 'EUR', method: 'card' } });
    expect(r.status).toBe(201);
    h.clock.advance(60_000);
    const meta = { gh_kind: 'upgrade', gh_plan_id: 'plus' };
    await deliver('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_plus', subscriptionId: o.subscriptionId, providerSubId: 'sub_plus_new', meta }));
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_plus', subscriptionId: o.subscriptionId, providerSubId: 'sub_plus_new', amount: 12000, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 365 * DAY), reason: 'subscription_create', meta }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ plan_id: 'plus', billing_interval: 'year', provider_sub_id: 'sub_plus_new', status: 'active' });
    expect(h.payments.cancelled).toContainEqual({ providerSubId: 'sub_std_old', atPeriodEnd: false });
  });

  it('wpłata przejścia na plan z INNEJ subskrypcji u dostawcy niż przypięta → manual_review', async () => {
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'trial-checkout-1' }, body: { planId: 'trial-14d', subdomain: 'nsuptrial', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } } });
    expect(r.status, JSON.stringify(r.json)).toBe(202);
    const sid = r.json.subscriptionId as string;
    await h.ctx.db.query(`UPDATE subscriptions SET provider_sub_id='sub_up_first' WHERE id=$1`, [sid]);
    const meta = { gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur' };
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_up_other', subscriptionId: sid, providerSubId: 'sub_up_second', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY), reason: 'subscription_create', meta }));
    expect(await lastEvent('invoice.paid')).toMatchObject({ status: 'manual_review', last_error: 'upgrade_for_other_provider_subscription' });
    expect((await subRow(h, sid)).plan_id).toBe('trial');
  });
});

describe('BLIK / P24 jednorazowo: payment_intent.succeeded', () => {
  it.each(['blik', 'p24'] as const)('%s: sesja mode=payment nie wiąże subskrypcji, wpłata aktywuje i przedłuża okres; nieudana próba = tylko audyt', async (method) => {
    const o = await placeOrder(h, { method, planId: 'standard-month-pln' });
    expect((await subRow(h, o.subscriptionId)).billing_mode).toBe('manual_renewal');
    expect(h.payments.checkouts.at(-1)).toMatchObject({ billingMode: 'manual_renewal', method });
    await deliver('payment_intent.payment_failed', StripeFixtures.paymentIntentFailed({ piId: `pi_${method}_0`, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', method }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
    expect(await n(`SELECT count(*)::int AS n FROM audit_log WHERE action='payment_intent.payment_failed' AND entity_id=$1`, [`pi_${method}_0`])).toBe(1);

    // the order stores the method when it is placed; clear it so that the session is what binds it
    await h.ctx.db.query(`UPDATE subscriptions SET payment_method=NULL WHERE id=$1`, [o.subscriptionId]);
    await deliver('checkout.session.completed', StripeFixtures.checkoutPaymentCompleted({ sessionId: `cs_${method}`, subscriptionId: o.subscriptionId, piId: `pi_${method}_1`, amount: 1499, currency: 'pln', method }));
    // P2.5: udana płatność jednorazowa nie jest „ignored” – sesja wiąże metodę, okres daje payment_intent.succeeded
    expect(await lastEvent('checkout.session.completed')).toMatchObject({ status: 'processed', last_error: 'payment_mode_bound_by_payment_intent' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', payment_method: method });
    expect(await payment(`pi_${method}_1`)).toBeUndefined();
    await deliver('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: `pi_${method}_1`, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', method }));
    const s = await subRow(h, o.subscriptionId);
    expect(s).toMatchObject({ status: 'active', provider_sub_id: null, payment_method: method });
    expect(await payment(`pi_${method}_1`)).toMatchObject({ status: 'succeeded', kind: 'initial' });

    const before = s.current_period_end.getTime();
    h.clock.advanceDays(25);
    await deliver('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: `pi_${method}_2`, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', method, kind: 'renewal' }));
    expect((await subRow(h, o.subscriptionId)).current_period_end.getTime()).toBeGreaterThan(before + 27 * DAY);
    expect(await payment(`pi_${method}_2`)).toMatchObject({ status: 'succeeded', kind: 'manual_renewal' });
  });
});

describe('zwroty (charge.refunded) i spory (charge.dispute.created)', () => {
  async function blikPaid() {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_r1', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }));
    return o;
  }
  async function cardPaid() {
    const o = await placeOrder(h);
    await deliver('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_r1', subscriptionId: o.subscriptionId, providerSubId: 'sub_r1', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY), reason: 'subscription_create' }));
    return o;
  }
  const audits = (action: string) => h.ctx.db.query(`SELECT entity_id, meta FROM audit_log WHERE action=$1 ORDER BY id`, [action]).then((r) => r.rows);

  it('pełny zwrot BLIK: wpłata „refunded”, audyt, stan subskrypcji bez zmian; klient widzi status refunded', async () => {
    const o = await blikPaid();
    await deliver('charge.refunded', StripeFixtures.chargeRefunded({ chargeId: 'ch_r1', piId: 'pi_r1', amount: 1499, currency: 'pln' }));
    expect(await lastEvent('charge.refunded')).toMatchObject({ status: 'processed' });
    expect((await payment('pi_r1')).status).toBe('refunded');
    expect((await payment('pi_r1')).refund_handled_at).not.toBeNull();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await audits('payment.refunded')).toEqual([{ entity_id: o.subscriptionId, meta: { paymentId: 'pi_r1', chargeId: 'ch_r1', amountRefundedMinor: 1499, currency: 'PLN', eventCreated: expect.any(String) } }]);
    const list = await h.api('GET', '/v1/me/payments', { token: await h.tokenFor(o.accountId) });
    expect(list.json.items[0]).toMatchObject({ status: 'refunded', amountMinor: 1499 });
  });

  it('zwrot karty (subskrypcja): obciążenie wskazuje tylko PaymentIntent, fakturę podaje dostawca', async () => {
    const o = await cardPaid();
    h.payments.invoiceByPaymentIntent.set('pi_card_1', 'in_r1');
    await deliver('charge.refunded', StripeFixtures.chargeRefunded({ chargeId: 'ch_card_1', piId: 'pi_card_1', amount: 349, currency: 'eur' }));
    expect((await payment('in_r1')).status).toBe('refunded');
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('zwrot w kształcie sprzed basil (charge.invoice) nie potrzebuje dostawcy', async () => {
    await cardPaid();
    await deliver('charge.refunded', LegacyStripeFixtures.chargeRefunded({ chargeId: 'ch_old', piId: 'pi_old', invoiceId: 'in_r1', amount: 349, currency: 'eur' }));
    expect((await payment('in_r1')).status).toBe('refunded');
  });

  it('zwrot częściowy: tylko audyt; nieznane obciążenie: ignored', async () => {
    await blikPaid();
    await deliver('charge.refunded', StripeFixtures.chargeRefunded({ chargeId: 'ch_p', piId: 'pi_r1', amount: 1499, amountRefunded: 500, currency: 'pln' }));
    expect((await payment('pi_r1')).status).toBe('succeeded');
    expect(await audits('payment.partially_refunded')).toHaveLength(1);
    await deliver('charge.refunded', StripeFixtures.chargeRefunded({ chargeId: 'ch_x', piId: 'pi_unknown', amount: 100, currency: 'pln' }));
    expect(await lastEvent('charge.refunded')).toMatchObject({ status: 'ignored', last_error: 'payment_not_found' });
  });

  it('spór: manual_review z audytem przypiętym do subskrypcji, bez zmiany stanu', async () => {
    const o = await blikPaid();
    await deliver('charge.dispute.created', StripeFixtures.disputeCreated({ disputeId: 'dp_1', chargeId: 'ch_r1', piId: 'pi_r1', amount: 1499, currency: 'pln' }));
    expect(await lastEvent('charge.dispute.created')).toMatchObject({ status: 'manual_review', last_error: 'dispute_opened' });
    expect(await audits('charge.dispute.created')).toEqual([{ entity_id: o.subscriptionId, meta: { disputeId: 'dp_1', chargeId: 'ch_r1', paymentId: 'pi_r1', amountMinor: 1499, currency: 'PLN', reason: 'fraudulent' } }]);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });
});

describe('prawdziwy podpis Stripe SDK na zdarzeniu endive', () => {
  it('StripePaymentProvider.parseWebhook przyjmuje zdarzenie podpisane jak przez Stripe i aktywuje subskrypcję; inny sekret = 400', async () => {
    const o = await placeOrder(h);
    const secret = 'whsec_test_shape_secret';
    h.ctx.payments = new StripePaymentProvider('sk_test_unused', secret);
    const ev = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_sdk', subscriptionId: o.subscriptionId, providerSubId: 'sub_sdk', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date(h.clock.now().getTime() + 31 * DAY), reason: 'subscription_create' }), { created: h.clock.now() });
    const body = JSON.stringify(ev);
    const sign = (s: string) => Stripe.webhooks.generateTestHeaderString({ payload: body, secret: s });
    const post = (sig: string) => h.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, payload: body });
    expect((await post(sign('whsec_other'))).statusCode).toBe(400);
    expect((await post(sign(secret))).statusCode).toBe(200);
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: 'sub_sdk' });
  });
});
