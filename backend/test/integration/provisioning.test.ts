import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHarness, instRow, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';
import { provisionInstance, SimulatedCrash } from '../../src/orchestrator/provisioning.js';
import { decryptAll } from '../helpers/util.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

async function processPendingWebhooks() {
  const { processWebhookEvent } = await import('../../src/services/webhooks.js');
  for (const r of (await h.ctx.db.query(`SELECT id FROM webhook_events WHERE status='received' ORDER BY id`)).rows) await processWebhookEvent(h.ctx, r.id);
}
const n = async (sql: string, p: unknown[] = []) => Number((await h.ctx.db.query(sql, p)).rows[0].n);
async function paid(o: Awaited<ReturnType<typeof placeOrder>>) {
  await payRecurring(h, o);
  await h.queue.drain();
}

describe('provisioning saga: success', () => {
  it('creates mongo tenant (readWrite only on own db), container with limits/labels/network, probes status, activates, sends mail', async () => {
    const o = await placeOrder(h, { subdomain: 'anna-cgm' });
    await paid(o);
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('running');
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    const t = h.mongo.tenants.get('ns_anna_cgm')!;
    expect(t.roles).toEqual([{ role: 'readWrite', db: 'ns_anna_cgm' }]);
    const c = h.runtime.containers.get('ns-anna-cgm')!;
    expect(c.spec.memLimitMb).toBe(192);
    expect(c.spec.restart).toBe('unless-stopped');
    expect(c.spec.network).toBe('ns-saas');
    expect(c.spec.labels.saas).toBe('true');
    expect(c.spec.labels['traefik.http.routers.ns-anna-cgm.rule']).toBe('Host(`anna-cgm.ns.example.test`)');
    expect(c.spec.healthcheck.test.join(' ')).toMatch(/api\/v1\/status/);
    expect(c.spec.image).toBe('nightscout/cgm-remote-monitor:latest');
    expect(c.running).toBe(true);
    expect(c.spec.env.API_SECRET).toBe('my-very-secret-api-123'); // kontener dostaje jawny sekret...
    expect(i.api_secret_enc).not.toContain('my-very-secret'); // ...a baza trzyma szyfrogram
    expect(i.mongo_password_enc).not.toContain(t.password);
    expect(i.container_id).toBe(c.id);
    expect(i.host_id).toBe('node-1');
    expect(i.last_health_at).not.toBeNull();
    const mail = (await h.ctx.db.query(`SELECT * FROM email_outbox WHERE template='instance_ready'`)).rows;
    expect(mail).toHaveLength(1);
    expect(mail[0].payload.url).toBe('https://anna-cgm.ns.example.test');
    expect(await decryptAll(h, o.instanceId)).toMatchObject({ apiSecret: 'my-very-secret-api-123' });
  });
  it('does not provision before payment (job for unpaid subscription is skipped)', async () => {
    const o = await placeOrder(h);
    expect(await provisionInstance(h.ctx, o.instanceId)).toBe('skipped');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
  });
  it('free plan (price 0) provisions without any provider call', async () => {
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: u.token, headers: { 'idempotency-key': 'free-0001-xyz' }, body: { planId: 'trial-14d', subdomain: 'freebie', apiSecret: 'free-secret-1234567', method: 'card' } });
    expect(r.status).toBe(202);
    expect(r.json.payment).toMatchObject({ method: 'none', amountMinor: 0, checkoutUrl: null });
    expect(h.payments.checkouts).toHaveLength(0);
    await h.queue.drain();
    expect((await subRow(h, r.json.subscriptionId)).status).toBe('active');
    expect((await subRow(h, r.json.subscriptionId)).current_period_end.toISOString()).toBe('2026-01-29T10:00:00.000Z');
  });
});

describe('provisioning saga: failure at each step -> full rollback -> failed', () => {
  const cases: Array<{ name: string; arm: () => void; step: string }> = [
    { name: 'mongo ensureTenant', arm: () => h.mongo.failures.failOn('ensureTenant', 99), step: 'mongo' },
    { name: 'container ensureContainer', arm: () => h.runtime.failures.failOn('ensureContainer', 99), step: 'container' },
    { name: 'status probe (never healthy)', arm: () => { h.runtime.probeOk = false; }, step: 'probe' },
  ];
  it.each(cases)('$name fails', async ({ arm }) => {
    const o = await placeOrder(h, { subdomain: 'rollme' });
    arm();
    await paid(o);
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('failed');
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    // ŻADNYCH osieroconych zasobów
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    expect(i.container_id).toBeNull();
    expect(i.mongo_db).toBeNull();
    expect(i.mongo_password_enc).toBeNull();
    expect(i.provision_error).toBeTruthy();
    expect((await h.ctx.db.query(`SELECT template FROM email_outbox WHERE template='provisioning_failed'`)).rows).toHaveLength(1);
    expect((await h.ctx.db.query(`SELECT 1 FROM audit_log WHERE action='provision.failed_after_payment'`)).rowCount).toBe(1);
    // slot zwolniony
    expect((await h.api('GET', '/v1/status')).json.capacity.free).toBe(5);
  });

  it('failure AFTER container creation (probe) removes the container that was really created', async () => {
    const o = await placeOrder(h, { subdomain: 'orphan' });
    h.runtime.probeOk = false;
    await paid(o);
    expect(h.runtime.created.get('ns-orphan')).toBe(1);
    expect(h.runtime.removed).toContain('ns-orphan');
    expect(h.runtime.containers.has('ns-orphan')).toBe(false);
  });

  it('finalize step failure (DB) also rolls back', async () => {
    const o = await placeOrder(h, { subdomain: 'finfail' });
    h.ctx.hooks = { afterProvisionStep: (s) => { if (s === 'probe') throw new Error('hook boom'); } };
    await paid(o);
    expect((await instRow(h, o.instanceId)).status).toBe('failed');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
  });

  it('rollback itself fails (docker down): NOT marked failed until resources are cleaned; retry completes the rollback', async () => {
    const o = await placeOrder(h, { subdomain: 'stuck' });
    h.runtime.probeOk = false;
    h.runtime.failures.failOn('remove', 1);
    await payRecurring(h, o);
    await h.queue.drain(); // próba 1: rollback się nie udaje -> wyjątek -> retry
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('failed'); // retry w tej samej kolejce dokończył
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
  });

  it('admin can retry a failed provisioning after the cause is fixed (no duplicates)', async () => {
    const o = await placeOrder(h, { subdomain: 'retryme' });
    h.runtime.probeOk = false;
    await paid(o);
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    h.runtime.probeOk = true;
    const { retryFailedProvisioning } = await import('../../src/orchestrator/provisioning.js');
    expect(await retryFailedProvisioning(h.ctx, o.subscriptionId, (await h.signup()).accountId)).toBe(true);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(h.runtime.containers.size).toBe(1);
    expect(h.mongo.tenants.size).toBe(1);
  });
});

describe('provisioning saga: idempotent retry after crash in the middle (no duplicated resources)', () => {
  for (const crashAfter of ['capacity', 'mongo', 'container', 'probe']) {
    it(`process dies after step "${crashAfter}" -> retry resumes, exactly 1 container + 1 mongo tenant, same credentials`, async () => {
      const o = await placeOrder(h, { subdomain: `crash-${crashAfter}` });
      await payRecurring(h, o);
      let armed = true;
      h.ctx.hooks = { afterProvisionStep: (s) => { if (armed && s === crashAfter) { armed = false; throw new SimulatedCrash(s); } } };
      const first = h.queue.drain();
      await first; // SimulatedCrash -> handler rzuca -> queue robi retry (bez rollbacku: jak prawdziwy crash)
      const i = await instRow(h, o.instanceId);
      expect(i.status).toBe('running');
      expect((await subRow(h, o.subscriptionId)).status).toBe('active');
      expect(h.runtime.created.get(`ns-crash-${crashAfter}`)).toBe(1);
      expect(h.mongo.createCalls).toBe(1);
      expect(h.mongo.tenants.size).toBe(1);
      expect(h.runtime.containers.size).toBe(1);
      const c = h.runtime.containers.get(`ns-crash-${crashAfter}`)!;
      expect(c.spec.env.MONGODB_URI).toContain(encodeURIComponent(h.mongo.tenants.get(`ns_crash_${crashAfter}`)!.password)); // to samo hasło co w Mongo
      expect(await n(`SELECT count(*)::int AS n FROM email_outbox WHERE template='instance_ready'`)).toBe(1);
    });
  }
  it('running the saga again on a finished instance is a no-op', async () => {
    const o = await placeOrder(h);
    await paid(o);
    expect(await provisionInstance(h.ctx, o.instanceId)).toBe('already_active');
    expect(await provisionInstance(h.ctx, o.instanceId)).toBe('already_active');
    expect(h.runtime.created.size).toBe(1);
    expect(h.mongo.createCalls).toBe(1);
  });
  it('two sagas started in parallel for the same instance: advisory lock lets only one run', async () => {
    const o = await placeOrder(h, { subdomain: 'parallel' });
    await payRecurring(h, o);
    await processPendingWebhooks();
    h.queue['pending'] = []; // sagę uruchamiamy ręcznie, równolegle
    const outs = await Promise.all([provisionInstance(h.ctx, o.instanceId), provisionInstance(h.ctx, o.instanceId), provisionInstance(h.ctx, o.instanceId)]);
    expect(outs.filter((x) => x === 'active')).toHaveLength(1);
    expect(outs.filter((x) => x === 'locked' || x === 'already_active' || x === 'skipped')).toHaveLength(2);
    expect(h.runtime.created.get('ns-parallel')).toBe(1);
    expect(h.mongo.createCalls).toBe(1);
  });
});

describe('capacity: no room -> waitlist (not an error)', () => {
  it('node memory budget: 5 slots; 6th paid customer is waitlisted, then provisioned when a slot frees up', async () => {
    const orders = [];
    for (let k = 0; k < 5; k++) { const o = await placeOrder(h, { subdomain: `full-${k}` }); await paid(o); orders.push(o); }
    expect((await h.api('GET', '/v1/status')).json.capacity).toEqual({ total: 5, taken: 5, free: 0 });
    // checkout przy pełnym węźle -> 409 capacity_full z odesłaniem na waitlistę (nie 500)
    const late = await h.signup();
    const r = await h.api('POST', '/v1/checkout', { token: late.token, headers: { 'idempotency-key': 'late-0001-abcd' }, body: { planId: 'standard-month-eur', subdomain: 'toolate', apiSecret: 'late-secret-123456', method: 'card' } });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('capacity_full');
    // wyścig: miejsce zajęte między checkoutem a płatnością -> saga daje waitlistę, nie failed
    await h.ctx.db.query(`UPDATE instances SET status='stopped' WHERE subdomain='full-0'`); // stopped nadal zajmuje slot
    h.ctx.config.capacity.nodeReserveMb = 2800; // tymczasowo 6 slotów: checkout przechodzi
    const o6 = await placeOrder(h, { subdomain: 'sixth' });
    h.ctx.config.capacity.nodeReserveMb = 3000; // wracamy do 5 slotów
    await payRecurring(h, o6);
    await h.queue.drain();
    const i6 = await instRow(h, o6.instanceId);
    expect(i6.status).toBe('waitlisted');
    expect((await subRow(h, o6.subscriptionId)).status).toBe('provisioning'); // zapłacone, czeka – NIE failed
    expect(h.runtime.containers.has('ns-sixth')).toBe(false);
    expect(h.mongo.tenants.has('ns_sixth')).toBe(false);
    expect((await h.ctx.db.query(`SELECT 1 FROM waitlist WHERE instance_id=$1`, [o6.instanceId])).rowCount).toBe(1);
    expect((await h.ctx.db.query(`SELECT 1 FROM email_outbox WHERE template='waitlisted_paid'`)).rowCount).toBe(1);
    const me = await h.api('GET', '/v1/me', { token: o6.token });
    expect(me.json.instance.state).toBe('waitlisted');
    expect(me.json.status).toBe('pending');
    // zwolnienie miejsca: usunięta instancja (status deleted) + tick schedulera -> ponowna próba
    await h.ctx.db.query(`UPDATE instances SET status='deleted' WHERE subdomain='full-1'`);
    const { runSchedulerTick } = await import('../../src/orchestrator/scheduler.js');
    const rep = await runSchedulerTick(h.ctx);
    expect(rep.waitlistInvited).toBe(1);
    await h.queue.drain();
    expect((await instRow(h, o6.instanceId)).status).toBe('running');
    expect((await subRow(h, o6.subscriptionId)).status).toBe('active');
  });
  it('concurrent sagas never exceed capacity (atomic slot claim)', async () => {
    h.ctx.config.capacity.nodeReserveMb = 3000 + 192 * 3; // 2 sloty
    const os = [];
    h.ctx.config.capacity.nodeReserveMb = 3000; // 5 na czas checkoutów
    for (let k = 0; k < 5; k++) os.push(await placeOrder(h, { subdomain: `race-${k}` }));
    for (const o of os) await payRecurring(h, o);
    await processPendingWebhooks();
    h.queue['pending'] = [];
    h.ctx.config.capacity.nodeReserveMb = 3000 + 192 * 3; // teraz tylko 2 sloty
    const outs = await Promise.all(os.map((o) => provisionInstance(h.ctx, o.instanceId)));
    expect(outs.filter((x) => x === 'active')).toHaveLength(2);
    expect(outs.filter((x) => x === 'waitlisted')).toHaveLength(3);
    expect(h.runtime.containers.size).toBe(2);
    expect(await n(`SELECT count(*)::int AS n FROM instances WHERE status IN ('running','provisioning')`)).toBe(2);
  });
});
