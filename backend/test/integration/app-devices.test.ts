import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppPushResult, AppPushSender } from '../../src/ports.js';
import { pushLiveUpdates, resetLivePushMemory } from '../../src/services/app-live-push.js';
import { parsePhoneState } from '../../src/services/app-devices.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Telefony z aplikacją w panelu WWW (polecenie właściciela 10.10.2026): lista z tym, co widać z serwera, test pushu z panelu (wysyła pętla `live`),
 * potwierdzenie: telefon pobrał dane po pushu (live_fetched_at, zgody z nagłówka X-GH-Phone), odłączenie z panelu.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
beforeEach(() => resetLivePushMemory());

class FakeAppPush implements AppPushSender {
  sent: { token: string; data: Record<string, string> }[] = [];
  next: AppPushResult[] = [];
  async send(token: string, data: Record<string, string>): Promise<AppPushResult> {
    this.sent.push({ token, data });
    return this.next.shift() ?? { ok: true };
  }
}

async function ownerWithPhone(hh: Harness, label = 'moto g86 5G') {
  const u = await hh.signup();
  const phone = (await hh.api('POST', '/v1/app/auth/login', {
    body: { email: u.email, password: 'correct horse battery', device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.2.1', label } },
  })).json as { accessToken: string; deviceId: string };
  return { ...u, phone };
}

describe('GET /v1/me/devices', () => {
  it('żywe telefony konta z cukrem na blokadzie, tokenem Firebase i potwierdzeniem pobrania; cudzych nie widać', async () => {
    h = await createHarness();
    const a = await ownerWithPhone(h);
    const empty = await h.api('GET', '/v1/me/devices', { token: a.token });
    expect(empty.status).toBe(200);
    expect(empty.json.items).toEqual([expect.objectContaining({
      id: a.phone.deviceId, label: 'moto g86 5G', platform: 'android', role: 'owner', appVersion: '0.2.1',
      liveView: false, push: false, lastPushAt: null, lastFetchAt: null, notifications: null, batteryUnrestricted: null,
      test: { requestedAt: null, sentAt: null },
    })]);

    const live = (await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).json.token as string;
    await h.api('PUT', '/v1/app/device', { token: a.phone.accessToken, body: { pushToken: 'fcm-1', appVersion: '0.2.2' } });
    h.clock.advance(60_000);
    expect((await h.api('GET', '/v1/app/live', { token: live, headers: { 'x-gh-phone': 'notif=1;battery=0' } })).status).toBe(200);
    const after = (await h.api('GET', '/v1/me/devices', { token: a.token })).json.items[0];
    expect(after).toMatchObject({ liveView: true, push: true, appVersion: '0.2.2', lastFetchAt: h.clock.now().toISOString(), notifications: true, batteryUnrestricted: false });
    // bez nagłówka zgody zostają zapisane, czas pobrania się zmienia
    h.clock.advance(60_000);
    await h.api('GET', '/v1/app/live', { token: live });
    expect((await h.api('GET', '/v1/me/devices', { token: a.token })).json.items[0]).toMatchObject({ lastFetchAt: h.clock.now().toISOString(), notifications: true });

    const other = await ownerWithPhone(h, 'Pixel');
    expect((await h.api('GET', '/v1/me/devices', { token: other.token })).json.items.map((d: { label: string }) => d.label)).toEqual(['Pixel']);
  });
});

describe('POST /v1/me/devices/:id/test', () => {
  it('prośba z panelu → push t=test w pętli live → telefon pobiera dane → panel widzi wysłanie i pobranie', async () => {
    h = await createHarness();
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await ownerWithPhone(h);
    const noToken = await h.api('POST', `/v1/me/devices/${a.phone.deviceId}/test`, { token: a.token });
    expect(noToken.status).toBe(409);
    expect(noToken.json.code).toBe('push_not_registered');

    await h.api('PUT', '/v1/app/device', { token: a.phone.accessToken, body: { pushToken: 'fcm-1' } });
    const r = await h.api('POST', `/v1/me/devices/${a.phone.deviceId}/test`, { token: a.token });
    expect(r.status).toBe(202);
    expect(r.json.test).toEqual({ requestedAt: h.clock.now().toISOString(), sentAt: null });
    const again = await h.api('POST', `/v1/me/devices/${a.phone.deviceId}/test`, { token: a.token });
    expect(again.status).toBe(429);
    expect(again.json).toMatchObject({ code: 'test_throttled', retryAfterSeconds: 30 });

    await pushLiveUpdates(h.ctx);
    expect(push.sent).toEqual([{ token: 'fcm-1', data: { t: 'test' } }]); // bez podglądu na blokadzie: tylko test
    await pushLiveUpdates(h.ctx);
    expect(push.sent).toHaveLength(1); // test wysłany raz
    const st = (await h.api('GET', '/v1/me/devices', { token: a.token })).json.items[0];
    expect(st.test).toEqual({ requestedAt: h.clock.now().toISOString(), sentAt: h.clock.now().toISOString() });
    expect(st.lastPushAt).toBe(h.clock.now().toISOString());

    h.clock.advance(31_000);
    expect((await h.api('POST', `/v1/me/devices/${a.phone.deviceId}/test`, { token: a.token })).status).toBe(202);
    push.next = [{ ok: false, error: 'gone' }];
    await pushLiveUpdates(h.ctx);
    expect((await h.api('GET', '/v1/me/devices', { token: a.token })).json.items[0].push).toBe(false); // token nieważny wyczyszczony
  });

  it('cudzy, nieznany i nie-UUID telefon = 404 device_not_found', async () => {
    h = await createHarness();
    const a = await ownerWithPhone(h);
    const b = await ownerWithPhone(h);
    for (const id of [b.phone.deviceId, randomUUID(), 'abc']) {
      const r = await h.api('POST', `/v1/me/devices/${id}/test`, { token: a.token });
      expect(r.status, id).toBe(404);
      expect(r.json.code).toBe('device_not_found');
    }
  });
});

describe('DELETE /v1/me/devices/:id', () => {
  it('odłącza telefon: znika z listy, sesja i token podglądu przestają działać, push nie idzie; cudzego nie da się', async () => {
    h = await createHarness();
    const push = new FakeAppPush();
    h.ctx.appPush = push;
    const a = await ownerWithPhone(h);
    const b = await ownerWithPhone(h);
    const live = (await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).json.token as string;
    expect((await h.api('DELETE', `/v1/me/devices/${a.phone.deviceId}`, { token: b.token })).status).toBe(404);
    expect((await h.api('DELETE', `/v1/me/devices/${a.phone.deviceId}`, { token: a.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me/devices', { token: a.token })).json.items).toEqual([]);
    expect((await h.api('GET', '/v1/app/device', { token: a.phone.accessToken })).json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/app/live', { token: live })).json.code).toBe('session_revoked');
    expect((await h.api('DELETE', `/v1/me/devices/${a.phone.deviceId}`, { token: a.token })).status).toBe(404);
    const row = (await h.ctx.db.query('SELECT revoked_reason, push_token FROM app_devices WHERE id=$1', [a.phone.deviceId])).rows[0];
    expect(row).toEqual({ revoked_reason: 'panel', push_token: null });
  });
});

describe('parsePhoneState', () => {
  it('notif i battery jako 0/1; reszta pomijana', () => {
    expect(parsePhoneState('notif=1;battery=0')).toEqual({ notifications: true, battery: false });
    expect(parsePhoneState(' battery = 1 ')).toEqual({ battery: true });
    expect(parsePhoneState('notif=yes;x=1')).toBeNull();
    expect(parsePhoneState(undefined)).toBeNull();
    expect(parsePhoneState('a'.repeat(300))).toBeNull();
  });
});
