import { afterEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { reconcileInstance } from '../../src/orchestrator/reconcile.js';
import type { GlucoseFeed } from '../../src/services/glucose-stream.js';
import { createHarness, instRow, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';

/*
 * Change streams keep a map "Mongo database → running instance of this node". Whatever changes that set (a new instance, start/stop by
 * reconcile, purge) tells the stream right away (`instancesChanged()`), so the first reading of a new instance is not dropped and a purged
 * database is forgotten. Without GLUCOSE_SOURCE=changestream there is no feed and nothing is called.
 */
let h: Harness;
afterEach(async () => { await h?.close(); });

function recorder(): GlucoseFeed & { calls: string[] } {
  const calls: string[] = [];
  return { calls, streaming: () => true, takeFullRefresh: () => new Set(), instancesChanged: () => { calls.push('changed'); } };
}

describe('instancesChanged() for the change-stream map', () => {
  it('provisioning (after commit, instance running), reconcile stop and start, purge', async () => {
    h = await createHarness();
    const feed = recorder();
    h.ctx.glucoseFeed = feed;
    const order = await placeOrder(h);
    await payRecurring(h, order, { providerSubId: `sub_${order.subdomain}` });
    await h.queue.drain();
    expect((await instRow(h, order.instanceId)).status).toBe('running');
    // the saga's finalize, then the reconcile job that PROVISION_OK enqueues (it starts the container: 'started')
    expect(feed.calls).toEqual(['changed', 'changed']);

    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended' WHERE id=$1`, [order.subscriptionId]);
    expect(await reconcileInstance(h.ctx, order.instanceId)).toBe('stopped');
    expect(feed.calls).toHaveLength(3);
    await h.ctx.db.query(`UPDATE subscriptions SET status='active' WHERE id=$1`, [order.subscriptionId]);
    expect(await reconcileInstance(h.ctx, order.instanceId)).toBe('started');
    expect(feed.calls).toHaveLength(4);

    const past = new Date(h.clock.now().getTime() - 60_000);
    await h.ctx.db.query(
      `UPDATE subscriptions SET status='scheduled_deletion', delete_after=$2, deletion_warned_at=$2, deletion_reason='retention' WHERE id=$1`,
      [order.subscriptionId, past],
    );
    expect(await purgeSubscription(h.ctx, order.subscriptionId)).toBe('deleted');
    expect(feed.calls).toHaveLength(5);
  });

  it('GLUCOSE_SOURCE=poll (no feed): the same paths run unchanged', async () => {
    h = await createHarness();
    expect(h.ctx.glucoseFeed).toBeUndefined();
    const order = await placeOrder(h);
    await payRecurring(h, order, { providerSubId: `sub_${order.subdomain}` });
    await h.queue.drain();
    expect((await instRow(h, order.instanceId)).status).toBe('running');
  });
});
