import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, placeOrder, stripeEvent, subRow, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const idem = () => ({ 'idempotency-key': randomUUID() });

/** konto z darmowym okresem próbnym (trial-14d), instancja uruchomiona */
async function trial(hh: Harness, subdomain = `gl${Math.random().toString(36).slice(2, 8)}`, units = 'mmol') {
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: idem(),
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const snapshotCount = async (hh: Harness, instanceId: string) =>
  Number((await hh.ctx.db.query('SELECT count(*)::int AS n FROM glucose_snapshots WHERE instance_id=$1', [instanceId])).rows[0].n);

describe('glukoza: orchestrator pobiera skróty z Nightscouta, GET /v1/me/glucose je pokazuje', () => {
  it('poll → odczyty 24 h, wpisy, pętla, sprzęt; statystyki 14 dni po upływie czasu; zawężone do konta', async () => {
    h = await createHarness();
    const a = await trial(h);
    const other = await h.signup();

    const before = await h.api('GET', '/v1/me/glucose', { token: a.token });
    expect(before.status).toBe(200);
    expect(before.json.items).toEqual([expect.objectContaining({ subscriptionId: a.subscriptionId, instanceId: a.instanceId, subdomain: a.subdomain, units: 'mmol', fetchedAt: null, readings: [], unreachable: false })]);

    h.clock.advanceDays(2);
    expect(await pollGlucose(h.ctx)).toEqual({ polled: 1, failed: 0 });
    expect(h.nightscout.calls.some((c) => c.startsWith(`${a.subdomain} /api/v1/devicestatus.json`))).toBe(true);
    // 2 dni > TTL sesji (12 h): stare tokeny wygasły
    a.token = await h.tokenFor(a.accountId);
    other.token = await h.tokenFor(other.accountId);

    const g = await h.api('GET', '/v1/me/glucose', { token: a.token });
    const it0 = g.json.items[0];
    expect(it0.fetchedAt).toBe(h.clock.now().toISOString());
    expect(it0.readings.length).toBeGreaterThan(280);
    expect(it0.readings.length).toBeLessThanOrEqual(289);
    const [t, v] = it0.readings.at(-1);
    expect(h.clock.now().getTime() - t).toBeLessThan(10 * 60_000);
    expect(v).toBeGreaterThanOrEqual(20);
    expect(it0.treatments.some((x: any) => x.kind === 'meal')).toBe(true);
    expect(it0.loop).toMatchObject({ app: 'AAPS', iob: 1.2, cob: 20 });
    expect(it0.device).toMatchObject({ uploaderBattery: 64, pumpReservoir: 87 });
    expect(typeof it0.device.sensorStartedAt).toBe('number');
    // zmiana profilu sprzed doby (atrapa: 30 h temu) na początku zdarzeń – profil ustawiony dawno nie znika z karty pętli
    expect(it0.events[0]).toEqual({ at: h.clock.now().getTime() - 30 * 3_600_000, kind: 'profile', name: 'Dzień', percent: 100, minutes: 0 });
    expect(it0.stats14.readings).toBeGreaterThan(500); // od założenia instancji (2 dni)
    expect(it0.stats14.bands.reduce((s: number, x: number) => s + x, 0)).toBeCloseTo(100, 0);
    expect(it0.stats14.gmi).toBeGreaterThan(5);

    // inne konto nie widzi cudzych skrótów
    expect((await h.api('GET', '/v1/me/glucose', { token: other.token })).json.items).toEqual([]);
    // bez sesji 401
    expect((await h.api('GET', '/v1/me/glucose')).status).toBe(401);
  });

  it('instancja bez danych i nieosiągalna: pusty skrót, potem unreachable=true bez utraty ostatnich odczytów; purge usuwa skrót', async () => {
    h = await createHarness();
    const a = await trial(h, 'glempty01', 'mg/dl');
    h.nightscout.empty.add('glempty01');
    await pollGlucose(h.ctx);
    let it0 = (await h.api('GET', '/v1/me/glucose', { token: a.token })).json.items[0];
    expect(it0).toMatchObject({ units: 'mg/dl', readings: [], loop: null, unreachable: false });
    expect(it0.fetchedAt).not.toBeNull();

    h.nightscout.empty.delete('glempty01');
    h.clock.advance(60_000);
    await pollGlucose(h.ctx);
    const n = (await h.api('GET', '/v1/me/glucose', { token: a.token })).json.items[0].readings.length;
    expect(n).toBeGreaterThan(0);

    h.nightscout.failing.add('glempty01');
    h.clock.advance(60_000);
    expect(await pollGlucose(h.ctx)).toEqual({ polled: 0, failed: 1 });
    it0 = (await h.api('GET', '/v1/me/glucose', { token: a.token })).json.items[0];
    expect(it0.unreachable).toBe(true);
    expect(it0.readings).toHaveLength(n);
    expect(JSON.stringify(it0)).not.toContain('fake nightscout'); // bez tekstu błędu

    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [a.subscriptionId, h.clock.now()]);
    await purgeSubscription(h.ctx, a.subscriptionId);
    expect(await snapshotCount(h, a.instanceId)).toBe(0);
  });

  it('tick schedulera też odświeża skróty (zadanie glucose w raporcie)', async () => {
    h = await createHarness();
    await trial(h);
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.glucose).toEqual({ polled: 1, failed: 0 });
  });
});

describe('POST /v1/me/upgrade: z okresu próbnego na płatny plan', () => {
  it('BLIK (manual): 201 z checkoutem kind=upgrade; payment_intent.succeeded z gh_plan_id zmienia plan i zapisuje wpłatę w /v1/me/payments', async () => {
    h = await createHarness();
    const a = await trial(h);
    const r = await h.api('POST', '/v1/me/upgrade', { token: a.token, headers: idem(), body: { planId: 'standard-month-pln', method: 'blik' } });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ subscriptionId: a.subscriptionId, planId: 'standard-month-pln', payment: { method: 'blik', billingMode: 'manual_renewal', amountMinor: 1499, currency: 'PLN' } });
    expect(r.json.payment.checkoutUrl).toMatch(/^https?:\/\//);
    const co = h.payments.checkouts.at(-1)!;
    expect(co).toMatchObject({ kind: 'upgrade', targetPlanId: 'standard-month-pln', subscriptionId: a.subscriptionId, billingMode: 'manual_renewal' });
    expect(co.successUrl).toContain('upgrade');
    // plan jeszcze się nie zmienia (dopiero po wpłacie)
    expect(await subRow(h, a.subscriptionId)).toMatchObject({ plan_id: 'trial', legacy_plan_id: 'trial-14d' });
    expect((await h.api('GET', '/v1/me/payments', { token: a.token })).json.items).toEqual([]);

    const ev = stripeEvent('payment_intent.succeeded', {
      id: 'pi_upgrade_1', object: 'payment_intent', amount: 1499, amount_received: 1499, currency: 'pln', invoice: null, payment_method_types: ['blik'],
      metadata: { gh_subscription_id: a.subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: 'upgrade', gh_method: 'blik', gh_plan_id: 'standard-month-pln' },
    }, { created: h.clock.now() });
    expect((await h.postWebhook(ev)).status).toBeLessThan(300);
    await h.queue.drain();
    const s = await subRow(h, a.subscriptionId);
    expect(s).toMatchObject({ plan_id: 'standard', legacy_plan_id: 'standard-month-pln', billing_mode: 'manual_renewal', payment_method: 'blik', status: 'active' });
    const me = (await h.api('GET', '/v1/me', { token: a.token })).json;
    expect(me.subscription.plan.priceMinor).toBe(1499);
    const pay = (await h.api('GET', '/v1/me/payments', { token: a.token })).json.items;
    expect(pay).toEqual([expect.objectContaining({ subscriptionId: a.subscriptionId, amountMinor: 1499, currency: 'PLN', status: 'succeeded', method: 'blik' })]);

    // już płatny → 409
    const again = await h.api('POST', '/v1/me/upgrade', { token: a.token, headers: idem(), body: { planId: 'standard-month-pln', method: 'blik' } });
    expect(again.status).toBe(409);
    expect(again.json.code).toBe('already_paid_plan');
  });

  it('karta (recurring) po wygaśnięciu okresu próbnego: invoice.paid z gh_kind=upgrade przywraca instancję na planie Standard', async () => {
    h = await createHarness();
    const a = await trial(h);
    h.clock.advanceDays(16);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, a.subscriptionId)).status).not.toBe('active');

    a.token = await h.tokenFor(a.accountId); // po 24 dniach token z rejestracji wygasł
    const r = await h.api('POST', '/v1/me/upgrade', { token: a.token, headers: idem(), body: { planId: 'standard-month-eur', method: 'card' } });
    expect(r.status).toBe(201);
    expect(r.json.payment.billingMode).toBe('recurring');
    expect(h.payments.checkouts.at(-1)).toMatchObject({ kind: 'upgrade', targetPlanId: 'standard-month-eur', billingMode: 'recurring' });

    const at = h.clock.now();
    const inv = stripeEvent('invoice.paid', {
      id: 'in_upgrade_1', object: 'invoice', subscription: 'sub_upgrade_1', amount_paid: 349, currency: 'eur', billing_reason: 'subscription_create',
      subscription_details: { metadata: { gh_subscription_id: a.subscriptionId, gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur', gh_method: 'card', gh_billing_mode: 'recurring' } },
      lines: { data: [{ period: { start: Math.floor(at.getTime() / 1000), end: Math.floor(at.getTime() / 1000) + 31 * 86400 } }] },
    }, { created: at });
    expect((await h.postWebhook(inv)).status).toBeLessThan(300);
    await h.queue.drain();
    const s = await subRow(h, a.subscriptionId);
    expect(s).toMatchObject({ plan_id: 'standard', legacy_plan_id: 'standard-month-eur', billing_mode: 'recurring', status: 'active', provider_sub_id: 'sub_upgrade_1' });
    expect((await h.ctx.db.query('SELECT status FROM instances WHERE id=$1', [a.instanceId])).rows[0].status).toBe('running');

    // druga sesja przejścia na inny abonament u dostawcy → do ręcznego sprawdzenia, plan bez zmian
    const dup = stripeEvent('checkout.session.completed', {
      id: 'cs_dup', object: 'checkout.session', mode: 'subscription', payment_status: 'paid', subscription: 'sub_upgrade_2',
      metadata: { gh_subscription_id: a.subscriptionId, gh_kind: 'upgrade', gh_plan_id: 'standard-month-eur', gh_method: 'card', gh_billing_mode: 'recurring' },
    }, { created: h.clock.now() });
    await h.postWebhook(dup);
    await h.queue.drain();
    expect((await subRow(h, a.subscriptionId)).provider_sub_id).toBe('sub_upgrade_1');
  });

  it('kwota niezgodna z planem docelowym: plan bez zmian, wpłata w trakcie (manual_review)', async () => {
    h = await createHarness();
    const a = await trial(h);
    const ev = stripeEvent('payment_intent.succeeded', {
      id: 'pi_upgrade_bad', object: 'payment_intent', amount: 100, amount_received: 100, currency: 'pln', invoice: null,
      metadata: { gh_subscription_id: a.subscriptionId, gh_billing_mode: 'manual_renewal', gh_kind: 'upgrade', gh_method: 'blik', gh_plan_id: 'standard-month-pln' },
    }, { created: h.clock.now() });
    await h.postWebhook(ev);
    await h.queue.drain();
    expect(await subRow(h, a.subscriptionId)).toMatchObject({ plan_id: 'trial', legacy_plan_id: 'trial-14d' });
    const pay = (await h.api('GET', '/v1/me/payments', { token: a.token })).json.items;
    expect(pay).toEqual([expect.objectContaining({ amountMinor: 100, status: 'pending' })]);
  });

  it('walidacja i stany: nieznany/darmowy plan 404, zła waluta metody 422, upgrade_pending, cudza subskrypcja 404, wymagany Idempotency-Key', async () => {
    h = await createHarness();
    const a = await trial(h);
    const up = (body: Record<string, unknown>, q = '', token = a.token) => h!.api('POST', `/v1/me/upgrade${q}`, { token, headers: idem(), body });
    expect((await up({ planId: 'nope', method: 'card' })).json.code).toBe('plan_not_found');
    expect((await up({ planId: 'trial-14d', method: 'card' })).status).toBe(404);
    expect((await up({ planId: 'standard-month-eur', method: 'blik' })).status).toBe(422);
    expect((await h.api('POST', '/v1/me/upgrade', { token: a.token, body: { planId: 'standard-month-pln', method: 'card' } })).status).toBe(400);
    const b = await h.signup();
    expect((await up({ planId: 'standard-month-pln', method: 'card' }, `?subscriptionId=${a.subscriptionId}`, b.token)).status).toBe(404);
    // płatność już przypięta u dostawcy, webhook wpłaty w drodze
    await h.ctx.db.query(`UPDATE subscriptions SET provider_sub_id='sub_inflight' WHERE id=$1`, [a.subscriptionId]);
    const p = await up({ planId: 'standard-month-pln', method: 'card' });
    expect(p.status).toBe(409);
    expect(p.json.code).toBe('upgrade_pending');
  });

  it('płatna instancja: 409 already_paid_plan', async () => {
    h = await createHarness();
    const o = await placeOrder(h);
    const r = await h.api('POST', '/v1/me/upgrade', { token: o.token, headers: idem(), body: { planId: 'standard-month-pln', method: 'card' } });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('already_paid_plan');
  });
});
