import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SimulatedCrash } from '../../src/orchestrator/provisioning.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { reconcileInstance, recreateInstance } from '../../src/orchestrator/reconcile.js';
import { createHarness, instRow, payRecurring, placeOrder, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * AUD-010 (recreate): nowy kontener powstaje, zanim zniknie stary. Stary dostaje tymczasową nazwę `ns-<sub>.old`, nowy przechodzi sondę,
 * dopiero potem stary jest usuwany. Każdy błąd (brak obrazu, nieudana sonda) przywraca stary; przerwany przebieg naprawia następny reconcile
 * bez trzeciego kontenera.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

const nameOf = (o: OrderResult) => `ns-${o.subdomain}`;
const oldOf = (o: OrderResult) => `ns-${o.subdomain}.old`;
async function running(): Promise<OrderResult> {
  const o = await placeOrder(h);
  await payRecurring(h, o, { providerSubId: `sub_rx_${o.subdomain}` });
  await h.queue.drain();
  expect((await instRow(h, o.instanceId)).status).toBe('running');
  return o;
}
/** zmiana źródła danych zapisana w bazie (to, co recreate ma przenieść do ENV kontenera) */
async function newSource(o: OrderResult): Promise<void> {
  const put = await h.api('PUT', `/v1/me/data-source?subscriptionId=${o.subscriptionId}`, {
    token: o.token, body: { kind: 'linkup', region: 'EU', username: 'opiekun@example.test', password: 'good-password' },
  });
  expect(put.status).toBe(200); // zadanie instance.reconfigure zostaje w kolejce: test woła recreateInstance sam
}

describe('recreateInstance: stary kontener zostaje do udanej sondy nowego', () => {
  it('recreate przy braku obrazu → stary kontener działa dalej', async () => {
    const o = await running();
    const before = h.runtime.containers.get(nameOf(o))!;
    h.runtime.failures.failOn('ensureContainer', 1000); // np. NS_IMAGE zmieniony bez docker pull
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/injected failure: ensureContainer/);
    const c = h.runtime.containers.get(nameOf(o));
    expect(c?.id).toBe(before.id);
    expect(c?.running).toBe(true);
    expect([...h.runtime.containers.keys()]).toEqual([nameOf(o)]);
    expect((await instRow(h, o.instanceId)).container_id).toBe(before.id);
  });

  it('udany recreate: nowy kontener z nowym ENV, stary (ns-<sub>.old) usunięty po sondzie', async () => {
    const o = await running();
    const before = h.runtime.containers.get(nameOf(o))!;
    await newSource(o);
    expect(await recreateInstance(h.ctx, o.instanceId)).toBe('recreated');
    const c = h.runtime.containers.get(nameOf(o))!;
    expect(c.id).not.toBe(before.id);
    expect(c.spec.env.CONNECT_SOURCE).toBe('linkup');
    expect(h.runtime.removed).toEqual([oldOf(o)]);
    expect([...h.runtime.containers.keys()]).toEqual([nameOf(o)]);
    expect((await instRow(h, o.instanceId)).container_id).toBe(c.id);
  });

  it('nowy kontener nie przechodzi sondy → usunięty, stary wraca pod właściwą nazwę', async () => {
    const o = await running();
    const before = h.runtime.containers.get(nameOf(o))!;
    await newSource(o);
    h.runtime.probeOk = false;
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/status probe failed/);
    const c = h.runtime.containers.get(nameOf(o))!;
    expect(c.id).toBe(before.id);
    expect(c.running).toBe(true);
    expect(c.spec.env.CONNECT_SOURCE).toBeUndefined();
    expect([...h.runtime.containers.keys()]).toEqual([nameOf(o)]);
  });

  it('restart orchestratora po zmianie nazwy (jest tylko ns-<sub>.old) → reconcile przywraca stary, bez nowego kontenera', async () => {
    const o = await running();
    const before = h.runtime.containers.get(nameOf(o))!;
    await newSource(o);
    h.ctx.hooks = { afterRecreateStep: (s) => { if (s === 'rename') throw new SimulatedCrash(s); } }; // proces ginie po zmianie nazwy
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/simulated crash/);
    h.ctx.hooks = undefined;
    expect([...h.runtime.containers.keys()]).toEqual([oldOf(o)]);
    const created = h.runtime.created.get(nameOf(o));
    expect(await reconcileInstance(h.ctx, o.instanceId)).toBe('started');
    expect([...h.runtime.containers.keys()]).toEqual([nameOf(o)]);
    expect(h.runtime.containers.get(nameOf(o))!.id).toBe(before.id);
    expect(h.runtime.created.get(nameOf(o))).toBe(created);
  });

  it('restart orchestratora po utworzeniu nowego (są oba) → zostaje nowy, który odpowiada; stary usunięty', async () => {
    const o = await running();
    await newSource(o);
    h.ctx.hooks = { afterRecreateStep: (s) => { if (s === 'create') throw new SimulatedCrash(s); } }; // proces ginie przed sondą nowego
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/simulated crash/);
    h.ctx.hooks = undefined;
    const fresh = h.runtime.containers.get(nameOf(o))!;
    expect(fresh.spec.env.CONNECT_SOURCE).toBe('linkup');
    expect([...h.runtime.containers.keys()].sort()).toEqual([nameOf(o), oldOf(o)].sort());
    expect(await reconcileInstance(h.ctx, o.instanceId)).toBe('started');
    expect([...h.runtime.containers.keys()]).toEqual([nameOf(o)]);
    expect(h.runtime.containers.get(nameOf(o))!.id).toBe(fresh.id);
    expect(h.runtime.removed).toContain(oldOf(o));
  });

  it('purge usuwa też stary kontener po przerwanym recreate (ma te same sekrety w ENV)', async () => {
    const o = await running();
    h.ctx.hooks = { afterRecreateStep: (s) => { if (s === 'rename') throw new SimulatedCrash(s); } };
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/simulated crash/);
    h.ctx.hooks = undefined;
    expect([...h.runtime.containers.keys()]).toEqual([oldOf(o)]);
    const past = new Date(h.clock.now().getTime() - 60_000);
    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', delete_after=$2, deletion_warned_at=$2, deletion_reason='retention' WHERE id=$1`,
      [o.subscriptionId, past],
    );
    expect(await purgeSubscription(h.ctx, o.subscriptionId)).toBe('deleted');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.runtime.removed).toContain(oldOf(o));
  });

  it('stary docker-guard odmawia zmiany nazwy → recreate jak dotąd (usuń i utwórz), z nowym ENV', async () => {
    const o = await running();
    await newSource(o);
    h.runtime.renameRefused = true;
    expect(await recreateInstance(h.ctx, o.instanceId)).toBe('recreated');
    const c = h.runtime.containers.get(nameOf(o))!;
    expect(c.spec.env.CONNECT_SOURCE).toBe('linkup');
    expect(h.runtime.removed).toEqual([nameOf(o)]);
  });

  it('stary docker-guard i brak obrazu: próbne create pada przed usunięciem, stary kontener działa dalej', async () => {
    const o = await running();
    const before = h.runtime.containers.get(nameOf(o))!;
    await newSource(o);
    h.runtime.renameRefused = true;
    h.runtime.failures.failOn('checkCreatable', 1);
    await expect(recreateInstance(h.ctx, o.instanceId)).rejects.toThrow(/injected failure: checkCreatable/);
    expect(h.runtime.containers.get(nameOf(o))!.id).toBe(before.id);
    expect(h.runtime.containers.get(nameOf(o))!.running).toBe(true);
    expect(h.runtime.removed).toEqual([]);
  });
});
