import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { expireAbandonedCheckouts } from '../../src/orchestrator/scheduler.js';
import { runProviderCancellations } from '../../src/services/provider-cancellations.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-004, AUD-012, AUD-037: zamówienie, za które wpłata jest w drodze (SEPA rozlicza się dniami), nie wygasa po CHECKOUT_TTL_HOURS; TTL liczy się od
 * ostatniej sesji Checkout; wygaśnięcie zamyka sesję i subskrypcję u dostawcy; spóźniony invoice.paid zamówienia uruchamia instancję.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** sesja SEPA zakończona przed obciążeniem (payment_status=unpaid): Stripe utworzył już subskrypcję, wpłata przyjdzie za kilka dni */
const sepaUnpaid = (o: OrderResult, providerSubId: string, sessionId = `cs_sepa_${providerSubId}`) =>
  h.postWebhook(stripeEvent('checkout.session.completed', {
    ...StripeFixtures.checkoutSubscriptionCompleted({ sessionId, subscriptionId: o.subscriptionId, providerSubId, method: 'sepa_debit' }),
    payment_status: 'unpaid',
  }, { created: h.clock.now() }));
const status = async (o: OrderResult) => (await subRow(h, o.subscriptionId)).status as string;
const audits = async (o: OrderResult, action: string) => (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, o.subscriptionId])).rows.map((r) => r.meta);

describe('Zamówienie z wpłatą w drodze (AUD-004)', () => {
  it('SEPA unpaid: po 25 h dalej pending_payment; invoice.paid po 3 dniach → instancja się zakłada', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    expect((await sepaUnpaid(o, 'sub_sepa_a')).status).toBeLessThan(300);
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: null, pending_provider_sub_id: 'sub_sepa_a' });
    h.clock.advance(25 * HOUR);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(0);
    expect(await status(o)).toBe('pending_payment');
    h.clock.advance(2 * DAY);
    await payRecurring(h, o, { providerSubId: 'sub_sepa_a', amount: 349 });
    await h.queue.drain();
    expect(['provisioning', 'active']).toContain(await status(o));
    expect((await subRow(h, o.subscriptionId)).provider_sub_id).toBe('sub_sepa_a');
    expect((await h.ctx.db.query(`SELECT status FROM payments WHERE subscription_id=$1`, [o.subscriptionId])).rows).toEqual([{ status: 'succeeded' }]);
    expect(h.payments.cancelled).toEqual([]);
  });

  it('SEPA bez wpłaty po PENDING_PAYMENT_MAX_DAYS → deleted, sesja wygaszona i oczekująca subskrypcja anulowana u dostawcy', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    const session = (await subRow(h, o.subscriptionId)).checkout_session_id as string;
    await sepaUnpaid(o, 'sub_sepa_b');
    await h.queue.drain();
    h.clock.advance(13 * DAY);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(0);
    h.clock.advance(1 * DAY + HOUR);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(1);
    expect(await status(o)).toBe('deleted');
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_sepa_b', atPeriodEnd: false }]);
    expect(h.payments.expiredSessions).toEqual([session]);
    expect(await audits(o, 'checkout.expired')).toEqual([{ sessionId: session, providerSubId: 'sub_sepa_b', paymentPending: true }]);
  });

  it('początkowy invoice.payment_failed SEPA: wpłata już nie w drodze, zwykły TTL od sesji', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    await sepaUnpaid(o, 'sub_sepa_c');
    await h.queue.drain();
    h.clock.advance(2 * DAY);
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_sepa_c', subscriptionId: o.subscriptionId, providerSubId: 'sub_sepa_c', amount: 349, currency: 'eur', reason: 'subscription_create' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).payment_pending_at).toBeNull();
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(1);
    expect(await status(o)).toBe('deleted');
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_sepa_c', atPeriodEnd: false }]);
  });
});

describe('TTL zamówienia od ostatniej sesji, sesja krótsza niż TTL (AUD-037)', () => {
  it('ponowiony checkout po 23 h: TTL od nowej sesji; wygaśnięcie zamyka ostatnią sesję u dostawcy', async () => {
    const o = await placeOrder(h, { subdomain: `ttl${randomUUID().slice(0, 6)}` });
    const first = h.payments.checkouts.at(-1)!;
    // sesja Stripe kończy się przed TTL zamówienia (Stripe: 30 min – 24 h)
    expect(first.expiresAt!.getTime() - h.clock.now().getTime()).toBe((h.ctx.config.checkoutTtlHours - 1) * HOUR);
    h.clock.advance(23 * HOUR);
    const token = await h.tokenFor(o.accountId);
    const again = await h.api('POST', '/v1/checkout', {
      token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'standard-month-eur', subdomain: o.subdomain, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
    });
    expect(again.status).toBe(201);
    expect(again.json.subscriptionId).toBe(o.subscriptionId);
    const second = (await subRow(h, o.subscriptionId)).checkout_session_id as string;
    expect(second).not.toBe(first.sessionId);
    // ponowione zamówienie od razu wygasza poprzednią sesję (AUD-057)
    expect(h.payments.expiredSessions).toEqual([first.sessionId]);
    h.clock.advance(2 * HOUR);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(0);
    expect(await status(o)).toBe('pending_payment');
    h.clock.advance(23 * HOUR);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(1);
    expect(await status(o)).toBe('deleted');
    expect(h.payments.expiredSessions).toEqual([first.sessionId, second]);
    expect(h.payments.cancelled).toEqual([]);
  });

  it('zamówienie z przypiętą subskrypcją bez zaksięgowanej wpłaty (np. zgubione invoice.paid) – wygaśnięcie anuluje ją u dostawcy', async () => {
    const o = await placeOrder(h);
    await h.postWebhook(stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_card_pinned', subscriptionId: o.subscriptionId, providerSubId: 'sub_card_pinned' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).provider_sub_id).toBe('sub_card_pinned');
    h.clock.advance(25 * HOUR);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(1);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_card_pinned', atPeriodEnd: false }]);
  });

  it('błąd wygaszenia sesji albo anulowania u dostawcy: zamówienie i tak wygasa, anulowanie ponawiane, po 5 próbach ślad w audycie', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    await sepaUnpaid(o, 'sub_sepa_err');
    await h.queue.drain();
    h.payments.expireCheckout = async () => { throw new Error('stripe down'); };
    h.payments.cancelSubscription = async () => { throw new Error('stripe down'); };
    h.clock.advance(15 * DAY);
    expect(await expireAbandonedCheckouts(h.ctx)).toBe(1);
    expect(await status(o)).toBe('deleted');
    expect((await audits(o, 'checkout.expire_failed')).length).toBe(1);
    // anulowanie czeka w trwałej kolejce (PR-14): pierwsza próba zaraz po commicie, kolejne z backoffem 1, 2, 4, 8 min
    expect(await audits(o, 'subscription.provider_cancel_failed')).toEqual([]);
    for (const min of [1, 2, 4, 8]) { h.clock.advance(min * 60_000); await runProviderCancellations(h.ctx); }
    expect(await audits(o, 'subscription.provider_cancel_failed')).toEqual([{ providerSubId: 'sub_sepa_err', action: 'cancel', reason: 'checkout_expired', attempts: 5 }]);
  });
});

describe('Spóźniony invoice.paid zamówienia (AUD-012)', () => {
  it('invoice.paid przetworzony po customer.subscription.updated z późniejszym created → instancja się zakłada, nie skipped_stale', async () => {
    const o = await placeOrder(h);
    const t = h.clock.now();
    const at = (s: number) => new Date(t.getTime() + s * 1000);
    await h.postWebhook(stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_late', subscriptionId: o.subscriptionId, providerSubId: 'sub_late' }), { created: at(2) }));
    await h.postWebhook(stripeEvent('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: 'sub_late', subscriptionId: o.subscriptionId, status: 'active' }), { created: at(2) }));
    await h.queue.drain();
    await payRecurring(h, o, { providerSubId: 'sub_late', amount: 349, at: at(1) });
    await h.queue.drain();
    expect(['provisioning', 'active']).toContain(await status(o));
    const ev = (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.paid'`)).rows[0];
    expect(ev.status).toBe('processed');
  });

  it('wpłata starsza niż ostatnie zastosowane zdarzenie zamówienia (gałąź stale) też uruchamia instancję', async () => {
    const o = await placeOrder(h);
    await h.ctx.db.query(`UPDATE subscriptions SET last_event_at=$2 WHERE id=$1`, [o.subscriptionId, new Date(h.clock.now().getTime() + 60_000)]);
    await payRecurring(h, o, { providerSubId: 'sub_stale', amount: 349 });
    await h.queue.drain();
    expect(['provisioning', 'active']).toContain(await status(o));
    expect((await subRow(h, o.subscriptionId)).provider_sub_id).toBe('sub_stale');
  });
});
