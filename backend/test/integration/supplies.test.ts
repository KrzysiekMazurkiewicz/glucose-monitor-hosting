import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
import { syncSupplies } from '../../src/services/supplies.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function trial(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `gear${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  return { ...u, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, subdomain };
}

const setDevice = (hh: Harness, instanceId: string, field: string, at: number) =>
  hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, $2::text[], to_jsonb($3::bigint)) WHERE instance_id=$1`, [instanceId, `{device,${field}}`, at]);

describe('Sprzęt i zapasy (Konfiguracja › Sprzęt i zapasy)', () => {
  it('stan i dostawa, nowa wymiana z Nightscouta odejmuje sztukę, jedno przypomnienie e-mailem przed końcem zapasu', async () => {
    h = await createHarness();
    const a = await trial(h);
    h.clock.advanceDays(1);
    await pollGlucose(h.ctx);
    a.token = await h.tokenFor(a.accountId); // doba > TTL sesji (12 h)
    const q = `?subscriptionId=${a.subscriptionId}`;

    const first = await h.api('GET', '/v1/me/gear', { token: a.token });
    expect(first.status).toBe(200);
    expect(first.json.items).toHaveLength(1);
    const g0 = first.json.items[0];
    expect(g0).toMatchObject({ subscriptionId: a.subscriptionId, subdomain: a.subdomain, running: true, reminder: { enabled: true, daysBefore: 10, nextAt: null } });
    expect(g0.items.map((x: any) => [x.item, x.count, x.lifeDays])).toEqual([['sensor', null, 10], ['site', null, 3], ['reservoir', null, 3]]);
    expect(g0.device).toMatchObject({ uploaderBattery: 64 });

    const set = await h.api('PUT', `/v1/me/gear/item${q}`, { token: a.token, body: { item: 'sensor', count: 2, lifeDays: 14, model: 'FreeStyle Libre 3' } });
    expect(set.status).toBe(200);
    expect(set.json.items[0]).toMatchObject({ item: 'sensor', count: 2, lifeDays: 14, model: 'FreeStyle Libre 3' });
    expect(set.json.items[0].daysLeft).toBeGreaterThanOrEqual(28);
    expect(set.json.log[0]).toMatchObject({ item: 'sensor', delta: 2, countAfter: 2, reason: 'set' });

    const del = await h.api('POST', `/v1/me/gear/delivery${q}`, { token: a.token, headers: { 'idempotency-key': randomUUID() }, body: { sensor: 1, site: 6 } });
    expect(del.status).toBe(200);
    expect(del.json.items.map((x: any) => x.count)).toEqual([3, 6, null]);
    expect(del.json.log.slice(0, 2).map((l: any) => l.reason)).toEqual(['delivery', 'delivery']);

    // nowy sensor założony (Sensor Start w Nightscoucie) → stan 3 → 2
    h.clock.advanceDays(1);
    await setDevice(h, a.instanceId, 'sensorStartedAt', h.clock.now().getTime() - 60_000);
    const s1 = await syncSupplies(h.ctx);
    expect(s1.used).toBe(1);
    expect((await syncSupplies(h.ctx)).used).toBe(0); // ta sama wymiana nie odejmuje drugi raz
    a.token = await h.tokenFor(a.accountId);
    const after = (await h.api('GET', '/v1/me/gear', { token: a.token })).json.items[0];
    expect(after.items[0].count).toBe(2);
    expect(after.log[0]).toMatchObject({ item: 'sensor', delta: -1, countAfter: 2, reason: 'used' });

    // przypomnienie: próg 60 dni → zapas (≈ 18–42 dni) już w progu → jeden e-mail
    const rem = await h.api('PUT', `/v1/me/gear/reminder${q}`, { token: a.token, body: { enabled: true, daysBefore: 60 } });
    expect(rem.json.reminder).toMatchObject({ enabled: true, daysBefore: 60, nextItem: 'site' });
    expect((await syncSupplies(h.ctx)).reminded).toBe(1);
    expect((await syncSupplies(h.ctx)).reminded).toBe(0);
    const mails = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='supplies_low'`)).rows;
    expect(mails).toHaveLength(1);
    expect(mails[0].payload.items.map((x: any) => x.item)).toEqual(['site', 'sensor']);
    expect(mails[0].payload.link).toContain('/dashboard/gear');
  });

  it('walidacja i zakres konta', async () => {
    h = await createHarness();
    const a = await trial(h);
    const other = await h.signup();
    const q = `?subscriptionId=${a.subscriptionId}`;
    expect((await h.api('PUT', `/v1/me/gear/item${q}`, { token: a.token, body: { item: 'sensor', count: -1, lifeDays: 10 } })).status).toBe(422);
    expect((await h.api('PUT', `/v1/me/gear/item${q}`, { token: a.token, body: { item: 'pen', count: 1, lifeDays: 10 } })).status).toBe(422);
    expect((await h.api('POST', `/v1/me/gear/delivery${q}`, { token: a.token, body: {} })).status).toBe(422);
    expect((await h.api('PUT', `/v1/me/gear/reminder${q}`, { token: a.token, body: { enabled: true, daysBefore: 0 } })).status).toBe(422);
    expect((await h.api('GET', '/v1/me/gear', { token: other.token })).json.items).toEqual([]);
    expect((await h.api('PUT', `/v1/me/gear/item${q}`, { token: other.token, body: { item: 'sensor', count: 1, lifeDays: 10 } })).status).toBe(404);
    expect((await h.api('GET', '/v1/me/gear')).status).toBe(401);
  });
});
