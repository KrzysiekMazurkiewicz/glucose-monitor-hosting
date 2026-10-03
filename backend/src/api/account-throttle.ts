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

/**
 * Limit per konto, obok limitu per IP (zmiana adresu IP nie pomaga zgadywać hasła ani kodu TOTP jednego konta).
 * Klucz to SHA-256 e-maila, więc adres nie trafia do Redisa. Licznik nie zależy od tego, czy konto istnieje, a 429 ma ten sam kształt
 * co przy limicie per IP – odpowiedź nie zdradza istnienia konta.
 * `failures`: liczą się tylko odpowiedzi 401 (złe hasło lub kod), udane logowanie nie zużywa limitu. `attempts`: liczy się każde żądanie (magic link wysyła e-mail).
 */
export function accountThrottle(app: FastifyInstance, o: { scope: string; max: number; timeWindow: string; count: 'failures' | 'attempts' }) {
  const limiter = app.createRateLimit({
    max: o.max, timeWindow: o.timeWindow,
    keyGenerator: (req) => `acct:${o.scope}:${createHash('sha256').update(bodyEmail(req) ?? '').digest('hex')}`,
  });
  const preHandler = async (req: FastifyRequest) => {
    if (!bodyEmail(req)) return;
    if (o.count === 'attempts') {
      const r = await limiter(req);
      if (!r.isAllowed && r.isExceeded) throw rateLimited(r.ttl);
      return;
    }
    const r = await limiter(req, { increment: false });
    if (!r.isAllowed && r.remaining <= 0) throw rateLimited(r.ttl);
  };
  const onSend = async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (o.count === 'failures' && reply.statusCode === 401 && bodyEmail(req)) await limiter(req);
    return payload;
  };
  return { preHandler, onSend };
}
