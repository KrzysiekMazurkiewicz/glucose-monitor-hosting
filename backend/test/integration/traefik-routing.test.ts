import { afterEach, describe, expect, it } from 'vitest';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness } from '../helpers/harness.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { reconcileRoutes } from '../../src/orchestrator/routing.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const fileMode = { TRAEFIK_MODE: 'file', GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' };

async function active(sub: string) {
  const o = await placeOrder(h!, { subdomain: sub });
  await payRecurring(h!, o, { providerSubId: `sub_${sub}` });
  await h!.queue.drain();
  return o;
}

describe('TRAEFIK_MODE=file w sadze i cyklu życia instancji', () => {
  it('po udanej sondzie powstaje trasa, a kontener nie niesie etykiet traefik.*', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-one');
    expect(await h.routes.listRoutes()).toEqual(['route-one']);
    const labels = h.runtime.containers.get('ns-route-one')!.spec.labels;
    expect(Object.keys(labels).filter((k) => k.startsWith('traefik'))).toEqual([]);
    expect(labels.saas).toBe('true');
  });
  it('tryb labels (domyślny): żadnych tras, etykiety traefik.* na kontenerze', async () => {
    h = await createHarness();
    await active('route-two');
    expect(h.routes.writes).toEqual([]);
    expect(h.runtime.containers.get('ns-route-two')!.spec.labels['traefik.enable']).toBe('true');
  });
  it('nieudana sonda => rollback usuwa trasę i kontener; trasa nie powstała przed sondą', async () => {
    h = await createHarness({ env: fileMode });
    h.runtime.probeOk = false;
    await active('route-bad');
    expect(h.routes.writes).toEqual([]);
    expect(await h.routes.listRoutes()).toEqual([]);
    expect(h.runtime.containers.size).toBe(0);
  });
  it('błąd zapisu trasy => rollback (kontener i baza posprzątane), instancja failed', async () => {
    h = await createHarness({ env: fileMode });
    h.routes.failWrite = true;
    const o = await active('route-fail');
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    expect(h.routes.removes).toContain('route-fail');
  });
  it('zawieszenie (brak płatności) zdejmuje trasę, ale zostawia dane; płatność przywraca trasę', async () => {
    h = await createHarness({ env: fileMode });
    const o = await active('route-susp');
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_1', subscriptionId: o.subscriptionId, providerSubId: 'sub_route-susp', amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(await h.routes.listRoutes()).toEqual([]);
    expect(h.mongo.tenants.size).toBe(1); // dane nietknięte
    await payRecurring(h, o, { providerSubId: 'sub_route-susp', invoiceId: 'in_rescue_1' });
    await h.queue.drain();
    expect(await h.routes.listRoutes()).toEqual(['route-susp']);
  });
  it('purge po delete_after usuwa trasę razem z kontenerem', async () => {
    h = await createHarness({ env: fileMode });
    const o = await active('route-purge');
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_2', subscriptionId: o.subscriptionId, providerSubId: 'sub_route-purge', amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    h.routes.routes.add('route-purge'); // trasa wróciła (np. ręcznie) – purge i tak ją sprząta
    const r = await runSchedulerTick(h.ctx);
    expect(r.purged).toBe(1);
    expect(h.routes.removes).toContain('route-purge');
    expect(await h.routes.listRoutes()).toEqual([]);
  });
  it('reconcileRoutes: dopisuje brakującą trasę running i usuwa osieroconą; w trybie labels nic nie robi', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-keep');
    h.routes.routes.delete('route-keep');        // plik zniknął
    h.routes.routes.add('route-orphan');         // plik bez instancji
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 1, removed: 1 });
    expect(await h.routes.listRoutes()).toEqual(['route-keep']);
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
    await h.close();
    h = await createHarness();
    h.routes.routes.add('x-orphan');
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
  });
});
