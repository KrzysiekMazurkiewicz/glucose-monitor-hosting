import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { pushLiveUpdates, resetLivePushMemory } from '../../src/services/app-live-push.js';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Push „są nowe dane” do telefonów z cukrem na blokadzie (plan-mobile.md, A9): jeden sygnał na nowy odczyt, puls co 15 min, bez wartości cukru,
 * nieważny token Firebase czyszczony, po błędzie przerwa; tylko telefony z podglądem, tokenem push i żywą sesją.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
beforeEach(() => resetLivePushMemory());

const MIN = 60_000;

class FakeAppPush implements AppPushSender {
  sent: { token: string; data: Record<string, string>; opts: { ttlSec: number; collapseKey: string; priority: string } }[] = [];
  next: AppPushResult[] = [];
  async send(token: string, data: Record<string, string>, opts: { ttlSec: number; collapseKey: string; priority: 'high' | 'normal' }): Promise<AppPushResult> {
    this.sent.push({ token, data, opts });
    return this.next.shift() ?? { ok: true };
  }
}

async function phoneWithLiveView(hh: Harness) {
  const u = await hh.signup();
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain: `lp${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const phone = (await hh.api('POST', '/v1/app/auth/login', {
    body: { email: u.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app' } },
  })).json as { accessToken: string; deviceId: string };
  expect((await hh.api('POST', '/v1/app/device/live-token', { token: phone.accessToken })).status).toBe(200);
  expect((await hh.api('PUT', '/v1/app/device', { token: phone.accessToken, body: { pushToken: 'fcm-phone-1' } })).status).toBe(200);
  return { instanceId: r.json.instanceId as string, phone };
}

const setLast = (hh: Harness, instanceId: string, at: number, mgdl = 120) =>
  hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify([[at, mgdl, 'Flat']])]);

describe('pushLiveUpdates', () => {
  it('sygnał po nowym odczycie, potem cisza do następnego odczytu, puls co 15 min; bez wartości cukru', async () => {
    h = await createHarness();
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await phoneWithLiveView(h);
    await setLast(h, a.instanceId, h.clock.now().getTime() - MIN);

    expect(await pushLiveUpdates(h.ctx)).toMatchObject({ sent: 1, gone: 0, failed: 0 });
    expect(push.sent).toEqual([{ token: 'fcm-phone-1', data: { t: 'live' }, opts: { ttlSec: 300, collapseKey: 'live', priority: 'high' } }]);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0); // ten sam odczyt

    h.clock.advance(5 * MIN);
    await setLast(h, a.instanceId, h.clock.now().getTime() - 10_000);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(1); // nowy odczyt
    h.clock.advance(14 * MIN);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0);
    h.clock.advance(MIN);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(1); // puls: 15 min od ostatniego pushu
    expect(push.sent.every((m) => JSON.stringify(m.data) === '{"t":"live"}')).toBe(true);
  });

  it('nieważny token Firebase jest czyszczony; po błędzie telefon czeka minutę', async () => {
    h = await createHarness();
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await phoneWithLiveView(h);
    await setLast(h, a.instanceId, h.clock.now().getTime() - MIN);

    push.next = [{ ok: false, error: 'failed' }];
    expect(await pushLiveUpdates(h.ctx)).toMatchObject({ sent: 0, failed: 1 });
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0); // przerwa po błędzie
    h.clock.advance(MIN);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(1);

    h.clock.advance(5 * MIN);
    await setLast(h, a.instanceId, h.clock.now().getTime());
    push.next = [{ ok: false, error: 'gone' }];
    expect(await pushLiveUpdates(h.ctx)).toMatchObject({ gone: 1 });
    expect((await h.ctx.db.query('SELECT push_token FROM app_devices WHERE id=$1', [a.phone.deviceId])).rows[0].push_token).toBeNull();
    h.clock.advance(20 * MIN);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0); // bez tokenu nic
  });

  it('tylko telefony z podglądem i żywą sesją; bez nadawcy Firebase nic', async () => {
    h = await createHarness();
    const push = new FakeAppPush();
    const a = await phoneWithLiveView(h);
    await setLast(h, a.instanceId, h.clock.now().getTime() - MIN);
    expect(await pushLiveUpdates(h.ctx)).toEqual({ sent: 0, gone: 0, failed: 0, errors: [] }); // ctx.appPush brak

    h.ctx.appPush = push;
    expect((await h.api('DELETE', '/v1/app/device/live-token', { token: a.phone.accessToken })).status).toBe(204);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0); // podgląd wyłączony
    expect((await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).status).toBe(200);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(1); // włączony znowu: od razu sygnał
    expect((await h.api('POST', '/v1/app/auth/logout', { token: a.phone.accessToken })).status).toBe(204);
    h.clock.advance(20 * MIN);
    expect((await pushLiveUpdates(h.ctx)).sent).toBe(0); // telefon wylogowany: nawet puls nie idzie
  });
});
