import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/api/app.js';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
const extra: FastifyInstance[] = [];
afterEach(async () => {
  for (const a of extra.splice(0)) await a.close();
  await h?.close();
  h = undefined;
});

const PASSWORD = 'correct horse battery';
// TRUST_PROXY=127.0.0.1/32: inject() łączy się z 127.0.0.1, więc X-Forwarded-For wyznacza adres klienta – każda próba z innego IP
const env = (o: Record<string, string> = {}) => ({ TRUST_PROXY: '127.0.0.1/32', RATE_LIMIT_AUTH_MAX: '1000', RATE_LIMIT_MAX: '100000', ...o });
let ipSeq = 0;
const nextIp = () => `198.51.100.${(ipSeq++ % 250) + 1}`;
const login = (hh: Harness, email: string, password = 'wrong-password-123', ip = nextIp()) =>
  hh.api('POST', '/v1/auth/login', { body: { email, password }, headers: { 'x-forwarded-for': ip } });
const adminLogin = (hh: Harness, email: string, ip = nextIp()) =>
  hh.api('POST', '/v1/admin/login', { body: { email, password: 'wrong-password-123', totp: '123456' }, headers: { 'x-forwarded-for': ip } });
const magicLink = (hh: Harness, email: string, ip = nextIp()) => hh.api('POST', '/v1/auth/magic-link', { body: { email }, headers: { 'x-forwarded-for': ip } });
const strip = (r: { status: number; json: any }) => ({ status: r.status, code: r.json?.code, keys: Object.keys(r.json ?? {}).sort() });

const OWNER_PASSWORD = 'owner-password-123';
/** właściciel panelu: admin z TOTP jak po `npm run create-admin`, jeszcze bez logowania (testy same zużywają kroki kodu – anty-replay) */
async function createOwner(hh: Harness) {
  const secret = generateTotpSecret();
  const email = `owner-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await hh.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword(OWNER_PASSWORD)])).rows[0].id as string;
  await hh.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, hh.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  return { email, secret, code: () => totpCode(secret, hh.clock.now()), wrongCode: () => totpCode(secret, new Date(hh.clock.now().getTime() + 10 * 60_000)) };
}
const ownerLogin = (hh: Harness, email: string, password: string, totp: string, ip = nextIp()) =>
  hh.api('POST', '/v1/admin/login', { body: { email, password, totp }, headers: { 'x-forwarded-for': ip } });

describe('limit per konto (P1-9): logowanie, logowanie admina, magic link', () => {
  it('nieudane logowania jednego e-maila z różnych IP: po RATE_LIMIT_LOGIN_ACCOUNT_MAX jest 429 (klient: także dla poprawnego hasła – bez drugiego składnika to jedyna ochrona przed zgadywaniem; wyjściem jest magic link), inne konto działa dalej', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    const victim = await h.signup('victim@example.test');
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await login(h, victim.email)).status);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
    const blocked = await login(h, victim.email, PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.headers['content-type']).toContain('application/problem+json');
    expect(blocked.json.code).toBe('rate_limited');
    expect(Number(blocked.headers['retry-after'])).toBe(blocked.json.retryAfterSeconds);
    expect(blocked.json.retryAfterSeconds).toBeGreaterThan(60); // okno 15 min, nie okno limitu per IP
    // e-mail normalizowany jak w schemacie (wielkość liter, spacje)
    expect((await login(h, '  VICTIM@Example.TEST ')).status).toBe(429);
    const other = await h.signup('other@example.test');
    expect((await login(h, other.email, PASSWORD)).status).toBe(200);
  });

  it('odpowiedzi nie zdradzają, czy konto istnieje: ta sama sekwencja statusów i ten sam kształt 401/429', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '2', RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '2' }) });
    await h.signup('exists@example.test');
    const seq = async (email: string) => {
      const out = [];
      for (let i = 0; i < 4; i++) out.push(strip(await login(h!, email)));
      // magic link liczy się per konto i adres (AUD-054): wszystkie prośby z jednego adresu
      const ip = nextIp();
      for (let i = 0; i < 4; i++) out.push(strip(await magicLink(h!, email, ip)));
      return out;
    };
    const existing = await seq('exists@example.test');
    const missing = await seq('missing@example.test');
    expect(existing).toEqual(missing);
    expect(existing.map((x) => x.status)).toEqual([401, 401, 429, 429, 202, 202, 429, 429]);
  });

  it('udane logowanie nie zużywa limitu (liczą się tylko 401)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '2' }) });
    const u = await h.signup();
    for (let i = 0; i < 6; i++) expect((await login(h, u.email, PASSWORD)).status).toBe(200);
    expect((await login(h, u.email)).status).toBe(401);
    expect((await login(h, u.email, PASSWORD)).status).toBe(200);
  });

  it('logowanie admina ma wspólny licznik z logowaniem klienta: zgadywanie hasła lub kodu TOTP dostaje 429, ale poprawne hasło z ważnym kodem przechodzi (AUD-054)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    for (let i = 0; i < 2; i++) expect((await login(h, 'boss@example.test')).status).toBe(401);
    expect((await adminLogin(h, 'boss@example.test')).status).toBe(401);
    expect((await adminLogin(h, 'boss@example.test')).status).toBe(429);
    expect((await login(h, 'boss@example.test')).status).toBe(429);
    const owner = await createOwner(h);
    for (let i = 0; i < 3; i++) expect((await login(h, owner.email)).status).toBe(401);
    expect((await ownerLogin(h, owner.email, 'wrong-password-123', owner.code())).status).toBe(429);
    expect((await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.wrongCode())).status).toBe(429);
    expect((await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.code())).status).toBe(200);
    expect((await login(h, owner.email)).status).toBe(429); // licznik porażek nadal wyczerpany
  });

  it('magic link: każde żądanie się liczy, per konto i adres; po limicie 429 i mail już nie wychodzi; ten sam e-mail z innego adresu i inny e-mail działają (AUD-054)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '2' }) });
    await h.signup('ml@example.test');
    const count = async () => (await h!.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='magic_link'`)).rows[0].n as number;
    const before = await count();
    const ip = '203.0.113.90';
    expect([(await magicLink(h, 'ml@example.test', ip)).status, (await magicLink(h, 'ml@example.test', ip)).status, (await magicLink(h, 'ml@example.test', ip)).status]).toEqual([202, 202, 429]);
    expect(await count() - before).toBe(2);
    // limit tego e-maila wyczerpany z adresu .90: prośba z innego adresu (właściciel skrzynki) przechodzi i mail wychodzi
    expect((await magicLink(h, 'ml@example.test', '203.0.113.91')).status).toBe(202);
    expect(await count() - before).toBe(3);
    expect((await magicLink(h, 'someone-else@example.test', ip)).status).toBe(202);
  });

  it('okno RATE_LIMIT_ACCOUNT_WINDOW mija i konto znów może się logować; zły body (bez e-maila) nie liczy się do żadnego konta', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '1', RATE_LIMIT_ACCOUNT_WINDOW: '1 second' }) });
    const u = await h.signup();
    expect((await login(h, u.email)).status).toBe(401);
    expect((await login(h, u.email, PASSWORD)).status).toBe(429);
    await new Promise((r) => setTimeout(r, 1200));
    expect((await login(h, u.email, PASSWORD)).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await h.api('POST', '/v1/auth/login', { body: { password: 'x' }, headers: { 'x-forwarded-for': nextIp() } })).status).toBe(422);
  });

  it('AUD-054: 10 błędnych haseł na e-mail właściciela (z różnych IP, przez logowanie klienta i admina), potem poprawne hasło + TOTP → 200 z sesją', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '10' }) });
    const owner = await createOwner(h);
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((i % 2 ? await login(h, owner.email) : await ownerLogin(h, owner.email, 'wrong-password-123', owner.code())).status);
    expect(codes).toEqual(Array(10).fill(401));
    expect((await ownerLogin(h, owner.email, 'wrong-password-123', owner.code())).status).toBe(429); // zgadywanie dalej odrzucane
    const ok = await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.code());
    expect(ok.status).toBe(200);
    expect(ok.json.session.token).toBeTruthy();
    expect((await h.api('GET', '/v1/admin/rate-limits', { token: ok.json.session.token })).status).toBe(200);
  });

  it('przy blokadzie złe hasło i dobre hasło ze złym kodem dostają tę samą odpowiedź 429 (status, nagłówki, treść)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    const owner = await createOwner(h);
    for (let i = 0; i < 3; i++) expect((await login(h, owner.email)).status).toBe(401);
    const shape = (r: { status: number; json: any; headers: Record<string, any> }) => {
      const { retryAfterSeconds, ...body } = r.json;
      const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !['date', 'x-request-id', 'retry-after', 'content-length'].includes(k)));
      return { status: r.status, body, headers, retryAfter: Number(r.headers['retry-after']), retryAfterSeconds };
    };
    const badPassword = shape(await ownerLogin(h, owner.email, 'wrong-password-123', owner.wrongCode()));
    const badCode = shape(await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.wrongCode()));
    const goodPasswordNoCode = shape(await ownerLogin(h, owner.email, OWNER_PASSWORD, '000000'));
    for (const r of [badCode, goodPasswordNoCode]) {
      expect(r.status).toBe(429);
      expect(r.body).toEqual(badPassword.body);
      expect(r.headers).toEqual(badPassword.headers);
      // Retry-After liczony z licznika porażek (te same sekundy co dla złego hasła, ± zaokrąglenie przy przejściu sekundy)
      expect(Math.abs(r.retryAfter - badPassword.retryAfter)).toBeLessThanOrEqual(1);
      expect(r.retryAfterSeconds).toBe(r.retryAfter);
    }
    expect(badPassword.body.code).toBe('rate_limited');
  });

  it('zgadywanie kodu przez kogoś, kto zna hasło, ma własny limit: po RATE_LIMIT_LOGIN_ACCOUNT_MAX złych kodach nawet poprawny kod dostaje 429; złe hasła tego limitu nie ruszają', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    const owner = await createOwner(h);
    // złe hasła od kogoś, kto hasła nie zna: licznik porażek wyczerpany, a właściciel i tak wchodzi
    for (let i = 0; i < 5; i++) await ownerLogin(h, owner.email, 'wrong-password-123', owner.wrongCode());
    expect((await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.code())).status).toBe(200);
    h.clock.advance(30_000); // następny krok TOTP (kod z kroku już użytego jest odrzucany)
    for (let i = 0; i < 3; i++) expect((await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.wrongCode())).status).toBe(429);
    expect((await ownerLogin(h, owner.email, OWNER_PASSWORD, owner.code())).status).toBe(429);
  });

  it('limit per IP działa jak dotąd niezależnie od limitu per konto (różne e-maile z jednego IP)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '3', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '100' }) });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await login(h, `user${i}@example.test`, 'wrong-password-123', '203.0.113.5')).status);
    expect(codes).toEqual([401, 401, 401, 429, 429]);
  });
});

/** Minimalny Redis w pamięci z komendami, które definiuje @fastify/rate-limit (te same reguły co jego skrypty Lua: INCR + PEXPIRE, GET + PTTL). */
function fakeRedis(o: { fail?: boolean } = {}) {
  const data = new Map<string, { n: number; expiresAt: number }>();
  const live = (k: string) => { const e = data.get(k); if (e && e.expiresAt <= Date.now()) { data.delete(k); return undefined; } return e; };
  const r: any = {
    data,
    defineCommand(name: string) {
      if (name === 'rateLimit') r.rateLimit = (key: string, win: number, _max: number, _ce: boolean, _eb: boolean, cb: (e: Error | null, v?: [number, number]) => void) => {
        if (o.fail) return cb(new Error('Connection is closed.'));
        const e = live(key) ?? { n: 0, expiresAt: Date.now() + win };
        e.n++;
        data.set(key, e);
        cb(null, [e.n, e.expiresAt - Date.now()]);
      };
      if (name === 'rateLimitRead') r.rateLimitRead = (key: string, cb: (e: Error | null, v?: [number, number]) => void) => {
        if (o.fail) return cb(new Error('Connection is closed.'));
        const e = live(key);
        cb(null, e ? [e.n, e.expiresAt - Date.now()] : [0, 0]);
      };
    },
  };
  return r;
}

describe('limit żądań w Redisie (P1-9): wspólny licznik dla replik API', () => {
  const inject = (app: FastifyInstance, email: string, ip: string) =>
    app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, payload: JSON.stringify({ email, password: 'wrong-password-123' }) });

  it('dwie repliki z jednym Redisem dzielą limit per IP i per konto; klucze nie zawierają adresu e-mail', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '4', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '3' }) });
    const redis = fakeRedis();
    const a = await buildApp(h.ctx, { rateLimitRedis: redis });
    const b = await buildApp(h.ctx, { rateLimitRedis: redis });
    extra.push(a, b);
    // per IP: 4 żądania na zmianę przez obie repliki, piąte (dowolna replika) = 429
    const ipCodes = [];
    for (let i = 0; i < 5; i++) ipCodes.push((await inject(i % 2 ? b : a, `ip-user${i}@example.test`, '203.0.113.7')).statusCode);
    expect(ipCodes).toEqual([401, 401, 401, 401, 429]);
    // per konto: 3 porażki rozłożone na repliki i różne IP, czwarta próba = 429
    const acctCodes = [];
    for (let i = 0; i < 4; i++) acctCodes.push((await inject(i % 2 ? b : a, 'Shared@Example.test', `192.0.2.${i + 1}`)).statusCode);
    expect(acctCodes).toEqual([401, 401, 401, 429]);
    const keys = [...redis.data.keys()];
    expect(keys.every((k: string) => k.startsWith('gh-rl:'))).toBe(true);
    expect(keys.some((k: string) => k.includes('acct:login:'))).toBe(true);
    expect(keys.join('\n')).not.toMatch(/example\.test|shared/i);
  });

  it('Redis niedostępny: API dalej odpowiada (limit pomijany, fail-open), bez 500', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_AUTH_MAX: '1', RATE_LIMIT_LOGIN_ACCOUNT_MAX: '1' }) });
    const app = await buildApp(h.ctx, { rateLimitRedis: fakeRedis({ fail: true }) });
    extra.push(app);
    for (let i = 0; i < 3; i++) expect((await inject(app, 'down@example.test', '203.0.113.9')).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/v1/plans' })).statusCode).toBe(200);
  });
});
