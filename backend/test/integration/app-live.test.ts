import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { pollGlucose } from '../../src/services/glucose.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Cukier na blokadzie i widżet (plan-mobile.md, A9 na Androidzie): token podglądu `ghl1.` wydaje tylko sesja telefonu, działa tylko na GET /v1/app/live,
 * przestaje działać po wymianie, wyłączeniu, wylogowaniu telefonu i wygaśnięciu sesji. Odpowiedź: bieżący odczyt, zmiana na 5 min, 3 h do wykresu,
 * trwający alarm; ETag daje 304, gdy nic się nie zmieniło.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const PASSWORD = 'correct horse battery';
const MIN = 60_000;

async function owner(hh: Harness) {
  const u = await hh.signup();
  const subdomain = `lv${Math.random().toString(36).slice(2, 8)}`;
  const r = await hh.api('POST', '/v1/checkout', {
    token: u.token, headers: { 'idempotency-key': randomUUID() },
    body: { planId: 'trial-14d', subdomain, apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mg/dl' } },
  });
  expect(r.status).toBe(202);
  await hh.queue.drain();
  await pollGlucose(hh.ctx);
  const phone = await hh.api('POST', '/v1/app/auth/login', {
    body: { email: u.email, password: PASSWORD, device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app' } },
  });
  expect(phone.status).toBe(200);
  return { ...u, subdomain, subscriptionId: r.json.subscriptionId as string, instanceId: r.json.instanceId as string, phone: phone.json as { accessToken: string; deviceId: string } };
}

const setReadings = (hh: Harness, instanceId: string, readings: [number, number, string | null][]) =>
  hh.ctx.db.query(`UPDATE glucose_snapshots SET data = jsonb_set(data, '{readings}', $2::jsonb) WHERE instance_id=$1`, [instanceId, JSON.stringify(readings)]);

describe('token podglądu (POST/DELETE /v1/app/device/live-token)', () => {
  it('wydaje go tylko sesja telefonu; w bazie tylko skrót; nowy zastępuje stary; wyłączenie go unieważnia', async () => {
    h = await createHarness();
    const a = await owner(h);
    const web = await h.api('POST', '/v1/app/device/live-token', { token: a.token });
    expect(web.status).toBe(403);
    expect(web.json.code).toBe('app_session_required');

    const first = await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken });
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.json.token).toMatch(new RegExp(`^ghl1\\.${a.phone.deviceId}\\.[A-Za-z0-9_-]{43}$`));
    const row = (await h.ctx.db.query('SELECT live_token_hash, live_token_at FROM app_devices WHERE id=$1', [a.phone.deviceId])).rows[0];
    expect(row.live_token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.live_token_hash).not.toContain(first.json.token.split('.')[2]);
    expect((await h.api('GET', '/v1/app/live', { token: first.json.token })).status).toBe(200);

    const second = await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken });
    const old = await h.api('GET', '/v1/app/live', { token: first.json.token });
    expect(old.status).toBe(401);
    expect(old.json.code).toBe('invalid_token');
    expect((await h.api('GET', '/v1/app/live', { token: second.json.token })).status).toBe(200);

    expect((await h.api('DELETE', '/v1/app/device/live-token', { token: a.phone.accessToken })).status).toBe(204);
    const off = await h.api('GET', '/v1/app/live', { token: second.json.token });
    expect(off.status).toBe(401);
    expect(off.json.code).toBe('invalid_token');
    expect((await h.api('DELETE', '/v1/app/device/live-token', { token: a.phone.accessToken })).status).toBe(204); // bez tokenu też 204
  });

  it('nie jest sesją: inne trasy go nie przyjmują; wylogowanie telefonu i wygasła sesja dają session_revoked', async () => {
    h = await createHarness();
    const a = await owner(h);
    const live = (await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).json.token as string;
    // także przy włączonym Bearer przeglądarki: token podglądu nie jest JWT sesji ani tokenem telefonu `gha1.`
    for (const [m, p] of [['GET', '/v1/me'], ['GET', '/v1/me/glucose'], ['GET', '/v1/app/device'], ['POST', '/v1/app/device/live-token']] as const) {
      expect((await h.api(m, p, { token: live })).status, `${m} ${p}`).toBe(401);
    }
    const bad = await h.api('GET', '/v1/app/live', { token: `ghl1.${a.phone.deviceId}.${'A'.repeat(43)}` });
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('invalid_token');

    await h.ctx.db.query(`UPDATE app_devices SET refresh_expires_at = $2 WHERE id=$1`, [a.phone.deviceId, new Date(h.clock.now().getTime() - MIN)]);
    const expired = await h.api('GET', '/v1/app/live', { token: live });
    expect(expired.status).toBe(401);
    expect(expired.json.code).toBe('session_revoked');
    await h.ctx.db.query(`UPDATE app_devices SET refresh_expires_at = $2 WHERE id=$1`, [a.phone.deviceId, new Date(h.clock.now().getTime() + 86_400_000)]);
    expect((await h.api('GET', '/v1/app/live', { token: live })).status).toBe(200);

    expect((await h.api('POST', '/v1/app/auth/logout', { token: a.phone.accessToken })).status).toBe(204);
    const out = await h.api('GET', '/v1/app/live', { token: live });
    expect(out.status).toBe(401);
    expect(out.json.code).toBe('session_revoked');
  });
});

describe('GET /v1/app/live', () => {
  it('bieżący odczyt, zmiana na 5 min, 3 h do wykresu, trwający alarm; ETag i 304; sesja telefonu też, przeglądarka 403', async () => {
    h = await createHarness();
    const a = await owner(h);
    const now = h.clock.now().getTime();
    await setReadings(h, a.instanceId, [
      [now - 4 * 60 * MIN, 150, 'Flat'], // poza 3 h – nie trafia do wykresu
      [now - 11 * MIN, 92, 'FortyFiveDown'],
      [now - 6 * MIN, 80, 'SingleDown'],
      [now - MIN, 70, 'SingleDown'],
      [now + 10 * MIN, 400, 'DoubleUp'], // z przyszłości (zły zegar) – pomijany
    ]);
    await h.ctx.db.query(`INSERT INTO alert_state(instance_id, rule, since, acked_by) VALUES ($1,'low',$2,NULL), ($1,'urgent_low',$3,'Tomek')`, [a.instanceId, new Date(now - 5 * MIN), new Date(now - 2 * MIN)]);
    const live = (await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).json.token as string;

    const r = await h.api('GET', '/v1/app/live', { token: live });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers.etag).toMatch(/^W\/"/);
    expect(r.json.serverTime).toBe(new Date(now).toISOString());
    expect(r.json.items).toEqual([{
      subscriptionId: a.subscriptionId, subdomain: a.subdomain, units: 'mg/dl', unreachable: false,
      current: { value: 70, direction: 'SingleDown', delta5: -10, at: new Date(now - MIN).toISOString() },
      spark: [[now - 11 * MIN, 92], [now - 6 * MIN, 80], [now - MIN, 70]],
      alarm: { rule: 'urgent_low', since: new Date(now - 2 * MIN).toISOString(), ackedBy: 'Tomek' },
    }]);

    const same = await h.api('GET', '/v1/app/live', { token: live, headers: { 'if-none-match': r.headers.etag } });
    expect(same.status).toBe(304);
    await setReadings(h, a.instanceId, [[now - 6 * MIN, 80, 'SingleDown'], [now - MIN, 70, 'SingleDown'], [now, 66, 'FortyFiveDown']]);
    const changed = await h.api('GET', '/v1/app/live', { token: live, headers: { 'if-none-match': r.headers.etag } });
    expect(changed.status).toBe(200);
    expect(changed.json.items[0].current).toMatchObject({ value: 66, delta5: -11.7 }); // (66 − 80) · 5 / 6, do 0,1

    const session = await h.api('GET', '/v1/app/live', { token: a.phone.accessToken });
    expect(session.status).toBe(200);
    expect(session.json.items).toHaveLength(1);
    const web = await h.api('GET', '/v1/app/live', { token: a.token });
    expect(web.status).toBe(403);
    expect(web.json.code).toBe('app_session_required');
    expect((await h.api('GET', '/v1/app/live')).status).toBe(401);
  });

  it('osoba bez odczytów: current null i pusty wykres; brak osób: pusta lista', async () => {
    h = await createHarness();
    const a = await owner(h);
    await setReadings(h, a.instanceId, []);
    const live = (await h.api('POST', '/v1/app/device/live-token', { token: a.phone.accessToken })).json.token as string;
    const r = await h.api('GET', '/v1/app/live', { token: live });
    expect(r.json.items[0]).toMatchObject({ current: null, spark: [], alarm: null });

    const lonely = await h.signup();
    const phone = await h.api('POST', '/v1/app/auth/login', {
      body: { email: lonely.email, password: PASSWORD, device: { installId: randomUUID(), platform: 'android', appId: 'com.glucarehub.app' } },
    });
    const empty = await h.api('GET', '/v1/app/live', { token: phone.json.accessToken });
    expect(empty.status).toBe(200);
    expect(empty.json.items).toEqual([]);
  });
});
