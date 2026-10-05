import { afterEach, describe, expect, it } from 'vitest';
import { generateVapidKeys } from '../../src/infra/web-push.js';
import { createHarness, PUSH_ENV, TEST_VAPID, type Harness } from '../helpers/harness.js';

/*
 * Powiadomienia push w przeglądarce (PUT/DELETE /v1/me/push-subscriptions): subskrypcja urządzenia zapisana idempotentnie po endpoincie,
 * endpoint z innego konta przechodzi na nowe konto tylko z tymi samymi kluczami (QA F2), bez kluczy VAPID 409, walidacja adresu i kluczy 422
 * (QA F3: tylko usługi push przeglądarek, 87 i 22 znaki base64url, nigdy 500), limit urządzeń na konto, audyt bez endpointu, cudzy endpoint
 * nie do usunięcia.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const VAPID_PUBLIC = TEST_VAPID.publicKey;
/** adresy jak od prawdziwych usług push (serwer przyjmuje tylko ich hosty); ścieżka to nieodgadywalny token */
const FCM = 'https://fcm.googleapis.com/fcm/send';
const sub = (endpoint: string, extra: Record<string, unknown> = {}) => ({ endpoint, keys: { p256dh: VAPID_PUBLIC, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' }, ...extra });
const rows = async (hh: Harness, accountId: string) =>
  (await hh.ctx.db.query('SELECT endpoint, user_agent, created_at, last_seen_at FROM push_subscriptions WHERE account_id=$1 ORDER BY created_at, endpoint', [accountId])).rows;

describe('PUT /v1/me/push-subscriptions', () => {
  it('wymaga sesji; bez kluczy VAPID odpowiada 409 push_not_configured', async () => {
    h = await createHarness();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { body: sub(`${FCM}/a`) })).status).toBe(401);
    const u = await h.signup();
    const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`) });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('push_not_configured');
    expect((await rows(h, u.accountId)).length).toBe(0);
  });

  it('zapisuje subskrypcję raz na endpoint: powtórka odświeża last_seen_at i etykietę, nie dubluje i nie powtarza audytu', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    const first = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`, { expirationTime: null, device: 'Chrome na Androidzie' }) });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ devices: 1 });
    const second = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/b`) });
    expect(second.json).toEqual({ devices: 2 });
    h.clock.advance(60_000);
    const again = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`, { device: 'Safari na iPhonie' }) });
    expect(again.json).toEqual({ devices: 2 });
    const r = await rows(h, u.accountId);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ endpoint: `${FCM}/a`, user_agent: 'Safari na iPhonie' });
    expect((r[0].last_seen_at as Date).getTime() - (r[0].created_at as Date).getTime()).toBe(60_000);
    const audit = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='push.subscribed' AND actor_id=$1`, [u.accountId])).rows;
    expect(audit).toHaveLength(2); // dwa urządzenia, nie trzy wywołania
    expect(JSON.stringify(audit)).not.toContain('fcm.googleapis.com'); // endpoint nie trafia do audytu
  });

  it('ta sama przeglądarka zalogowana na inne konto (te same klucze): endpoint przechodzi na nowe konto, stare traci urządzenie; audyt push.moved ze starym i nowym kontem, bez endpointu', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const a = await h.signup();
    const b = await h.signup();
    await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub(`${FCM}/shared`, { device: 'Chrome na Androidzie' }) });
    const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: sub(`${FCM}/shared`, { device: 'Chrome na Androidzie' }) });
    expect(r.json).toEqual({ devices: 1 });
    expect((await rows(h, a.accountId)).length).toBe(0);
    expect((await rows(h, b.accountId)).length).toBe(1);
    const moved = (await h.ctx.db.query(`SELECT actor_id, entity_id, meta FROM audit_log WHERE action='push.moved'`)).rows;
    expect(moved).toEqual([{ actor_id: b.accountId, entity_id: b.accountId, meta: { fromAccountId: a.accountId, toAccountId: b.accountId, device: 'Chrome na Androidzie' } }]);
    expect(JSON.stringify(moved)).not.toContain('fcm.googleapis.com');
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='push.subscribed'`)).rows[0].n).toBe(1); // tylko pierwszy zapis (konto A)
  });

  it('cudzy endpoint z innymi kluczami (sonda QA F2): 409 push_endpoint_conflict, właściciel zostaje przy urządzeniu i kluczach, audyt bez przeniesienia; własny endpoint z nowymi kluczami wolno odświeżyć', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const a = await h.signup();
    const b = await h.signup();
    // CONTRACT CHANGE (QA Q18): klucze klienta to prawdziwe punkty P-256 (zapis sprawdza krzywą), a nie 'A'.repeat(87) / 'B'.repeat(87)
    const keysA = { p256dh: generateVapidKeys().publicKey, auth: 'a'.repeat(22) };
    const keysB = { p256dh: generateVapidKeys().publicKey, auth: 'b'.repeat(22) };
    const keysOf = async (endpoint: string) => (await h!.ctx.db.query('SELECT account_id, p256dh, auth FROM push_subscriptions WHERE endpoint=$1', [endpoint])).rows[0];
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub(`${FCM}/mine`, { keys: keysA }) })).status).toBe(200);
    for (const keys of [keysB, { p256dh: keysA.p256dh, auth: keysB.auth }, { p256dh: keysB.p256dh, auth: keysA.auth }]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: sub(`${FCM}/mine`, { keys }) });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe('push_endpoint_conflict');
    }
    expect(await keysOf(`${FCM}/mine`)).toEqual({ account_id: a.accountId, ...keysA });
    expect((await rows(h, b.accountId)).length).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('push.moved','push.subscribed') AND actor_id=$1`, [b.accountId])).rows[0].n).toBe(0);
    // A sama może odświeżyć swój endpoint nowymi kluczami (przeglądarka je odnowiła)
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub(`${FCM}/mine`, { keys: keysB }) })).json).toEqual({ devices: 1 });
    expect(await keysOf(`${FCM}/mine`)).toEqual({ account_id: a.accountId, ...keysB });
  });

  it('odrzuca zły kształt: http, brak kluczy, nieznane pole, za długa etykieta, złe klucze (422 validation_error)', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    for (const body of [
      sub('http://fcm.googleapis.com/fcm/send/a'),
      { endpoint: `${FCM}/a` },
      { endpoint: `${FCM}/a`, keys: { p256dh: 'x' } },
      sub(`${FCM}/a`, { extra: 1 }),
      sub(`${FCM}/a`, { device: 'x'.repeat(81) }),
      sub('not a url'),
      {},
    ]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body });
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    expect((await rows(h, u.accountId)).length).toBe(0);
  });

  it('adres tylko z usług push przeglądarek (QA F3b): IP, localhost, sieć prywatna, dane logowania, obcy port i obcy host to 422, nic nie trafia do bazy', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    for (const endpoint of [
      'https://127.0.0.1:8443/push/x', 'https://192.168.68.140:8080/push/x', 'https://10.0.0.5/push/x', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/push/x',
      'https://localhost/push/x', 'https://user:pass@fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com:8443/fcm/send/x',
      'https://evil.example/fcm/send/x', 'https://fcm.googleapis.com.evil.example/x', 'https://push.example/a',
    ]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(endpoint) });
      expect(r.status, endpoint).toBe(422);
      expect(r.json.code, endpoint).toBe('validation_error');
    }
    expect((await rows(h, u.accountId)).length).toBe(0);
    // hosty prawdziwych usług przechodzą (Chrome, Firefox, Safari, Edge)
    for (const endpoint of [`${FCM}/chrome`, 'https://updates.push.services.mozilla.com/wpush/v2/firefox', 'https://web.push.apple.com/safari', 'https://wns2-par02p.notify.windows.com/w/?token=edge']) {
      expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(endpoint) })).status, endpoint).toBe(200);
    }
  });

  it('endpoint tylko ASCII i ograniczony (QA F3a): 2048 znaków spoza ASCII to 422, a nie 500 z limitu indeksu UNIQUE', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    for (const endpoint of [`${FCM}/${'ą'.repeat(2000)}`, `https://fcm.googleapis.com/${'ą'.repeat(2048)}`, `${FCM}/${'a'.repeat(2100)}`, `${FCM}/a b`, `${FCM}/ż`]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(endpoint) });
      expect(r.status, endpoint.slice(0, 60)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    // dozwolona długość przechodzi
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/${'a'.repeat(2048 - FCM.length - 1)}`) })).status).toBe(200);
  });

  it('p256dh o dobrej długości i znakach, ale nie punkt krzywej P-256, to 422 (QA Q18): ani 87 × „B”, ani punkt z poprawionym bajtem, ani niekompresowany prefiks 0x04 z zerami', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    const point = Buffer.from(VAPID_PUBLIC, 'base64url');
    const bent = Buffer.from(point);
    bent[64] = bent[64]! ^ 0x01; // ten sam punkt z jednym zmienionym bitem: spoza krzywej
    const notPoints = [
      'B'.repeat(87), bent.toString('base64url'), Buffer.concat([Buffer.from([4]), Buffer.alloc(64)]).toString('base64url'), Buffer.concat([Buffer.from([2]), point.subarray(1)]).toString('base64url'),
      Buffer.concat([Buffer.from([4]), point.subarray(33, 65), point.subarray(1, 33)]).toString('base64url'), // x i y zamienione: nie leży na krzywej
      Buffer.concat([Buffer.from([2]), point.subarray(1, 33)]).toString('base64url'), // punkt skompresowany, 33 bajty
    ];
    for (const p256dh of notPoints) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`, { keys: { p256dh, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' } }) });
      expect(r.status, p256dh.slice(0, 20)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    expect((await rows(h, u.accountId)).length).toBe(0);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`) })).status).toBe(200); // prawdziwy punkt przechodzi
  });

  it('klucze dokładnie 87 i 22 znaki base64url (QA F3d): krótsze, dłuższe i ze znakami spoza alfabetu to 422', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    const good = { p256dh: VAPID_PUBLIC, auth: 'k8JV6sjdbhAi1OTFoZ1qXg' };
    for (const keys of [
      { ...good, p256dh: VAPID_PUBLIC.slice(1) }, { ...good, p256dh: `${VAPID_PUBLIC}A` }, { ...good, p256dh: `${VAPID_PUBLIC.slice(0, 86)}=` }, { ...good, p256dh: `${VAPID_PUBLIC.slice(0, 86)}+` },
      { ...good, auth: good.auth.slice(1) }, { ...good, auth: `${good.auth}A` }, { ...good, auth: `${good.auth.slice(0, 21)}=` }, { ...good, auth: 'x'.repeat(512) }, { p256dh: '', auth: '' },
    ]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`, { keys }) });
      expect(r.status, JSON.stringify(keys).slice(0, 80)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/a`, { keys: good }) })).status).toBe(200);
  });

  it('limit 10 urządzeń na konto (QA F3c): przy 11. wypada najdawniej widziane, odświeżone zostaje; liczba w odpowiedzi i kanał push właściciela zgodne', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const u = await h.signup();
    const other = await h.signup();
    for (let i = 0; i < 10; i++) {
      expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/d${i}`) })).json).toEqual({ devices: i + 1 });
      h.clock.advance(1000);
    }
    // d0 (najstarsze) zostaje odświeżone, więc najdawniej widziane jest teraz d1
    h.clock.advance(1000);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/d0`) })).json).toEqual({ devices: 10 });
    h.clock.advance(1000);
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/d10`) })).json).toEqual({ devices: 10 });
    const left = (await rows(h, u.accountId)).map((r) => r.endpoint as string).sort();
    expect(left).toEqual([0, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `${FCM}/d${i}`).sort());
    expect((await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='push.subscribed' AND meta ? 'evicted'`)).rows).toEqual([{ meta: { device: null, evicted: 1 } }]);
    // limit jest per konto: inne konto nie traci
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: other.token, body: sub(`${FCM}/other`) })).json).toEqual({ devices: 1 });
    // przeniesienie z innego konta też mieści się w limicie nowego konta (stare urządzenie wypada, przenoszone zostaje)
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub(`${FCM}/other`) })).json).toEqual({ devices: 10 });
    expect((await rows(h, other.accountId)).length).toBe(0);
    expect((await rows(h, u.accountId)).map((r) => r.endpoint)).toContain(`${FCM}/other`);
  });
});

describe('DELETE /v1/me/push-subscriptions', () => {
  it('usuwa własną subskrypcję (204, audyt), cudzy albo nieznany endpoint to 204 bez zmian, zły kształt 422', async () => {
    h = await createHarness({ env: PUSH_ENV });
    const a = await h.signup();
    const b = await h.signup();
    await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub(`${FCM}/a`) });
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: b.token, body: { endpoint: `${FCM}/a` } })).status).toBe(204);
    expect((await rows(h, a.accountId)).length).toBe(1); // cudze konto niczego nie usunęło
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/none` } })).status).toBe(204);
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/a` } })).status).toBe(204);
    expect((await rows(h, a.accountId)).length).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='push.unsubscribed'`)).rows[0].n).toBe(1);
    const bad = await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'nope' } });
    expect(bad.status).toBe(422);
    // działa też bez kluczy VAPID (wylogowanie po zmianie konfiguracji serwera)
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: `${FCM}/a` } })).status).toBe(204);
  });
});
