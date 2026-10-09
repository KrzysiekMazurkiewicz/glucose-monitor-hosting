import { afterEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { StripeFixtures, createHarness, stripeEvent, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const free = (subdomain: string) => ({ planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card' });

async function order(hh: Harness, token: string, subdomain: string) {
  const r = await hh.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': `multi-${subdomain}-0001` }, body: free(subdomain) });
  await hh.queue.drain();
  return r;
}

/** kolejna osoba tego samego konta: okres próbny jest jeden na konto (AUD-058), więc płatny Standard opłacony od razu (invoice.paid) */
async function orderPaid(hh: Harness, token: string, subdomain: string) {
  const r = await hh.api('POST', '/v1/checkout', { token, headers: { 'idempotency-key': `multi-${subdomain}-0001` }, body: { ...free(subdomain), planId: 'standard-month-eur' } });
  if (r.status === 201) {
    const at = hh.clock.now();
    await hh.postWebhook(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: `in_${subdomain}`, subscriptionId: r.json.subscriptionId, providerSubId: `sub_${subdomain}`, amount: 349, currency: 'eur', periodStart: at, periodEnd: new Date(at.getTime() + 31 * 86_400_000),
    }), { created: at }));
  }
  await hh.queue.drain();
  return r;
}

describe('wiele instancji Nightscout na jednym koncie (każda = osobna subskrypcja)', () => {
  it('kolejny checkout zakłada drugą instancję; /v1/me/instances i /v1/me.instances pokazują obie; subscriptionId wybiera instancję', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await order(h, u.token, 'multi-one');
    h.clock.advance(1000); // stały zegar testowy = ten sam created_at; kolejność „od najstarszej” rozstrzygałby losowy UUID
    const b = await orderPaid(h, u.token, 'multi-two');
    expect(a.status).toBe(202);
    expect(b.status).toBe(201);
    expect(b.json.subscriptionId).not.toBe(a.json.subscriptionId);
    expect(h.runtime.containers.has('ns-multi-one')).toBe(true);
    expect(h.runtime.containers.has('ns-multi-two')).toBe(true);

    const list = await h.api('GET', '/v1/me/instances', { token: u.token });
    expect(list.status).toBe(200);
    expect(list.json.items.map((x: any) => x.instance.subdomain)).toEqual(['multi-one', 'multi-two']); // od najstarszej
    expect(list.json.items.map((x: any) => x.subscription.status)).toEqual(['active', 'active']);

    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.json.instances).toHaveLength(2);
    expect(me.json.instance.subdomain).toBe('multi-two'); // pola pojedyncze = najnowsza (zgodność wstecz)

    const first = await h.api('GET', `/v1/me/subscription?subscriptionId=${a.json.subscriptionId}`, { token: u.token });
    expect(first.status).toBe(200);
    expect(first.json.id).toBe(a.json.subscriptionId);

    const restart = await h.api('POST', `/v1/me/instance/restart?subscriptionId=${a.json.subscriptionId}`, { token: u.token });
    expect(restart.status).toBe(202);
    expect(restart.json.instanceId).toBe(a.json.instanceId);
  });

  it('limit MAX_INSTANCES_PER_ACCOUNT=2: trzeci checkout = 409 instance_limit_reached z polem limit, nic nie powstaje', async () => {
    h = await createHarness({ env: { MAX_INSTANCES_PER_ACCOUNT: '2' } });
    const u = await h.signup();
    await order(h, u.token, 'limit-a1');
    await orderPaid(h, u.token, 'limit-a2');
    const r = await order(h, u.token, 'limit-a3');
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'instance_limit_reached', limit: 2, current: 2 });
    const me = await h.api('GET', '/v1/me', { token: u.token });
    expect(me.json).toMatchObject({ instancesUsed: 2, instancesLimit: 2 });
    expect(h.runtime.containers.has('ns-limit-a3')).toBe(false);
    expect(Number((await h.ctx.db.query(`SELECT count(*) AS n FROM instances WHERE subdomain='limit-a3'`)).rows[0].n)).toBe(0);
  });

  it('GET /v1/me: instancesUsed/instancesLimit = min(limit konta, zajęte + wolne sloty węzła), nigdy poniżej użytych', async () => {
    h = await createHarness({ env: { MAX_INSTANCES_PER_ACCOUNT: '5', NODE_MEMORY_MB: '4000', NODE_RESERVE_MB: '3000', INSTANCE_MEM_LIMIT_MB: '192' } }); // 5 slotów węzła
    const a = await h.signup();
    const b = await h.signup();
    expect((await h.api('GET', '/v1/me', { token: a.token })).json).toMatchObject({ instancesUsed: 0, instancesLimit: 5 });
    await order(h, a.token, 'cnt-a1');
    await order(h, b.token, 'cnt-b1');
    await orderPaid(h, b.token, 'cnt-b2');
    await orderPaid(h, b.token, 'cnt-b3');
    // węzeł ma 5 slotów, 4 zajęte => konto A może mieć 1 + 1 = 2, konto B 3 + 1 = 4
    expect((await h.api('GET', '/v1/me', { token: a.token })).json).toMatchObject({ instancesUsed: 1, instancesLimit: 2 });
    expect((await h.api('GET', '/v1/me', { token: b.token })).json).toMatchObject({ instancesUsed: 3, instancesLimit: 4 });
  });

  it('subscriptionId innego konta → 404 (bez IDOR), nie-UUID → 422', async () => {
    h = await createHarness();
    const a = await h.signup();
    const b = await h.signup();
    const ra = await order(h, a.token, 'owner-a');
    expect((await h.api('GET', `/v1/me/subscription?subscriptionId=${ra.json.subscriptionId}`, { token: b.token })).status).toBe(404);
    expect((await h.api('POST', `/v1/me/instance/restart?subscriptionId=${ra.json.subscriptionId}`, { token: b.token })).status).toBe(404);
    expect((await h.api('POST', `/v1/me/cancel?subscriptionId=${ra.json.subscriptionId}`, { token: b.token })).status).toBe(404);
    expect((await h.api('GET', `/v1/me/backups?subscriptionId=${ra.json.subscriptionId}`, { token: b.token })).json.items).toEqual([]);
    expect((await h.api('GET', '/v1/me/subscription?subscriptionId=not-a-uuid', { token: a.token })).status).toBe(422);
  });

  it('konto z niezapłaconą instancją: kolejny checkout = 409 outstanding_payment', async () => {
    h = await createHarness();
    const u = await h.signup();
    const r = await order(h, u.token, 'unpaid-one');
    await h.ctx.db.query(`UPDATE subscriptions SET status='past_due' WHERE id=$1`, [r.json.subscriptionId]);
    const next = await order(h, u.token, 'unpaid-two');
    expect(next.status).toBe(409);
    expect(next.json.code).toBe('outstanding_payment');
  });

  it('RODO: DELETE /v1/me planuje usunięcie WSZYSTKICH instancji; purge pierwszej nie anonimizuje konta, purge ostatniej tak', async () => {
    h = await createHarness();
    const u = await h.signup();
    const a = await order(h, u.token, 'gdpr-one');
    const b = await orderPaid(h, u.token, 'gdpr-two');
    const del = await h.api('DELETE', '/v1/me', { token: u.token, body: { confirm: 'DELETE' } });
    expect(del.status).toBe(202);
    const states = (await h.ctx.db.query('SELECT status FROM subscriptions WHERE account_id=$1 ORDER BY created_at', [u.accountId])).rows.map((x) => x.status);
    expect(states).toEqual(['scheduled_deletion', 'scheduled_deletion']);

    h.clock.advance((h.config.gdprDeleteDelayHours + 1) * 3_600_000);
    expect(await purgeSubscription(h.ctx, a.json.subscriptionId)).toBe('deleted');
    let acc = (await h.ctx.db.query('SELECT email, deleted_at FROM accounts WHERE id=$1', [u.accountId])).rows[0];
    expect(acc.email).toBe(u.email); // druga instancja jeszcze istnieje
    expect(acc.deleted_at).toBeNull();

    expect(await purgeSubscription(h.ctx, b.json.subscriptionId)).toBe('deleted');
    acc = (await h.ctx.db.query('SELECT email, deleted_at FROM accounts WHERE id=$1', [u.accountId])).rows[0];
    expect(acc.email).not.toBe(u.email);
    expect(acc.deleted_at).not.toBeNull();
  });
});
