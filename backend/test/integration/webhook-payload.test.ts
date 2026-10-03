import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, placeOrder, StripeFixtures, stripeEvent, subRow, type Harness } from '../helpers/harness.js';
import { minimizeStripeEvent } from '../../src/services/webhook-payload.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

describe('webhook_events.payload minimisation (QA N3)', () => {
  const dirty = (subscriptionId: string) => {
    const inv = StripeFixtures.invoicePaid({ invoiceId: 'in_pii1', subscriptionId, providerSubId: 'sub_pii1', amount: 349, currency: 'eur', periodStart: new Date('2026-01-15T10:00:00Z'), periodEnd: new Date('2026-02-15T10:00:00Z') });
    return {
      ...inv,
      customer_email: 'jan.kowalski@example.test', customer_name: 'Jan Kowalski', customer_address: { line1: 'Ulica 1', city: 'Warszawa' },
      customer_details: { email: 'jan.kowalski@example.test', tax_ids: [{ value: 'PL1234567890' }] },
      billing_details: { name: 'Jan Kowalski', address: { line1: 'Ulica 1' } },
      payment_method_details: { card: { number: '4242424242424242', cvc: '123', exp_month: 12, exp_year: 2030, last4: '4242', fingerprint: 'FPRINT123' } },
      card: { number: '4242424242424242', cvc: '123' },
      last_payment_error: { code: 'card_declined', message: 'Your card 4242424242424242 was declined', payment_method: { card: { number: '4242424242424242' } } },
      metadata: { gh_subscription_id: subscriptionId, note: 'secret customer note', internal_pan: '4242424242424242' },
      lines: { data: [{ description: 'Jan Kowalski plan', price: { id: 'price_x' }, period: { start: 1, end: Math.floor(new Date('2026-02-15T10:00:00Z').getTime() / 1000) } }] },
    };
  };

  it('stores only whitelisted fields (no card data / PII) and the event is still processed (subscription becomes active)', async () => {
    h = await createHarness();
    const o = await placeOrder(h);
    const ev = stripeEvent('invoice.paid', dirty(o.subscriptionId), { created: h.clock.now(), id: 'evt_pii1' });
    (ev as any).request = { id: 'req_1', idempotency_key: 'idem-secret-key' };
    expect((await h.postWebhook(ev)).status).toBe(200);
    const row = (await h.ctx.db.query(`SELECT payload, type, event_id FROM webhook_events WHERE event_id='evt_pii1'`)).rows[0];
    const dump = JSON.stringify(row.payload);
    for (const needle of ['4242', 'cvc', '123', 'jan.kowalski', 'Kowalski', 'Ulica', 'Warszawa', 'PL1234567890', 'FPRINT', 'secret customer note', 'internal_pan', 'idem-secret-key', 'billing_details', 'payment_method_details', 'customer_', 'description', 'price_x', 'was declined'])
      expect(dump, needle).not.toContain(needle);
    expect(row.payload).toMatchObject({ id: 'evt_pii1', object: 'event', type: 'invoice.paid', created: Math.floor(h.clock.now().getTime() / 1000) });
    expect(row.payload.data.object).toMatchObject({ id: 'in_pii1', object: 'invoice', amount_paid: 349, total_excluding_tax: 349, currency: 'eur', parent: { subscription_details: { subscription: 'sub_pii1', metadata: { gh_subscription_id: o.subscriptionId } } } });
    expect(row.payload.data.object.subscription).toBeUndefined();
    expect(row.payload.data.object.metadata).toEqual({ gh_subscription_id: o.subscriptionId });
    expect(row.payload.data.object.last_payment_error).toEqual({ code: 'card_declined' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await h.ctx.db.query(`SELECT status FROM webhook_events WHERE event_id='evt_pii1'`)).rows[0].status).toBe('processed');
  });

  it('manual_review (amount mismatch) -> admin approve re-processes from the minimised payload', async () => {
    h = await createHarness();
    const o = await placeOrder(h);
    const bad = { ...dirty(o.subscriptionId), amount_paid: 100, total: 100, total_excluding_tax: 100 };
    await h.postWebhook(stripeEvent('invoice.paid', bad, { created: h.clock.now(), id: 'evt_pii2' }));
    await h.queue.drain();
    const row = (await h.ctx.db.query(`SELECT id, status, payload FROM webhook_events WHERE event_id='evt_pii2'`)).rows[0];
    expect(row.status).toBe('manual_review');
    expect(JSON.stringify(row.payload)).not.toContain('4242');
    const { adminResolveWebhook } = await import('../../src/services/admin.js');
    const adminId = (await h.signup()).accountId;
    await adminResolveWebhook(h.ctx, adminId, row.id, 'approve', 'approved after review of the minimised payload');
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('PaymentIntent (BLIK/P24) and subscription events keep the fields the handlers need; unknown / non-object input does not throw', () => {
    const pi = minimizeStripeEvent({ id: 'evt_a', type: 'payment_intent.succeeded', created: 1760000000, data: { object: { id: 'pi_1', object: 'payment_intent', amount: 1500, amount_received: 1500, currency: 'pln', invoice: null, metadata: { gh_subscription_id: 'x', gh_method: 'blik', foo: 'bar' }, payment_method_options: { blik: { code: '123456' } }, latest_charge: { billing_details: { name: 'A' } } } } }, { id: 'evt_a', type: 'payment_intent.succeeded' });
    expect(pi.data.object).toEqual({ id: 'pi_1', object: 'payment_intent', amount: 1500, amount_received: 1500, currency: 'pln', metadata: { gh_subscription_id: 'x', gh_method: 'blik' } });
    const sub = minimizeStripeEvent({ created: 5, data: { object: { id: 'sub_1', object: 'subscription', status: 'active', cancel_at_period_end: true, current_period_end: 99, items: { data: [{ price: {} }] }, default_payment_method: 'pm_1' } } }, { id: 'e', type: 'customer.subscription.updated' });
    expect(sub.data.object).toEqual({ id: 'sub_1', object: 'subscription', status: 'active', cancel_at_period_end: true, current_period_end: 99 });
    const expanded = minimizeStripeEvent({ created: 5, data: { object: { id: 'dp_1', charge: { id: 'ch_1', billing_details: { name: 'A' } }, subscription: { id: 'sub_9', customer: 'cus' } } } }, { id: 'e', type: 'charge.dispute.created' });
    expect(expanded.data.object).toEqual({ id: 'dp_1', charge: 'ch_1', subscription: 'sub_9' });
    // kształt od API basil: okres na pozycjach subskrypcji, subskrypcja faktury w parent, zwrot/spór z payment_intent
    const subNew = minimizeStripeEvent({ created: 5, data: { object: { id: 'sub_2', object: 'subscription', status: 'active', items: { data: [{ id: 'si_1', current_period_end: 120, price: { unit_amount: 349 } }, { current_period_end: 99 }, 'junk'] } } } }, { id: 'e', type: 'customer.subscription.updated' });
    expect(subNew.data.object).toEqual({ id: 'sub_2', object: 'subscription', status: 'active', items: { data: [{ current_period_end: 120 }, { current_period_end: 99 }] } });
    const inv = minimizeStripeEvent({ created: 5, data: { object: { id: 'in_2', object: 'invoice', parent: { type: 'subscription_details', subscription_details: { subscription: { id: 'sub_3', customer: 'cus' }, metadata: { gh_subscription_id: 'x', email: 'a@b' } } } } } }, { id: 'e', type: 'invoice.paid' });
    expect(inv.data.object).toEqual({ id: 'in_2', object: 'invoice', parent: { subscription_details: { subscription: 'sub_3', metadata: { gh_subscription_id: 'x' } } } });
    const ch = minimizeStripeEvent({ created: 5, data: { object: { id: 'ch_1', object: 'charge', payment_intent: 'pi_9', amount: 349, amount_refunded: 349, refunded: true, reason: 'requested_by_customer', billing_details: { email: 'a@b' }, receipt_email: 'a@b' } } }, { id: 'e', type: 'charge.refunded' });
    expect(ch.data.object).toEqual({ id: 'ch_1', object: 'charge', payment_intent: 'pi_9', amount: 349, amount_refunded: 349, refunded: true, reason: 'requested_by_customer' });
    for (const junk of [null, undefined, 'x', 5, [], { data: null }, { data: { object: 'str' } }]) expect(() => minimizeStripeEvent(junk, { id: 'e', type: 't' })).not.toThrow();
  });
});
