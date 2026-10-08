import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { retryFailedProvisioning } from '../../src/orchestrator/provisioning.js';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import {
  PROVIDER_ACTION_FAIL_AFTER, PROVIDER_ACTION_LEASE_MS, providerActionBackoffMs, providerCancellationCounts, runProviderCancellations,
} from '../../src/services/provider-cancellations.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * PR-14: mechanika trwałej kolejki zleceń do dostawcy (provider_cancellations): dwa przebiegi naraz, restart w połowie wywołania, kolejność
 * wstrzymania i wznowienia, anulowanie zamiast wstrzymania, próg `failed` i liczniki dla panelu admina (PR-19).
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const MIN = 60_000;
const rows = async (subscriptionId: string) =>
  (await h.ctx.db.query(`SELECT provider_sub_id, action, reason, status, attempts, last_error FROM provider_cancellations WHERE subscription_id=$1 ORDER BY id`, [subscriptionId])).rows;
const audits = async (subscriptionId: string, action: string) =>
  (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action=$1 AND entity_id=$2 ORDER BY id`, [action, subscriptionId])).rows.map((r) => r.meta);

async function activeCard(providerSubId: string): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId });
  await h.queue.drain();
  return o;
}
const deleteAccount = async (o: OrderResult) => expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
/** anulowanie u dostawcy kończy się błędem, dopóki `up()` (liczy próby) */
function cancelDown() {
  const ok = h.payments.cancelSubscription.bind(h.payments);
  const s = { down: true, calls: 0, up: () => { s.down = false; } };
  h.payments.cancelSubscription = async (i) => { s.calls++; if (s.down) throw new Error('stripe down'); return ok(i); };
  return s;
}

describe('Kolejka zleceń do dostawcy: współbieżność i awarie', () => {
  it('dwa przebiegi naraz (drugi orchestrator, tick i ręczne wywołanie) – jedno wywołanie u dostawcy na zlecenie', async () => {
    const o = await activeCard('sub_two');
    const stripe = cancelDown();
    await deleteAccount(o); // próba 1 nieudana
    stripe.up();
    const ok = h.payments.cancelSubscription;
    h.payments.cancelSubscription = async (i) => { await new Promise((r) => setTimeout(r, 30)); return ok(i); }; // wolny Stripe: przebiegi nakładają się
    h.clock.advance(MIN);
    await Promise.all([runProviderCancellations(h.ctx), runProviderCancellations(h.ctx), runMaintenanceTick(h.ctx), runMaintenanceTick(h.ctx)]);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_two', atPeriodEnd: false }]);
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'done', attempts: 2, last_error: null }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancelled')).toHaveLength(1);
  });

  it('restart w połowie wywołania: zajęty wiersz wraca po dzierżawie, kończy się raz, a spóźniony wynik martwego przebiegu niczego nie nadpisuje', async () => {
    const o = await activeCard('sub_crash');
    const stripe = cancelDown();
    await deleteAccount(o);
    stripe.up();
    const ok = h.payments.cancelSubscription;
    let entered!: () => void;
    const inCall = new Promise<void>((r) => { entered = r; });
    let release!: () => void;
    const hang = new Promise<void>((r) => { release = r; });
    // przebieg, który „pada” w trakcie wywołania: Stripe przyjął anulowanie, ale wynik nie wraca
    h.payments.cancelSubscription = async (i) => { h.payments.cancelled.push(i); entered(); await hang; };
    h.clock.advance(MIN);
    const dead = runProviderCancellations(h.ctx);
    await inCall;
    h.payments.cancelSubscription = ok;
    await runMaintenanceTick(h.ctx); // dzierżawa trwa: nikt inny nie bierze wiersza
    expect(h.payments.cancelled).toHaveLength(1);
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'pending', attempts: 2 }]);
    h.clock.advance(PROVIDER_ACTION_LEASE_MS);
    await runProviderCancellations(h.ctx); // po dzierżawie: ponowienie (Stripe: anulowanie anulowanej = sukces)
    expect(h.payments.cancelled).toHaveLength(2);
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'done', attempts: 3 }]);
    release();
    await dead;
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'done', attempts: 3 }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancelled')).toEqual([{ providerSubId: 'sub_crash', reason: 'gdpr_request', attempts: 3 }]);
  });

  it(`po ${PROVIDER_ACTION_FAIL_AFTER} nieudanych próbach: failed, audyt raz, zadanie z błędem w ticku, ponawiane dalej; po naprawie done (liczniki dla panelu)`, async () => {
    const o = await activeCard('sub_dead');
    const stripe = cancelDown();
    await deleteAccount(o); // próba 1
    for (let a = 1; a < PROVIDER_ACTION_FAIL_AFTER; a++) {
      h.clock.advance(providerActionBackoffMs(a));
      await runMaintenanceTick(h.ctx);
    }
    expect(stripe.calls).toBe(PROVIDER_ACTION_FAIL_AFTER);
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'failed', attempts: PROVIDER_ACTION_FAIL_AFTER, last_error: 'stripe down' }]);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancel_failed')).toEqual([{ providerSubId: 'sub_dead', action: 'cancel', reason: 'gdpr_request', attempts: PROVIDER_ACTION_FAIL_AFTER }]);
    expect(await providerCancellationCounts(h.ctx.db)).toEqual({ open: 1, failed: 1 });
    const tick = await runMaintenanceTick(h.ctx); // przed terminem kolejnej próby: bez wywołania, ale zadanie dalej z błędem
    expect(stripe.calls).toBe(PROVIDER_ACTION_FAIL_AFTER);
    expect(tick.errors.filter((e) => e.startsWith('providerCancellations:'))).toHaveLength(1);

    h.clock.advance(providerActionBackoffMs(PROVIDER_ACTION_FAIL_AFTER));
    await runMaintenanceTick(h.ctx); // ponawiane dalej, audyt się nie powtarza
    expect(stripe.calls).toBe(PROVIDER_ACTION_FAIL_AFTER + 1);
    expect(await audits(o.subscriptionId, 'subscription.provider_cancel_failed')).toHaveLength(1);

    stripe.up(); // support poprawił sprawę w Stripe
    h.clock.advance(providerActionBackoffMs(PROVIDER_ACTION_FAIL_AFTER + 1));
    const fixed = await runMaintenanceTick(h.ctx);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_dead', atPeriodEnd: false }]);
    expect(await rows(o.subscriptionId)).toMatchObject([{ status: 'done', last_error: null }]);
    expect(await providerCancellationCounts(h.ctx.db)).toEqual({ open: 0, failed: 0 });
    expect(fixed.errors.filter((e) => e.startsWith('providerCancellations:'))).toEqual([]);
  });

  it('backoff: 1, 2, 4, 8, 16, 32 min, potem najwyżej 1 h', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map((a) => providerActionBackoffMs(a) / MIN)).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);
  });
});

describe('Kolejka zleceń do dostawcy: kolejność i zakres', () => {
  /** zakładanie po wpłacie kartą pada; wstrzymanie u dostawcy też (Stripe niedostępny dla update) */
  async function failedWithPauseDown(providerSubId: string) {
    const calls: string[] = [];
    const pause = h.payments.pauseCollection.bind(h.payments);
    const resume = h.payments.resumeCollection.bind(h.payments);
    const s = { pauseDown: true, calls };
    h.payments.pauseCollection = async (i) => { calls.push(`pause:${i.providerSubId}`); if (s.pauseDown) throw new Error('stripe down'); return pause(i); };
    h.payments.resumeCollection = async (i) => { calls.push(`resume:${i.providerSubId}`); return resume(i); };
    const o = await placeOrder(h);
    h.runtime.probeOk = false;
    await payRecurring(h, o, { providerSubId });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    h.runtime.probeOk = true;
    return { o, s };
  }

  it('wznowienie czeka na wcześniejsze nieudane wstrzymanie tej samej subskrypcji u dostawcy (kolejność zapisu)', async () => {
    const { o, s } = await failedWithPauseDown('sub_order');
    expect(await retryFailedProvisioning(h.ctx, o.subscriptionId, (await h.signup()).accountId)).toBe(true);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(s.calls).toEqual(['pause:sub_order']); // wznowienie nie wyprzedziło wstrzymania
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.status}`)).toEqual(['pause:pending', 'resume:pending']);
    s.pauseDown = false;
    h.clock.advance(MIN);
    await runProviderCancellations(h.ctx);
    expect(s.calls).toEqual(['pause:sub_order', 'pause:sub_order', 'resume:sub_order']);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.status}`)).toEqual(['pause:done', 'resume:done']);
  });

  it('RODO po nieudanym zakładaniu: anulowanie u dostawcy od razu, wstrzymanie po nim już nie woła dostawcy, purge po oknie RODO', async () => {
    const { o, s } = await failedWithPauseDown('sub_gone');
    await deleteAccount(o);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_gone', atPeriodEnd: false }]); // anulowanie nie czeka na wstrzymanie
    h.clock.advance(MIN);
    await runProviderCancellations(h.ctx);
    expect(s.calls).toEqual(['pause:sub_gone']);
    expect((await rows(o.subscriptionId)).map((r) => `${r.action}:${r.status}`)).toEqual(['pause:done', 'cancel:done']);
    expect(await audits(o.subscriptionId, 'subscription.provider_collection_paused')).toEqual([{ providerSubId: 'sub_gone', reason: 'provision_failed', attempts: 2, superseded: 'cancel' }]);
    h.clock.advance(72 * 3_600_000);
    expect((await runMaintenanceTick(h.ctx)).purged).toBe(1);
  });

  it('jedno anulowanie na subskrypcję u dostawcy: RODO, a potem purge tej samej subskrypcji nie dublują zlecenia', async () => {
    const o = await activeCard('sub_once');
    await deleteAccount(o);
    h.clock.advance(72 * 3_600_000);
    expect((await runMaintenanceTick(h.ctx)).purged).toBe(1);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_once', atPeriodEnd: false }]);
    expect(await rows(o.subscriptionId)).toMatchObject([{ action: 'cancel', reason: 'gdpr_request', status: 'done', attempts: 1 }]);
  });

  it('RODO przy zamówieniu z wpłatą SEPA w drodze anuluje też oczekującą subskrypcję u dostawcy (pending_provider_sub_id)', async () => {
    const o = await placeOrder(h, { method: 'sepa_debit' });
    await h.postWebhook(stripeEvent('checkout.session.completed', {
      ...StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_sepa_rodo', subscriptionId: o.subscriptionId, providerSubId: 'sub_sepa_rodo', method: 'sepa_debit' }),
      payment_status: 'unpaid',
    }, { created: h.clock.now() }));
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'pending_payment', provider_sub_id: null, pending_provider_sub_id: 'sub_sepa_rodo' });
    await deleteAccount(o);
    expect(h.payments.cancelled).toEqual([{ providerSubId: 'sub_sepa_rodo', atPeriodEnd: false }]);
  });
});
