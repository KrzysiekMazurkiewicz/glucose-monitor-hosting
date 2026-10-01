import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const count = async (sql: string, params: unknown[] = []) => Number((await h.ctx.db.query(sql, params)).rows[0].n);

describe('webhook: signature', () => {
  it('bad signature -> 400 problem+json, NOTHING stored, no state change', async () => {
    const o = await placeOrder(h);
    const ev = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_x', subscriptionId: o.subscriptionId, providerSubId: 'sub_x', amount: 349, currency: 'eur', periodStart: h.clock.now(), periodEnd: new Date('2026-02-15T10:00:00Z') }), { created: h.clock.now() });
    const res = await h.postWebhook(ev, { signature: 't=1,v1=deadbeef' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_signature');
    expect(await count('SELECT count(*)::int AS n FROM webhook_events')).toBe(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
  });
  it('missing signature header -> 400, tampered body -> 400', async () => {
    const body = JSON.stringify(stripeEvent('invoice.paid', {}, { created: h.clock.now() }));
    const sig = h.payments.sign(body);
    const r1 = await h.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json' }, payload: body });
    expect(r1.statusCode).toBe(400);
    const r2 = await h.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': sig }, payload: body.replace('invoice.paid', 'invoice.PAID') });
    expect(r2.statusCode).toBe(400);
    expect(await count('SELECT count(*)::int AS n FROM webhook_events')).toBe(0);
  });
  it('signature made with another secret is rejected', async () => {
    const ev = stripeEvent('invoice.paid', {}, { created: h.clock.now() });
    const body = JSON.stringify(ev);
    const res = await h.postWebhook(ev, { signature: h.payments.sign(body, 1_700_000_000, 'whsec_attacker') });
    expect(res.status).toBe(400);
  });
});

describe('webhook: idempotent effect (at-least-once delivery)', () => {
  it('same event delivered twice sequentially: second is a duplicate, state/payments/emails change exactly once', async () => {
    const o = await placeOrder(h);
    const { ev, res } = await payRecurring(h, o);
    expect(res.status).toBe(200);
    expect(res.json.duplicate).toBe(false);
    await h.queue.drain();
    const v1 = (await subRow(h, o.subscriptionId)).version;
    const again = await h.postWebhook(ev);
    expect(again.status).toBe(200);
    expect(again.json.duplicate).toBe(true);
    await h.queue.drain();
    expect(await count('SELECT count(*)::int AS n FROM webhook_events')).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1', [o.subscriptionId])).toBe(1);
    expect((await subRow(h, o.subscriptionId)).version).toBe(v1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_received'`)).toBe(1);
    expect(h.runtime.created.get(`ns-${o.subdomain}`)).toBe(1);
  });

  it('same event delivered 20x IN PARALLEL over HTTP: exactly one row, one payment, one state change', async () => {
    const o = await placeOrder(h);
    const at = h.clock.now();
    const ev = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_par', subscriptionId: o.subscriptionId, providerSubId: 'sub_par', amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date('2026-02-15T10:00:00Z') }), { created: at, id: 'evt_parallel' });
    const results = await Promise.all(Array.from({ length: 20 }, () => h.postWebhook(ev)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => !r.json.duplicate)).toHaveLength(1);
    await h.queue.drain();
    expect(await count(`SELECT count(*)::int AS n FROM webhook_events WHERE event_id='evt_parallel'`)).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE subscription_id=$1', [o.subscriptionId])).toBe(1);
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED'`, [o.subscriptionId])).toBe(1);
  });

  it('concurrent WORKERS on the same stored event (queue delivered it to several consumers): effect applied once', async () => {
    const o = await placeOrder(h);
    const { processWebhookEvent } = await import('../../src/services/webhooks.js');
    const { payRecurring: pay } = await import('../helpers/harness.js');
    await pay(h, o);
    const row = (await h.ctx.db.query('SELECT id FROM webhook_events')).rows[0];
    const outs = await Promise.all(Array.from({ length: 8 }, () => processWebhookEvent(h.ctx, row.id)));
    expect(outs.filter((x) => x === 'processed')).toHaveLength(1);
    expect(outs.filter((x) => x === 'already_done')).toHaveLength(7);
    expect(await count('SELECT count(*)::int AS n FROM payments')).toBe(1);
    expect((await subRow(h, o.subscriptionId)).version).toBe(2); // 1 -> provisioning
  });

  it('two DIFFERENT events carrying the same payment (checkout + invoice) do not double-apply', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o, { invoiceId: 'in_same' });
    await payRecurring(h, o, { invoiceId: 'in_same' }); // inny event.id, ta sama faktura
    await h.queue.drain();
    expect(await count('SELECT count(*)::int AS n FROM payments')).toBe(1);
    expect(await count('SELECT count(*)::int AS n FROM webhook_events')).toBe(2);
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });

  it('effect is committed even if the post-commit enqueue fails (Redis down); sweeper recovers provisioning', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    const row = (await h.ctx.db.query('SELECT id FROM webhook_events')).rows[0];
    const { processWebhookEvent } = await import('../../src/services/webhooks.js');
    const orig = h.ctx.queue.enqueue.bind(h.ctx.queue);
    h.ctx.queue.enqueue = (async () => { throw new Error('redis down'); }) as any;
    await expect(processWebhookEvent(h.ctx, row.id)).resolves.toBe('processed');
    h.ctx.queue.enqueue = orig;
    expect(await count('SELECT count(*)::int AS n FROM payments')).toBe(1);
    expect((await subRow(h, o.subscriptionId)).status).toBe('provisioning');
    expect(h.queue.size).toBe(1); // tylko enqueue z ingest (webhook.process) – job provisioningu zgubiony
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('provisioning');
    h.clock.advance(3 * 60_000);
    const { sweepLostJobs } = await import('../../src/orchestrator/scheduler.js');
    expect(await sweepLostJobs(h.ctx)).toBe(1);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(h.runtime.created.get(`ns-${o.subdomain}`)).toBe(1);
  });

  it('job handler failure is retried by the queue (attempt counter) and the webhook ends processed exactly once', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    const { processWebhookEvent } = await import('../../src/services/webhooks.js');
    const realQuery = h.ctx.db.query.bind(h.ctx.db);
    let boom = 1;
    const spy = h.ctx.db.connect.bind(h.ctx.db);
    (h.ctx.db as any).connect = async (...args: any[]) => {
      if (args.length) return (spy as any)(...args); // Pool.query() wewnętrznie woła connect(callback)
      const c = await spy();
      const q = c.query.bind(c);
      (c as any).query = async (text: any, ...rest: any[]) => {
        if (typeof text === 'string' && text.startsWith('INSERT INTO payments') && boom-- > 0) throw new Error('db hiccup');
        return q(text, ...rest);
      };
      return c;
    };
    await h.queue.drain(); // 1. próba rzuca, 2. próba przechodzi
    (h.ctx.db as any).connect = spy;
    void realQuery; void processWebhookEvent;
    const ev = (await h.ctx.db.query('SELECT status, attempts FROM webhook_events')).rows[0];
    expect(ev.status).toBe('processed');
    expect(ev.attempts).toBeGreaterThanOrEqual(2);
    expect(await count('SELECT count(*)::int AS n FROM payments')).toBe(1);
    expect(h.queue.deadLetters).toHaveLength(0);
  });
});

describe('webhook: out-of-order events (event time + version)', () => {
  async function activeOrder(): Promise<OrderResult> {
    const o = await placeOrder(h);
    await payRecurring(h, o, { providerSubId: 'sub_oo' });
    await h.queue.drain();
    return o;
  }
  it('older invoice.payment_failed arriving AFTER a newer invoice.paid does not roll the state back', async () => {
    const o = await activeOrder();
    const t = h.clock.now();
    const failedOld = stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f', subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur' }), { created: new Date(t.getTime() + 10_000) });
    const paidNew = stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_p2', subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur', periodStart: t, periodEnd: new Date('2026-03-15T10:00:00Z') }), { created: new Date(t.getTime() + 60_000) });
    // kolejność dostarczenia: nowsze (paid) PIERWSZE, starsze (failed) potem
    await h.postWebhook(paidNew);
    await h.queue.drain();
    await h.postWebhook(failedOld);
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    const fe = (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.payment_failed'`)).rows[0];
    expect(fe.status).toBe('skipped_stale');
  });
  it('the reverse (correct) order does apply: failed -> past_due, later paid -> active', async () => {
    const o = await activeOrder();
    const t = h.clock.now();
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f', subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur' }), { created: new Date(t.getTime() + 10_000) }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_p2', subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur', periodStart: t, periodEnd: new Date('2026-03-15T10:00:00Z') }), { created: new Date(t.getTime() + 60_000) }));
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.grace_until).toBeNull();
  });
  // ---- spóźniona wpłata (starsza niż ostatnio zastosowane zdarzenie) vs status konta
  const PAST_END = new Date('2026-02-10T10:00:00Z'); // przed „teraz” w scenariuszach „okres w przeszłości”
  const FUTURE_END = new Date('2026-04-15T10:00:00Z');
  const paidEv = (o: OrderResult, invoiceId: string, created: Date, periodEnd: Date, eventId?: string) =>
    stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId, subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur', periodStart: new Date(created.getTime() - 86400000), periodEnd }), { created, id: eventId });
  const failedEv = (o: OrderResult, created: Date) =>
    stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_fail', subscriptionId: o.subscriptionId, providerSubId: 'sub_oo', amount: 349, currency: 'eur' }), { created });
  const deletedEv = (o: OrderResult, created: Date) =>
    stripeEvent('customer.subscription.deleted', { id: 'sub_oo', object: 'subscription', metadata: { gh_subscription_id: o.subscriptionId } }, { created });
  const deliver = async (ev: ReturnType<typeof stripeEvent>) => { await h.postWebhook(ev); await h.queue.drain(); };
  const evStatus = async (type: string) => (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type=$1 ORDER BY id DESC LIMIT 1`, [type])).rows[0]?.status;
  const payRows = async (invoiceId: string) => (await h.ctx.db.query(`SELECT status FROM payments WHERE provider_payment_id=$1`, [invoiceId])).rows.map((r: any) => r.status);
  /** Doprowadza konto do past_due/suspended przez zdarzenie o czasie `at` (last_event_at = at). */
  async function bringTo(o: OrderResult, state: 'past_due' | 'suspended', at: Date) {
    await deliver(state === 'past_due' ? failedEv(o, at) : deletedEv(o, at));
    expect((await subRow(h, o.subscriptionId)).status).toBe(state);
  }

  it.each(['suspended', 'past_due'] as const)('(1/2) %s + late, OLDER payment whose period ends in the future => active, container running, dunning cleared, effect once', async (state) => {
    const o = await activeOrder();
    const t = h.clock.now();
    await bringTo(o, state, new Date(t.getTime() + 100_000));
    if (state === 'suspended') expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
    const v0 = (await subRow(h, o.subscriptionId)).version;
    await deliver(paidEv(o, 'in_late', new Date(t.getTime() + 50_000), FUTURE_END));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.version).toBe(v0 + 1);
    expect(s.current_period_end.toISOString()).toBe(FUTURE_END.toISOString());
    expect(s.grace_until).toBeNull();
    expect(s.suspended_at).toBeNull();
    expect(s.delete_after).toBeNull();
    expect(s.last_event_at.toISOString()).toBe(new Date(t.getTime() + 100_000).toISOString()); // znacznik nie cofnięty ani przesunięty
    expect(await payRows('in_late')).toEqual(['succeeded']);
    expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(true); // wznowienie istniejącą ścieżką reconcile
    expect(await evStatus('invoice.paid')).toBe('processed');
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND meta->>'reason'='payment:in_late:late_event'`, [o.subscriptionId])).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_received' AND dedupe_key='paid:stripe:in_late'`)).toBe(1);
    expect((await h.api('GET', '/v1/me/subscription', { token: await h.tokenFor(o.accountId) })).json).toMatchObject({ status: 'active' });
    // ponowna dostawa tego samego zdarzenia niczego nie zmienia
    await h.postWebhook(paidEv(o, 'in_late', new Date(t.getTime() + 50_000), FUTURE_END, (await h.ctx.db.query(`SELECT event_id FROM webhook_events WHERE type='invoice.paid' ORDER BY id DESC LIMIT 1`)).rows[0].event_id));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).version).toBe(v0 + 1);
  });

  it.each(['suspended', 'past_due'] as const)('(3/7) %s + late, OLDER payment whose period is still in the past => status unchanged (payment recorded, period not shortened)', async (state) => {
    const o = await activeOrder(); // current_period_end = t0 + 31 d
    h.clock.advanceDays(40); // okres z pierwszej wpłaty już minął
    const now = h.clock.now();
    await bringTo(o, state, now);
    const before = await subRow(h, o.subscriptionId);
    expect(before.current_period_end.getTime()).toBeLessThan(now.getTime());
    await deliver(paidEv(o, 'in_late_past', new Date(now.getTime() - 3_600_000), PAST_END));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe(state);
    expect(s.current_period_end.toISOString()).toBe(before.current_period_end.toISOString()); // max(): nie skraca
    expect(await payRows('in_late_past')).toEqual(['succeeded']); // pieniądze nie giną
    expect(await evStatus('invoice.paid')).toBe('skipped_stale');
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND meta->>'reason' LIKE '%late_event'`, [o.subscriptionId])).toBe(0);
    if (state === 'suspended') expect(h.runtime.containers.get(`ns-${o.subdomain}`)!.running).toBe(false);
  });

  it.each(['retention', 'deleted'] as const)('(4) late payment with future period for %s scheduled_deletion/deleted account => status unchanged', async (kind) => {
    const o = await activeOrder();
    const t = h.clock.now();
    await bringTo(o, 'suspended', new Date(t.getTime() + 100_000));
    if (kind === 'retention') await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='retention', delete_after=$2 WHERE id=$1`, [o.subscriptionId, new Date(t.getTime() + 20 * 86400000)]);
    else await h.ctx.db.query(`UPDATE subscriptions SET status='deleted' WHERE id=$1`, [o.subscriptionId]);
    const expected = kind === 'retention' ? 'scheduled_deletion' : 'deleted';
    await deliver(paidEv(o, 'in_late_del', new Date(t.getTime() + 50_000), FUTURE_END));
    expect((await subRow(h, o.subscriptionId)).status).toBe(expected);
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND meta->>'reason' LIKE '%late_event'`, [o.subscriptionId])).toBe(0);
    if (kind === 'deleted') expect(await payRows('in_late_del')).toEqual(['manual_review']);
  });

  it('(4/6) late payment after a GDPR erasure request => manual_review, account NOT resurrected, no period extension', async () => {
    const o = await activeOrder();
    const t = h.clock.now();
    await bringTo(o, 'past_due', new Date(t.getTime() + 100_000));
    expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    const before = await subRow(h, o.subscriptionId);
    expect(before.status).toBe('scheduled_deletion');
    expect(before.deletion_reason).toBe('gdpr');
    await deliver(paidEv(o, 'in_late_gdpr', new Date(t.getTime() + 50_000), FUTURE_END));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('scheduled_deletion');
    expect(s.version).toBe(before.version);
    expect(s.current_period_end.toISOString()).toBe(before.current_period_end.toISOString());
    expect(await evStatus('invoice.paid')).toBe('manual_review');
    expect(await payRows('in_late_gdpr')).toEqual(['manual_review']);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='service_restored'`)).toBe(0);
  });

  it('(5) the same late payment delivered twice IN PARALLEL (two different events / 8 workers on one event): effect exactly once', async () => {
    const { processWebhookEvent } = await import('../../src/services/webhooks.js');
    const o = await activeOrder();
    const t = h.clock.now();
    await bringTo(o, 'suspended', new Date(t.getTime() + 100_000));
    const v0 = (await subRow(h, o.subscriptionId)).version;
    const created = new Date(t.getTime() + 50_000);
    // dwa RÓŻNE zdarzenia (różne event.id) niosące tę samą fakturę + osiem workerów na jednym z nich
    await h.postWebhook(paidEv(o, 'in_dup', created, FUTURE_END, 'evt_dup_a'));
    await h.postWebhook(paidEv(o, 'in_dup', created, FUTURE_END, 'evt_dup_b'));
    const ids = (await h.ctx.db.query(`SELECT id FROM webhook_events WHERE event_id IN ('evt_dup_a','evt_dup_b') ORDER BY id`)).rows.map((r: any) => r.id);
    await Promise.all([...ids, ids[0], ids[0], ids[0], ids[0], ids[0], ids[0], ids[0]].map((id) => processWebhookEvent(h.ctx, id)));
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.version).toBe(v0 + 1);
    expect(await payRows('in_dup')).toEqual(['succeeded']);
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id=$1 AND action='subscription.PAYMENT_SUCCEEDED' AND meta->>'reason'='payment:in_dup:late_event'`, [o.subscriptionId])).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_received' AND dedupe_key='paid:stripe:in_dup'`)).toBe(1);
    expect(await count(`SELECT count(*)::int AS n FROM email_outbox WHERE template='service_restored'`)).toBe(1);
    const st = (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE event_id IN ('evt_dup_a','evt_dup_b') ORDER BY id`)).rows.map((r: any) => r.status).sort();
    expect(st).toEqual(['ignored', 'processed']);
  });

  it('stale paid event while the account is ACTIVE: records the payment, extends the period, status stays active (no extra transition)', async () => {
    const o = await activeOrder();
    const t = h.clock.now();
    await deliver(failedEv(o, new Date(t.getTime() + 100_000)));
    await deliver(paidEv(o, 'in_fix', new Date(t.getTime() + 200_000), FUTURE_END)); // zdarzenie nowe -> active
    const v = (await subRow(h, o.subscriptionId)).version;
    await deliver(paidEv(o, 'in_old', new Date(t.getTime() + 10_000), new Date('2026-06-15T10:00:00Z')));
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.version).toBe(v + 1);
    expect(s.current_period_end.toISOString()).toBe('2026-06-15T10:00:00.000Z');
  });
  it('subscription.updated with older time is skipped', async () => {
    const o = await activeOrder();
    const t = h.clock.now();
    await h.postWebhook(stripeEvent('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: 'sub_oo', subscriptionId: o.subscriptionId, status: 'active', cancelAtPeriodEnd: true }), { created: new Date(t.getTime() + 20_000) }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).cancel_at_period_end).toBe(true);
    await h.postWebhook(stripeEvent('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: 'sub_oo', subscriptionId: o.subscriptionId, status: 'active', cancelAtPeriodEnd: false }), { created: new Date(t.getTime() + 5_000) }));
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).cancel_at_period_end).toBe(true); // starsze nie nadpisuje
  });
});

describe('webhook: amount / currency mismatch -> manual_review', () => {
  it.each([
    ['wrong amount', 100, 'eur'],
    ['wrong currency', 349, 'pln'],
    ['amount AND currency', 1499, 'usd'],
  ])('%s: event -> manual_review, subscription untouched, no provisioning, no instance', async (_n, amount, currency) => {
    const o = await placeOrder(h);
    const { res } = await payRecurring(h, o, { amount, currency });
    expect(res.status).toBe(200);
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('pending_payment');
    expect(s.version).toBe(1);
    const ev = (await h.ctx.db.query('SELECT status, last_error FROM webhook_events')).rows[0];
    expect(ev.status).toBe('manual_review');
    expect(ev.last_error).toBe('amount_or_currency_mismatch');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    const p = (await h.ctx.db.query('SELECT status FROM payments')).rows;
    expect(p).toEqual([{ status: 'manual_review' }]);
  });
  it('admin approve applies the event once; admin reject closes it without effect; both audited', async () => {
    // approve
    const o = await placeOrder(h);
    await payRecurring(h, o, { amount: 100 });
    await h.queue.drain();
    const evId = (await h.ctx.db.query('SELECT id FROM webhook_events')).rows[0].id;
    const { adminResolveWebhook } = await import('../../src/services/admin.js');
    const adminId = (await h.signup()).accountId;
    await adminResolveWebhook(h.ctx, adminId, evId, 'approve', 'customer paid discounted price, approved');
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    await expect(adminResolveWebhook(h.ctx, adminId, evId, 'approve', 'again please')).rejects.toMatchObject({ status: 409 });
    expect(await count('SELECT count(*)::int AS n FROM payments WHERE status=$1', ['succeeded'])).toBe(1);
    // reject
    const o2 = await placeOrder(h);
    await payRecurring(h, o2, { amount: 5 });
    await h.queue.drain();
    const ev2 = (await h.ctx.db.query(`SELECT id FROM webhook_events WHERE status='manual_review'`)).rows[0].id;
    await adminResolveWebhook(h.ctx, adminId, ev2, 'reject', 'fraudulent amount');
    expect((await subRow(h, o2.subscriptionId)).status).toBe('pending_payment');
    expect(await count(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('webhook.review_approved','webhook.review_rejected')`)).toBe(2);
  });
});

describe('webhook: other handled events', () => {
  it('checkout.session.completed binds provider_sub_id (no payment proof by itself)', async () => {
    const o = await placeOrder(h);
    await h.postWebhook(stripeEvent('checkout.session.completed', StripeFixtures.checkoutSubscriptionCompleted({ sessionId: 'cs_1', subscriptionId: o.subscriptionId, providerSubId: 'sub_bound' }), { created: h.clock.now() }));
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.provider_sub_id).toBe('sub_bound');
    expect(s.status).toBe('pending_payment');
  });
  it('unknown event type is stored and marked ignored; unknown subscription is ignored', async () => {
    await h.postWebhook(stripeEvent('customer.created', { id: 'cus_1' }, { created: h.clock.now() }));
    await h.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({ invoiceId: 'in_orphan', subscriptionId: '00000000-0000-0000-0000-000000000000', providerSubId: 'sub_none', amount: 1, currency: 'eur', periodStart: h.clock.now(), periodEnd: h.clock.now() }), { created: h.clock.now() }));
    await h.queue.drain();
    const rows = (await h.ctx.db.query('SELECT type, status FROM webhook_events ORDER BY id')).rows;
    expect(rows).toEqual([{ type: 'customer.created', status: 'ignored' }, { type: 'invoice.paid', status: 'ignored' }]);
  });
  it('payment for a GDPR-deleted subscription goes to manual_review (never resurrects)', async () => {
    const o = await placeOrder(h);
    await payRecurring(h, o);
    await h.queue.drain();
    expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    h.clock.advance(1000);
    await payRecurring(h, o, { invoiceId: 'in_after_gdpr' });
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('scheduled_deletion');
    expect((await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.paid' ORDER BY id DESC LIMIT 1`)).rows[0].status).toBe('manual_review');
  });
  it('received events not processed (enqueue lost) are re-queued by the sweeper', async () => {
    const o = await placeOrder(h);
    const q = h.ctx.queue.enqueue.bind(h.ctx.queue);
    h.ctx.queue.enqueue = (async () => { throw new Error('redis down'); }) as any;
    const { res } = await payRecurring(h, o);
    expect(res.status).toBe(200); // Stripe dostaje 200 mimo awarii kolejki – zdarzenie jest trwale zapisane
    h.ctx.queue.enqueue = q;
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
    h.clock.advance(120_000);
    const { sweepUnprocessedWebhooks } = await import('../../src/services/webhooks.js');
    expect(await sweepUnprocessedWebhooks(h.ctx)).toBe(1);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
  });
});

describe('manual_renewal (BLIK one-off) via payment_intent.succeeded', () => {
  it('each payment extends current_period_end by the plan period without provider subscription; month-end safe', async () => {
    h.clock.set('2026-01-31T09:00:00Z');
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    const sub0 = await subRow(h, o.subscriptionId);
    expect(sub0.billing_mode).toBe('manual_renewal'); // BLIK_RECURRING_ENABLED=false domyślnie
    const pi = (id: string, kind: 'initial' | 'renewal') => stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: id, subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind }), { created: h.clock.now() });
    await h.postWebhook(pi('pi_1', 'initial'));
    await h.queue.drain();
    let s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.provider_sub_id).toBeNull();
    expect(s.current_period_end.toISOString()).toBe('2026-02-28T09:00:00.000Z');
    // odnowienie 3 dni przed końcem: przedłuża od KOŃCA okresu (klient nie traci dni)
    h.clock.set('2026-02-25T09:00:00Z');
    await h.postWebhook(pi('pi_2', 'renewal'));
    await h.queue.drain();
    s = await subRow(h, o.subscriptionId);
    expect(s.current_period_end.toISOString()).toBe('2026-03-31T09:00:00.000Z'); // kotwica 31
    expect(await count('SELECT count(*)::int AS n FROM payments')).toBe(2);
    expect(s.anchor_day).toBe(31);
  });
  it('payment after the period ended (past_due) restarts from the moment of payment and reactivates', async () => {
    const o = await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_a', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(33); // okres (miesiąc) minął
    const { runSchedulerTick } = await import('../../src/orchestrator/scheduler.js');
    await runSchedulerTick(h.ctx);
    expect((await subRow(h, o.subscriptionId)).status).toBe('past_due');
    h.clock.advanceDays(2);
    await h.postWebhook(stripeEvent('payment_intent.succeeded', StripeFixtures.paymentIntentSucceeded({ piId: 'pi_b', subscriptionId: o.subscriptionId, amount: 1499, currency: 'pln', kind: 'renewal' }), { created: h.clock.now() }));
    await h.queue.drain();
    const s = await subRow(h, o.subscriptionId);
    expect(s.status).toBe('active');
    expect(s.current_period_end.getTime()).toBeGreaterThan(h.clock.now().getTime() + 27 * 86400000);
  });
  it('PaymentIntent belonging to an invoice is ignored (invoice.paid is the source of truth)', async () => {
    const o = await placeOrder(h);
    const obj = { ...StripeFixtures.paymentIntentSucceeded({ piId: 'pi_inv', subscriptionId: o.subscriptionId, amount: 349, currency: 'eur' }), invoice: 'in_1' };
    await h.postWebhook(stripeEvent('payment_intent.succeeded', obj, { created: h.clock.now() }));
    await h.queue.drain();
    expect((await h.ctx.db.query('SELECT status FROM webhook_events')).rows[0].status).toBe('ignored');
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
  });
});
