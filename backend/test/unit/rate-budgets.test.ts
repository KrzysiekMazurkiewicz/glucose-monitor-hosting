import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { budgetKey, budgetMax, budgetWindow, classify, ipKey, keyAddress, RateLimitMetrics, windowMs, type RateBudgets, type SessionCheck } from '../../src/api/rate-budgets.js';
import { FakeClock } from '../../src/domain/time.js';
import { sessionTokenSigned } from '../../src/services/auth.js';

const b: RateBudgets = { anonMax: 120, anonWindow: '1 minute', readMax: 600, writeMax: 60, publicIpMax: 1200, budgetWindow: '5 minutes' };
const req = (method: string, url: string, headers: Record<string, string> = {}, ip = '203.0.113.9') => ({ method, url, headers, ip });

// tokeny sesji jak z issueToken: JWT HS256 z terminem; inny sekret albo termin w przeszłości = token, którego ten serwer nie uzna
const SECRET = 'k'.repeat(48);
const clock = new FakeClock('2026-01-15T10:00:00.000Z');
const nowSec = () => Math.floor(clock.now().getTime() / 1000);
const jwtOf = (sub: string, o: { secret?: string; ttlSec?: number } = {}) =>
  jwt.sign({ sub, tv: 0, role: 'customer', otp: false, iat: nowSec(), exp: nowSec() + (o.ttlSec ?? 12 * 3600) }, o.secret ?? SECRET, { algorithm: 'HS256', noTimestamp: true });
const T1 = jwtOf('acc-1');
const T2 = jwtOf('acc-2');
/** jak w app.ts: źródło tokenu z SESSION_BEARER_ENABLED, podpis sprawdza sessionTokenSigned */
const check = (bearerEnabled = true): SessionCheck => ({ bearerEnabled, signed: (t) => sessionTokenSigned({ config: { jwtSecret: SECRET }, clock }, t) });

describe('klasy budżetu limitu żądań', () => {
  it('publiczne GET z cache to klasa public, także z query i z sesją', () => {
    expect(classify(req('GET', '/v1/plans?currency=PLN'), check())).toBe('public');
    expect(classify(req('GET', '/v1/status', { cookie: `gh_session=${T1}` }), check())).toBe('public');
    expect(classify(req('HEAD', '/v1/version'), check())).toBe('public');
    expect(classify(req('POST', '/v1/plans'), check())).toBe('anon');
  });
  it('bez sesji anon, z podpisanym tokenem w cookie albo Bearer read/write wg metody', () => {
    expect(classify(req('GET', '/v1/auth/csrf'), check())).toBe('anon');
    expect(classify(req('GET', '/v1/me', { cookie: `gh_csrf=x; gh_session=${T1}` }), check())).toBe('read');
    expect(classify(req('GET', '/v1/me', { authorization: `Bearer ${T1}` }), check())).toBe('read');
    expect(classify(req('PUT', '/v1/me/alerts', { authorization: `bearer ${T1}` }), check())).toBe('write');
    expect(classify(req('POST', '/v1/me/cancel', { cookie: 'gh_session=' }), check())).toBe('anon');
  });
  it('klucz: hash sesji dla read/write (ten sam token = ten sam klucz, inny token = inny), IP dla public/anon', () => {
    const a = budgetKey(req('GET', '/v1/me', { authorization: `Bearer ${T1}` }), check());
    const a2 = budgetKey(req('GET', '/v1/me/glucose', { cookie: `gh_session=${T1}` }, '198.51.100.1'), check());
    const c = budgetKey(req('GET', '/v1/me', { authorization: `Bearer ${T2}` }), check());
    expect(a).toBe(a2);
    expect(a).not.toBe(c);
    expect(a).not.toContain(T1);
    expect(a.startsWith('read:s:')).toBe(true);
    expect(budgetKey(req('POST', '/v1/me/cancel', { authorization: `Bearer ${T1}` }), check()).startsWith('write:s:')).toBe(true);
    expect(budgetKey(req('GET', '/v1/plans'), check())).toBe('public:ip:203.0.113.9');
    expect(budgetKey(req('GET', '/v1/auth/csrf'), check())).toBe('anon:ip:203.0.113.9');
  });
  it('max i okno zależą od klasy w kluczu', () => {
    expect(budgetMax(b, 'public:ip:1.2.3.4')).toBe(1200);
    expect(budgetMax(b, 'read:s:abc')).toBe(600);
    expect(budgetMax(b, 'write:s:abc')).toBe(60);
    expect(budgetMax(b, 'anon:ip:1.2.3.4')).toBe(120);
    expect(budgetWindow(b, 'anon:ip:1.2.3.4')).toBe(60_000);
    expect(budgetWindow(b, 'read:s:abc')).toBe(300_000);
    expect(windowMs('15 minutes')).toBe(900_000);
    expect(windowMs('90 seconds')).toBe(90_000);
    expect(windowMs('2 hours')).toBe(7_200_000);
    expect(windowMs(1500)).toBe(1500);
    expect(() => windowMs('soon')).toThrow(/invalid time window/);
  });
});

describe('metryka 429 per trasa (ostatnia godzina)', () => {
  it('sumuje koszyki minutowe, zapomina starsze niż okno, sortuje malejąco', async () => {
    let t = Date.UTC(2026, 9, 5, 12, 0, 0);
    const m = new RateLimitMetrics({ now: () => t });
    m.record('GET', '/v1/me/glucose');
    m.record('GET', '/v1/me/glucose');
    m.record('POST', '/v1/checkout');
    t += 30 * 60_000;
    m.record('GET', '/v1/me/glucose');
    expect(await m.snapshot()).toEqual([
      { method: 'GET', route: '/v1/me/glucose', count: 3 },
      { method: 'POST', route: '/v1/checkout', count: 1 },
    ]);
    t += 31 * 60_000; // pierwsze koszyki mają już > 60 min
    expect(await m.snapshot()).toEqual([{ method: 'GET', route: '/v1/me/glucose', count: 1 }]);
    expect(m.windowMinutes).toBe(60);
  });
  it('Redis: HINCRBY w koszyku minutowym z TTL, snapshot z HGETALL; błąd Redisa = dane z pamięci', async () => {
    const h = new Map<string, Record<string, string>>();
    const calls: string[] = [];
    const redis: any = {
      hincrby: async (k: string, f: string, n: number) => { calls.push(`hincrby ${k}`); const o = h.get(k) ?? {}; o[f] = String((Number(o[f]) || 0) + n); h.set(k, o); return 1; },
      expire: async (k: string, s: number) => { calls.push(`expire ${k} ${s}`); return 1; },
      hgetall: async (k: string) => h.get(k) ?? {},
    };
    const t = Date.UTC(2026, 9, 5, 12, 0, 0);
    const m = new RateLimitMetrics({ redis, now: () => t });
    m.record('GET', '/v1/me');
    await new Promise((r) => setTimeout(r, 0));
    const minute = Math.floor(t / 60_000);
    expect(calls).toEqual([`hincrby gh-rl:429:${minute}`, `expire gh-rl:429:${minute} ${62 * 60}`]);
    expect(await m.snapshot()).toEqual([{ method: 'GET', route: '/v1/me', count: 1 }]);
    redis.hgetall = async () => { throw new Error('down'); };
    expect(await m.snapshot()).toEqual([{ method: 'GET', route: '/v1/me', count: 1 }]);
  });
});

describe('klucz per IP dla tras bez sesji (ipKey)', () => {
  it('zależy tylko od adresu: cookie sesji i nagłówek Bearer go nie zmieniają, a klucz uczciwego klienta bez tokenu jest taki sam jak z budgetKey', () => {
    const plain = req('POST', '/v1/auth/login', {}, '203.0.113.9');
    expect(ipKey(plain)).toBe('anon:ip:203.0.113.9');
    expect(ipKey(req('POST', '/v1/auth/login', { cookie: 'gh_session=forged-1' }, '203.0.113.9'))).toBe(ipKey(plain));
    expect(ipKey(req('POST', '/v1/auth/login', { authorization: 'Bearer forged-2' }, '203.0.113.9'))).toBe(ipKey(plain));
    expect(ipKey(req('POST', '/v1/auth/login', { cookie: `gh_session=${T1}` }, '203.0.113.9'))).toBe(ipKey(plain));
    expect(ipKey(req('POST', '/v1/auth/login', {}, '203.0.113.10'))).not.toBe(ipKey(plain));
    expect(ipKey(plain)).toBe(budgetKey(plain, check()));
  });
  it('wymyślony token nie daje własnego klucza sesji także w budgetKey: każde takie żądanie ma klucz IP (AUD-011)', () => {
    const k = (cookie: string) => budgetKey(req('POST', '/v1/auth/login', { cookie }, '203.0.113.9'), check());
    expect(k('gh_session=forged-1')).toBe(k('gh_session=forged-2'));
    expect(k('gh_session=forged-1')).toBe('anon:ip:203.0.113.9');
  });
});

describe('klucz sesji tylko ze zweryfikowanego tokenu (AUD-011)', () => {
  it('Bearer x1..x100 przy SESSION_BEARER_ENABLED=false → jeden licznik per IP', () => {
    const keys = new Set<string>();
    for (let i = 1; i <= 100; i++) keys.add(budgetKey(req('PUT', '/v1/me/data-source', { authorization: `Bearer x${i}` }), check(false)));
    expect([...keys]).toEqual(['anon:ip:203.0.113.9']);
    // zalogowany klient z ważnym cookie i co żądanie innym Bearerem: Authorization nie liczy się (jak w resolvePrincipal), jeden licznik jego sesji
    const withCookie = new Set<string>();
    for (let i = 1; i <= 100; i++) withCookie.add(budgetKey(req('PUT', '/v1/me/data-source', { cookie: `gh_session=${T1}`, authorization: `Bearer x${i}` }), check(false)));
    expect([...withCookie]).toEqual([budgetKey(req('PUT', '/v1/me/data-source', { cookie: `gh_session=${T1}` }), check(false))]);
    expect([...withCookie][0]).toMatch(/^write:s:/);
    // podpisany token w nagłówku przy wyłączonym Bearerze też się nie liczy: uwierzytelnienie by go zignorowało
    expect(budgetKey(req('GET', '/v1/me', { authorization: `Bearer ${T1}` }), check(false))).toBe('anon:ip:203.0.113.9');
  });
  it('przy SESSION_BEARER_ENABLED=true: wymyślone Bearery x1..x100 → jeden licznik per IP, podpisany → klucz sesji', () => {
    const keys = new Set<string>();
    for (let i = 1; i <= 100; i++) keys.add(budgetKey(req('POST', '/v1/checkout', { authorization: `Bearer x${i}` }), check(true)));
    expect([...keys]).toEqual(['anon:ip:203.0.113.9']);
    expect(budgetKey(req('POST', '/v1/checkout', { authorization: `Bearer ${T1}` }), check(true))).toMatch(/^write:s:/);
  });
  it('cookie z fałszywym podpisem → klucz IP (inny sekret, alg none, po terminie, śmieci)', () => {
    const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'acc-1', tv: 0, role: 'customer', exp: nowSec() + 3600 })).toString('base64url');
    const forged = [jwtOf('acc-1', { secret: 'z'.repeat(48) }), `${header}.${body}.`, jwtOf('acc-1', { ttlSec: -60 }), 'forged-cookie', `${T1}x`];
    for (const t of forged) {
      expect(budgetKey(req('GET', '/v1/me', { cookie: `gh_session=${t}` }), check(false)), t).toBe('anon:ip:203.0.113.9');
      expect(budgetKey(req('POST', '/v1/me/cancel', { cookie: `gh_session=${t}` }), check(false)), t).toBe('anon:ip:203.0.113.9');
    }
  });
  it('ważne cookie → klucz sesji (odczyt i zapis osobno, bez tokenu w kluczu)', () => {
    const r = budgetKey(req('GET', '/v1/me', { cookie: `gh_session=${T1}` }), check(false));
    const w = budgetKey(req('POST', '/v1/me/cancel', { cookie: `gh_session=${T1}` }), check(false));
    expect(r).toMatch(/^read:s:[0-9a-f]{32}$/);
    expect(w).toMatch(/^write:s:[0-9a-f]{32}$/);
    expect(r.slice('read:'.length)).toBe(w.slice('write:'.length));
    expect(budgetKey(req('GET', '/v1/me', { cookie: `gh_session=${T2}` }), check(false))).not.toBe(r);
  });
});

describe('adres w kluczu: IPv6 jako prefiks /64, IPv4 zapisane w IPv6 jako IPv4 (AUD-053)', () => {
  const at = (ip: string) => req('POST', '/v1/auth/login', {}, ip);
  it('2001:db8::1 i 2001:db8::2 → ten sam klucz; inna /64 → inny', () => {
    expect(ipKey(at('2001:db8::1'))).toBe(ipKey(at('2001:db8::2')));
    expect(ipKey(at('2001:db8::1'))).toBe(ipKey(at('2001:DB8:0:0:ffff:ffff:ffff:ffff')));
    expect(budgetKey(req('GET', '/v1/auth/csrf', {}, '2001:db8::1'), check())).toBe(budgetKey(req('GET', '/v1/auth/csrf', {}, '2001:db8::2'), check()));
    expect(budgetKey(req('GET', '/v1/plans', {}, '2001:db8::1'), check())).toBe(budgetKey(req('GET', '/v1/plans', {}, '2001:db8::2'), check()));
    expect(ipKey(at('2001:db8:0:1::1'))).not.toBe(ipKey(at('2001:db8::1')));
  });
  it('::ffff:1.2.3.4 = 1.2.3.4, a klucze IPv4 są takie jak dotąd', () => {
    expect(ipKey(at('::ffff:1.2.3.4'))).toBe(ipKey(at('1.2.3.4')));
    expect(ipKey(at('1.2.3.4'))).toBe('anon:ip:1.2.3.4');
    expect(budgetKey(req('GET', '/v1/plans', {}, '::ffff:1.2.3.4'), check())).toBe('public:ip:1.2.3.4');
  });
  it('keyAddress: prefiks /64 w postaci kanonicznej, IPv4 bez zmian, brak adresu nie rzuca', () => {
    expect(keyAddress('2001:DB8::1')).toBe('2001:db8::');
    expect(keyAddress('2001:db8:aa:bb:cc::1')).toBe('2001:db8:aa:bb::');
    expect(keyAddress('203.0.113.9')).toBe('203.0.113.9');
    expect(keyAddress('::FFFF:203.0.113.9')).toBe('203.0.113.9');
    expect(keyAddress(undefined)).toBe('');
  });
});

describe('sessionTokenSigned: podpis i termin JWT sesji bez bazy', () => {
  const signed = (t: string, at = clock) => sessionTokenSigned({ config: { jwtSecret: SECRET }, clock: at }, t);
  it('przyjmuje token podpisany sekretem serwera przed terminem (wg zegara domeny), odrzuca resztę', () => {
    expect(signed(T1)).toBe(true);
    expect(signed(jwtOf('acc-1', { secret: 'z'.repeat(48) }))).toBe(false);
    expect(signed(jwt.sign({ sub: 'acc-1', exp: nowSec() + 60 }, SECRET, { algorithm: 'HS512' }))).toBe(false);
    expect(signed('')).toBe(false);
    expect(signed('not-a-jwt')).toBe(false);
    const later = new FakeClock('2026-01-16T10:00:00.000Z'); // 24 h później: token z 12 h ważności wygasł
    expect(signed(T1, later)).toBe(false);
  });
});
