import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reconcileInstance, restartInstance } from '../../src/orchestrator/reconcile.js';
import { runMaintenanceTick, sweepLostJobs } from '../../src/orchestrator/scheduler.js';
import type { ContainerSpec } from '../../src/ports.js';
import { StripeFixtures, createHarness, instRow, payRecurring, placeOrder, stripeEvent, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-010: opłacona instancja, której kontener zniknął (docker container prune, przenosiny bez kontenerów), ma wrócić sama.
 * reconcile i restart odtwarzają brakujący kontener ze specyfikacji w bazie; sweep trzyma jedno zadanie na instancję
 * i po kolejnych nieudanych próbach zostawia ślad dla admina (audit instance.reconcile_failed).
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const providerSubId = (o: OrderResult) => `sub_rc_${o.subdomain}`;
const nameOf = (o: OrderResult) => `ns-${o.subdomain}`;
async function running(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: providerSubId(o) });
  await h.queue.drain();
  expect((await instRow(h, o.instanceId)).status).toBe('running');
  return o;
}
const deliver = async (ev: object) => { await h.postWebhook(ev); await h.queue.drain(); };
const auditRows = async (instanceId: string) =>
  (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='instance.reconcile_failed' AND entity_type='instance' AND entity_id=$1 ORDER BY id`, [instanceId])).rows;
/** stan dryfu bez kontenera: opłacona subskrypcja, instancja zatrzymana w bazie, kontenera brak (ręczny prune) */
async function stoppedWithoutContainer(): Promise<OrderResult> {
  const o = await running();
  await h.ctx.db.query(`UPDATE instances SET status='stopped' WHERE id=$1`, [o.instanceId]);
  h.runtime.containers.delete(nameOf(o));
  return o;
}

describe('AUD-010: brakujący kontener opłaconej instancji', () => {
  it('instancja active, kontener usunięty → reconcile tworzy i startuje kontener', async () => {
    const o = await running();
    const t = h.clock.now();
    // zawieszenie: subskrypcja usunięta w Stripe, kontener zatrzymany
    await deliver(stripeEvent('customer.subscription.deleted', { id: providerSubId(o), object: 'subscription', metadata: { gh_subscription_id: o.subscriptionId } }, { created: new Date(t.getTime() + 10_000) }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(h.runtime.containers.get(nameOf(o))!.running).toBe(false);
    // operator: docker container prune (usuwa zatrzymane kontenery)
    h.runtime.containers.delete(nameOf(o));
    // klient płaci
    await deliver(stripeEvent('invoice.paid', StripeFixtures.invoicePaid({
      invoiceId: 'in_rc_back', subscriptionId: o.subscriptionId, providerSubId: providerSubId(o), amount: 349, currency: 'eur',
      periodStart: t, periodEnd: new Date(t.getTime() + 31 * 86_400_000),
    }), { created: new Date(t.getTime() + 20_000) }));
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    const c = h.runtime.containers.get(nameOf(o));
    expect(c?.running).toBe(true);
    expect(c!.spec.env.API_SECRET).toBe('my-very-secret-api-123'); // ta sama specyfikacja co przy zakładaniu (z bazy)
    expect(c!.labels['saas.instance']).toBe(o.instanceId);
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('running');
    expect(i.container_id).toBe(c!.id);
    expect(h.queue.deadLetters).toEqual([]);
  });

  it('restart przy brakującym kontenerze tworzy go ze specyfikacji z bazy', async () => {
    const o = await running();
    h.runtime.containers.delete(nameOf(o));
    await restartInstance(h.ctx, o.instanceId);
    const c = h.runtime.containers.get(nameOf(o));
    expect(c?.running).toBe(true);
    expect((await instRow(h, o.instanceId)).container_id).toBe(c!.id);
  });

  it('instancja running bez kontenera: przebieg utrzymania (sonda, sweep) odtwarza kontener', async () => {
    const o = await running();
    h.runtime.containers.delete(nameOf(o));
    const rep = await runMaintenanceTick(h.ctx);
    expect(rep.health.unhealthy).toBe(1);
    await h.queue.drain();
    expect(h.runtime.containers.get(nameOf(o))?.running).toBe(true);
    expect((await runMaintenanceTick(h.ctx)).health.unhealthy).toBe(0);
  });

  it('instancja running z zatrzymanym kontenerem (ręczny docker stop): przebieg utrzymania go uruchamia, bez nowego kontenera', async () => {
    const o = await running();
    h.runtime.containers.get(nameOf(o))!.running = false;
    expect((await runMaintenanceTick(h.ctx)).health.unhealthy).toBe(1);
    await h.queue.drain();
    expect(h.runtime.containers.get(nameOf(o))?.running).toBe(true);
    expect(h.runtime.created.get(nameOf(o))).toBe(1);
  });

  it('dwa reconcile naraz dla tej samej instancji: jedno tworzenie kontenera, drugi czeka na blokadę', async () => {
    const o = await stoppedWithoutContainer();
    const ensure = h.runtime.ensureContainer.bind(h.runtime);
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.runtime.ensureContainer = async (spec: ContainerSpec) => { calls++; await gate; return ensure(spec); };
    const first = reconcileInstance(h.ctx, o.instanceId);
    // pierwszy trzyma blokadę instancji (czeka w ensureContainer), drugi nie może wejść
    await expect.poll(() => calls, { timeout: 10_000 }).toBe(1);
    await expect(reconcileInstance(h.ctx, o.instanceId)).rejects.toThrow(/busy/);
    release();
    await expect(first).resolves.toBe('started');
    expect(calls).toBe(1);
    expect(h.runtime.created.get(nameOf(o))).toBe(2); // pierwszy raz przy zakładaniu, drugi raz po zniknięciu
    expect(h.runtime.containers.get(nameOf(o))?.running).toBe(true);
  });
});

describe('AUD-010: sweepLostJobs – jedno zadanie na instancję, licznik nieudanych prób', () => {
  it('sweep przez 3 minuty → jedno zadanie w kolejce', async () => {
    const o = await stoppedWithoutContainer();
    for (let m = 0; m < 3; m++) {
      expect(await sweepLostJobs(h.ctx)).toBe(1);
      h.clock.advance(60_000);
    }
    expect(h.queue.size).toBe(1);
    await h.queue.drain();
    expect(h.runtime.containers.get(nameOf(o))?.running).toBe(true);
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    expect(await sweepLostJobs(h.ctx)).toBe(0); // dryf usunięty
  });

  it('Docker nie odpowiada w sweepie: dryf z bazy i tak trafia do kolejki, błąd kończy krok (jeden limit czasu na przebieg)', async () => {
    const o = await stoppedWithoutContainer();
    const other = await running();
    await h.ctx.db.query(`UPDATE instances SET health_ok=false WHERE id=$1`, [other.instanceId]);
    let inspects = 0;
    h.runtime.inspect = async () => { inspects++; throw new Error('docker inspect: no response within 30000 ms'); };
    await expect(sweepLostJobs(h.ctx)).rejects.toThrow(/no response/);
    expect(inspects).toBe(1);
    expect(h.queue.size).toBe(1); // zadanie dla o.instanceId (dryf statusów w bazie)
    expect(o.instanceId).not.toBe(other.instanceId);
  });

  it('po 3 nieudanych zadaniach audit instance.reconcile_failed (raz), po naprawie licznik wraca do 0', async () => {
    const o = await stoppedWithoutContainer();
    h.runtime.failures.failOn('ensureContainer', 1000); // np. brak obrazu na hoście
    for (let n = 1; n <= 4; n++) {
      // kolejne zadanie dopiero po zakończeniu poprzedniego (ten sam jobId), po 3 porażkach z odstępem
      h.clock.advance(n > 3 ? 16 * 60_000 : 60_000);
      expect(await sweepLostJobs(h.ctx)).toBe(1);
      await h.queue.drain();
      expect((await instRow(h, o.instanceId)).reconcile_failures).toBe(n);
    }
    const rows = await auditRows(o.instanceId);
    expect(rows).toHaveLength(1);
    expect(rows[0].meta).toMatchObject({ failures: 3, subscriptionId: o.subscriptionId, instanceStatus: 'stopped', subscriptionStatus: 'active' });
    expect(JSON.stringify(rows[0].meta)).toContain('injected failure: ensureContainer');
    // po 3 porażkach sweep nie ponawia co minutę
    h.clock.advance(60_000);
    expect(await sweepLostJobs(h.ctx)).toBe(0);

    h.runtime.failures.clear();
    h.clock.advance(16 * 60_000);
    expect(await sweepLostJobs(h.ctx)).toBe(1);
    await h.queue.drain();
    expect(h.runtime.containers.get(nameOf(o))?.running).toBe(true);
    const i = await instRow(h, o.instanceId);
    expect(i.status).toBe('running');
    expect(i.reconcile_failures).toBe(0);
    expect(await auditRows(o.instanceId)).toHaveLength(1);
  });
});
