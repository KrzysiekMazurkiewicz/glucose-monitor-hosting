import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/api/app.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/*
 * R2B-2 (decyzja właściciela z 9.10.2026): mail z magic linkiem wychodzi najwyżej 20 razy na godzinę na JEDEN adres e-mail, niezależnie od adresu IP i od tego,
 * czy konto istnieje. To dodatkowy pułap obok limitu per konto i adres z PR-18 (`RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX`, tu w harnessie wyłączony, żeby było widać sam pułap).
 * Dane wymyślone (`@example.test`).
 */

let h: Harness | undefined;
const extra: FastifyInstance[] = [];
beforeEach(() => { ipSeq = 0; });
afterEach(async () => {
  vi.useRealTimers();
  for (const a of extra.splice(0)) await a.close();
  await h?.close();
  h = undefined;
});

// TRUST_PROXY=127.0.0.1/32: inject() łączy się z 127.0.0.1, więc X-Forwarded-For wyznacza adres klienta – każda prośba może przyjść z innego IP
const env = (o: Record<string, string | undefined> = {}) => ({ TRUST_PROXY: '127.0.0.1/32', ...o });
let ipSeq = 0;
/** kolejny adres klienta: 198.51.100.1–250, potem 203.0.113.1–250 (zakresy dokumentacyjne) */
const nextIp = () => { const n = ipSeq++; return `${n < 250 ? '198.51.100' : '203.0.113'}.${(n % 250) + 1}`; };
const magicLink = (hh: Harness, email: string, ip = nextIp()) => hh.api('POST', '/v1/auth/magic-link', { body: { email }, headers: { 'x-forwarded-for': ip } });
const login = (hh: Harness, email: string, ip = nextIp()) => hh.api('POST', '/v1/auth/login', { body: { email, password: 'wrong-password-123' }, headers: { 'x-forwarded-for': ip } });
const mailCount = async (hh: Harness) => Number((await hh.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='magic_link'`)).rows[0].n);
/** odpowiedź bez tego, co zależy od chwili: treść (bez `retryAfterSeconds`), nagłówki (bez daty, id żądania i Retry-After) i sam Retry-After */
const shape = (r: { status: number; json: any; headers: Record<string, any> }) => {
  const { retryAfterSeconds, ...body } = r.json;
  const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !['date', 'x-request-id', 'retry-after', 'content-length'].includes(k)));
  return { status: r.status, body, headers, retryAfter: Number(r.headers['retry-after']), retryAfterSeconds };
};
/** prośby z kolejnych różnych adresów IP; zwraca kody odpowiedzi */
const burst = async (hh: Harness, email: string, n: number) => {
  const codes: number[] = [];
  for (let i = 0; i < n; i++) codes.push((await magicLink(hh, email)).status);
  return codes;
};

describe('R2B-2: najwyżej 20 maili z magic linkiem na godzinę na jeden adres e-mail, niezależnie od IP', () => {
  it('21. prośba o ten sam e-mail w godzinie, z 21 różnych adresów IP, dostaje 429 i mail nie wychodzi; inny e-mail działa, a logowanie hasłem nie jest ruszone', async () => {
    h = await createHarness({ env: env() });
    const u = await h.signup('rodzic@example.test');
    const other = await h.signup('inny@example.test');
    const before = await mailCount(h);
    expect(await burst(h, u.email, 21)).toEqual([...Array(20).fill(202), 429]);
    expect(await mailCount(h) - before).toBe(20); // 21. prośba nie wysłała maila
    expect((await magicLink(h, u.email)).status).toBe(429); // dalej to samo, z jeszcze jednego adresu
    expect(await mailCount(h) - before).toBe(20);
    // inny adres e-mail ma własny pułap
    expect((await magicLink(h, other.email)).status).toBe(202);
    expect(await mailCount(h) - before).toBe(21);
    // pułap dotyczy tylko próśb o magic link: logowanie hasłem tego konta odpowiada jak zawsze (złe hasło = 401, nie 429)
    expect((await login(h, u.email)).status).toBe(401);
  });

  it('e-mail jest normalizowany jak przy logowaniu (spacje, wielkość liter): zapisy tego samego adresu liczą się razem', async () => {
    h = await createHarness({ env: env() });
    const u = await h.signup('rodzic2@example.test');
    const variants = [u.email, `  ${u.email.toUpperCase()}  `, 'Rodzic2@Example.Test'];
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await magicLink(h, variants[i % variants.length]!)).status);
    expect(codes).toEqual([...Array(20).fill(202), 429]);
    // adres, który różni się czymś więcej niż spacjami i wielkością liter, to inny adres
    expect((await magicLink(h, 'rodzic2+inny@example.test')).status).toBe(202);
  });

  it('pułap nie zależy od istnienia konta: nieistniejący e-mail dostaje 429 w tym samym miejscu, a odpowiedź ma ten sam kształt (status, nagłówki, treść)', async () => {
    h = await createHarness({ env: env() });
    const real = await h.signup('istnieje@example.test');
    const last = async (email: string) => {
      const codes = await burst(h!, email, 20);
      expect(codes).toEqual(Array(20).fill(202));
      return shape(await magicLink(h!, email));
    };
    const existing = await last(real.email);
    const missing = await last('nie-istnieje@example.test');
    expect(existing.status).toBe(429);
    expect(missing.status).toBe(429);
    expect(missing.body).toEqual(existing.body);
    expect(missing.headers).toEqual(existing.headers);
    expect(Math.abs(missing.retryAfter - existing.retryAfter)).toBeLessThanOrEqual(3); // dwie serie próśb trwają różnie długo (maszyna bywa obciążona)
    expect(existing.body.code).toBe('rate_limited');
    expect(existing.headers['content-type']).toContain('application/problem+json');
    expect(existing.retryAfterSeconds).toBe(existing.retryAfter);
    // okno pułapu to godzina (limit per konto i adres ma 15 minut)
    expect(existing.retryAfter).toBeGreaterThan(3000);
    expect(existing.retryAfter).toBeLessThanOrEqual(3600);
    // brak maila dla konta, którego nie ma (jak dotąd), i brak maila po przekroczeniu
    expect(await mailCount(h)).toBe(20);
  });

  it('odpowiedź po przekroczeniu pułapu jest taka sama jak po przekroczeniu obecnego limitu per konto i adres (ten sam kształt 429)', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '1' }) });
    const u = await h.signup('ksztalt@example.test');
    const ip = nextIp();
    expect((await magicLink(h, u.email, ip)).status).toBe(202);
    const perAccount = shape(await magicLink(h, u.email, ip)); // ten sam adres: limit per konto i adres
    expect(perAccount.status).toBe(429);
    await h.close();
    h = await createHarness({ env: env() });
    const v = await h.signup('ksztalt2@example.test');
    await burst(h, v.email, 20);
    const perEmail = shape(await magicLink(h, v.email));
    expect(perEmail.status).toBe(429);
    expect(perEmail.body.code).toBe(perAccount.body.code);
    expect(Object.keys(perEmail.body).sort()).toEqual(Object.keys(perAccount.body).sort());
    expect(perEmail.body.title).toBe(perAccount.body.title);
    expect(perEmail.body.detail).toBe(perAccount.body.detail);
    // nagłówki x-ratelimit-* opisują licznik adresu IP (w tym scenariuszu druga prośba z jednego adresu), nie powód 429
    const sans = (hd: Record<string, unknown>) => Object.fromEntries(Object.entries(hd).filter(([k]) => !k.startsWith('x-ratelimit-')));
    expect(sans(perEmail.headers)).toEqual(sans(perAccount.headers));
  });

  it('po upływie godziny (okno liczone od pierwszej prośby, zegarem, którego używa mechanizm limitów) pułap się odnawia: znów 20 próśb, 21. dostaje 429', async () => {
    h = await createHarness({ env: env() });
    const u = await h.signup('okno@example.test');
    const before = await mailCount(h);
    // @fastify/rate-limit liczy okno z Date.now(), nie z ctx.clock: sam Date jest podmieniony, timery zostają prawdziwe
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-09T10:00:00.000Z') });
    expect(await burst(h, u.email, 21)).toEqual([...Array(20).fill(202), 429]);
    vi.setSystemTime(new Date('2026-10-09T10:59:59.000Z'));
    expect((await magicLink(h, u.email)).status).toBe(429); // jeszcze w oknie
    vi.setSystemTime(new Date('2026-10-09T11:00:01.000Z'));
    expect(await burst(h, u.email, 21)).toEqual([...Array(20).fill(202), 429]);
    expect(await mailCount(h) - before).toBe(40);
  });

  it('prośby odrzucone limitem per konto i adres nie zużywają pułapu per adres: pułap liczy tylko to, co naprawdę mogło wysłać mail', async () => {
    h = await createHarness({ env: env({ RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: '2' }) });
    const u = await h.signup('kolejnosc@example.test');
    const before = await mailCount(h);
    const noisy = nextIp();
    const fromNoisy: number[] = [];
    for (let i = 0; i < 32; i++) fromNoisy.push((await magicLink(h, u.email, noisy)).status); // jeden adres wali w kółko
    expect(fromNoisy).toEqual([202, 202, ...Array(30).fill(429)]);
    // z pułapu 20 poszły tylko 2, więc właściciel skrzynki z innych adresów ma jeszcze 18 próśb
    expect(await burst(h, u.email, 18)).toEqual(Array(18).fill(202));
    expect((await magicLink(h, u.email)).status).toBe(429);
    expect(await mailCount(h) - before).toBe(20);
  });

  it('wartości obecnych limitów bez zmian (konto i adres: 5 w 15 minut; hasło: 10), a pułap per adres to domyślnie 20 na godzinę', async () => {
    // żadnego RATE_LIMIT_* z harnessu (tam 100000): undefined = wartość domyślna configu
    h = await createHarness({ env: env({ RATE_LIMIT_LOGIN_ACCOUNT_MAX: undefined, RATE_LIMIT_MAGIC_LINK_ACCOUNT_MAX: undefined }) });
    expect(h.config.rateLimit).toMatchObject({ loginAccountMax: 10, magicLinkAccountMax: 5, accountWindow: '15 minutes', magicLinkEmailMax: 20, magicLinkEmailWindow: '1 hour' });
  });
});

describe('R2B-2: pułap per adres nie zostawia adresu e-mail w logach ani w kluczach licznika', () => {
  const memStream = () => {
    const lines: string[] = [];
    const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
    return { stream, lines, records: () => lines.map((l) => JSON.parse(l)), text: () => lines.join('\n') };
  };

  it('prośba odrzucona pułapem (429) jest w access-logu, ale bez e-maila (ani w całości, ani część lokalna)', async () => {
    const m = memStream();
    h = await createHarness({ env: env({ LOG_LEVEL: 'info' }), logStream: m.stream });
    const u = await h.signup('tajny.rodzic@example.test');
    const from = m.lines.length; // log zakładania konta nie jest przedmiotem tego testu
    await burst(h, u.email, 20);
    const last = await magicLink(h, u.email);
    expect(last.status).toBe(429);
    const written = m.lines.slice(from);
    const completed = written.map((l) => JSON.parse(l)).filter((r) => r.msg === 'request completed' && r.path === '/v1/auth/magic-link');
    expect(completed).toHaveLength(21);
    expect(completed.at(-1)).toMatchObject({ method: 'POST', status: 429 });
    expect(written.join('\n')).not.toMatch(/tajny\.rodzic|@example\.test/i);
  });

  it('klucze licznika w Redisie (wspólne dla replik) to skrót adresu pod osobnym zakresem, bez e-maila; pułap działa też przez Redis', async () => {
    h = await createHarness({ env: env() });
    const u = await h.signup('redis.rodzic@example.test');
    const redis = fakeRedis();
    const app = await buildApp(h.ctx, { rateLimitRedis: redis });
    extra.push(app);
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) {
      codes.push((await app.inject({ method: 'POST', url: '/v1/auth/magic-link', headers: { 'content-type': 'application/json', 'x-forwarded-for': nextIp() }, payload: JSON.stringify({ email: u.email }) })).statusCode);
    }
    expect(codes).toEqual([...Array(20).fill(202), 429]);
    const keys = [...redis.data.keys()] as string[];
    expect(keys.every((k) => k.startsWith('gh-rl:'))).toBe(true);
    expect(keys.some((k) => k.includes('acct:magic-link-email:'))).toBe(true);
    expect(keys.some((k) => k.includes('acct:magic-link:'))).toBe(true); // limit per konto i adres jest osobno
    expect(keys.join('\n').toLowerCase()).not.toMatch(/example\.test|redis\.rodzic/);
  });
});

/** Minimalny Redis w pamięci z komendami, które definiuje @fastify/rate-limit (te same reguły co jego skrypty Lua: INCR + PEXPIRE, GET + PTTL); jak w rate-limit-account.test.ts. */
function fakeRedis() {
  const data = new Map<string, { n: number; expiresAt: number }>();
  const live = (k: string) => { const e = data.get(k); if (e && e.expiresAt <= Date.now()) { data.delete(k); return undefined; } return e; };
  const r: any = {
    data,
    defineCommand(name: string) {
      if (name === 'rateLimit') r.rateLimit = (key: string, win: number, _max: number, _ce: boolean, _eb: boolean, cb: (e: Error | null, v?: [number, number]) => void) => {
        const e = live(key) ?? { n: 0, expiresAt: Date.now() + win };
        e.n++;
        data.set(key, e);
        cb(null, [e.n, e.expiresAt - Date.now()]);
      };
      if (name === 'rateLimitRead') r.rateLimitRead = (key: string, cb: (e: Error | null, v?: [number, number]) => void) => {
        const e = live(key);
        cb(null, e ? [e.n, e.expiresAt - Date.now()] : [0, 0]);
      };
    },
  };
  return r;
}
