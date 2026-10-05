import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * Powiadomienia push w przeglądarce (PUT/DELETE /v1/me/push-subscriptions): subskrypcja urządzenia zapisana idempotentnie po endpoincie,
 * endpoint z innego konta przechodzi na nowe konto, bez kluczy VAPID 409, walidacja 422, audyt bez endpointu, cudzy endpoint nie do usunięcia.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const VAPID_PUBLIC = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const sub = (endpoint: string, extra: Record<string, unknown> = {}) => ({ endpoint, keys: { p256dh: 'BPZ3k7mY1ZbQ6kYt0Gm5l4eIhQ6Hvx6yY1c0lH1nQ2gQ8bQ1', auth: 'k8JV6sjdbhAi1OTFoZ1qXg' }, ...extra });
const rows = async (hh: Harness, accountId: string) =>
  (await hh.ctx.db.query('SELECT endpoint, user_agent, created_at, last_seen_at FROM push_subscriptions WHERE account_id=$1 ORDER BY created_at', [accountId])).rows;

describe('PUT /v1/me/push-subscriptions', () => {
  it('wymaga sesji; bez kluczy VAPID odpowiada 409 push_not_configured', async () => {
    h = await createHarness();
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { body: sub('https://push.example/a') })).status).toBe(401);
    const u = await h.signup();
    const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub('https://push.example/a') });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe('push_not_configured');
    expect((await rows(h, u.accountId)).length).toBe(0);
  });

  it('zapisuje subskrypcję raz na endpoint: powtórka odświeża last_seen_at i etykietę, nie dubluje i nie powtarza audytu', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: VAPID_PUBLIC } });
    const u = await h.signup();
    const first = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub('https://push.example/a', { expirationTime: null, device: 'Chrome na Androidzie' }) });
    expect(first.status).toBe(200);
    expect(first.json).toEqual({ devices: 1 });
    const second = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub('https://push.example/b') });
    expect(second.json).toEqual({ devices: 2 });
    h.clock.advance(60_000);
    const again = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body: sub('https://push.example/a', { device: 'Safari na iPhonie' }) });
    expect(again.json).toEqual({ devices: 2 });
    const r = await rows(h, u.accountId);
    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({ endpoint: 'https://push.example/a', user_agent: 'Safari na iPhonie' });
    expect((r[0].last_seen_at as Date).getTime() - (r[0].created_at as Date).getTime()).toBe(60_000);
    const audit = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='push.subscribed' AND actor_id=$1`, [u.accountId])).rows;
    expect(audit).toHaveLength(2); // dwa urządzenia, nie trzy wywołania
    expect(JSON.stringify(audit)).not.toContain('push.example'); // endpoint nie trafia do audytu
  });

  it('ta sama przeglądarka zalogowana na inne konto (te same klucze): endpoint przechodzi na nowe konto, stare traci urządzenie; audyt push.moved ze starym i nowym kontem, bez endpointu', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: VAPID_PUBLIC } });
    const a = await h.signup();
    const b = await h.signup();
    await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub('https://push.example/shared', { device: 'Chrome na Androidzie' }) });
    const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: sub('https://push.example/shared', { device: 'Chrome na Androidzie' }) });
    expect(r.json).toEqual({ devices: 1 });
    expect((await rows(h, a.accountId)).length).toBe(0);
    expect((await rows(h, b.accountId)).length).toBe(1);
    const moved = (await h.ctx.db.query(`SELECT actor_id, entity_id, meta FROM audit_log WHERE action='push.moved'`)).rows;
    expect(moved).toEqual([{ actor_id: b.accountId, entity_id: b.accountId, meta: { fromAccountId: a.accountId, toAccountId: b.accountId, device: 'Chrome na Androidzie' } }]);
    expect(JSON.stringify(moved)).not.toContain('push.example');
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='push.subscribed'`)).rows[0].n).toBe(1); // tylko pierwszy zapis (konto A)
  });

  it('cudzy endpoint z innymi kluczami (sonda QA F2): 409 push_endpoint_conflict, właściciel zostaje przy urządzeniu i kluczach, audyt bez przeniesienia; własny endpoint z nowymi kluczami wolno odświeżyć', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: VAPID_PUBLIC } });
    const a = await h.signup();
    const b = await h.signup();
    const keysA = { p256dh: 'A'.repeat(87), auth: 'a'.repeat(22) };
    const keysB = { p256dh: 'B'.repeat(87), auth: 'b'.repeat(22) };
    const keysOf = async (endpoint: string) => (await h!.ctx.db.query('SELECT account_id, p256dh, auth FROM push_subscriptions WHERE endpoint=$1', [endpoint])).rows[0];
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub('https://push.example/mine', { keys: keysA }) })).status).toBe(200);
    for (const keys of [keysB, { p256dh: keysA.p256dh, auth: keysB.auth }, { p256dh: keysB.p256dh, auth: keysA.auth }]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: b.token, body: sub('https://push.example/mine', { keys }) });
      expect(r.status).toBe(409);
      expect(r.json.code).toBe('push_endpoint_conflict');
    }
    expect(await keysOf('https://push.example/mine')).toEqual({ account_id: a.accountId, ...keysA });
    expect((await rows(h, b.accountId)).length).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('push.moved','push.subscribed') AND actor_id=$1`, [b.accountId])).rows[0].n).toBe(0);
    // A sama może odświeżyć swój endpoint nowymi kluczami (przeglądarka je odnowiła)
    expect((await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub('https://push.example/mine', { keys: keysB }) })).json).toEqual({ devices: 1 });
    expect(await keysOf('https://push.example/mine')).toEqual({ account_id: a.accountId, ...keysB });
  });

  it('odrzuca zły kształt: http, brak kluczy, nieznane pole, za długa etykieta (422 validation_error)', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: VAPID_PUBLIC } });
    const u = await h.signup();
    for (const body of [
      sub('http://push.example/a'),
      { endpoint: 'https://push.example/a' },
      { endpoint: 'https://push.example/a', keys: { p256dh: 'x' } },
      sub('https://push.example/a', { extra: 1 }),
      sub('https://push.example/a', { device: 'x'.repeat(81) }),
      sub('not a url'),
      {},
    ]) {
      const r = await h.api('PUT', '/v1/me/push-subscriptions', { token: u.token, body });
      expect(r.status, JSON.stringify(body)).toBe(422);
      expect(r.json.code).toBe('validation_error');
    }
    expect((await rows(h, u.accountId)).length).toBe(0);
  });
});

describe('DELETE /v1/me/push-subscriptions', () => {
  it('usuwa własną subskrypcję (204, audyt), cudzy albo nieznany endpoint to 204 bez zmian, zły kształt 422', async () => {
    h = await createHarness({ env: { PUSH_VAPID_PUBLIC_KEY: VAPID_PUBLIC } });
    const a = await h.signup();
    const b = await h.signup();
    await h.api('PUT', '/v1/me/push-subscriptions', { token: a.token, body: sub('https://push.example/a') });
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: b.token, body: { endpoint: 'https://push.example/a' } })).status).toBe(204);
    expect((await rows(h, a.accountId)).length).toBe(1); // cudze konto niczego nie usunęło
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://push.example/none' } })).status).toBe(204);
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://push.example/a' } })).status).toBe(204);
    expect((await rows(h, a.accountId)).length).toBe(0);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='push.unsubscribed'`)).rows[0].n).toBe(1);
    const bad = await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'nope' } });
    expect(bad.status).toBe(422);
    // działa też bez kluczy VAPID (wylogowanie po zmianie konfiguracji serwera)
    expect((await h.api('DELETE', '/v1/me/push-subscriptions', { token: a.token, body: { endpoint: 'https://push.example/a' } })).status).toBe(204);
  });
});
