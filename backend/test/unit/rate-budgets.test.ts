import { describe, expect, it } from 'vitest';
import { budgetKey, budgetMax, budgetWindow, classify, ipKey, RateLimitMetrics, windowMs, type RateBudgets } from '../../src/api/rate-budgets.js';

const b: RateBudgets = { anonMax: 120, anonWindow: '1 minute', readMax: 600, writeMax: 60, publicIpMax: 1200, budgetWindow: '5 minutes' };
const req = (method: string, url: string, headers: Record<string, string> = {}, ip = '203.0.113.9') => ({ method, url, headers, ip });

describe('klasy budżetu limitu żądań', () => {
  it('publiczne GET z cache to klasa public, także z query i z sesją', () => {
    expect(classify(req('GET', '/v1/plans?currency=PLN'))).toBe('public');
    expect(classify(req('GET', '/v1/status', { cookie: 'gh_session=abc' }))).toBe('public');
    expect(classify(req('HEAD', '/v1/version'))).toBe('public');
    expect(classify(req('POST', '/v1/plans'))).toBe('anon');
  });
  it('bez sesji anon, z cookie albo Bearer read/write wg metody', () => {
    expect(classify(req('GET', '/v1/auth/csrf'))).toBe('anon');
    expect(classify(req('GET', '/v1/me', { cookie: 'gh_csrf=x; gh_session=tok' }))).toBe('read');
    expect(classify(req('GET', '/v1/me', { authorization: 'Bearer tok' }))).toBe('read');
    expect(classify(req('PUT', '/v1/me/alerts', { authorization: 'bearer tok' }))).toBe('write');
    expect(classify(req('POST', '/v1/me/cancel', { cookie: 'gh_session=' }))).toBe('anon');
  });
  it('klucz: hash sesji dla read/write (ten sam token = ten sam klucz, inny token = inny), IP dla public/anon', () => {
    const a = budgetKey(req('GET', '/v1/me', { authorization: 'Bearer tok-1' }));
    const a2 = budgetKey(req('GET', '/v1/me/glucose', { cookie: 'gh_session=tok-1' }, '198.51.100.1'));
    const c = budgetKey(req('GET', '/v1/me', { authorization: 'Bearer tok-2' }));
    expect(a).toBe(a2);
    expect(a).not.toBe(c);
    expect(a).not.toContain('tok-1');
    expect(a.startsWith('read:s:')).toBe(true);
    expect(budgetKey(req('POST', '/v1/me/cancel', { authorization: 'Bearer tok-1' })).startsWith('write:s:')).toBe(true);
    expect(budgetKey(req('GET', '/v1/plans'))).toBe('public:ip:203.0.113.9');
    expect(budgetKey(req('GET', '/v1/auth/csrf'))).toBe('anon:ip:203.0.113.9');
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
    expect(ipKey(req('POST', '/v1/auth/login', {}, '203.0.113.10'))).not.toBe(ipKey(plain));
    expect(ipKey(plain)).toBe(budgetKey(plain));
  });
  it('powód: budgetKey daje każdemu wymyślonemu tokenowi własny klucz sesji (dlatego trasy bez sesji nie mogą go używać)', () => {
    const k = (cookie: string) => budgetKey(req('POST', '/v1/auth/login', { cookie }, '203.0.113.9'));
    expect(k('gh_session=forged-1')).not.toBe(k('gh_session=forged-2'));
    expect(k('gh_session=forged-1')).toMatch(/^write:s:/);
  });
});
