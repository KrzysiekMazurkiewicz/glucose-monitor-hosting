import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { markOverdue, runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { processWebhookEvent } from '../../src/services/webhooks.js';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-013: subskrypcja cykliczna zakończona u dostawcy (Stripe ją usunął po nieudanych próbach albo minął koniec okresu po anulowaniu odnowienia):
 * klient płaci nową sesją Checkout TEJ SAMEJ subskrypcji (POST /v1/me/renew), wpłata przepina provider_sub_id i wznawia instancję.
 * AUD-057: ponownie użyty porzucony checkout nie zostawia starej kwoty ani otwartej sesji; wpłata cykliczna na subskrypcji płaconej ręcznie → manual_review.
 * AUD-058: jeden okres próbny na konto.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

const DAY = 86_400_000;
const idem = () => ({ 'idempotency-key': randomUUID() });
const oldSub = (o: OrderResult) => `sub_old_${o.subdomain}`;
const newSub = (o: OrderResult, n = 1) => `sub_new${n}_${o.subdomain}`;
const token = (o: OrderResult) => h.tokenFor(o.accountId);
const event = async (id: string) => (await h.ctx.db.query(`SELECT status, last_error FROM webhook_events WHERE event_id=$1`, [id])).rows[0];
const audits = async (o: OrderResult, action: string) => (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, o.subscriptionId])).rows.map((r) => r.meta);
const view = async (o: OrderResult) => (await h.api('GET', '/v1/me/subscription', { token: await token(o) })).json;
const renew = async (o: OrderResult, key: string = randomUUID(), method = 'card') =>
  h.api('POST', '/v1/me/renew', { token: await token(o), headers: { 'idempotency-key': key }, body: { method } });
const deliver = async (ev: object) => { expect((await h.postWebhook(ev)).status).toBe(200); await h.queue.drain(); };

/** Standard kartą, opłacony (przypięta `sub_old_…`), instancja działa */
async function paidCard(planId = 'standard-month-eur'): Promise<OrderResult> {
  const pln = planId === 'standard-month-pln';
  const o = await placeOrder(h, { planId });
  await payRecurring(h, o, { providerSubId: oldSub(o), amount: pln ? 1499 : 349, currency: pln ? 'pln' : 'eur' });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}

/** Stripe usuwa subskrypcję (np. po nieudanych próbach wygasłej karty): customer.subscription.deleted */
const providerDeletes = (o: OrderResult, providerSubId = oldSub(o), id = `evt_del_${providerSubId}`) =>
  deliver(stripeEvent('customer.subscription.deleted', StripeFixtures.subscriptionDeleted({ providerSubId, subscriptionId: o.subscriptionId }), { created: h.clock.now(), id }));

/** faktura nowej subskrypcji z sesji odnowienia: metadata gh_kind=renewal (renew zapisuje je w subscription_data, więc niesie je każda faktura) */
const renewalInvoice = (o: OrderResult, providerSubId: string, id = `evt_paid_${providerSubId}`, invoiceId = `in_${providerSubId}`) => {
  const at = h.clock.now();
  return stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
    invoiceId, subscriptionId: o.subscriptionId, providerSubId, amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date(at.getTime() + 31 * DAY),
    reason: 'subscription_create', meta: { gh_kind: 'renewal' },
  }), { created: at, id });
};
const renewalSession = (o: OrderResult, sessionId: string, providerSubId: string) =>
  stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId, subscriptionId: o.subscriptionId, providerSubId, meta: { gh_kind: 'renewal' } }), { created: h.clock.now(), id: `evt_cs_${sessionId}` });

describe('Wznowienie po końcu subskrypcji cyklicznej u dostawcy (AUD-013)', () => {
  it('Stripe kończy subskrypcję → suspended → renew tworzy checkout → invoice.paid → active z nowym provider_sub_id', async () => {
    const o = await paidCard();
    h.clock.advanceDays(10);
    await providerDeletes(o);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', provider_sub_id: oldSub(o), billing_mode: 'recurring' });
    expect((await instRow(h, o.instanceId)).status).toBe('stopped');
    expect(await view(o)).toMatchObject({ status: 'suspended', billingMode: 'recurring', providerSubscriptionEnded: true });

    const r = await renew(o);
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ subscriptionId: o.subscriptionId, payment: { method: 'card', billingMode: 'recurring', blikMode: null, amountMinor: 349, currency: 'EUR' } });
    const cs = h.payments.checkouts.at(-1)!;
    // ta sama subskrypcja w bazie i ta sama cena (zablokowana przy zamówieniu, price_data), sesja subskrypcji z kind=renewal
    expect(cs).toMatchObject({
      subscriptionId: o.subscriptionId, kind: 'renewal', billingMode: 'recurring', method: 'card',
      plan: { priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, providerPriceId: null },
    });
    expect(r.json.payment.checkoutUrl).toBe(cs.url);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', provider_sub_id: oldSub(o), checkout_session_id: cs.sessionId, expected_amount_minor: 349 });
    expect(h.payments.portals).toHaveLength(0);

    await deliver(renewalSession(o, cs.sessionId, newSub(o)));
    expect(await event(`evt_cs_${cs.sessionId}`)).toMatchObject({ status: 'ignored', last_error: 'renewal_bound_by_invoice' });
    expect((await subRow(h, o.subscriptionId)).provider_sub_id).toBe(oldSub(o));
    await deliver(renewalInvoice(o, newSub(o)));
    expect(await event(`evt_paid_${newSub(o)}`)).toMatchObject({ status: 'processed' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({
      status: 'active', provider_sub_id: newSub(o), billing_mode: 'recurring', expected_amount_minor: null, suspended_at: null, delete_after: null, deletion_reason: null,
    });
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(await view(o)).toMatchObject({ status: 'active', providerSubscriptionEnded: false });
    // zakończona subskrypcja zastąpiona przez kolejkę PR-14 (anulowanie już anulowanej to sukces): jedno zlecenie, done, nic nie wisi jako failed
    expect(h.payments.cancelled).toEqual([{ providerSubId: oldSub(o), atPeriodEnd: false }]);
    expect((await h.ctx.db.query(`SELECT provider_sub_id, action, reason, status FROM provider_cancellations`)).rows)
      .toEqual([{ provider_sub_id: oldSub(o), action: 'cancel', reason: 'renewal_after_end', status: 'done' }]);
    expect(await audits(o, 'subscription.provider_replaced')).toEqual([{ old: oldSub(o), new: newSub(o), reason: 'renewal_after_end' }]);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM webhook_events WHERE status IN ('manual_review', 'failed')`)).rows[0].n).toBe(0);
    expect((await h.ctx.db.query(`SELECT status, amount_minor FROM payments WHERE provider_payment_id=$1`, [`in_${newSub(o)}`])).rows).toEqual([{ status: 'succeeded', amount_minor: 349 }]);
  });

  it('anulowanie odnowienia: po końcu okresu scheduler zawiesza, renew otwiera nową sesję; spóźnione usunięcie u Stripe niczego nie psuje', async () => {
    const o = await paidCard();
    expect((await h.api('POST', '/v1/me/cancel', { token: await token(o) })).status).toBe(200);
    h.clock.advanceDays(32);
    expect(await markOverdue(h.ctx)).toBe(1);
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', cancel_at_period_end: false });
    expect((await view(o)).providerSubscriptionEnded).toBe(true);
    const r = await renew(o);
    expect(r.status).toBe(201);
    expect(h.payments.checkouts.at(-1)).toMatchObject({ kind: 'renewal', billingMode: 'recurring' });
    await providerDeletes(o);
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    await deliver(renewalInvoice(o, newSub(o)));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o) });
  });

  it('zawieszenie po karencji, gdy Stripe dalej ponawia płatność: 409 not_manual_renewal i portal; po usunięciu subskrypcji przez Stripe – nowa sesja', async () => {
    const o = await paidCard();
    h.clock.advanceDays(30);
    await deliver(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_fail_1', subscriptionId: o.subscriptionId, providerSubId: oldSub(o), amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect((await view(o)).providerSubscriptionEnded).toBe(false);
    const r = await renew(o);
    expect([r.status, r.json.code]).toEqual([409, 'not_manual_renewal']);
    expect(h.payments.checkouts.filter((c) => c.kind === 'renewal')).toHaveLength(0);
    expect((await h.api('POST', '/v1/me/payment-method', { token: await token(o) })).status).toBe(200);

    h.clock.advanceDays(3);
    await providerDeletes(o);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'suspended', provider_sub_id: oldSub(o) });
    expect((await view(o)).providerSubscriptionEnded).toBe(true);
    expect((await renew(o)).status).toBe(201);
  });

  it('w retencji (scheduled_deletion po mailu ostrzegawczym) też: wpłata przywraca usługę i znosi termin usunięcia', async () => {
    const o = await paidCard();
    await providerDeletes(o);
    h.clock.advanceDays(61);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'scheduled_deletion', deletion_reason: 'retention' });
    expect(await view(o)).toMatchObject({ status: 'suspended', deletionScheduled: true, providerSubscriptionEnded: true });
    expect((await renew(o)).status).toBe(201);
    await deliver(renewalInvoice(o, newSub(o)));
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o), deletion_reason: null, delete_after: null });
  });

  it('zdarzenia starej subskrypcji po przepięciu → ignored, wznowiona usługa działa', async () => {
    const o = await paidCard();
    await providerDeletes(o, oldSub(o), 'evt_del_first');
    expect((await renew(o)).status).toBe(201);
    await deliver(renewalInvoice(o, newSub(o)));
    h.clock.advance(60_000);
    await providerDeletes(o, oldSub(o), 'evt_del_late');
    await deliver(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_old_fail', subscriptionId: o.subscriptionId, providerSubId: oldSub(o), amount: 349, currency: 'eur' }), { created: h.clock.now(), id: 'evt_old_fail' }));
    await deliver(stripeEvent('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: oldSub(o), subscriptionId: o.subscriptionId, status: 'canceled' }), { created: h.clock.now(), id: 'evt_old_upd' }));
    for (const id of ['evt_del_late', 'evt_old_fail', 'evt_old_upd']) expect(await event(id), id).toMatchObject({ status: 'ignored', last_error: 'other_provider_subscription' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o) });
    expect((await instRow(h, o.instanceId)).status).toBe('running');
  });

  it('ten sam invoice.paid dwa razy (ponowione zdarzenie i drugie zdarzenie tej faktury, dwóch workerów naraz) → jedna wpłata, jedno przepięcie, jedno anulowanie', async () => {
    const o = await paidCard();
    await providerDeletes(o);
    expect((await renew(o)).status).toBe(201);
    const inv = (id: string) => renewalInvoice(o, newSub(o), id, 'in_renew_once');
    expect((await h.postWebhook(inv('evt_once_a'))).status).toBe(200);
    expect((await h.postWebhook(inv('evt_once_b'))).status).toBe(200);
    await h.queue.drain(2);
    await deliver(inv('evt_once_a'));
    expect([(await event('evt_once_a')).status, (await event('evt_once_b')).status].sort()).toEqual(['ignored', 'processed']);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o) });
    expect((await h.ctx.db.query(`SELECT status FROM payments WHERE provider_payment_id='in_renew_once'`)).rows).toEqual([{ status: 'succeeded' }]);
    expect((await h.ctx.db.query(`SELECT provider_sub_id, status FROM provider_cancellations`)).rows).toEqual([{ provider_sub_id: oldSub(o), status: 'done' }]);
    expect(await audits(o, 'subscription.provider_replaced')).toHaveLength(1);
  });

  it('dwa kliknięcia „Zapłać i wznów” (różne klucze, także naraz): opłacić da się tylko ostatnią sesję; ten sam klucz = ta sama sesja', async () => {
    const o = await paidCard();
    h.clock.advanceDays(35);
    await providerDeletes(o);
    expect((await renew(o, 'renew-key-a')).status).toBe(201);
    const b = await renew(o, 'renew-key-b');
    const [sa, sb] = h.payments.checkouts.slice(-2).map((c) => c.sessionId);
    expect(sa).not.toBe(sb);
    expect(h.payments.expiredSessions).toEqual([sa]);
    expect((await subRow(h, o.subscriptionId)).checkout_session_id).toBe(sb);
    const replay = await renew(o, 'renew-key-b');
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.json.payment.checkoutUrl).toBe(b.json.payment.checkoutUrl);
    expect(h.payments.expiredSessions).toEqual([sa]);

    const both = await Promise.all([renew(o, 'renew-key-c'), renew(o, 'renew-key-d')]);
    expect(both.map((x) => x.status)).toEqual([201, 201]);
    const created = h.payments.checkouts.slice(-2).map((c) => c.sessionId);
    const kept = (await subRow(h, o.subscriptionId)).checkout_session_id as string;
    expect(created).toContain(kept);
    expect([...h.payments.expiredSessions].sort()).toEqual([sa, sb, ...created.filter((s) => s !== kept)].sort());
  });

  it('druga opłacona sesja odnowienia (wyścig mimo wygaszenia) nie przepina żywej subskrypcji: manual_review do zwrotu', async () => {
    const o = await paidCard();
    await providerDeletes(o);
    expect((await renew(o)).status).toBe(201);
    await deliver(renewalInvoice(o, newSub(o, 1)));
    await deliver(renewalInvoice(o, newSub(o, 2)));
    expect(await event(`evt_paid_${newSub(o, 2)}`)).toMatchObject({ status: 'manual_review', last_error: 'invoice_for_other_provider_subscription' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o, 1) });
    expect(h.payments.cancelled).toEqual([{ providerSubId: oldSub(o), atPeriodEnd: false }]);
  });

  it('faktura wznowienia z manual_review (np. przetworzona w czasie cofnięcia na kod sprzed PR-16) po zatwierdzeniu (force) przepina subskrypcję i wznawia usługę', async () => {
    const o = await paidCard();
    await providerDeletes(o);
    expect((await renew(o)).status).toBe(201);
    const ev = renewalInvoice(o, newSub(o), 'evt_rollback_paid');
    // tak zostawia ją stary kod: faktura innej subskrypcji niż przypięta przy zawieszeniu → manual_review, wpłata do sprawdzenia
    const row = (await h.ctx.db.query(
      `INSERT INTO webhook_events(provider, event_id, type, payload, received_at, status, last_error) VALUES ('stripe', $1, 'invoice.paid', $2, $3, 'manual_review', 'invoice_for_other_provider_subscription') RETURNING id`,
      [ev.id, JSON.stringify(ev), h.clock.now()],
    )).rows[0];
    await h.ctx.db.query(
      `INSERT INTO payments(account_id, subscription_id, provider, provider_payment_id, kind, method, amount_minor, currency, status, webhook_event_id, created_at)
       VALUES ($1,$2,'stripe',$3,'renewal','card',349,'EUR','manual_review',$4,$5)`,
      [o.accountId, o.subscriptionId, `in_${newSub(o)}`, row.id, h.clock.now()],
    );
    expect(await processWebhookEvent(h.ctx, row.id, { force: true })).toBe('processed');
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: newSub(o) });
    expect((await h.ctx.db.query(`SELECT status FROM payments WHERE provider_payment_id=$1`, [`in_${newSub(o)}`])).rows).toEqual([{ status: 'succeeded' }]);
    expect(h.payments.cancelled).toEqual([{ providerSubId: oldSub(o), atPeriodEnd: false }]);
  });

  it('metoda bez odnawiania automatycznego (BLIK jednorazowy) → 422 method_not_available i żadnej sesji; karta → ta sama cena w PLN', async () => {
    const o = await paidCard('standard-month-pln');
    await providerDeletes(o);
    const before = h.payments.checkouts.length;
    const r = await renew(o, randomUUID(), 'blik');
    expect([r.status, r.json.code, r.json.method]).toEqual([422, 'method_not_available', 'blik']);
    expect(h.payments.checkouts).toHaveLength(before);
    expect((await renew(o, randomUUID(), 'card')).status).toBe(201);
    expect(h.payments.checkouts.at(-1)).toMatchObject({ kind: 'renewal', billingMode: 'recurring', method: 'card', plan: { priceMinor: 1499, currency: 'PLN' } });
  });
});

describe('Porzucony checkout użyty ponownie (AUD-057)', () => {
  it('porzucony Standard kartą, potem wybór trial → stara sesja wygaszona, kwota i sesja wyzerowane; wpłata ze starej sesji → manual_review', async () => {
    const o = await placeOrder(h);
    const s1 = (await subRow(h, o.subscriptionId)).checkout_session_id as string;
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ expected_amount_minor: 349, billing_mode: 'recurring' });
    const t = await h.api('POST', '/v1/checkout', {
      token: await token(o), headers: idem(), body: { planId: 'trial-14d', subdomain: o.subdomain, apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' } },
    });
    expect(t.status).toBe(202);
    expect(t.json.subscriptionId).toBe(o.subscriptionId);
    await h.queue.drain();
    const trial = await subRow(h, o.subscriptionId);
    expect(trial).toMatchObject({ plan_id: 'trial', billing_mode: 'manual_renewal', expected_amount_minor: null, checkout_session_id: null, pending_offer: null, provider_sub_id: null });
    expect(h.payments.expiredSessions).toEqual([s1]);

    // stara sesja i tak opłacona (np. otwarta w drugiej karcie przeglądarki): bez przypięcia i bez przedłużenia okresu próbnego
    await deliver(stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: s1, subscriptionId: o.subscriptionId, providerSubId: 'sub_stale_card' }), { created: h.clock.now(), id: 'evt_stale_cs' }));
    const at = h.clock.now();
    await deliver(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: 'in_stale_card', subscriptionId: o.subscriptionId, providerSubId: 'sub_stale_card', amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date(at.getTime() + 31 * DAY), reason: 'subscription_create',
    }), { created: at, id: 'evt_stale_paid' }));
    expect(await event('evt_stale_cs')).toMatchObject({ status: 'ignored', last_error: 'billing_mode_conflict' });
    expect(await event('evt_stale_paid')).toMatchObject({ status: 'manual_review', last_error: 'billing_mode_conflict' });
    const after = await subRow(h, o.subscriptionId);
    expect(after).toMatchObject({ plan_id: 'trial', billing_mode: 'manual_renewal', provider_sub_id: null });
    expect(after.current_period_end).toEqual(trial.current_period_end);
    expect((await h.ctx.db.query(`SELECT status, amount_minor FROM payments WHERE provider_payment_id='in_stale_card'`)).rows).toEqual([{ status: 'manual_review', amount_minor: 349 }]);
  });

  it('porzucona karta (PLN), potem BLIK jednorazowo → stara sesja wygaszona; wpłata ze starej sesji karty nie zakłada instancji (manual_review)', async () => {
    const o = await placeOrder(h, { planId: 'standard-month-pln', method: 'card' });
    const s1 = (await subRow(h, o.subscriptionId)).checkout_session_id as string;
    const b = await h.api('POST', '/v1/checkout', {
      token: await token(o), headers: idem(), body: { planId: 'standard-month-pln', subdomain: o.subdomain, apiSecret: 'my-very-secret-api-123', method: 'blik', settings: { units: 'mmol' } },
    });
    expect(b.status).toBe(201);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', billing_mode: 'manual_renewal', payment_method: 'blik', expected_amount_minor: 1499 });
    expect(h.payments.expiredSessions).toEqual([s1]);
    const at = h.clock.now();
    await deliver(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: 'in_stale_pln', subscriptionId: o.subscriptionId, providerSubId: 'sub_stale_pln', amount: 1499, currency: 'pln', periodStart: at, periodEnd: new Date(at.getTime() + 31 * DAY), reason: 'subscription_create',
    }), { created: at, id: 'evt_stale_pln' }));
    expect(await event('evt_stale_pln')).toMatchObject({ status: 'manual_review', last_error: 'billing_mode_conflict' });
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: null });
    expect(h.runtime.containers.size).toBe(0);
  });
});

describe('Jeden okres próbny na konto (AUD-058)', () => {
  const orderTrial = async (tok: string, subdomain: string) => {
    const r = await h.api('POST', '/v1/checkout', { token: tok, headers: idem(), body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } } });
    await h.queue.drain();
    return r;
  };

  it('drugi trial na koncie → 409 trial_already_used i nic nie powstaje; inne konto dostaje swój', async () => {
    const u = await h.signup();
    expect((await orderTrial(u.token, 'trial-first')).status).toBe(202);
    const again = await orderTrial(u.token, 'trial-second');
    expect([again.status, again.json.code]).toEqual([409, 'trial_already_used']);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1`, [u.accountId])).rows[0].n).toBe(1);
    expect((await h.ctx.db.query(`SELECT 1 FROM instances WHERE subdomain='trial-second'`)).rowCount).toBe(0);
    const other = await h.signup();
    expect((await orderTrial(other.token, 'trial-other')).status).toBe(202);
  });

  it('trial po usunięciu osoby → 409, także po purge', async () => {
    const u = await h.signup();
    const a = await orderTrial(u.token, 'trial-removed');
    expect((await h.api('POST', `/v1/me/instance/remove?subscriptionId=${a.json.subscriptionId}`, { token: u.token, headers: idem(), body: { confirm: 'DELETE' } })).status).toBe(202);
    const r1 = await orderTrial(u.token, 'trial-again');
    expect([r1.status, r1.json.code]).toEqual([409, 'trial_already_used']);
    h.clock.advance((h.config.gdprDeleteDelayHours + 1) * 3_600_000);
    expect(await purgeSubscription(h.ctx, a.json.subscriptionId)).toBe('deleted');
    const r2 = await orderTrial(await h.tokenFor(u.accountId), 'trial-again');
    expect([r2.status, r2.json.code]).toEqual([409, 'trial_already_used']);
  });

  it('trial, który przeszedł w płatny plan, też się liczy; płatne zamówienie kolejnej osoby działa', async () => {
    const u = await h.signup();
    const a = await orderTrial(u.token, 'trial-upgraded');
    const up = await h.api('POST', '/v1/me/upgrade', { token: u.token, headers: idem(), body: { planId: 'standard-month-eur', method: 'card' } });
    expect(up.status).toBe(201);
    const at = h.clock.now();
    await deliver(stripeEvent('invoice.paid', {
      id: 'in_trial_upgrade', object: 'invoice', subscription: 'sub_trial_upgrade', amount_paid: 349, currency: 'eur', billing_reason: 'subscription_create',
      subscription_details: { metadata: { gh_subscription_id: a.json.subscriptionId, gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur', gh_method: 'card', gh_billing_mode: 'recurring' } },
      lines: { data: [{ period: { start: Math.floor(at.getTime() / 1000), end: Math.floor(at.getTime() / 1000) + 31 * 86400 } }] },
    }, { created: at }));
    expect(await subRow(h, a.json.subscriptionId)).toMatchObject({ plan_id: 'standard', status: 'active' });
    const r = await orderTrial(u.token, 'trial-next');
    expect([r.status, r.json.code]).toEqual([409, 'trial_already_used']);
    const paid = await h.api('POST', '/v1/checkout', { token: u.token, headers: idem(), body: { planId: 'standard-month-eur', subdomain: 'paid-next', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } } });
    expect(paid.status).toBe(201);
  });

  it('historia sprzed zmiany: aktywowany okres próbny bez wewnętrznej wpłaty free: też się liczy', async () => {
    const u = await h.signup();
    const a = await orderTrial(u.token, 'trial-legacy');
    await h.ctx.db.query(`DELETE FROM payments WHERE subscription_id=$1`, [a.json.subscriptionId]);
    const r = await orderTrial(u.token, 'trial-legacy-2');
    expect([r.status, r.json.code]).toEqual([409, 'trial_already_used']);
  });

  it('tryb testowy bez planów płatnych (FREE_PLAN_ONLY_TEST_MODE): plan darmowy to jedyny plan, więc bez limitu okresów próbnych', async () => {
    await h.close();
    h = await createHarness({ env: { FREE_PLAN_ONLY_TEST_MODE: 'true' } });
    const u = await h.signup();
    expect((await orderTrial(u.token, 'tm-one')).status).toBe(202);
    expect((await orderTrial(u.token, 'tm-two')).status).toBe(202);
  });
});
