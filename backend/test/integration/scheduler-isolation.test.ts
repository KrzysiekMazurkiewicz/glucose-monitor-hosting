import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMaintenanceTick } from '../../src/orchestrator/scheduler.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness, type OrderResult } from '../helpers/harness.js';

/*
 * PR-14 (AUD-038): błąd jednej subskrypcji nie blokuje purge ani przejść rozliczeniowych pozostałych. Scheduler przegląda listy po id,
 * więc subskrypcja, która rzuca, jest celowo pierwsza.
 */
let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

/** dwie aktywne subskrypcje kartą w kolejności, w jakiej przegląda je scheduler (ORDER BY id) */
async function twoActive(): Promise<[OrderResult, OrderResult]> {
  const x = await placeOrder(h);
  await payRecurring(h, x, { providerSubId: `sub_${x.subdomain}` });
  const y = await placeOrder(h);
  await payRecurring(h, y, { providerSubId: `sub_${y.subdomain}` });
  await h.queue.drain();
  return x.subscriptionId < y.subscriptionId ? [x, y] : [y, x];
}

describe('Izolacja błędów pojedynczych subskrypcji w ticku (AUD-038)', () => {
  it('wyjątek purgeSubscription dla A – B usunięta w tym samym ticku', async () => {
    const [a, b] = await twoActive();
    for (const o of [a, b]) expect((await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } })).status).toBe(202);
    const remove = h.runtime.remove.bind(h.runtime);
    h.runtime.remove = async (name) => {
      if (name === `ns-${a.subdomain}`) throw new Error('removal of container is already in progress');
      return remove(name);
    };
    h.clock.advance(72 * 3_600_000);
    const rep = await runMaintenanceTick(h.ctx);
    expect((await subRow(h, b.subscriptionId)).status).toBe('deleted');
    expect((await subRow(h, a.subscriptionId)).status).toBe('scheduled_deletion');
    expect(rep.itemErrors).toBe(1);
    expect(rep.errors.filter((e) => e.startsWith('purge:'))).toEqual([expect.stringContaining(`1 of 2 subscriptions failed (first ${a.subscriptionId}: removal of container`)]);

    h.runtime.remove = remove; // Docker skończył: następny tick dokańcza A
    const next = await runMaintenanceTick(h.ctx);
    expect(next.purged).toBe(1);
    expect(next.itemErrors).toBe(0);
    expect((await subRow(h, a.subscriptionId)).status).toBe('deleted');
  });

  it('wyjątek jednej subskrypcji w zadaniu na liście (forEachLocked: koniec karencji) – pozostałe przechodzą w tym samym ticku', async () => {
    const [a, b] = await twoActive();
    await h.ctx.db.query(`UPDATE subscriptions SET status='past_due', grace_until=$2 WHERE id = ANY($1::uuid[])`, [[a.subscriptionId, b.subscriptionId], new Date(h.clock.now().getTime() - 1000)]);
    // zapis przejścia A rzuca (np. błąd bazy na tym jednym wierszu); id z bazy testu, więc bezpieczne w treści triggera
    await h.ctx.db.query(`CREATE FUNCTION pr14_fail_one() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected failure for one subscription'; END $$`);
    await h.ctx.db.query(`CREATE TRIGGER pr14_fail_one BEFORE UPDATE ON subscriptions FOR EACH ROW WHEN (OLD.id = '${a.subscriptionId}' AND NEW.status = 'suspended') EXECUTE FUNCTION pr14_fail_one()`);
    const rep = await runMaintenanceTick(h.ctx);
    expect((await subRow(h, b.subscriptionId)).status).toBe('suspended');
    expect((await subRow(h, a.subscriptionId)).status).toBe('past_due');
    expect(rep.itemErrors).toBe(1);
    expect(rep.errors.filter((e) => e.startsWith('graceExpired:'))).toEqual([expect.stringContaining('1 of 2 subscriptions failed')]);

    await h.ctx.db.query('DROP TRIGGER pr14_fail_one ON subscriptions');
    await runMaintenanceTick(h.ctx);
    expect((await subRow(h, a.subscriptionId)).status).toBe('suspended');
  });
});
