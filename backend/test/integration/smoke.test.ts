import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, instRow, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';

describe('happy path smoke', () => {
  let h: Harness;
  beforeAll(async () => { h = await createHarness(); });
  afterAll(async () => { await h.close(); });
  it('order -> paid -> provisioned -> active', async () => {
    const o = await placeOrder(h);
    expect((await subRow(h, o.subscriptionId)).status).toBe('pending_payment');
    const { res } = await payRecurring(h, o);
    expect(res.status).toBe(200);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect((await instRow(h, o.instanceId)).status).toBe('running');
    const me = await h.api('GET', '/v1/me/subscription', { token: o.token });
    expect(me.json.status).toBe('active');
  });
});
