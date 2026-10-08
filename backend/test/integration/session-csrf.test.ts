import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { csrfMatches, parseCookies, serializeCookie } from '../../src/api/session.js';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { StripeFixtures } from '../../src/fakes/fake-payments.js';
import { buildPaymentEvents, signWebhook } from '../../src/dev-pay.js';
import { placeOrder, subRow } from '../helpers/harness.js';

let h: Harness;
afterEach(async () => { const x = h; (h as unknown) = undefined; await x?.close(); });
const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const PROBLEM = 'application/problem+json';
const ORIGIN = 'http://localhost:5173';

/** inject z ręcznym zarządzaniem cookie (jak przeglądarka z credentials:'include'). */
function browser() {
  const jar = new Map<string, string>();
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const call = async (method: string, url: string, o: { body?: unknown; csrf?: string | null; headers?: Record<string, string> } = {}) => {
    const headers: Record<string, string> = { ...(jar.size ? { cookie: cookieHeader() } : {}), ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}), ...o.headers };
    if (o.csrf) headers['x-csrf-token'] = o.csrf;
    const res = await h.app.inject({ method: method as any, url, headers, payload: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    const sc = ([] as string[]).concat((res.headers['set-cookie'] as string | string[] | undefined) ?? []);
    for (const c of sc) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      const name = pair!.slice(0, i), val = pair!.slice(i + 1);
      if (/Max-Age=0\b/.test(c)) jar.delete(name); else jar.set(name, val);
    }
    let json: any; try { json = res.body ? JSON.parse(res.body) : undefined; } catch { json = res.body; }
    return { status: res.statusCode, json, headers: res.headers, setCookie: sc };
  };
  return { jar, call };
}
const signupBody = (email = `c${Math.random().toString(36).slice(2, 8)}@example.test`) => ({ email, password: 'correct horse battery', locale: 'pl', timezone: 'Europe/Warsaw', consents: { terms: true, privacy: true, healthData: true } });
const attr = (c: string, a: string) => new RegExp(`(^|; )${a}(;|$|=)`, 'i').test(c);

describe('cookie session + CSRF (double submit)', () => {
  it('signup sets gh_session (httpOnly, SameSite=Lax, Path=/, Max-Age=session TTL, no Secure outside production); body has the Bearer token with SESSION_BEARER_ENABLED=true (harness)', async () => {
    h = await createHarness();
    const b = browser();
    const r = await b.call('POST', '/v1/signup', { body: signupBody() });
    expect(r.status).toBe(201);
    const c = r.setCookie.find((x) => x.startsWith('gh_session='))!;
    expect(c).toBeDefined();
    expect(attr(c, 'HttpOnly')).toBe(true);
    expect(attr(c, 'SameSite=Lax')).toBe(true);
    expect(attr(c, 'Path=/')).toBe(true);
    expect(attr(c, 'Secure')).toBe(false);
    expect(attr(c, 'Domain')).toBe(false);
    expect(Number(/Max-Age=(\d+)/.exec(c)![1])).toBe(12 * 3600);
    expect(r.json.session).toMatchObject({ tokenType: 'Bearer' });
    expect(r.json.session.token).toBeTruthy();
    expect(r.headers['cache-control']).toBe('no-store');
  });
  it('GET /v1/auth/csrf: returns {csrfToken} + gh_csrf cookie (NOT httpOnly, SameSite=Lax); repeating with the cookie returns the same token; no session needed', async () => {
    h = await createHarness();
    const b = browser();
    const r = await b.call('GET', '/v1/auth/csrf');
    expect(r.status).toBe(200);
    const c = r.setCookie.find((x) => x.startsWith('gh_csrf='))!;
    expect(c).toContain(r.json.csrfToken);
    expect(attr(c, 'HttpOnly')).toBe(false);
    expect(attr(c, 'SameSite=Lax')).toBe(true);
    expect(attr(c, 'Path=/')).toBe(true);
    expect(attr(c, 'Domain')).toBe(false);
    expect(r.json.csrfToken).toMatch(/^[A-Za-z0-9_-]{32,128}$/);
    const again = await b.call('GET', '/v1/auth/csrf');
    expect(again.json.csrfToken).toBe(r.json.csrfToken);
    const other = await browser().call('GET', '/v1/auth/csrf');
    expect(other.json.csrfToken).not.toBe(r.json.csrfToken);
    // śmieciowe cookie gh_csrf nie jest ponownie używane
    const junk = await h.app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { cookie: 'gh_csrf=short' } });
    expect(JSON.parse(junk.body).csrfToken).not.toBe('short');
  });
  it('openapi <-> kod: GET /v1/auth/csrf – trasa istnieje, odpowiedź 200 zgodna ze specyfikacją (body, Cache-Control, Set-Cookie gh_csrf SameSite=Lax; Secure w production)', async () => {
    const op = spec.paths['/v1/auth/csrf']?.get;
    expect(op, 'GET /v1/auth/csrf w openapi.yaml').toBeDefined();
    const ok = op.responses['200'];
    expect(ok.headers['Set-Cookie'].$ref).toBe('#/components/headers/SetCsrfCookie');
    expect(ok.headers['Cache-Control']).toBeDefined();
    const bodySchema = ok.content['application/json'].schema;
    expect(bodySchema.required).toEqual(['csrfToken']);
    for (const production of [false, true]) {
      h = await createHarness({ env: production ? { NODE_ENV: 'production', CORS_ORIGIN: 'https://app.example.com' } : {} });
      const r = await h.app.inject({ method: 'GET', url: '/v1/auth/csrf' });
      expect(h.app.routeTable.some((x) => x.method === 'GET' && x.url === '/v1/auth/csrf')).toBe(true);
      expect(r.statusCode).toBe(200);
      expect(r.headers['cache-control']).toBe('no-store');
      const body = JSON.parse(r.body);
      expect(Object.keys(body)).toEqual(['csrfToken']);
      expect(body.csrfToken.length).toBeGreaterThanOrEqual(bodySchema.properties.csrfToken.minLength);
      expect(body.csrfToken.length).toBeLessThanOrEqual(bodySchema.properties.csrfToken.maxLength);
      const c = ([] as string[]).concat(r.headers['set-cookie'] as string | string[]).find((x) => x.startsWith('gh_csrf='))!;
      expect(c).toContain(`gh_csrf=${body.csrfToken}`);
      expect(attr(c, 'SameSite=Lax')).toBe(true);
      expect(attr(c, 'Path=/')).toBe(true);
      expect(attr(c, 'HttpOnly')).toBe(false);
      expect(attr(c, 'Secure')).toBe(production);
      expect(attr(c, 'Domain')).toBe(false);
      if (!production) { const x = h; (h as unknown) = undefined; await x.close(); }
    }
  });
  it('happy path with cookie only (no Authorization): GET works without CSRF; POST with matching X-CSRF-Token works', async () => {
    h = await createHarness();
    const b = browser();
    const body = signupBody();
    await b.call('POST', '/v1/signup', { body });
    await h.confirmEmail(body.email); // płatność dopiero po potwierdzeniu adresu (AUD-001)
    const { csrfToken } = (await b.call('GET', '/v1/auth/csrf')).json;
    expect((await b.call('GET', '/v1/me')).status).toBe(200);
    expect((await b.call('GET', '/v1/me')).json.role).toBe('customer');
    const co = await b.call('POST', '/v1/checkout', { csrf: csrfToken, headers: { 'idempotency-key': randomUUID() }, body: { planId: 'standard-month-eur', subdomain: 'cookiesub', apiSecret: 'my-very-secret-api-123', method: 'card' } });
    expect(co.status).toBe(201);
    expect((await b.call('POST', '/v1/me/cancel', { csrf: csrfToken })).status).toBe(409); // dotarło do logiki (pending nie da się anulować), nie do CSRF
    expect((await b.call('DELETE', '/v1/me', { csrf: csrfToken, body: { confirm: 'DELETE' } })).status).toBe(202);
  });
  it('missing X-CSRF-Token => 403 csrf_invalid (problem+json) for POST, DELETE; missing gh_csrf cookie; mismatch; malformed/short; GET unaffected', async () => {
    h = await createHarness();
    const b = browser();
    await b.call('POST', '/v1/signup', { body: signupBody() });
    const { csrfToken } = (await b.call('GET', '/v1/auth/csrf')).json;
    const post = (csrf: string | null) => b.call('POST', '/v1/me/cancel', { csrf });
    for (const bad of [null, 'x'.repeat(43), 'short', csrfToken + 'A', csrfToken.slice(1)]) {
      const r = await post(bad);
      expect(r.status, String(bad)).toBe(403);
      expect(r.json.code).toBe('csrf_invalid');
      expect(r.headers['content-type']).toContain(PROBLEM);
    }
    const del = await b.call('DELETE', '/v1/me', { body: { confirm: 'DELETE' } });
    expect(del.status).toBe(403);
    expect(del.json.code).toBe('csrf_invalid');
    // brak cookie gh_csrf (nagłówek bez cookie)
    b.jar.delete('gh_csrf');
    expect((await post(csrfToken)).json.code).toBe('csrf_invalid');
    expect((await b.call('GET', '/v1/me/subscription')).status).toBe(404); // GET bez CSRF jest dozwolony
    // atak: obcy origin zna tylko cookie (automatycznie dołączone), nie zna tokenu
    b.jar.set('gh_csrf', csrfToken);
    expect((await b.call('POST', '/v1/me/cancel')).status).toBe(403);
  });
  it('CSRF is checked before business logic and after authentication: invalid session cookie => 401 invalid_token (not 403)', async () => {
    h = await createHarness();
    const b = browser();
    b.jar.set('gh_session', 'not.a.jwt');
    const r = await b.call('POST', '/v1/me/cancel');
    expect(r.status).toBe(401);
    expect(r.json.code).toBe('invalid_token');
    expect(r.headers['content-type']).toContain(PROBLEM);
  });
  it('Bearer still works unchanged (no CSRF needed), also when a stale session cookie is present; Bearer failures stay 401 unauthorized', async () => {
    h = await createHarness();
    const u = await h.signup();
    expect((await h.api('POST', '/v1/me/cancel', { token: u.token })).status).toBe(404); // logika biznesowa (brak subskrypcji), nie CSRF
    const r = await h.app.inject({ method: 'POST', url: '/v1/me/cancel', headers: { authorization: `Bearer ${u.token}`, cookie: 'gh_session=garbage' } });
    expect(r.statusCode).toBe(404);
    const bad = await h.api('POST', '/v1/me/cancel', { token: 'garbage' });
    expect(bad.status).toBe(401);
    expect(bad.json.code).toBe('unauthorized');
    const none = await h.api('GET', '/v1/me');
    expect(none.json.code).toBe('unauthorized'); // dotychczasowy kod przy braku jakiejkolwiek sesji (Bearer włączony)
  });
  it('expired / revoked session cookie => 401 invalid_token', async () => {
    h = await createHarness();
    const b = browser();
    await b.call('POST', '/v1/signup', { body: signupBody() });
    const { csrfToken } = (await b.call('GET', '/v1/auth/csrf')).json;
    // unieważnienie (token_version)
    const stale = new Map(b.jar);
    await b.call('POST', '/v1/auth/logout', { csrf: csrfToken });
    const b2 = browser();
    for (const [k, v] of stale) b2.jar.set(k, v);
    const r = await b2.call('GET', '/v1/me');
    expect(r.status).toBe(401);
    expect(r.json.code).toBe('invalid_token');
    // wygaśnięcie
    const b3 = browser();
    await b3.call('POST', '/v1/signup', { body: signupBody() });
    h.clock.advance(13 * 3600_000);
    expect((await b3.call('GET', '/v1/me')).json.code).toBe('invalid_token');
  });
  it('logout: requires CSRF with a cookie session, clears gh_session and gh_csrf (Max-Age=0), bumps token_version (all devices, incl. a Bearer token of the same account)', async () => {
    h = await createHarness();
    const b = browser();
    const su = await b.call('POST', '/v1/signup', { body: signupBody() });
    const bearer = su.json.session.token as string;
    const { csrfToken } = (await b.call('GET', '/v1/auth/csrf')).json;
    expect((await b.call('POST', '/v1/auth/logout')).status).toBe(403); // bez CSRF
    expect((await b.call('GET', '/v1/me')).status).toBe(200); // nadal zalogowany
    const out = await b.call('POST', '/v1/auth/logout', { csrf: csrfToken });
    expect(out.status).toBe(204);
    const cleared = out.setCookie.filter((c) => /Max-Age=0\b/.test(c));
    expect(cleared.map((c) => c.split('=')[0]).sort()).toEqual(['gh_csrf', 'gh_session']);
    expect(attr(cleared.find((c) => c.startsWith('gh_session='))!, 'HttpOnly')).toBe(true);
    expect(b.jar.has('gh_session')).toBe(false);
    expect((await b.call('GET', '/v1/me')).status).toBe(401);
    expect((await h.api('GET', '/v1/me', { token: bearer })).status).toBe(401); // wszystkie urządzenia
    // Bearer-logout też czyści cookie
    const u = await h.signup();
    const r = await h.api('POST', '/v1/auth/logout', { token: u.token });
    expect(r.status).toBe(204);
    expect(([] as string[]).concat(r.headers['set-cookie'] as any)).toHaveLength(2);
  });
  it('login (password) and magic-link verify set the session cookie as well; admin login too (2 h) and admin actions need CSRF with the cookie', async () => {
    h = await createHarness();
    const b = browser();
    const email = 'login@example.test';
    await h.api('POST', '/v1/signup', { body: signupBody(email) });
    await h.confirmEmail(email); // logowanie hasłem dopiero po potwierdzeniu adresu (AUD-001)
    const li = await b.call('POST', '/v1/auth/login', { body: { email, password: 'correct horse battery' } });
    expect(li.status).toBe(200);
    expect(li.setCookie.some((c) => c.startsWith('gh_session='))).toBe(true);
    // magic link
    await h.api('POST', '/v1/auth/magic-link', { body: { email } });
    const link = (await h.ctx.db.query(`SELECT payload FROM email_outbox WHERE template='magic_link'`)).rows[0].payload.link as string;
    const mv = await browser().call('POST', '/v1/auth/magic-link/verify', { body: { token: link.split('token=')[1] } });
    expect(mv.setCookie.some((c) => c.startsWith('gh_session='))).toBe(true);
    // admin
    const secret = generateTotpSecret();
    const aid = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ('adm@example.test',$1,'admin',true) RETURNING id`, [await hashPassword('admin-password-123')])).rows[0].id;
    await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [aid, h.ctx.secretBox.encrypt(secret, `accounts.totp:${aid}`)]);
    const ab = browser();
    const al = await ab.call('POST', '/v1/admin/login', { body: { email: 'adm@example.test', password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
    expect(al.status).toBe(200);
    const ac = al.setCookie.find((c) => c.startsWith('gh_session='))!;
    expect(Number(/Max-Age=(\d+)/.exec(ac)![1])).toBe(2 * 3600);
    const { csrfToken } = (await ab.call('GET', '/v1/auth/csrf')).json;
    expect((await ab.call('GET', '/v1/admin/accounts')).status).toBe(200);
    const id = randomUUID();
    expect((await ab.call('POST', `/v1/admin/subscriptions/${id}/suspend`)).json.code).toBe('csrf_invalid');
    expect((await ab.call('POST', `/v1/admin/subscriptions/${id}/suspend`, { csrf: csrfToken, body: { reason: 'Powód testowy' } })).status).toBe(404);
  });
  it('public endpoints without a session (login, signup, webhooks, waitlist) need no CSRF; Stripe webhook is verified by signature only', async () => {
    h = await createHarness();
    const b = browser();
    b.jar.set('gh_session', 'whatever'); // nawet z (złym) cookie sesji
    expect((await b.call('POST', '/v1/waitlist', { body: { email: 'w@example.test', locale: 'pl', consent: true } })).status).toBe(202);
    expect((await b.call('POST', '/v1/auth/login', { body: { email: 'nobody@example.test', password: 'x'.repeat(12) } })).status).toBe(401);
    const wh = await b.call('POST', '/v1/webhooks/stripe', { body: { id: 'evt_x' }, headers: { 'stripe-signature': 'bad' } });
    expect(wh.status).toBe(400);
    expect(wh.json.code).toBe('invalid_signature');
  });
  it('SESSION_BEARER_ENABLED=false: token is NOT in the body (tokenType cookie), Authorization is ignored, cookie works, no-session => 401 invalid_token', async () => {
    h = await createHarness({ env: { SESSION_BEARER_ENABLED: 'false' } });
    const b = browser();
    const su = await b.call('POST', '/v1/signup', { body: signupBody() });
    expect(su.status).toBe(201);
    expect(su.json.session.token).toBeUndefined();
    expect(su.json.session).toMatchObject({ tokenType: 'cookie' });
    expect(su.json.session.expiresAt).toBeTruthy();
    expect(su.setCookie.some((c) => c.startsWith('gh_session='))).toBe(true);
    expect((await b.call('GET', '/v1/me')).status).toBe(200);
    const token = b.jar.get('gh_session')!;
    const viaHeader = await h.api('GET', '/v1/me', { token });
    expect(viaHeader.status).toBe(401);
    expect(viaHeader.json.code).toBe('invalid_token');
    expect((await h.api('GET', '/v1/me')).json.code).toBe('invalid_token');
  });
  it('L9: SESSION_BEARER_ENABLED nieustawione = tylko cookie (także w production): token nie trafia do body signup/login/admin login, ważny JWT w Authorization jest ignorowany, cookie + CSRF działa', async () => {
    const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
    expect(loadConfig(base).sessionBearerEnabled).toBe(false);
    expect(loadConfig({ ...base, NODE_ENV: 'production' }).sessionBearerEnabled).toBe(false);
    expect(loadConfig({ ...base, SESSION_BEARER_ENABLED: 'true' }).sessionBearerEnabled).toBe(true);
    h = await createHarness({ env: { SESSION_BEARER_ENABLED: undefined } });
    expect(h.config.sessionBearerEnabled).toBe(false);
    const b = browser();
    const body = signupBody();
    const su = await b.call('POST', '/v1/signup', { body });
    expect(su.status).toBe(201);
    expect(su.json.session).toEqual({ tokenType: 'cookie', expiresAt: expect.any(String) });
    expect(JSON.stringify(su.json)).not.toMatch(/eyJ/);
    await h.confirmEmail(body.email); // logowanie hasłem dopiero po potwierdzeniu adresu (AUD-001)
    const li = await h.api('POST', '/v1/auth/login', { body: { email: body.email, password: body.password } });
    expect(li.status).toBe(200);
    expect(li.json.session).toEqual({ tokenType: 'cookie', expiresAt: expect.any(String) });
    // ważny token wystawiony dla tego konta, ale podany nagłówkiem: ignorowany
    const viaHeader = await h.api('GET', '/v1/me', { token: await h.tokenFor(su.json.accountId) });
    expect([viaHeader.status, viaHeader.json.code]).toEqual([401, 'invalid_token']);
    expect((await b.call('GET', '/v1/me')).status).toBe(200);
    const cs = await b.call('GET', '/v1/auth/csrf');
    expect((await b.call('POST', '/v1/auth/logout', { csrf: cs.json.csrfToken })).status).toBe(204);
    // admin z TOTP: też bez tokenu w body
    const secret = generateTotpSecret();
    const adm = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled, consents) VALUES ('adm-l9@example.test', $1, 'admin', true, '{}') RETURNING id`, [await hashPassword('admin-password-123')])).rows[0];
    await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [adm.id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${adm.id}`)]);
    const al = await h.api('POST', '/v1/admin/login', { body: { email: 'adm-l9@example.test', password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
    expect(al.status).toBe(200);
    expect(al.json.session).toEqual({ tokenType: 'cookie', expiresAt: expect.any(String) });
  });
  it('Secure flag in production (both cookies); not in development', async () => {
    h = await createHarness({ env: { NODE_ENV: 'production', CORS_ORIGIN: 'https://app.example.com' } });
    const b = browser();
    const su = await b.call('POST', '/v1/signup', { body: signupBody() });
    expect(attr(su.setCookie.find((c) => c.startsWith('gh_session='))!, 'Secure')).toBe(true);
    const cs = await b.call('GET', '/v1/auth/csrf');
    const cc = cs.setCookie.find((c) => c.startsWith('gh_csrf='))!;
    expect(attr(cc, 'Secure')).toBe(true);
    expect(attr(cc, 'HttpOnly')).toBe(false);
  });
});

describe('COOKIE_SECURE (staging po HTTP z NODE_ENV=production)', () => {
  const baseEnv = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
  it('config: domyślnie wg NODE_ENV=production; COOKIE_SECURE nadpisuje w obie strony; nierozpoznana wartość = błąd startu (nie ciche false)', () => {
    expect(loadConfig({ ...baseEnv }).cookieSecure).toBe(false);
    expect(loadConfig({ ...baseEnv, NODE_ENV: 'production' }).cookieSecure).toBe(true);
    expect(loadConfig({ ...baseEnv, NODE_ENV: 'production', COOKIE_SECURE: '' }).cookieSecure).toBe(true);
    expect(loadConfig({ ...baseEnv, NODE_ENV: 'production', COOKIE_SECURE: 'false' }).cookieSecure).toBe(false);
    expect(loadConfig({ ...baseEnv, NODE_ENV: 'production', COOKIE_SECURE: '0' }).cookieSecure).toBe(false);
    expect(loadConfig({ ...baseEnv, NODE_ENV: 'development', COOKIE_SECURE: 'true' }).cookieSecure).toBe(true);
    expect(() => loadConfig({ ...baseEnv, COOKIE_SECURE: 'flase' })).toThrow(/COOKIE_SECURE/);
  });
  it('NODE_ENV=production + COOKIE_SECURE=false: oba cookie (gh_session, gh_csrf) i czyszczenie przy logout bez Secure; reszta atrybutów bez zmian', async () => {
    h = await createHarness({ env: { NODE_ENV: 'production', COOKIE_SECURE: 'false', CORS_ORIGIN: 'http://192.168.68.140:8080' } });
    const b = browser();
    const su = await b.call('POST', '/v1/signup', { body: signupBody() });
    const ses = su.setCookie.find((c) => c.startsWith('gh_session='))!;
    expect(attr(ses, 'Secure')).toBe(false);
    expect(attr(ses, 'HttpOnly')).toBe(true);
    expect(attr(ses, 'SameSite=Lax')).toBe(true);
    const cs = await b.call('GET', '/v1/auth/csrf');
    expect(attr(cs.setCookie.find((c) => c.startsWith('gh_csrf='))!, 'Secure')).toBe(false);
    const out = await b.call('POST', '/v1/auth/logout', { csrf: cs.json.csrfToken });
    expect(out.setCookie).toHaveLength(2);
    expect(out.setCookie.some((c) => attr(c, 'Secure'))).toBe(false);
  });
  it('NODE_ENV=development + COOKIE_SECURE=true => Secure; production bez COOKIE_SECURE => Secure (domyślnie bez zmian)', async () => {
    h = await createHarness({ env: { NODE_ENV: 'development', COOKIE_SECURE: 'true' } });
    const su = await browser().call('POST', '/v1/signup', { body: signupBody() });
    expect(attr(su.setCookie.find((c) => c.startsWith('gh_session='))!, 'Secure')).toBe(true);
  });
});

describe('ALLOW_FAKES_IN_PRODUCTION (tylko staging w zaufanej sieci)', () => {
  const env = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), NODE_ENV: 'production', DEV_FAKES: 'true' };
  it('domyślnie fake nadal odrzucany przy production; z flagą wymaga własnego STRIPE_WEBHOOK_SECRET (nie domyślnego publicznego)', async () => {
    const { buildDevFromEnv } = await import('../../src/dev-runtime.js');
    expect(() => buildDevFromEnv(env)).toThrow(/ALLOW_FAKES_IN_PRODUCTION/);
    expect(() => buildDevFromEnv({ ...env, ALLOW_FAKES_IN_PRODUCTION: 'true' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    expect(() => buildDevFromEnv({ ...env, ALLOW_FAKES_IN_PRODUCTION: 'true', STRIPE_WEBHOOK_SECRET: 'whsec_fake_test_secret' })).toThrow(/STRIPE_WEBHOOK_SECRET/);
    const built = buildDevFromEnv({ ...env, ALLOW_FAKES_IN_PRODUCTION: 'true', STRIPE_WEBHOOK_SECRET: 'whsec_' + 'a'.repeat(32) });
    expect(built.config.env).toBe('production');
    expect(built.payments.webhookSecret).toBe('whsec_' + 'a'.repeat(32));
    await built.ctx.db.end();
  });
});

describe('CORS with credentials', () => {
  it('preflight from the configured origin: Access-Control-Allow-Credentials=true, concrete origin (never *), allows X-CSRF-Token, Idempotency-Key, Content-Type, Authorization and DELETE', async () => {
    h = await createHarness({ env: { CORS_ORIGIN: ORIGIN } });
    const r = await h.app.inject({ method: 'OPTIONS', url: '/v1/checkout', headers: { origin: ORIGIN, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-csrf-token,idempotency-key,authorization' } });
    expect(r.statusCode).toBeLessThan(300);
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(r.headers['access-control-allow-credentials']).toBe('true');
    const allowed = String(r.headers['access-control-allow-headers']).toLowerCase();
    for (const hd of ['content-type', 'x-csrf-token', 'idempotency-key', 'authorization']) expect(allowed).toContain(hd);
    expect(String(r.headers['access-control-allow-methods'])).toContain('DELETE');
    const get = await h.app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { origin: ORIGIN } });
    expect(get.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(get.headers['access-control-allow-credentials']).toBe('true');
  });
  it('foreign origin gets no Allow-Origin; CORS_ORIGIN must be concrete origins (wildcard, path, trailing slash, empty rejected by config)', async () => {
    h = await createHarness({ env: { CORS_ORIGIN: ORIGIN } });
    const r = await h.app.inject({ method: 'GET', url: '/v1/auth/csrf', headers: { origin: 'https://evil.example' } });
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
    const env = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
    for (const bad of ['*', 'https://app.example.com/', 'https://app.example.com/path', '', 'app.example.com', 'https://a.example.com,*']) expect(() => loadConfig({ ...env, CORS_ORIGIN: bad }), bad).toThrow(/CORS_ORIGIN/);
    expect(loadConfig({ ...env, CORS_ORIGIN: 'https://a.example.com, http://localhost:5173' }).corsOrigin).toContain('localhost:5173');
  });
});

describe('cookie helpers and contract', () => {
  it('parseCookies / serializeCookie / csrfMatches (constant-time wrapper, rejects non-strings and malformed)', () => {
    expect(parseCookies('a=1; gh_session=abc.def; gh_csrf="xyz"; bad; =x')).toEqual({ a: '1', gh_session: 'abc.def', gh_csrf: 'xyz' });
    expect(parseCookies('a=1; a=2')).toEqual({ a: '1' });
    expect(parseCookies(undefined)).toEqual({});
    expect(serializeCookie('n', 'v', { maxAgeSec: 10.7, httpOnly: true, secure: true })).toBe('n=v; Max-Age=10; Path=/; SameSite=Lax; HttpOnly; Secure');
    expect(serializeCookie('n', 'v', { maxAgeSec: -5, httpOnly: false, secure: false })).toBe('n=v; Max-Age=0; Path=/; SameSite=Lax');
    expect(serializeCookie('gh_session', 't', { maxAgeSec: 1, httpOnly: true, secure: true })).not.toMatch(/Domain=/i);
    expect(serializeCookie('gh_csrf', 't', { maxAgeSec: 1, httpOnly: false, secure: false })).not.toMatch(/Domain=/i);
    const t = 'a'.repeat(43);
    expect(csrfMatches(t, t)).toBe(true);
    expect(csrfMatches(t, 'b'.repeat(43))).toBe(false);
    expect(csrfMatches(undefined, t)).toBe(false);
    expect(csrfMatches(t, undefined)).toBe(false);
    expect(csrfMatches(['x'] as any, t)).toBe(false);
    expect(csrfMatches('short', 'short')).toBe(false);
  });
  it('openapi: cookieAuth scheme, CsrfToken header on every mutating authenticated op, /auth/csrf, csrf_invalid + 403 declared, Session schema; every cookie-authenticated mutating route is declared with 403', () => {
    expect(spec.components.securitySchemes.cookieAuth).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'gh_session' });
    expect(spec.components.securitySchemes.bearer).toBeDefined();
    expect(spec.paths['/v1/auth/csrf'].get.responses['200']).toBeDefined();
    expect(spec.paths['/v1/auth/csrf'].get.security ?? []).toEqual([]);
    expect(spec.components.parameters.CsrfToken).toMatchObject({ name: 'X-CSRF-Token', in: 'header' });
    expect(spec.components.schemas.Problem.properties.code.description).toContain('csrf_invalid');
    let n = 0;
    for (const [path, item] of Object.entries<any>(spec.paths)) for (const [m, op] of Object.entries<any>(item)) {
      if (!['post', 'put', 'patch', 'delete'].includes(m)) continue;
      const usesCookie = JSON.stringify(op.security ?? []).includes('cookieAuth');
      if (!usesCookie) { expect(JSON.stringify(op.parameters ?? []), `${m} ${path}`).not.toContain('CsrfToken'); continue; }
      n++;
      expect(JSON.stringify(op.parameters), `${m} ${path}`).toContain('CsrfToken');
      expect(Object.keys(op.responses), `${m} ${path}`).toContain('403');
    }
    expect(n).toBeGreaterThanOrEqual(10);
    expect(spec.components.schemas.Session.required).toEqual(['tokenType', 'expiresAt']);
    expect(spec.components.schemas.Session.properties.tokenType.enum).toEqual(['Bearer', 'cookie']);
    for (const p of ['/v1/signup', '/v1/auth/login', '/v1/auth/magic-link/verify', '/v1/admin/login']) expect(JSON.stringify(spec.paths[p].post.responses)).toContain('SetSessionCookie');
    expect(JSON.stringify(spec.paths['/v1/auth/logout'].post.responses['204'])).toContain('ClearCookies');
  });
});

describe('staging na fake\'ach: symulacja płatności (src/dev-pay.ts, scripts/staging-pay.ts)', () => {
  it('buildPaymentEvents + signWebhook przechodzą trasą /v1/webhooks/stripe i aktywują subskrypcję; zły sekret => 400; cały pakiet nie zawiera sekretów', async () => {
    h = await createHarness();
    const o = await placeOrder(h);
    const secret = h.payments.webhookSecret;
    const evs = buildPaymentEvents({ subscriptionId: o.subscriptionId, amountMinor: 349, currency: 'EUR', now: h.clock.now() });
    expect(evs.map((e: any) => e.type)).toEqual(['checkout.session.completed', 'invoice.paid']);
    for (const ev of evs) {
      const body = JSON.stringify(ev);
      const bad = await h.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': signWebhook('whsec_wrong', body, Math.floor(h.clock.now().getTime() / 1000)) }, payload: body });
      expect(bad.statusCode).toBe(400);
      const ok = await h.app.inject({ method: 'POST', url: '/v1/webhooks/stripe', headers: { 'content-type': 'application/json', 'stripe-signature': signWebhook(secret, body, Math.floor(h.clock.now().getTime() / 1000)) }, payload: body });
      expect(ok.statusCode).toBe(200);
    }
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('active');
    expect(StripeFixtures).toBeDefined();
  });
  it('pakiet deploy/staging: obrazy przypięte (bez latest), brak sekretów w .env.staging.example, nginx blokuje webhooki, Dockerfile kopiuje migracje do dist/migrations i działa jako nie-root', () => {
    const d = (f: string) => readFileSync(new URL(`../../deploy/staging/${f}`, import.meta.url), 'utf8');
    const compose = d('docker-compose.yml'), env = d('.env.staging.example'), docker = d('Dockerfile'), nginx = d('nginx.conf');
    expect(compose).not.toMatch(/:latest\b/);
    expect(docker).not.toMatch(/:latest\b/);
    for (const m of compose.matchAll(/^\s+image:\s+(\S+)/gm)) if (!m[1]!.startsWith('glucohost-backend:')) expect(m[1], m[1]).toMatch(/:[0-9][^@]*@sha256:[0-9a-f]{64}$/);
    expect(docker).toMatch(/COPY --chown=node:node migrations \.\/dist\/migrations/);
    expect(docker).toMatch(/^USER node$/m);
    expect(docker).toMatch(/npm ci --omit=dev/);
    expect(readFileSync(new URL('../../Dockerfile', import.meta.url), 'utf8')).toMatch(/COPY migrations \.\/dist\/migrations/);
    for (const k of ['POSTGRES_PASSWORD', 'JWT_SECRET', 'ENCRYPTION_KEY', 'STRIPE_WEBHOOK_SECRET', 'REDIS_PASSWORD', 'MONGO_INITDB_ROOT_PASSWORD']) expect(env).toMatch(new RegExp(`^${k}=CHANGE_ME$`, 'm'));
    expect(env).not.toMatch(/sk_(test|live)_[A-Za-z0-9]|whsec_[A-Za-z0-9]{8,}/);
    expect(env).toMatch(/^COOKIE_SECURE=false$/m);
    expect(env).toMatch(/^NODE_ENV=production$/m);
    expect(env).toMatch(/^CORS_ORIGIN=http:\/\/192\.168\.68\.140:\d+$/m);
    for (const k of ['SESSION_BEARER_ENABLED', 'RETENTION_DAYS', 'DELETION_WARNING_DAYS', 'PAYMENT_METHODS']) expect(env).toMatch(new RegExp(`^${k}=`, 'm'));
    expect(compose.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')).not.toMatch(/docker\.sock/); // żadnego montowania socketu Dockera (komentarze pomijamy)
    expect(compose).toMatch(/internal: true/);
    expect(nginx).toMatch(/location \/v1\/webhooks \{\s+return 404;/); // poza POST /v1/webhooks/stripe (test/integration/nginx-webhook.test.ts)
    expect(nginx).toMatch(/proxy_set_header X-Forwarded-Proto/);
    // wszystkie zmienne z .env.staging.example, które config backendu zna, przechodzą walidację (z podstawionymi sekretami)
    const vals: Record<string, string> = { POSTGRES_PASSWORD: 'a'.repeat(48), JWT_SECRET: 'j'.repeat(48), ENCRYPTION_KEY: generateKeyB64(), STRIPE_WEBHOOK_SECRET: 'whsec_' + 'b'.repeat(64) };
    const parsed: Record<string, string> = {};
    // dotenv semantics: an unquoted value ends at ` #` (inline comment); the RATE_LIMIT_* numbers would otherwise parse as NaN
    for (const line of env.split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(line); if (m) parsed[m[1]!] = vals[m[1]!] ?? m[2]!.replace(/\s+#.*$/, '').trim(); }
    const cfg = loadConfig({ ...parsed, DATABASE_URL: 'postgres://x' });
    expect(cfg).toMatchObject({ env: 'production', cookieSecure: false, sessionBearerEnabled: false, allowFakesInProduction: true, devFakes: true, retentionDays: 60, deletionWarningDays: 14 });
    expect(cfg.paymentMethods.map((x) => x.method)).toEqual(['card', 'blik', 'p24', 'sepa_debit']);
  });
});
