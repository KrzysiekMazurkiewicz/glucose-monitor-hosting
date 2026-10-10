import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../ctx.js';
import { authenticate, authenticateSession, type Principal } from '../services/auth.js';
import { APP_ACCESS_PREFIX, authenticateApp } from '../services/app-auth.js';
import { ProblemError } from '../services/errors.js';

/** Sesja: JWT w cookie httpOnly. CSRF: wzorzec double-submit (cookie `gh_csrf` czytelne dla JS + nagłówek `X-CSRF-Token`). */
export const SESSION_COOKIE = 'gh_session';
export const CSRF_COOKIE = 'gh_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"') && v.length >= 2) v = v.slice(1, -1);
    if (!(k in out)) out[k] = v; // pierwszy wygrywa
  }
  return out;
}

/** Host-only: celowo bez atrybutu `Domain`. Cookie sesji z `api.` nie może iść na `<sub>.` instancji klienta ani na `app.`. */
export function serializeCookie(name: string, value: string, o: { maxAgeSec: number; httpOnly: boolean; secure: boolean }): string {
  return `${name}=${value}; Max-Age=${Math.max(0, Math.floor(o.maxAgeSec))}; Path=/; SameSite=Lax${o.httpOnly ? '; HttpOnly' : ''}${o.secure ? '; Secure' : ''}`;
}

/** Secure: domyślnie tylko w production; nadpisywane przez COOKIE_SECURE (staging po HTTP). */
const secureFlag = (ctx: Ctx) => ctx.config.cookieSecure;

function addSetCookie(reply: FastifyReply, cookies: string[]): void {
  const prev = reply.getHeader('set-cookie');
  const all = [...(Array.isArray(prev) ? prev : prev ? [String(prev)] : []), ...cookies];
  reply.header('set-cookie', all);
}

/** Logowanie/rejestracja/magic link/login admina: ustawia `gh_session` (httpOnly) na czas życia tokenu. Zwraca ciało `session` (token w body tylko gdy Bearer jest włączony). */
export function startSession(ctx: Ctx, reply: FastifyReply, x: { token: string; expiresAt: Date }) {
  const maxAgeSec = (x.expiresAt.getTime() - ctx.clock.now().getTime()) / 1000;
  addSetCookie(reply, [serializeCookie(SESSION_COOKIE, x.token, { maxAgeSec, httpOnly: true, secure: secureFlag(ctx) })]);
  reply.header('cache-control', 'no-store');
  return ctx.config.sessionBearerEnabled
    ? { token: x.token, tokenType: 'Bearer' as const, expiresAt: x.expiresAt }
    : { tokenType: 'cookie' as const, expiresAt: x.expiresAt };
}

/** Wylogowanie: czyści oba cookie (Max-Age=0). */
export function clearSessionCookies(ctx: Ctx, reply: FastifyReply): void {
  addSetCookie(reply, [
    serializeCookie(SESSION_COOKIE, '', { maxAgeSec: 0, httpOnly: true, secure: secureFlag(ctx) }),
    serializeCookie(CSRF_COOKIE, '', { maxAgeSec: 0, httpOnly: false, secure: secureFlag(ctx) }),
  ]);
}

const CSRF_RE = /^[A-Za-z0-9_-]{32,128}$/;

/** token dostępu aplikacji mobilnej z nagłówka `Authorization: Bearer gha1.…` albo null (każdy inny nagłówek obsługuje dotychczasowa ścieżka) */
export function appBearerToken(authz: string | undefined): string | null {
  if (typeof authz !== 'string') return null;
  const m = /^bearer\s+(\S+)\s*$/i.exec(authz);
  return m && m[1]!.startsWith(APP_ACCESS_PREFIX) ? m[1]! : null;
}

/** GET /v1/auth/csrf: zwraca istniejący poprawny token z cookie (wiele kart nie unieważnia się nawzajem) albo losuje nowy. Cookie nie jest httpOnly (front czyta je lub używa wartości z body). */
export function issueCsrf(ctx: Ctx, req: FastifyRequest, reply: FastifyReply): { csrfToken: string } {
  const existing = parseCookies(req.headers.cookie)[CSRF_COOKIE];
  const csrfToken = existing && CSRF_RE.test(existing) ? existing : randomBytes(32).toString('base64url');
  addSetCookie(reply, [serializeCookie(CSRF_COOKIE, csrfToken, { maxAgeSec: ctx.config.sessionTtlHours * 3600, httpOnly: false, secure: secureFlag(ctx) })]);
  reply.header('cache-control', 'no-store');
  return { csrfToken };
}

const digest = (s: string) => createHash('sha256').update(s).digest();
/** Porównanie stałoczasowe (skróty sha256 mają stałą długość, więc długość tokenu nie wycieka). */
export function csrfMatches(header: unknown, cookie: string | undefined): boolean {
  if (typeof header !== 'string' || !cookie || !CSRF_RE.test(cookie) || !CSRF_RE.test(header)) return false;
  return timingSafeEqual(digest(header), digest(cookie));
}

/**
 * Konto ważnej sesji tej przeglądarki (Bearer, gdy włączony, albo cookie `gh_session`) albo null – bez wymagania sesji i bez CSRF: sam odczyt.
 * POST /v1/auth/verify-email porównuje je z kontem z linku (AUD-001: ta sama przeglądarka co rejestracja → hasło zostaje). Obca strona nie zyska na
 * tym nic: bez tokenu z maila trasa nic nie robi, a sesja innego konta niczego nie zmienia.
 */
export async function peekSessionAccount(ctx: Ctx, req: FastifyRequest): Promise<string | null> {
  const authz = req.headers.authorization;
  const token = authz && ctx.config.sessionBearerEnabled ? (authz.startsWith('Bearer ') ? authz.slice(7) : undefined) : parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  try {
    return (await authenticateSession(ctx, token, 'invalid_token')).accountId;
  } catch {
    return null;
  }
}

/**
 * Uwierzytelnienie żądania. Kolejność:
 *  1. `Authorization: Bearer` (gdy SESSION_BEARER_ENABLED=true) – bez CSRF (przeglądarka nie dołączy go sama cross-site); błędy 401 `unauthorized`.
 *  2. cookie `gh_session` – dla POST/PUT/PATCH/DELETE wymagany `X-CSRF-Token` == cookie `gh_csrf` (403 `csrf_invalid`); błędy 401 `invalid_token`.
 *  Brak jakichkolwiek danych: 401 `unauthorized` (Bearer włączony, zgodnie z dotychczasowym) albo `invalid_token` (tryb tylko-cookie).
 */
export async function resolvePrincipal(ctx: Ctx, req: FastifyRequest): Promise<Principal> {
  const authz = req.headers.authorization;
  // 0. telefon z aplikacją mobilną (`Bearer gha1.…`, plan-mobile.md B3a): zawsze, niezależnie od SESSION_BEARER_ENABLED, bez CSRF; błędy 401 `invalid_token` / `session_revoked`
  const app = appBearerToken(authz);
  if (app) return authenticateApp(ctx, app);
  if (authz && ctx.config.sessionBearerEnabled) return authenticate(ctx, authz);
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE];
  if (!token) {
    if (ctx.config.sessionBearerEnabled) throw new ProblemError(401, 'unauthorized', 'Missing bearer token or session cookie');
    throw new ProblemError(401, 'invalid_token', 'Missing session');
  }
  const principal = await authenticateSession(ctx, token, 'invalid_token');
  if (UNSAFE.has(req.method.toUpperCase()) && !csrfMatches(req.headers[CSRF_HEADER], cookies[CSRF_COOKIE]))
    throw new ProblemError(403, 'csrf_invalid', 'Missing or invalid CSRF token: send the gh_csrf cookie value (GET /v1/auth/csrf) in the X-CSRF-Token header');
  return principal;
}
