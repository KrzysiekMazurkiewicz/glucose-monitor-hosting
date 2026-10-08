import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

/** E-mail z body znormalizowany jak w schemacie zod (trim + małe litery). Brak lub nie-string = null (trasa i tak odpowie 422). */
export function bodyEmail(req: FastifyRequest): string | null {
  const v = (req.body as { email?: unknown } | undefined)?.email;
  if (typeof v !== 'string') return null;
  const e = v.trim().toLowerCase();
  return e !== '' && e.length <= 254 ? e : null;
}

const rateLimited = (ttlMs: number) => Object.assign(new Error('rate limited'), { statusCode: 429, retryAfterMs: ttlMs });

type AccountThrottleOptions = { scope: string; max: number; timeWindow: string; count: 'failures' | 'attempts'; key?: (req: FastifyRequest) => string | null; failureStatus?: number };

/**
 * Limit per konto, obok limitu per IP (zmiana adresu IP nie pomaga zgadywać hasła ani kodu TOTP jednego konta).
 * Klucz to SHA-256 e-maila, więc adres nie trafia do Redisa. Licznik nie zależy od tego, czy konto istnieje, a 429 ma ten sam kształt
 * co przy limicie per IP – odpowiedź nie zdradza istnienia konta.
 * `failures`: liczą się tylko odpowiedzi `failureStatus` (domyślnie 401: złe hasło lub kod), udane logowanie nie zużywa limitu. `attempts`: liczy się każde żądanie (magic link wysyła e-mail).
 * `key`: zamiast e-maila z body (np. konto z sesji przy zmianie hasła – PUT /v1/me/password).
 */
export function accountThrottle(app: FastifyInstance, o: AccountThrottleOptions) {
  return accountLimiter(app, o).hooks;
}

/**
 * accountThrottle z dostępem do tego samego licznika dla trasy, która sama rozstrzyga o blokadzie (logowanie admina, AUD-054): `exceeded` czyta stan
 * bez zużycia i zwraca gotowe 429 (ten sam błąd co z preHandlera) albo null, `hit` dolicza porażkę, o której wie tylko trasa.
 */
export function accountLimiter(app: FastifyInstance, o: AccountThrottleOptions) {
  const keyOf = o.key ?? bodyEmail;
  const limiter = app.createRateLimit({
    max: o.max, timeWindow: o.timeWindow,
    keyGenerator: (req) => `acct:${o.scope}:${createHash('sha256').update(keyOf(req) ?? '').digest('hex')}`,
  });
  const exceeded = async (req: FastifyRequest) => {
    if (!keyOf(req)) return null;
    const r = await limiter(req, { increment: false });
    return !r.isAllowed && r.remaining <= 0 ? rateLimited(r.ttl) : null;
  };
  const hit = async (req: FastifyRequest) => {
    if (keyOf(req)) await limiter(req);
  };
  const preHandler = async (req: FastifyRequest) => {
    if (!keyOf(req)) return;
    if (o.count === 'attempts') {
      const r = await limiter(req);
      if (!r.isAllowed && r.isExceeded) throw rateLimited(r.ttl);
      return;
    }
    const e = await exceeded(req);
    if (e) throw e;
  };
  const onSend = async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (o.count === 'failures' && reply.statusCode === (o.failureStatus ?? 401) && keyOf(req)) await limiter(req);
    return payload;
  };
  return { hooks: { preHandler, onSend }, exceeded, hit };
}
