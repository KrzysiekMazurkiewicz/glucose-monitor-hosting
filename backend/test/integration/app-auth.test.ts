import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { APP_OWNER_DEVICE_LIMIT } from '../../src/services/app-auth.js';

/*
 * Sesja telefonu z aplikacją mobilną (plan-mobile.md, B3a): logowanie hasłem, token `gha1.` na trasach klienta bez CSRF i bez SESSION_BEARER_ENABLED,
 * odświeżanie z okresem przejściowym i wykrywaniem ponownego użycia, wylogowanie tylko telefonu, niezależność od sesji przeglądarki.
 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const PASSWORD = 'correct horse battery';
const device = (installId: string = randomUUID(), extra: Record<string, unknown> = {}) => ({ installId, platform: 'android', appId: 'com.glucarehub.app', appVersion: '0.1.0', label: 'Samsung Anny', ...extra });

async function appLogin(hh: Harness, email: string, installId?: string) {
  return hh.api('POST', '/v1/app/auth/login', { body: { email, password: PASSWORD, device: device(installId) } });
}

describe('POST /v1/app/auth/login', () => {
  it('daje parę tokenów telefonu; token działa na trasach klienta przy wyłączonym Bearer przeglądarki i bez CSRF', async () => {
    h = await createHarness({ env: { SESSION_BEARER_ENABLED: undefined } }); // produkcyjny tryb: przeglądarka tylko z cookie
    const u = await h.signup();
    const r = await appLogin(h, u.email);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.json).toMatchObject({ role: 'owner', deviceId: expect.any(String) });
    expect(r.json.accessToken).toMatch(/^gha1\./);
    expect(r.json.refreshToken).toMatch(new RegExp(`^ghr1\\.${r.json.deviceId}\\.`));
    expect(Date.parse(r.json.accessExpiresAt) - h.clock.now().getTime()).toBe(15 * 60_000);
    expect(Date.parse(r.json.refreshExpiresAt) - h.clock.now().getTime()).toBe(90 * 86_400_000);

    const me = await h.api('GET', '/v1/me', { token: r.json.accessToken });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ id: u.accountId, role: 'customer' });
    // zapis na trasie /v1/me* bez nagłówka X-CSRF-Token
    const put = await h.api('PUT', '/v1/me/locale', { token: r.json.accessToken, body: { localePrefs: { language: 'en' } } });
    expect(put.status).toBe(200);

    const row = (await h.ctx.db.query('SELECT role, platform, app_id, label, auth_method, refresh_hash, revoked_at FROM app_devices WHERE id=$1', [r.json.deviceId])).rows[0];
    expect(row).toMatchObject({ role: 'owner', platform: 'android', app_id: 'com.glucarehub.app', label: 'Samsung Anny', auth_method: 'pwd', revoked_at: null });
    expect(row.refresh_hash).not.toContain(r.json.refreshToken.split('.')[2]); // w bazie tylko skrót
  });

  it('te same reguły co logowanie w przeglądarce: złe hasło 401, niepotwierdzony adres 403, admin 401, zły kształt 422', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await h.api('POST', '/v1/app/auth/login', { body: { email: u.email, password: 'wrong password', device: device() } })).json.code).toBe('invalid_credentials');
    const raw = await h.api('POST', '/v1/signup', { body: { email: 'raw@example.test', password: PASSWORD, locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } } });
    expect(raw.status).toBe(201);
    const unverified = await appLogin(h, 'raw@example.test');
    expect(unverified.status).toBe(403);
    expect(unverified.json.code).toBe('email_not_verified');
    await h.ctx.db.query(`UPDATE accounts SET role='admin' WHERE id=$1`, [u.accountId]);
    expect((await appLogin(h, u.email)).json.code).toBe('invalid_credentials');
    const bad = await h.api('POST', '/v1/app/auth/login', { body: { email: 'x@example.test', password: PASSWORD, device: { installId: 'nope', platform: 'web', appId: 'x' } } });
    expect(bad.status).toBe(422);
    expect(await h.ctx.db.query('SELECT 1 FROM app_devices')).toMatchObject({ rowCount: 0 });
  });

  it('ponowne logowanie tej samej instalacji odłącza jej poprzednią sesję; inne telefony zostają', async () => {
    h = await createHarness();
    const u = await h.signup();
    const install = randomUUID();
    const first = await appLogin(h, u.email, install);
    const other = await appLogin(h, u.email);
    const second = await appLogin(h, u.email, install);
    expect(second.status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: first.json.accessToken })).json.code).toBe('session_revoked');
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: first.json.refreshToken } })).json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/me', { token: second.json.accessToken })).status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: other.json.accessToken })).status).toBe(200);
  });

  it(`najwyżej ${APP_OWNER_DEVICE_LIMIT} telefonów właściciela naraz: kolejny to 409, nic nie jest odłączane`, async () => {
    h = await createHarness();
    const u = await h.signup();
    for (let i = 0; i < APP_OWNER_DEVICE_LIMIT; i += 1) expect((await appLogin(h, u.email)).status).toBe(200);
    const over = await appLogin(h, u.email);
    expect(over.status).toBe(409);
    expect(over.json.code).toBe('device_limit_reached');
    expect(Number((await h.ctx.db.query('SELECT count(*)::int AS n FROM app_devices WHERE revoked_at IS NULL')).rows[0].n)).toBe(APP_OWNER_DEVICE_LIMIT);
  });
});

describe('POST /v1/app/auth/refresh', () => {
  it('wymienia token; poprzedni działa jeszcze w okresie przejściowym, starszy odłącza telefon (ponowne użycie)', async () => {
    h = await createHarness();
    const u = await h.signup();
    const login = await appLogin(h, u.email);
    const r1 = login.json.refreshToken as string;
    const s2 = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: r1 } });
    expect(s2.status).toBe(200);
    expect(s2.json.refreshToken).not.toBe(r1);
    expect(s2.json.deviceId).toBe(login.json.deviceId);
    // zgubiona odpowiedź: telefon ponawia z r1 – dostaje nową parę, telefon zostaje
    const s3 = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: r1 } });
    expect(s3.status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: s3.json.accessToken })).status).toBe(200);
    // r1 po raz trzeci: nie jest ani bieżący (s3), ani poprzedni (s2) → ponowne użycie
    const reuse = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: r1 } });
    expect(reuse.status).toBe(401);
    expect(reuse.json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/me', { token: s3.json.accessToken })).json.code).toBe('session_revoked');
    const row = (await h.ctx.db.query('SELECT revoked_reason FROM app_devices WHERE id=$1', [login.json.deviceId])).rows[0];
    expect(row.revoked_reason).toBe('refresh_reuse');
    expect((await h.ctx.db.query(`SELECT 1 FROM audit_log WHERE action='customer.app_refresh_reuse'`)).rowCount).toBe(1);
  });

  it('poprzedni token po 24 h to już ponowne użycie; bieżący działa 90 dni od ostatniego odświeżenia', async () => {
    h = await createHarness();
    const u = await h.signup();
    const login = await appLogin(h, u.email);
    const s2 = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: login.json.refreshToken } });
    h.clock.advance(89 * 86_400_000);
    const s3 = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: s2.json.refreshToken } });
    expect(s3.status).toBe(200);
    h.clock.advance(25 * 3_600_000);
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: s2.json.refreshToken } })).json.code).toBe('session_revoked');

    const other = await appLogin(h, u.email);
    h.clock.advance(91 * 86_400_000);
    const expired = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: other.json.refreshToken } });
    expect(expired.status).toBe(401);
    expect(expired.json.code).toBe('session_revoked');
  });

  it('token dostępu wygasa po 15 min (401 invalid_token), odświeżenie daje nowy', async () => {
    h = await createHarness();
    const u = await h.signup();
    const login = await appLogin(h, u.email);
    h.clock.advance(15 * 60_000 + 1000);
    const old = await h.api('GET', '/v1/me', { token: login.json.accessToken });
    expect(old.status).toBe(401);
    expect(old.json.code).toBe('invalid_token');
    const s2 = await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: login.json.refreshToken } });
    expect((await h.api('GET', '/v1/me', { token: s2.json.accessToken })).status).toBe(200);
  });

  it('zły format tokenu: 401 invalid_token; nieznany telefon: 401 session_revoked', async () => {
    h = await createHarness();
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: 'nope' } })).json.code).toBe('invalid_token');
    const unknown = `ghr1.${randomUUID()}.${'a'.repeat(43)}`;
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: unknown } })).json.code).toBe('session_revoked');
  });
});

describe('wylogowanie i niezależność od przeglądarki', () => {
  it('POST /v1/app/auth/logout odłącza tylko ten telefon; przeglądarka i drugi telefon zostają', async () => {
    h = await createHarness();
    const u = await h.signup();
    const phone = await appLogin(h, u.email);
    const other = await appLogin(h, u.email);
    const out = await h.api('POST', '/v1/app/auth/logout', { token: phone.json.accessToken });
    expect(out.status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: phone.json.accessToken })).json.code).toBe('session_revoked');
    expect((await h.api('POST', '/v1/app/auth/refresh', { body: { refreshToken: phone.json.refreshToken } })).json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/me', { token: other.json.accessToken })).status).toBe(200);
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(200);
    expect((await h.ctx.db.query('SELECT revoked_reason FROM app_devices WHERE id=$1', [phone.json.deviceId])).rows[0].revoked_reason).toBe('logout');
  });

  it('POST /v1/auth/logout tokenem telefonu odłącza tylko telefon; z przeglądarki wylogowuje przeglądarki, telefony zostają', async () => {
    h = await createHarness();
    const u = await h.signup();
    const phone = await appLogin(h, u.email);
    const viaGeneric = await h.api('POST', '/v1/auth/logout', { token: phone.json.accessToken });
    expect(viaGeneric.status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: phone.json.accessToken })).json.code).toBe('session_revoked');
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(200); // token_version bez zmian

    const phone2 = await appLogin(h, u.email);
    expect((await h.api('POST', '/v1/auth/logout', { token: u.token })).status).toBe(204);
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(401);
    expect((await h.api('GET', '/v1/me', { token: phone2.json.accessToken })).status).toBe(200);
  });

  it('klucze są rozdzielone: JWT przeglądarki z prefiksem gha1. i token telefonu bez prefiksu nie przechodzą', async () => {
    h = await createHarness();
    const u = await h.signup();
    const phone = await appLogin(h, u.email);
    expect((await h.api('GET', '/v1/me', { token: `gha1.${u.token}` })).json.code).toBe('invalid_token');
    expect((await h.api('GET', '/v1/me', { token: phone.json.accessToken.slice(5) })).status).toBe(401);
  });
});

describe('GET/PUT /v1/app/device', () => {
  it('pokazuje i zmienia dane telefonu; token push trafia tylko do jednego wiersza; sesja przeglądarki dostaje 403', async () => {
    h = await createHarness();
    const u = await h.signup();
    const install = randomUUID();
    const phone = await appLogin(h, u.email, install);
    const get = await h.api('GET', '/v1/app/device', { token: phone.json.accessToken });
    expect(get.status).toBe(200);
    expect(get.json).toMatchObject({ id: phone.json.deviceId, role: 'owner', platform: 'android', label: 'Samsung Anny', alarmsEnabled: false, pushTokenSet: false });
    const put = await h.api('PUT', '/v1/app/device', { token: phone.json.accessToken, body: { label: 'Galaxy A55', pushToken: 'fcm-token-1', alarmsEnabled: true } });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ label: 'Galaxy A55', alarmsEnabled: true, pushTokenSet: true });
    // ten sam telefon po ponownym zalogowaniu zgłasza ten sam token: stary wiersz go nie trzyma
    const again = await appLogin(h, u.email, install);
    await h.api('PUT', '/v1/app/device', { token: again.json.accessToken, body: { pushToken: 'fcm-token-1' } });
    const holders = (await h.ctx.db.query(`SELECT id FROM app_devices WHERE push_token='fcm-token-1'`)).rows.map((r) => r.id);
    expect(holders).toEqual([again.json.deviceId]);
    expect((await h.api('PUT', '/v1/app/device', { token: again.json.accessToken, body: { platform: 'ios' } })).status).toBe(422);
    const web = await h.api('GET', '/v1/app/device', { token: u.token });
    expect(web.status).toBe(403);
    expect(web.json.code).toBe('app_session_required');
  });
});
