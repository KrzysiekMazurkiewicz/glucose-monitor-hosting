import { createHash } from 'node:crypto';
import { normalizeIP } from '@fastify/rate-limit';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { pathOnly } from './logging.js';
import { SESSION_COOKIE, appBearerToken, parseCookies } from './session.js';

/**
 * Budżety limitu żądań (P4). Jeden licznik per IP (120/min) blokował zalogowanego użytkownika po kilkunastu stronach panelu
 * i gościa na bloku cennika, a rodzina za jednym NAT-em dzieliła limit. Teraz żądanie trafia do jednej z czterech klas:
 *  - `public`: GET z cache, ten sam wynik dla każdego (cennik, możliwości płatności, status, wersja) – tylko wysoki limit per IP (anty-DDoS);
 *  - `read`: GET/HEAD z sesją – klucz per sesja (hash tokenu z podpisem serwera, bez zapytania do bazy), RATE_LIMIT_READ_MAX w oknie RATE_LIMIT_BUDGET_WINDOW;
 *  - `write`: POST/PUT/PATCH/DELETE z sesją – klucz per sesja, RATE_LIMIT_WRITE_MAX w tym samym oknie;
 *  - `anon`: reszta (bez sesji albo z tokenem, którego serwer nie podpisał) – per IP, jak dotąd (RATE_LIMIT_MAX w RATE_LIMIT_WINDOW).
 * Ostre limity tras (logowanie, magic link, checkout, build AAPS) są osobno w `config.rateLimit` tras: trasy bez sesji liczą per IP (`ipKey`), trasy z sesją per sesja (`budgetKey`).
 * Klucz per sesja, nie per konto: liczy się bez bazy; dwie przeglądarki jednego konta mają dwa budżety, a dwie osoby za jednym IP – osobne.
 * Adres w kluczu per IP: IPv6 jako prefiks /64 (`keyAddress`).
 */
export type BudgetClass = 'public' | 'read' | 'write' | 'anon';

export interface RateBudgets {
  /** anon: żądania bez sesji, per IP */
  anonMax: number;
  anonWindow: string;
  readMax: number;
  writeMax: number;
  publicIpMax: number;
  budgetWindow: string;
}

/** Publiczne GET bez sesji i bez danych klienta, z nagłówkiem cache: liczone tylko do globalnego limitu per IP. */
export const PUBLIC_CACHED_PATHS = new Set(['/v1/plans', '/v1/billing/capabilities', '/v1/payment-methods', '/v1/status', '/v1/version']);

const SAFE = new Set(['GET', 'HEAD']);


/**
 * Skąd brać token sesji i jak poznać, że wystawił go ten serwer (app.ts). Klucz sesji dostaje tylko token z tego samego źródła co uwierzytelnienie
 * (resolvePrincipal) i z podpisem serwera (AUD-011): wcześniej każdy wymyślony token dawał nowy licznik, więc budżety i ostre limity tras z sesją nie działały.
 */
export interface SessionCheck {
  /** SESSION_BEARER_ENABLED: nagłówek Authorization liczy się tylko wtedy; inaczej sam cookie `gh_session` */
  bearerEnabled: boolean;
  /** podpis i termin JWT bez bazy (sessionTokenSigned); false = token wymyślony, uszkodzony albo po terminie */
  signed(token: string): boolean;
}

/** Token sesji z nagłówka Authorization (Bearer, tylko przy SESSION_BEARER_ENABLED) albo z cookie gh_session; null = brak sesji. Podpisu nie sprawdza. */
export function sessionTokenOf(req: Pick<FastifyRequest, 'headers'>, check: Pick<SessionCheck, 'bearerEnabled'>): string | null {
  const authz = req.headers.authorization;
  // token telefonu z aplikacją (`gha1.`) liczy się zawsze, jak w resolvePrincipal; podpis sprawdza `signed` (app.ts)
  const app = appBearerToken(authz);
  if (app) return app;
  if (check.bearerEnabled && typeof authz === 'string' && /^bearer\s+\S+/i.test(authz)) return authz.replace(/^bearer\s+/i, '').trim();
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  return token && token.length > 0 ? token : null;
}

export function classify(req: Pick<FastifyRequest, 'method' | 'url' | 'headers'>, check: SessionCheck): BudgetClass {
  const method = req.method.toUpperCase();
  if (SAFE.has(method) && PUBLIC_CACHED_PATHS.has(pathOnly(req.url))) return 'public';
  const token = sessionTokenOf(req, check);
  if (!token || !check.signed(token)) return 'anon';
  return SAFE.has(method) ? 'read' : 'write';
}

/** Klucz licznika: klasa + (hash sesji | IP). Hash, żeby token nie trafił do Redisa ani logów. */
export function budgetKey(req: Pick<FastifyRequest, 'method' | 'url' | 'headers' | 'ip'>, check: SessionCheck): string {
  const cls = classify(req, check);
  if (cls === 'read' || cls === 'write') {
    const h = createHash('sha256').update(sessionTokenOf(req, check)!).digest('hex').slice(0, 32);
    return `${cls}:s:${h}`;
  }
  return `${cls}:ip:${keyAddress(req.ip)}`;
}

/**
 * Adres w kluczu limitu (AUD-053): IPv6 jako prefiks /64 (łącze domowe, telefon albo VPS ma zwykle całą /64 i może zmieniać adres przy każdym żądaniu),
 * `::ffff:a.b.c.d` jako IPv4 – normalizeIP z @fastify/rate-limit, jak w jego domyślnym kluczu. Adres IPv4 bez zmian (te same klucze co dotąd).
 */
export function keyAddress(ip: string | undefined): string {
  return normalizeIP(ip ?? '');
}

/**
 * Klucz licznika dla tras BEZ uwierzytelnienia z własnym limitem (rejestracja, logowanie klienta i admina, magic link, publiczne linki, lista oczekujących,
 * kod promocyjny): ZAWSZE per IP, nigdy per sesja. Tu nawet ważna sesja nie może dawać osobnego licznika: każde logowanie daje nowy token, a z nim
 * kolejną pulę prób obok puli adresu. Klasa `anon`, więc klucz uczciwego klienta bez cookie jest taki sam jak w `budgetKey`.
 * Trasy z sesją (checkout, build AAPS) zostają per sesja: tam token należy do konkretnego, zalogowanego użytkownika.
 */
export function ipKey(req: Pick<FastifyRequest, 'ip'>): string {
  return `anon:ip:${keyAddress(req.ip)}`;
}

export function classOfKey(key: string): BudgetClass {
  const i = key.indexOf(':');
  return (i === -1 ? key : key.slice(0, i)) as BudgetClass;
}

export function budgetMax(b: RateBudgets, key: string): number {
  switch (classOfKey(key)) {
    case 'public': return b.publicIpMax;
    case 'read': return b.readMax;
    case 'write': return b.writeMax;
    default: return b.anonMax;
  }
}

/** Okno jako liczba ms: `'5 minutes'`, `'1 minute'`, `'90 seconds'`, `'2 hours'` albo sama liczba ms (jak w @fastify/rate-limit). Zła wartość = błąd startu. */
export function windowMs(v: string | number): number {
  if (typeof v === 'number') return v;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)?\s*$/i.exec(v);
  if (!m) throw new Error(`invalid time window: ${v}`);
  const n = Number(m[1]);
  const unit = (m[2] ?? 'ms').toLowerCase();
  const mult = unit.startsWith('ms') || unit.startsWith('milli') ? 1 : unit.startsWith('s') ? 1000 : unit.startsWith('m') ? 60_000 : unit.startsWith('h') ? 3_600_000 : 86_400_000;
  return Math.round(n * mult);
}

export function budgetWindow(b: RateBudgets, key: string): number {
  return windowMs(classOfKey(key) === 'anon' ? b.anonWindow : b.budgetWindow);
}

/**
 * Licznik odpowiedzi 429 per trasa z ostatniej godziny (metryka dla /v1/admin/rate-limits). Koszyki minutowe; w Redisie (wspólne dla replik,
 * klucze `gh-rl:429:<minuta>` z TTL), bez Redisa w pamięci procesu. Błąd Redisa nie przerywa odpowiedzi.
 */
export interface RateLimitHit { method: string; route: string; count: number }

export class RateLimitMetrics {
  private readonly mem = new Map<number, Map<string, number>>();
  constructor(private readonly o: { redis?: Redis; now?: () => number; windowMinutes?: number } = {}) {}
  get windowMinutes(): number { return this.o.windowMinutes ?? 60; }
  private minute(): number { return Math.floor((this.o.now?.() ?? Date.now()) / 60_000); }
  private prune(now: number): void {
    for (const m of this.mem.keys()) if (m <= now - this.windowMinutes) this.mem.delete(m);
  }

  record(method: string, route: string): void {
    const now = this.minute();
    const field = `${method.toUpperCase()} ${route}`;
    const bucket = this.mem.get(now) ?? new Map<string, number>();
    bucket.set(field, (bucket.get(field) ?? 0) + 1);
    this.mem.set(now, bucket);
    this.prune(now);
    if (this.o.redis) {
      const key = `gh-rl:429:${now}`;
      void this.o.redis.hincrby(key, field, 1).then(() => this.o.redis!.expire(key, (this.windowMinutes + 2) * 60)).catch(() => undefined);
    }
  }

  async snapshot(): Promise<RateLimitHit[]> {
    const now = this.minute();
    this.prune(now);
    const sum = new Map<string, number>();
    const add = (field: string, n: number) => sum.set(field, (sum.get(field) ?? 0) + n);
    if (this.o.redis) {
      try {
        for (let m = now - this.windowMinutes + 1; m <= now; m++) {
          const h = await this.o.redis.hgetall(`gh-rl:429:${m}`);
          for (const [f, v] of Object.entries(h)) add(f, Number(v) || 0);
        }
      } catch {
        sum.clear();
        for (const bucket of this.mem.values()) for (const [f, n] of bucket) add(f, n);
      }
    } else {
      for (const bucket of this.mem.values()) for (const [f, n] of bucket) add(f, n);
    }
    return [...sum.entries()]
      .map(([field, count]) => { const i = field.indexOf(' '); return { method: field.slice(0, i), route: field.slice(i + 1), count }; })
      .sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));
  }
}
