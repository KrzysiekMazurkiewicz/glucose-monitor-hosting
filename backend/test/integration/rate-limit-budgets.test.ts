import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from '../helpers/harness.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';

/* P4: budżety limitu żądań – klucz per sesja dla zalogowanych, publiczne GET poza budżetem użytkownika, ostre logowanie, metryka 429 */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

// TRUST_PROXY=127.0.0.1/32: inject() łączy się z 127.0.0.1, więc X-Forwarded-For wyznacza adres klienta
const env = (o: Record<string, string> = {}) => ({ TRUST_PROXY: '127.0.0.1/32', ...o });
const IP = { 'x-forwarded-for': '203.0.113.7' };

const PAGES = [
  '/v1/me', '/v1/me/subscription', '/v1/me/glucose', '/v1/me/journal', '/v1/me/reports/summary', '/v1/me/meals', '/v1/me/alerts', '/v1/me/alerts/history',
  '/v1/me/shifts', '/v1/me/share', '/v1/me/school', '/v1/me/therapy', '/v1/me/meds', '/v1/me/ice', '/v1/me/modes', '/v1/me/sources', '/v1/me/gear',
  '/v1/me/backups', '/v1/me/onboarding', '/v1/me/aaps/builds',
];

async function makeAdmin(hh: Harness) {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await hh.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, hh.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return res.json.session.token as string;
}

describe('budżety limitu żądań (P4)', () => {
  it('20 podstron × 3 w minucie z jednej sesji: ani jednego 429 przy domyślnych budżetach', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_READ_MAX: '600', RATE_LIMIT_WRITE_MAX: '60', RATE_LIMIT_MAX: '120' }) });
    const u = await h.signup();
    const statuses = new Set<number>();
    for (let round = 0; round < 3; round++) {
      for (const p of PAGES) {
        // każda „podstrona” to kilka zapytań panelu: strona + dwa wspólne (sesja, status instancji)
        for (const path of [p, '/v1/me', '/v1/me/subscription']) statuses.add((await h.api('GET', path, { token: u.token, headers: IP })).status);
      }
    }
    expect([...statuses]).not.toContain(429); // 180 żądań z jednej sesji w jednym oknie
  });

  it('klucz per sesja: druga osoba za tym samym IP ma własny budżet; wyczerpany budżet daje 429 z Retry-After i retryAfterSeconds', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_READ_MAX: '5', RATE_LIMIT_MAX: '1000' }) });
    const a = await h.signup();
    const b = await h.signup();
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await h.api('GET', '/v1/me', { token: a.token, headers: IP })).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    const limited = await h.api('GET', '/v1/me', { token: a.token, headers: IP });
    expect(limited.status).toBe(429);
    expect(limited.json.code).toBe('rate_limited');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.json.retryAfterSeconds).toBe(Number(limited.headers['retry-after']));
    expect((await h.api('GET', '/v1/me', { token: b.token, headers: IP })).status).toBe(200); // ta sama rodzina, inny budżet
  });

  it('publiczne GET z cache nie liczą się do budżetu użytkownika ani do limitu anonimowego; inne anonimowe żądania nadal per IP', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW: '1 minute', RATE_LIMIT_PUBLIC_IP_MAX: '1000', RATE_LIMIT_READ_MAX: '3' }) });
    const u = await h.signup();
    for (let i = 0; i < 20; i++) {
      for (const p of ['/v1/plans', '/v1/billing/capabilities', '/v1/status', '/v1/version']) {
        const anon = await h.api('GET', p, { headers: IP });
        expect(anon.status, p).toBe(200);
        const withSession = await h.api('GET', p, { token: u.token, headers: IP });
        expect(withSession.status, p).toBe(200);
      }
    }
    expect((await h.api('GET', '/v1/plans', { headers: IP })).headers['cache-control']).toBe('public, max-age=300');
    expect((await h.api('GET', '/v1/billing/capabilities', { headers: IP })).headers['cache-control']).toBe('public, max-age=300');
    // anonimowe GET spoza listy publicznej: stary limit per IP (3/min)
    const csrf: number[] = [];
    for (let i = 0; i < 4; i++) csrf.push((await h.api('GET', '/v1/auth/csrf', { headers: IP })).status);
    expect(csrf).toEqual([200, 200, 200, 429]);
    // sesja po 80 publicznych GET nadal ma pełny budżet odczytów (3)
    expect((await h.api('GET', '/v1/me', { token: u.token, headers: IP })).status).toBe(200);
  });

  it('zapisy mają osobny, mniejszy budżet niż odczyty (liczy się każda próba, także odrzucona walidacją)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_WRITE_MAX: '3', RATE_LIMIT_READ_MAX: '100' }) });
    const u = await h.signup();
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await h.api('PUT', '/v1/me/instance/preferences', { token: u.token, headers: IP, body: {} })).status);
    expect(codes.slice(0, 3).every((c) => c !== 429)).toBe(true);
    expect(codes[3]).toBe(429);
    expect((await h.api('GET', '/v1/me', { token: u.token, headers: IP })).status).toBe(200); // odczyty nietknięte
  });

  it('15 nieudanych logowań z jednego IP w oknie: 429 (ostry limit 10 w RATE_LIMIT_STRICT_WINDOW), udane logowanie innego konta z innego IP działa', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '10', RATE_LIMIT_STRICT_WINDOW: '15 minutes', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100', RATE_LIMIT_MAX: '1000' }) });
    const codes: number[] = [];
    for (let i = 0; i < 15; i++) codes.push((await h.api('POST', '/v1/auth/login', { headers: IP, body: { email: `nobody${i}@example.test`, password: 'wrong-password-123' } })).status);
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10).every((c) => c === 429)).toBe(true);
    const u = await h.signup();
    expect((await h.api('GET', '/v1/me', { token: u.token, headers: { 'x-forwarded-for': '198.51.100.9' } })).status).toBe(200);
  });

  it('ostry limit logowania liczy per IP także z wymyślonym cookie sesji i wymyślonym Bearerem: każde żądanie z innym tokenem nie dostaje własnego licznika', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_STRICT_WINDOW: '15 minutes', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100', RATE_LIMIT_MAX: '1000', RATE_LIMIT_WRITE_MAX: '1000' }) });
    // budgetKey daje każdemu takiemu żądaniu klucz sesji (write:s:<hash>); tokenu nikt tu nie sprawdza, więc przed poprawką KAŻDE próba miała własny licznik i limit nie działał
    const attempt = async (ip: string, i: number, how: 'cookie' | 'bearer') => (await h!.api('POST', '/v1/auth/login', {
      headers: { 'x-forwarded-for': ip, ...(how === 'cookie' ? { cookie: `gh_session=forged-${i}` } : { authorization: `Bearer forged-${i}` }) },
      body: { email: `nobody${i}@example.test`, password: 'wrong-password-123' },
    })).status;
    const byCookie: number[] = []; const byBearer: number[] = []; const plain: number[] = [];
    for (let i = 0; i < 6; i++) byCookie.push(await attempt('203.0.113.21', i, 'cookie'));
    for (let i = 0; i < 6; i++) byBearer.push(await attempt('203.0.113.22', i, 'bearer'));
    for (let i = 0; i < 6; i++) plain.push((await h.api('POST', '/v1/auth/login', { headers: { 'x-forwarded-for': '203.0.113.23' }, body: { email: `nobody${i}@example.test`, password: 'wrong-password-123' } })).status);
    expect(byCookie).toEqual([401, 401, 401, 429, 429, 429]);
    expect(byBearer).toEqual([401, 401, 401, 429, 429, 429]);
    expect(plain).toEqual(byCookie); // bez tokenu jak dotąd
    // inny adres ma własny licznik, także gdy niesie wymyślony cookie
    expect(await attempt('203.0.113.24', 0, 'cookie')).toBe(401);
  });

  it('przy DOMYŚLNYCH limitach: 11 logowań z jednego IP, każde z innym wymyślonym cookie gh_session, daje 429 na jedenastym; prawdziwa sesja z tego IP ma nadal swój budżet odczytów', async () => {
    // żadnego RATE_LIMIT_* z harnessu (tam 100000): undefined = wartość domyślna configu (RATE_LIMIT_AUTH_MAX 10 w 15 min, RATE_LIMIT_READ_MAX 600 w 5 min, ...)
    const defaults = Object.fromEntries(['RATE_LIMIT_MAX', 'RATE_LIMIT_AUTH_MAX', 'RATE_LIMIT_READ_MAX', 'RATE_LIMIT_WRITE_MAX', 'RATE_LIMIT_PUBLIC_IP_MAX', 'RATE_LIMIT_LOGIN_ACCOUNT_MAX', 'RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX'].map((k) => [k, undefined]));
    h = await createHarness({ env: { ...env(), ...defaults } });
    expect(h.config.rateLimit).toMatchObject({ authMax: 10, strictWindow: '15 minutes', readMax: 600 });
    const ip = '203.0.113.61';
    const codes: number[] = [];
    // różne e-maile: limit per konto (też 10) nie wchodzi w grę, liczy się tylko ostry limit per IP
    for (let i = 0; i < 11; i++) {
      codes.push((await h.api('POST', '/v1/auth/login', { headers: { 'x-forwarded-for': ip, cookie: `gh_session=forged-${randomUUID()}` }, body: { email: `nobody${i}@example.test`, password: 'wrong-password-123' } })).status);
    }
    expect(codes).toEqual([...Array(10).fill(401), 429]);
    // ten sam adres, prawdziwe cookie sesji: odczyt liczy się w budżecie tej sesji (600), nie w ostrym limicie logowania tego IP
    const u = await h.signup();
    const me = await h.api('GET', '/v1/me', { headers: { 'x-forwarded-for': ip, cookie: `gh_session=${u.token}` } });
    expect(me.status).toBe(200);
    expect(me.headers['x-ratelimit-limit']).toBe('600');
  });

  it('te same zasady dla rejestracji, magic linku, jego potwierdzenia i logowania admina: wymyślone cookie nie daje własnego licznika', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '2', RATE_LIMIT_STRICT_WINDOW: '15 minutes', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100', RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '100', RATE_LIMIT_MAX: '1000', RATE_LIMIT_WRITE_MAX: '1000' }) });
    const routes: Array<{ url: string; body: (i: number) => unknown; ip: string }> = [
      { url: '/v1/signup', body: () => ({}), ip: '203.0.113.31' },
      { url: '/v1/auth/magic-link', body: (i) => ({ email: `nobody${i}@example.test` }), ip: '203.0.113.32' },
      { url: '/v1/auth/magic-link/verify', body: (i) => ({ token: `forged-link-token-${i}-0123456789abcdef` }), ip: '203.0.113.33' },
      { url: '/v1/admin/login', body: (i) => ({ email: `nobody${i}@example.test`, password: 'wrong-password-123', totp: '000000' }), ip: '203.0.113.34' },
    ];
    for (const r of routes) {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await h.api('POST', r.url, { headers: { 'x-forwarded-for': r.ip, cookie: `gh_session=forged-${i}` }, body: r.body(i) })).status);
      expect(codes.slice(0, 2).every((c) => c !== 429), `${r.url} ${codes}`).toBe(true);
      expect(codes.slice(2), `${r.url} ${codes}`).toEqual([429, 429]);
    }
  });

  it('publiczne trasy z własnym limitem bez sesji (lista oczekujących) też liczą per IP przy wymyślonym cookie', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAX: '1000', RATE_LIMIT_WRITE_MAX: '1000' }) });
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await h.api('POST', '/v1/waitlist', { headers: { 'x-forwarded-for': '203.0.113.41', cookie: `gh_session=forged-${i}` }, body: { email: `wait${i}@example.test`, country: 'US' } })).status);
    expect(codes.slice(0, 5).every((c) => c !== 429), `${codes}`).toBe(true); // /v1/waitlist: 5 na minutę
    expect(codes.slice(5)).toEqual([429, 429]);
  });

  it('akcja z alarmu po tokenie (POST /v1/alerts/act, bez sesji) też liczy per IP przy wymyślonym cookie: 30 na minutę nie do obejścia zmianą cookie', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAX: '1000', RATE_LIMIT_WRITE_MAX: '1000' }) });
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await h.api('POST', '/v1/alerts/act', { headers: { 'x-forwarded-for': '203.0.113.51', cookie: `gh_session=forged-${i}` }, body: { token: `forged-token-${i}`, action: 'ack' } })).status);
    expect(codes.slice(0, 30).every((c) => c !== 429), `${codes}`).toBe(true);
    expect(codes.slice(30)).toEqual([429, 429]);
  });

  it('checkout i build AAPS mają ostry limit per sesja, niezależny od budżetu zapisów', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '2', RATE_LIMIT_STRICT_WINDOW: '15 minutes', RATE_LIMIT_WRITE_MAX: '100' }) });
    const u = await h.signup();
    const codes: number[] = [];
    for (let i = 0; i < 3; i++) codes.push((await h.api('POST', '/v1/checkout', { token: u.token, headers: IP, body: {} })).status);
    expect(codes[0]).not.toBe(429);
    expect(codes[1]).not.toBe(429);
    expect(codes[2]).toBe(429);
    const builds: number[] = [];
    for (let i = 0; i < 3; i++) builds.push((await h.api('POST', '/v1/me/aaps/builds', { token: u.token, headers: IP, body: {} })).status);
    expect(builds[2]).toBe(429);
    expect((await h.api('PUT', '/v1/me/instance/preferences', { token: u.token, headers: IP, body: {} })).status).not.toBe(429);
  });

  it('GET /v1/admin/rate-limits: odpowiedzi 429 per wzorzec trasy z ostatniej godziny, tylko dla admina z 2FA', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_READ_MAX: '2', RATE_LIMIT_MAX: '1000' }) });
    const u = await h.signup();
    // Osobna sesja = osobny budżet odczytów: sesja `u` jest po pętli niżej wyczerpana (max 2), a limiter działa przed sprawdzeniem
    // uprawnień, więc zapytanie o /v1/admin/rate-limits tą samą sesją dałoby 429 zamiast 403.
    const other = await h.signup();
    for (let i = 0; i < 5; i++) await h.api('GET', '/v1/me/glucose', { token: u.token, headers: IP });
    expect((await h.api('GET', '/v1/admin/rate-limits', { token: other.token })).status).toBe(403);
    const admin = await makeAdmin(h);
    const r = await h.api('GET', '/v1/admin/rate-limits', { token: admin });
    expect(r.status).toBe(200);
    expect(r.json.windowMinutes).toBe(60);
    expect(r.json.items).toEqual([{ method: 'GET', route: '/v1/me/glucose', count: 3 }]);
    h.clock.advanceDays(1);
  });
});

describe('klucz limitu tylko ze zweryfikowanej sesji (AUD-011) i IPv6 jako /64 (AUD-053)', () => {
  // tryb produkcyjny: SESSION_BEARER_ENABLED nieustawione = tylko cookie (harness domyślnie włącza Bearer)
  const cookieMode = (o: Record<string, string> = {}) => ({ ...env(o), SESSION_BEARER_ENABLED: undefined });
  const CSRF = 'c'.repeat(43);

  it('SESSION_BEARER_ENABLED=false: ważne cookie + CSRF i co żądanie inny Bearer – jeden budżet zapisów tej sesji, czwarty zapis = 429', async () => {
    h = await createHarness({ env: cookieMode({ RATE_LIMIT_WRITE_MAX: '3', RATE_LIMIT_MAX: '1000' }) });
    const u = await h.signup();
    const cookie = `gh_session=${await h.tokenFor(u.accountId)}; gh_csrf=${CSRF}`;
    const codes: number[] = [];
    for (let i = 1; i <= 4; i++) {
      codes.push((await h.api('PUT', '/v1/me/instance/preferences', { headers: { ...IP, cookie, 'x-csrf-token': CSRF, authorization: `Bearer x${i}` }, body: {} })).status);
    }
    expect(codes.slice(0, 3).every((c) => c !== 429), `${codes}`).toBe(true);
    expect(codes[3]).toBe(429);
  });

  it('wymyślone cookie gh_session (co żądanie inne) na trasie bez własnego limitu liczy się per IP: czwarte GET /v1/auth/csrf = 429', async () => {
    h = await createHarness({ env: cookieMode({ RATE_LIMIT_MAX: '3', RATE_LIMIT_WINDOW: '1 minute', RATE_LIMIT_READ_MAX: '1000' }) });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await h.api('GET', '/v1/auth/csrf', { headers: { 'x-forwarded-for': '203.0.113.71', cookie: `gh_session=forged-${randomUUID()}` } })).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    expect((await h.api('GET', '/v1/auth/csrf', { headers: { 'x-forwarded-for': '203.0.113.72', cookie: `gh_session=forged-${randomUUID()}` } })).status).toBe(200);
  });

  it('SESSION_BEARER_ENABLED=true: wymyślone Bearery liczą się per IP, prawdziwa sesja z tego IP ma swój budżet', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAX: '3', RATE_LIMIT_READ_MAX: '1000' }) });
    const codes: number[] = [];
    for (let i = 0; i < 4; i++) codes.push((await h.api('GET', '/v1/me', { headers: { 'x-forwarded-for': '203.0.113.73', authorization: `Bearer forged-${i}` } })).status);
    expect(codes).toEqual([401, 401, 401, 429]);
    const u = await h.signup();
    const me = await h.api('GET', '/v1/me', { token: u.token, headers: { 'x-forwarded-for': '203.0.113.73' } });
    expect(me.status).toBe(200);
    expect(me.headers['x-ratelimit-limit']).toBe('1000');
  });

  it('adresy jednej /64 dzielą ostry limit logowania, inna /64 ma własny; ::ffff:a.b.c.d liczy się jak a.b.c.d', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_STRICT_WINDOW: '15 minutes', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100', RATE_LIMIT_MAX: '1000' }) });
    const attempt = async (ip: string, i: number) => (await h!.api('POST', '/v1/auth/login', { headers: { 'x-forwarded-for': ip }, body: { email: `nobody${i}@example.test`, password: 'wrong-password-123' } })).status;
    const v6: number[] = [];
    for (let i = 0; i < 4; i++) v6.push(await attempt(`2001:db8:5:6::${i + 1}`, i));
    expect(v6).toEqual([401, 401, 401, 429]);
    expect(await attempt('2001:db8:5:7::1', 9)).toBe(401);
    const v4: number[] = [];
    for (let i = 0; i < 4; i++) v4.push(await attempt(i % 2 ? '::ffff:198.51.100.80' : '198.51.100.80', i));
    expect(v4).toEqual([401, 401, 401, 429]);
  });
});
