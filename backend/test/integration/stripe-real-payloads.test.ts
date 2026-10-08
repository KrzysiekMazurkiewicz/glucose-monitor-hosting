import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';
import { runProviderCancellations } from '../../src/services/provider-cancellations.js';
import {
  REAL, blikCheckoutCompleted, blikChargeRefunded, blikPiFailed, blikPiSucceeded, blikRefund, cardChargeRefunded, cardCheckoutCompleted, disputeCreated,
  invoice, sepaCheckoutCompleted, subscription, subscriptionPiSucceeded,
} from '../helpers/stripe-dahlia.js';

/**
 * Regresja z prawdziwych przepływów na koncie testowym Stripe (internal/stripe-real-events.md): te same payloady, ta sama kolejność
 * (karta: invoice.paid PRZED checkout.session.completed), przypadki, które padały: Standard → Plus, SEPA nieudane → ponowienie, zwroty, spór.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ start: '2026-10-03T16:00:00Z' }); });
afterEach(async () => { await h.close(); });

const at = (sec: number) => new Date(sec * 1000).toISOString();
const deliver = async (ev: object) => { expect((await h.postWebhook(ev)).status).toBe(200); await h.queue.drain(); };
const lastEvent = async (eventId: string) => (await h.ctx.db.query(`SELECT status, last_error FROM webhook_events WHERE event_id=$1`, [eventId])).rows[0];
const payment = async (id: string) => (await h.ctx.db.query(`SELECT status, kind, method, refund_handled_at FROM payments WHERE provider_payment_id=$1`, [id])).rows[0];
const audits = (action: string) => h.ctx.db.query(`SELECT entity_id, meta FROM audit_log WHERE action=$1 ORDER BY id`, [action]).then((r) => r.rows);

async function cardActive(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await deliver(invoice('invoice.paid', o.subscriptionId));
  return o;
}

describe('karta: prawdziwa kolejność zdarzeń (przepływy 1–3c)', () => {
  it('invoice.paid przed sesją przypina subskrypcję z parent; odnowienie, past_due z okresem z pozycji, odzyskanie, anulowanie', async () => {
    const o = await placeOrder(h);
    await deliver(invoice('invoice.paid', o.subscriptionId));
    let s = await subRow(h, o.subscriptionId);
    expect(s).toMatchObject({ status: 'active', provider_sub_id: REAL.cardSub, payment_method: 'card' });
    expect(s.current_period_end.toISOString()).toBe(at(1793720607));
    expect(await payment(REAL.cardInvoice)).toMatchObject({ status: 'succeeded', kind: 'initial', method: 'card' });

    await deliver(cardCheckoutCompleted(o.subscriptionId));
    expect(await lastEvent('evt_1UMV64A0n6RjMTvvK81K9C25')).toMatchObject({ status: 'processed' });
    await deliver(subscriptionPiSucceeded());
    expect(await lastEvent('evt_3UMV60A0n6RjMTvv0nlrrCas')).toMatchObject({ status: 'ignored', last_error: 'not_manual_renewal_payment' });

    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_1UMV7aA0n6RjMTvv6F3X7PGa', created: 1791042310, id: 'in_1UMV7UA0n6RjMTvvAQ89usPH', reason: 'subscription_cycle', start: 1793720607, end: 1796312607 }));
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(at(1796312607));
    expect(await payment('in_1UMV7UA0n6RjMTvvAQ89usPH')).toMatchObject({ kind: 'renewal', method: 'card' });

    await deliver(subscription('customer.subscription.updated', o.subscriptionId, { eventId: 'evt_1UMV8xA0n6RjMTvvoylE3WXZ', created: 1791042394, status: 'past_due', previous: { status: 'active' } }));
    s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.current_period_end.toISOString()).toBe(at(1796312607));
    await deliver(invoice('invoice.payment_failed', o.subscriptionId, { created: 1791042394, id: 'in_1UMV8qA0n6RjMTvvV9PfAJDN', reason: 'subscription_cycle', start: 1796312607, end: 1798991007 }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');

    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_recovery_in_1UMV8q', created: 1791042420, id: 'in_1UMV8qA0n6RjMTvvV9PfAJDN', reason: 'subscription_cycle', start: 1796312607, end: 1798991007 }));
    s = await subRow(h, o.subscriptionId);
    expect(s).toMatchObject({ status: 'active', grace_until: null });

    await deliver(subscription('customer.subscription.updated', o.subscriptionId, { eventId: 'evt_1UMV9pA0n6RjMTvveNjeZE0g', created: 1791042449, status: 'active', cancelAtPeriodEnd: true }));
    expect((await subRow(h, o.subscriptionId)).cancel_at_period_end).toBe(true);
    await deliver(subscription('customer.subscription.deleted', o.subscriptionId, { eventId: 'evt_1UMVAAA0n6RjMTvvVspHpGFW', created: 1791042469, status: 'canceled', cancelAtPeriodEnd: true }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
  });

  it('webhook_events.payload trzyma id subskrypcji z parent i okres z pozycji (ponowne przetworzenie / approve z zapisanego payloadu)', async () => {
    const o = await placeOrder(h);
    await deliver(invoice('invoice.paid', o.subscriptionId));
    const p = (await h.ctx.db.query(`SELECT payload FROM webhook_events WHERE event_id='evt_1UMV63A0n6RjMTvvS3up6Xu0'`)).rows[0].payload;
    expect(p.data.object.parent.subscription_details.subscription).toBe(REAL.cardSub);
    await deliver(subscription('customer.subscription.updated', o.subscriptionId, { eventId: 'evt_1UMV8xA0n6RjMTvvoylE3WXZ', created: 1791042394, status: 'past_due' }));
    const u = (await h.ctx.db.query(`SELECT payload FROM webhook_events WHERE event_id='evt_1UMV8xA0n6RjMTvvoylE3WXZ'`)).rows[0].payload;
    expect(u.data.object.items).toEqual({ data: [{ current_period_end: 1798991007 }] });
  });

  it('nieudane odnowienie (payload evt_1UMV8x, past_due, okres pozycji do 2027-01-03) nie przedłuża opłaconego okresu', async () => {
    const o = await placeOrder(h);
    await deliver(invoice('invoice.paid', o.subscriptionId));
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_1UMV7aA0n6RjMTvv6F3X7PGa', created: 1791042310, id: 'in_1UMV7UA0n6RjMTvvAQ89usPH', reason: 'subscription_cycle', start: 1793720607, end: 1796312607 }));
    const paidUntil = at(1796312607);
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(paidUntil);
    await deliver(subscription('customer.subscription.updated', o.subscriptionId, {
      eventId: 'evt_1UMV8xA0n6RjMTvvoylE3WXZ', created: 1791042394, status: 'past_due', previous: { status: 'active' }, end: 1798991007,
    }));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('past_due');
    expect(s.grace_until).not.toBeNull();
    expect(s.current_period_end.toISOString()).toBe(paidUntil);
    await deliver(invoice('invoice.payment_failed', o.subscriptionId, { created: 1791042394, id: 'in_1UMV8qA0n6RjMTvvV9PfAJDN', reason: 'subscription_cycle', start: 1796312607, end: 1798991007 }));
    expect(await payment('in_1UMV8qA0n6RjMTvvV9PfAJDN')).toBeUndefined();
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(paidUntil);
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_recovery_period', created: 1791042420, id: 'in_1UMV8qA0n6RjMTvvV9PfAJDN', reason: 'subscription_cycle', start: 1796312607, end: 1798991007 }));
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(at(1798991007));
  });
});

describe('Standard → Plus (przepływy 12 i 12b)', () => {
  async function plusUpgradeStarted() {
    await h.ctx.db.query(`UPDATE plans SET is_active=true, active=true WHERE id='plus'`);
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=4990 WHERE plan_id='plus' AND currency='EUR'`);
    const o = await cardActive();
    const r = await h.api('POST', '/v1/me/upgrade', { token: o.token, headers: { 'idempotency-key': 'plus-switch-real-1' }, body: { planId: 'plus', interval: 'year', currency: 'EUR', method: 'card' } });
    expect(r.status).toBe(201);
    return o;
  }
  const PLUS_META = { gh_kind: 'upgrade', gh_plan_id: 'plus' };
  const plusInvoice = (gh: string) => invoice('invoice.paid', gh, { eventId: 'evt_plus_invoice', created: 1791043500, id: 'in_plus_1', sub: 'sub_plus_1', amount: 4990, start: 1791043500, end: 1822579500, meta: PLUS_META });
  const plusSession = (gh: string) => cardCheckoutCompleted(gh, { id: 'cs_plus_1', subscription: 'sub_plus_1', invoice: 'in_plus_1', amount_total: 4990, metadata: { gh_subscription_id: gh, gh_method: 'card', gh_billing_mode: 'recurring', ...PLUS_META } });

  it('karta (faktura przed sesją): plan Plus, nowa subskrypcja przypięta, stara anulowana u dostawcy; usunięcie starej nie zawiesza', async () => {
    const o = await plusUpgradeStarted();
    await deliver(plusInvoice(o.subscriptionId));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ plan_id: 'plus', billing_interval: 'year', provider_sub_id: 'sub_plus_1', status: 'active', pending_offer: null });
    expect(h.payments.cancelled).toEqual([{ providerSubId: REAL.cardSub, atPeriodEnd: false }]);
    expect(await audits('subscription.provider_replaced')).toEqual([{ entity_id: o.subscriptionId, meta: { old: REAL.cardSub, new: 'sub_plus_1', reason: 'plus_switch' } }]);
    const sess = plusSession(o.subscriptionId);
    await deliver({ ...sess, id: 'evt_plus_session', created: 1791043501 });
    expect(await lastEvent('evt_plus_session')).toMatchObject({ status: 'processed' });
    await deliver(subscription('customer.subscription.deleted', o.subscriptionId, { eventId: 'evt_old_std_deleted', created: 1791043600, status: 'canceled' }));
    expect(await lastEvent('evt_old_std_deleted')).toMatchObject({ status: 'ignored', last_error: 'other_provider_subscription' });
    await deliver(subscription('customer.subscription.updated', o.subscriptionId, { eventId: 'evt_old_std_updated', created: 1791043601, status: 'canceled' }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', plan_id: 'plus', provider_sub_id: 'sub_plus_1' });
    const webhookStates = (await h.ctx.db.query(`SELECT DISTINCT status FROM webhook_events`)).rows.map((r) => r.status).sort();
    expect(webhookStates).not.toContain('manual_review');
  });

  it('sesja przed fakturą (PayPal/SEPA): sesja nie trafia do manual_review, przełącza faktura', async () => {
    const o = await plusUpgradeStarted();
    await deliver({ ...plusSession(o.subscriptionId), id: 'evt_plus_session_first' });
    expect(await lastEvent('evt_plus_session_first')).toMatchObject({ status: 'ignored', last_error: 'plus_switch_bound_by_invoice' });
    expect((await subRow(h, o.subscriptionId)).provider_sub_id).toBe(REAL.cardSub);
    await deliver(plusInvoice(o.subscriptionId));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ plan_id: 'plus', provider_sub_id: 'sub_plus_1' });
    expect(h.payments.cancelled).toEqual([{ providerSubId: REAL.cardSub, atPeriodEnd: false }]);
  });

  it('niezgodna kwota przełączenia: plan i stara subskrypcja zostają (nic nie jest anulowane)', async () => {
    const o = await plusUpgradeStarted();
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_plus_bad', created: 1791043500, id: 'in_plus_bad', sub: 'sub_plus_1', amount: 100, meta: PLUS_META }));
    expect(await lastEvent('evt_plus_bad')).toMatchObject({ status: 'manual_review', last_error: 'amount_or_currency_mismatch' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ plan_id: 'standard', provider_sub_id: REAL.cardSub });
    expect(h.payments.cancelled).toEqual([]);
  });

  it('nieudane anulowanie starej subskrypcji jest ponawiane i po 5 próbach zostawia ślad w audycie', async () => {
    const o = await plusUpgradeStarted();
    h.payments.cancelSubscription = async () => { throw new Error('stripe down'); };
    await deliver(plusInvoice(o.subscriptionId));
    expect((await subRow(h, o.subscriptionId)).plan_id).toBe('plus');
    expect(await audits('subscription.provider_cancel_failed')).toEqual([]); // trwała kolejka (PR-14): kolejne próby z backoffem 1, 2, 4, 8 min
    for (const min of [1, 2, 4, 8]) { h.clock.advance(min * 60_000); await runProviderCancellations(h.ctx); }
    expect(await audits('subscription.provider_cancel_failed')).toEqual([{ entity_id: o.subscriptionId, meta: { providerSubId: REAL.cardSub, action: 'cancel', reason: 'plus_switch', attempts: 5 } }]);
  });
});

describe('SEPA: nieudane zamówienie i ponowienie (przepływy 10b i 10c)', () => {
  const A = 'sub_sepa_failed_A';
  const B = 'sub_sepa_retry_B';
  it('nieudana próba nie jest przypinana; po opłaconym ponowieniu jej usunięcie, nieudane odnowienia i spóźniona wpłata nie ruszają instancji', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    await deliver(sepaCheckoutCompleted(o.subscriptionId, { sub: A }));
    expect(await lastEvent('evt_1UMVJoA0n6RjMTvvNqJhpadL')).toMatchObject({ status: 'ignored', last_error: 'payment_pending' });
    await deliver(subscription('customer.subscription.updated', o.subscriptionId, { eventId: 'evt_A_past_due', created: 1791043100, id: A, status: 'past_due', meta: { gh_method: 'sepa_debit' } }));
    await deliver(invoice('invoice.payment_failed', o.subscriptionId, { eventId: 'evt_A_failed', created: 1791043101, id: 'in_A_1', sub: A, meta: { gh_method: 'sepa_debit' } }));
    expect(await lastEvent('evt_A_failed')).toMatchObject({ status: 'ignored', last_error: 'initial_payment_failed' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: null });

    const retry = await h.api('POST', '/v1/checkout', { token: o.token, headers: { 'idempotency-key': 'sepa-retry-0001' }, body: { planId: 'standard-month-eur', subdomain: o.subdomain, apiSecret: 'my-very-secret-api-123', method: 'sepa_debit', settings: { units: 'mmol' } } });
    expect(retry.status).toBe(201);
    expect(retry.json.subscriptionId).toBe(o.subscriptionId);
    await deliver(sepaCheckoutCompleted(o.subscriptionId, { eventId: 'evt_B_session', sessionId: 'cs_B', sub: B, invoiceId: 'in_B_1', created: 1791043200 }));
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_B_paid', created: 1791043215, id: 'in_B_1', sub: B, meta: { gh_method: 'sepa_debit' } }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: B, payment_method: 'sepa_debit' });
    expect(await payment('in_B_1')).toMatchObject({ status: 'succeeded', method: 'sepa_debit' });

    await deliver(invoice('invoice.payment_failed', o.subscriptionId, { eventId: 'evt_A_failed_again', created: 1791043300, id: 'in_A_1', sub: A, meta: { gh_method: 'sepa_debit' } }));
    expect(await lastEvent('evt_A_failed_again')).toMatchObject({ status: 'ignored', last_error: 'other_provider_subscription' });
    await deliver(subscription('customer.subscription.deleted', o.subscriptionId, { eventId: 'evt_A_deleted', created: 1791043400, id: A, status: 'canceled', meta: { gh_method: 'sepa_debit' } }));
    expect(await lastEvent('evt_A_deleted')).toMatchObject({ status: 'ignored', last_error: 'other_provider_subscription' });
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');

    const end = (await subRow(h, o.subscriptionId)).current_period_end.toISOString();
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_A_late_paid', created: 1791043500, id: 'in_A_1', sub: A, meta: { gh_method: 'sepa_debit' } }));
    expect(await lastEvent('evt_A_late_paid')).toMatchObject({ status: 'manual_review', last_error: 'invoice_for_other_provider_subscription' });
    expect(await payment('in_A_1')).toMatchObject({ status: 'manual_review' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: B });
    expect((await subRow(h, o.subscriptionId)).current_period_end.toISOString()).toBe(end);
  });

  it('nieudana próba przypięta wcześniej (dane sprzed poprawki): opłacone ponowienie przepina na nową i anuluje starą u dostawcy', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    await h.ctx.db.query(`UPDATE subscriptions SET provider_sub_id=$2 WHERE id=$1`, [o.subscriptionId, A]);
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_B_paid_rebind', created: 1791043215, id: 'in_B_2', sub: B, meta: { gh_method: 'sepa_debit' } }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: B });
    expect(h.payments.cancelled).toEqual([{ providerSubId: A, atPeriodEnd: false }]);
    await deliver(subscription('customer.subscription.deleted', o.subscriptionId, { eventId: 'evt_A_deleted_2', created: 1791043400, id: A, status: 'canceled' }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('starsza faktura nie odbiera przypięcia nowszej opłaconej sesji i jej nie anuluje', async () => {
    const o = await placeOrder(h);
    const newer = cardCheckoutCompleted(o.subscriptionId, { id: 'cs_newer', subscription: B, invoice: 'in_newer' });
    await deliver({ ...newer, id: 'evt_newer_session', created: 1791043300 });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: B });
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_older_invoice', created: 1791043100, id: 'in_older', sub: A }));
    expect(await lastEvent('evt_older_invoice')).toMatchObject({ status: 'manual_review', last_error: 'invoice_for_other_provider_subscription' });
    expect(await payment('in_older')).toMatchObject({ status: 'manual_review' });
    expect(h.payments.cancelled).toEqual([]);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: B });
    await deliver({ ...cardCheckoutCompleted(o.subscriptionId, { id: 'cs_older', subscription: A }), id: 'evt_older_session', created: 1791043000 });
    expect(await lastEvent('evt_older_session')).toMatchObject({ status: 'ignored', last_error: 'stale_checkout_for_other_provider_subscription' });
    expect(h.payments.cancelled).toEqual([]);
    await deliver(invoice('invoice.paid', o.subscriptionId, { eventId: 'evt_newer_invoice', created: 1791043400, id: 'in_newer', sub: B }));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: B });
    expect(h.payments.cancelled).toEqual([]);
  });

  it('nieudana płatność przejścia trial → Standard (SEPA) nie robi z aktywnego okresu próbnego zaległości i nie blokuje ponowienia', async () => {
    const u = await h.signup();
    const tr = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'trial-sepa-0001' }, body: { planId: 'trial-14d', subdomain: 'nstrialsepa', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } } });
    const sid = tr.json.subscriptionId as string;
    await h.queue.drain();
    expect((await h.api('POST', '/v1/me/upgrade', { token: u.token, headers: { 'idempotency-key': 'up-sepa-0001' }, body: { planId: 'standard-month-eur', method: 'sepa_debit' } })).status).toBe(201);
    const meta = { gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur', gh_method: 'sepa_debit' };
    await deliver(sepaCheckoutCompleted(sid, { eventId: 'evt_up_A_session', sub: A, created: 1791043100 }));
    await deliver(invoice('invoice.payment_failed', sid, { eventId: 'evt_up_A_failed', created: 1791043101, id: 'in_up_A', sub: A, meta }));
    expect(await subRow(h, sid)).toMatchObject({ status: 'active', plan_id: 'trial', provider_sub_id: null });
    expect((await h.api('POST', '/v1/me/upgrade', { token: u.token, headers: { 'idempotency-key': 'up-sepa-0002' }, body: { planId: 'standard-month-eur', method: 'sepa_debit' } })).status).toBe(201);
    await deliver(invoice('invoice.paid', sid, { eventId: 'evt_up_B_paid', created: 1791043300, id: 'in_up_B', sub: B, meta }));
    expect(await subRow(h, sid)).toMatchObject({ status: 'active', plan_id: 'standard', provider_sub_id: B, billing_mode: 'recurring' });
    await deliver(subscription('customer.subscription.deleted', sid, { eventId: 'evt_up_A_deleted', created: 1791043400, id: A, status: 'canceled', meta }));
    expect((await subRow(h, sid)).status).toBe('active');
  });

  it('subscription.updated active przed wpłatą nie przypina triala i nie blokuje ponowienia (SEPA)', async () => {
    const u = await h.signup();
    const tr = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'trial-sepa-pin-1' }, body: { planId: 'trial-14d', subdomain: 'nstrialsepa2', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } } });
    const sid = tr.json.subscriptionId as string;
    await h.queue.drain();
    expect((await h.api('POST', '/v1/me/upgrade', { token: u.token, headers: { 'idempotency-key': 'up-sepa-pin-1' }, body: { planId: 'standard-month-eur', method: 'sepa_debit' } })).status).toBe(201);
    const meta = { gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur', gh_method: 'sepa_debit' };
    await deliver(subscription('customer.subscription.updated', sid, { eventId: 'evt_up_A_active', created: 1791043090, id: A, status: 'active', meta }));
    expect(await lastEvent('evt_up_A_active')).toMatchObject({ status: 'ignored', last_error: 'unbound_provider_subscription' });
    expect(await subRow(h, sid)).toMatchObject({ status: 'active', plan_id: 'trial', provider_sub_id: null });
    await deliver(invoice('invoice.payment_failed', sid, { eventId: 'evt_up_A_failed_pin', created: 1791043101, id: 'in_up_A_pin', sub: A, meta }));
    expect(await lastEvent('evt_up_A_failed_pin')).toMatchObject({ status: 'ignored', last_error: 'initial_payment_failed' });
    expect(await subRow(h, sid)).toMatchObject({ status: 'active', plan_id: 'trial', provider_sub_id: null });
    expect((await h.api('POST', '/v1/me/upgrade', { token: u.token, headers: { 'idempotency-key': 'up-sepa-pin-2' }, body: { planId: 'standard-month-eur', method: 'sepa_debit' } })).status).toBe(201);
  });
});

describe('BLIK jednorazowo (przepływy 5 i 5c)', () => {
  it('sesja mode=payment ignorowana, payment_intent.succeeded aktywuje; odmowa BLIK = audyt z kodem', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(blikCheckoutCompleted(o.subscriptionId));
    await deliver(blikPiSucceeded(o.subscriptionId));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', billing_mode: 'manual_renewal', provider_sub_id: null });
    expect(await payment(REAL.blikPi)).toMatchObject({ status: 'succeeded', method: 'blik' });
    await deliver(blikPiFailed(o.subscriptionId));
    expect(await audits('payment_intent.payment_failed')).toEqual([{ entity_id: 'pi_3UMVGyA0n6RjMTvv1tGyhXiF', meta: { code: 'payment_method_provider_decline' } }]);
  });
});

describe('zwroty i spór (przepływy 6 i 7)', () => {
  it('BLIK: charge.refunded (py_…) oznacza wpłatę jako zwróconą; refund.created bez skutku; nieudany zwrot cofa status i trafia do przeglądu', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(blikPiSucceeded(o.subscriptionId));
    await deliver(blikRefund('refund.created', 'pending'));
    expect((await payment(REAL.blikPi)).status).toBe('succeeded');
    await deliver(blikChargeRefunded());
    expect(await payment(REAL.blikPi)).toMatchObject({ status: 'refunded' });
    expect(await audits('payment.refunded')).toEqual([{ entity_id: o.subscriptionId, meta: { paymentId: REAL.blikPi, chargeId: 'py_3UMVC0A0n6RjMTvv0Rc8VAd8', amountRefundedMinor: 1499, currency: 'PLN', eventCreated: at(1791042745) } }]);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    await deliver(blikRefund('refund.updated', 'succeeded', 'evt_refund_ok'));
    expect(await lastEvent('evt_refund_ok')).toMatchObject({ status: 'ignored', last_error: 'refund_not_failed' });
    await deliver(blikRefund('refund.failed', 'failed', 'evt_refund_failed', 1791042800));
    expect(await lastEvent('evt_refund_failed')).toMatchObject({ status: 'manual_review', last_error: 'refund_failed' });
    expect(await payment(REAL.blikPi)).toMatchObject({ status: 'succeeded', refund_handled_at: null });
    expect(await audits('payment.refund_failed')).toEqual([{ entity_id: o.subscriptionId, meta: { paymentId: REAL.blikPi, refundId: 'pyr_1UMVEaA0n6RjMTvvNMARsIrk', status: 'failed', amountMinor: 1499, currency: 'PLN', eventCreated: at(1791042800), refundHandledAtCleared: true } }]);
  });

  it('karta: charge.refunded wskazuje tylko PaymentIntent; fakturę podaje dostawca → wpłata in_… „refunded”', async () => {
    const o = await cardActive();
    h.payments.invoiceByPaymentIntent.set(REAL.cardPi, REAL.cardInvoice);
    await deliver(cardChargeRefunded());
    expect(await payment(REAL.cardInvoice)).toMatchObject({ status: 'refunded' });
    expect((await audits('payment.refunded'))[0]).toMatchObject({ entity_id: o.subscriptionId, meta: { paymentId: REAL.cardInvoice, eventCreated: at(1791042770) } });
  });

  it('starsze refund.failed nie cofa nowszego charge.refunded i nie czyści refund_handled_at', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await deliver(blikPiSucceeded(o.subscriptionId));
    await deliver(blikChargeRefunded());
    const handled = (await payment(REAL.blikPi)).refund_handled_at;
    await deliver(blikRefund('refund.failed', 'failed', 'evt_refund_old', 1791042744));
    expect(await lastEvent('evt_refund_old')).toMatchObject({ status: 'manual_review', last_error: 'refund_failed_after_newer_refund' });
    expect(await payment(REAL.blikPi)).toMatchObject({ status: 'refunded', refund_handled_at: handled });
    expect((await audits('payment.refund_failed'))[0].meta.refundHandledAtCleared).toBe(false);
  });

  it('spór (0259): manual_review z audytem przypiętym do subskrypcji i faktury', async () => {
    const o = await cardActive();
    h.payments.invoiceByPaymentIntent.set(REAL.disputePi, REAL.cardInvoice);
    await deliver(disputeCreated());
    expect(await lastEvent('evt_1UMVDnA0n6RjMTvv1Qq9cZJe')).toMatchObject({ status: 'manual_review', last_error: 'dispute_opened' });
    expect(await audits('charge.dispute.created')).toEqual([{ entity_id: o.subscriptionId, meta: { disputeId: 'du_1UMVDkA0n6RjMTvvX29Xl65r', chargeId: 'ch_3UMVDjA0n6RjMTvv1X1nxc4J', paymentId: REAL.cardInvoice, amountMinor: 349, currency: 'EUR', reason: 'fraudulent' } }]);
  });
});
