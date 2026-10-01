import { createHmac } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { ProblemError } from './errors.js';

export const ANON_SCOPE = '00000000-0000-0000-0000-000000000000';

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

/**
 * Nagłówek Idempotency-Key: zapisujemy klucz + wynik; powtórka (ten sam klucz i treść) zwraca ten sam wynik.
 * Ten sam klucz z inną treścią => 422; równoległa powtórka w trakcie => 409 (klient ponawia). Błąd operacji zwalnia klucz.
 * Klucz „w trakcie” starszy niż `idempotencyStaleSeconds` (proces padł przed zapisem wyniku) przejmuje atomowo powtórka z tą samą treścią –
 * inaczej zostałby zablokowany na zawsze. Stare klucze usuwa scheduler (`purgeExpiredIdempotencyKeys`).
 * Skrót treści to HMAC (nie zdradza haseł przy wycieku tabeli).
 */
export async function withIdempotency<T extends object>(
  ctx: Ctx,
  o: { scope: string; endpoint: string; key: string | undefined; body: unknown; required?: boolean },
  fn: () => Promise<{ status: number; body: T }>,
): Promise<{ status: number; body: T; replayed: boolean }> {
  if (!o.key) {
    if (o.required) throw new ProblemError(400, 'idempotency_key_required', 'Header Idempotency-Key is required for this operation');
    return { ...(await fn()), replayed: false };
  }
  if (o.key.length < 8 || o.key.length > 128 || !/^[A-Za-z0-9_\-:.]+$/.test(o.key))
    throw new ProblemError(400, 'idempotency_key_invalid', 'Idempotency-Key must be 8-128 chars [A-Za-z0-9_-:.]');
  const hash = createHmac('sha256', ctx.config.jwtSecret).update(stable(o.body)).digest('hex');
  const ins = await ctx.db.query(
    `INSERT INTO idempotency_keys(account_id, key, endpoint, request_hash, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [o.scope, o.key, o.endpoint, hash, ctx.clock.now()],
  );
  if (ins.rowCount === 0) {
    const ex = (await ctx.db.query('SELECT * FROM idempotency_keys WHERE account_id=$1 AND endpoint=$2 AND key=$3', [o.scope, o.endpoint, o.key])).rows[0];
    if (!ex) return withIdempotency(ctx, o, fn);
    if (ex.request_hash !== hash) throw new ProblemError(422, 'idempotency_key_reuse', 'Idempotency-Key was already used with a different request');
    if (ex.response_status != null) return { status: ex.response_status, body: ex.response_body, replayed: true };
    const now = ctx.clock.now();
    const takeover = await ctx.db.query(
      `UPDATE idempotency_keys SET created_at=$4 WHERE account_id=$1 AND endpoint=$2 AND key=$3 AND response_status IS NULL AND created_at < $5`,
      [o.scope, o.endpoint, o.key, now, new Date(now.getTime() - ctx.config.idempotencyStaleSeconds * 1000)],
    );
    if (takeover.rowCount !== 1) throw new ProblemError(409, 'idempotency_in_progress', 'A request with this Idempotency-Key is still being processed; retry shortly');
  }
  try {
    const res = await fn();
    await ctx.db.query('UPDATE idempotency_keys SET response_status=$4, response_body=$5 WHERE account_id=$1 AND endpoint=$2 AND key=$3', [
      o.scope, o.endpoint, o.key, res.status, JSON.stringify(res.body),
    ]);
    return { ...res, replayed: false };
  } catch (e) {
    // zwalniamy tylko klucz bez wyniku – nie kasujemy wyniku zapisanego w międzyczasie
    await ctx.db.query('DELETE FROM idempotency_keys WHERE account_id=$1 AND endpoint=$2 AND key=$3 AND response_status IS NULL', [o.scope, o.endpoint, o.key]);
    throw e;
  }
}

/** Usuwa klucze starsze niż `idempotencyTtlHours` (po tym czasie powtórka z tym samym kluczem jest traktowana jak nowe żądanie). */
export async function purgeExpiredIdempotencyKeys(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.clock.now().getTime() - ctx.config.idempotencyTtlHours * 3_600_000);
  const r = await ctx.db.query('DELETE FROM idempotency_keys WHERE created_at < $1', [cutoff]);
  return r.rowCount ?? 0;
}
