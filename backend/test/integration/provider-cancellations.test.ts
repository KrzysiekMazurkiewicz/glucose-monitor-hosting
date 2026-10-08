import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { retryFailedProvisioning } from '../../src/orchestrator/provisioning.js';
import { PaymentProviderError } from '../../src/ports.js';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * PR-14 (AUD-009, AUD-056): zakończenie usługi bez płatności niezawodnie zatrzymuje rozliczenia u dostawcy. RODO, purge po retencji i nieudane
 * zakładanie po wpłacie zapisują zlecenie w transakcji przejścia (provider_cancellations), a pętla maintenance ponawia je do skutku.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness({ env: { GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' } }); });
afterEach(async () => { await h.close(); });

const MIN = 60_000;
const HOUR = 60 * MIN;
const stripe500 = () => new PaymentProviderError('Stripe api_error', { type: 'api_error', providerStatus: 500 });

/** najbliższe `n` anulowań u dostawcy kończy się błędem 500 Stripe'a (Infinity = do `up()`), potem zwykła atrapa */
function cancelFails(n: number) {
  const ok = h.payments.cancelSubscription.bind(h.payments);
  let left = n;
  h.payments.cancelSubscription = async (i) => { if (left > 0) { left--; throw stripe500(); } return ok(i); };
  return { up: () => { left = 0; } };
}
const audits = async (subscriptionId: string, action: string) =>
  (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, subscriptionId])).rows.map((r) => r.meta);
const queueRows = async (subscriptionId: string) =>
  (await h.ctx.db.query(`SELECT provider_sub_id, action, reason, status, attempts FROM provider_cancellations WHERE subscription_id=$1 ORDER BY id`, [subscriptionId])).rows;

async function activeCard(providerSubId: string): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId });
  await h.queue.drain();
  expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  return o;
}
const deleteAccount = async (o: OrderResult) => expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);

describe('RODO: anulowanie u dostawcy przez trwałą kolejkę (AUD-056)', () => {
  it('RODO: Stripe zwraca 500 dwa razy – trzecia próba anuluje, jest audyt', async () => {
    const o = await activeCard('sub_rodo');
    cancelFails(2);
    await deleteAccount(o); // próba 1 zaraz po commicie: 500
    expect(h.payments.cancelled).toEqual([]);
    await runMaintenanceTick(h.ctx); // przed terminem ponowienia nic
    expect(h.payments.cancelled).toEqual([]);
    h.clock.advance(1 * MIN);
    await runMaintenanceTick(h.ctx); // próba 2: 500
    expect(h.payments.cancelled).toEqual([]);
    h.clock.advance(2 * MIN);
    await runMaintenanceTick(h.ctx); // próba 3: anulowana
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_rodo', atPeriodEnd: false }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancelled')).toEqual([{ providerSubId: 'sub_rodo', reason: 'gdpr_request', attempts: 3 }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancel_failed')).toEqual([]);
    expect(await queueRows(o.subscriptionId)).toEqual([{ provider_sub_id: 'sub_rodo', action: 'cancel', reason: 'gdpr_request', status: 'done', attempts: 3 }]);
    h.clock.advance(HOUR);
    await runMaintenanceTick(h.ctx);
    expect(h.payments.cancelled).toHaveLength(1); // zakończone zlecenie nie wraca
  });

  it('purge nie rusza danych, dopóki anulowanie nie jest done', async () => {
    const o = await activeCard('sub_wait');
    const stripe = cancelFails(Infinity);
    await deleteAccount(o);
    h.clock.advance(72 * HOUR);
    const rep = await runMaintenanceTick(h.ctx);
    expect(rep.purged).toBe(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.mongo.dropped).toEqual([]);
    expect(h.runtime.containers.has(`ns-${o.subdomain}`)).toBe(true);
    expect((await instRow(h, o.instanceId)).status).not.toBe('deleted');
    h.clock.advance(HOUR);
    expect((await runMaintenanceTick(h.ctx)).purged).toBe(0);
    // czekanie widać w audycie (raz, mimo kolejnych ticków); zlecenie dalej otwarte
    expect(await audits(o.subscriptionId, 'subscription.purge_waiting_for_provider_cancel')).toEqual([{ providerSubIds: ['sub_wait'] }]);
    expect((await queueRows(o.subscriptionId)).map((r) => r.status)).toEqual(['pending']);

    stripe.up();
    h.clock.advance(HOUR);
    const done = await runMaintenanceTick(h.ctx); // anulowanie przed purge w tym samym ticku
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_wait', atPeriodEnd: false }]);
    expect(done.purged).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted');
    expect(h.mongo.dropped).toEqual([`ns_${o.subdomain}`]);
  });
});

describe('Nieudane zakładanie po wpłacie: wstrzymanie pobierania u dostawcy (AUD-009)', () => {
  it('PROVISION_FAILED po wpłacie kartą → pauseCollection; udany retry → resumeCollection', async () => {
    const o = await placeOrder(h);
    h.runtime.probeOk = false;
    await payRecurring(h, o, { providerSubId: 'sub_prov' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    expect(h.payments.pausedCollection).toEqual(['sub_prov']);
    expect(h.payments.cancelled).toEqual([]); // wstrzymanie, nie anulowanie: po naprawie klient wraca bez nowego zamówienia
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_paused')).toEqual([{ providerSubId: 'sub_prov', reason: 'provision_failed', attempts: 1 }]);

    h.runtime.probeOk = true;
    expect(await retryFailedProvisioning(h.ctx, o.subscriptionId, (await h.signup()).accountId)).toBe(true);
    expect(h.payments.resumedCollection).toEqual([]); // samo ponowienie jeszcze nie wznawia pobierania
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(h.payments.resumedCollection).toEqual(['sub_prov']);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_resumed')).toEqual([{ providerSubId: 'sub_prov', reason: 'provision_ok', attempts: 1 }]);
  });

  it('zwykłe udane zakładanie nie wznawia niczego; BLIK jednorazowo (bez subskrypcji u dostawcy) – nic do wstrzymania', async () => {
    const card = await activeCard('sub_ok');
    expect(h.payments.resumedCollection ?? []).toEqual([]);
    const blik = await placeOrder(h, { planId: 'standard-month-pln', method: 'blik' });
    h.runtime.probeOk = false;
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_blik_fail', subscriptionId: blik.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect((await subRow(h, blik.subscriptionId)).status).toBe('failed');
    expect(h.payments.pausedCollection ?? []).toEqual([]);
    expect((await subRow(h, card.subscriptionId)).status).toBe('active');
  });
});

describe('Purge po retencji anuluje subskrypcję u dostawcy (AUD-009)', () => {
  it('DELETION_DUE → anulowanie w kolejce', async () => {
    const o = await activeCard('sub_ret');
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_ret_fail', subscriptionId: o.subscriptionId, providerSubId: 'sub_ret', amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runMaintenanceTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runMaintenanceTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect(h.payments.cancelled).toEqual([]); // zawieszenie i ostrzeżenie nie anulują: wpłata jeszcze przywraca usługę z danymi

    cancelFails(1); // pierwsza próba zaraz po purge: 500
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    expect((await runMaintenanceTick(h.ctx)).purged).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('deleted'); // retencja nie czeka na dostawcę
    h.clock.advance(MIN);
    await runMaintenanceTick(h.ctx);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_ret', atPeriodEnd: false }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancelled')).toEqual([{ providerSubId: 'sub_ret', reason: 'purge_retention', attempts: 2 }]);
    expect(await queueRows(o.subscriptionId)).toEqual([{ provider_sub_id: 'sub_ret', action: 'cancel', reason: 'purge_retention', status: 'done', attempts: 2 }]);
  });
});
