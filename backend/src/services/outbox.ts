import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';

export async function enqueueEmail(
  q: Queryable,
  now: Date,
  e: { to: string; template: string; payload?: Record<string, unknown>; dedupeKey?: string; sendAfter?: Date },
): Promise<boolean> {
  const r = await q.query(
    `INSERT INTO email_outbox(dedupe_key, to_email, template, payload, created_at, send_after)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [e.dedupeKey ?? null, e.to, e.template, JSON.stringify(e.payload ?? {}), now, e.sendAfter ?? now],
  );
  return r.rowCount === 1;
}

/** po tylu próbach mail trafia do `failed` (z backoffem to ok. 3 h ponowień) */
export const OUTBOX_MAX_ATTEMPTS = 10;
/** wiersz `sending` starszy niż to (proces padł w trakcie wysyłki) wraca do kolejki */
export const OUTBOX_SENDING_TIMEOUT_MS = 10 * 60_000;
const BACKOFF_CAP_MS = 60 * 60_000;

/** opóźnienie po `attempts` nieudanych próbach: pierwsze ponowienie w następnym ticku, potem 1, 2, 4… min (max 1 h) */
export function outboxBackoffMs(attempts: number): number {
  return attempts <= 1 ? 0 : Math.min(BACKOFF_CAP_MS, 60_000 * 2 ** (attempts - 2));
}

/**
 * Wysyłka z outboxu przez Mailer (fake albo Resend – patrz mailerFromConfig). Bezpieczne dla wielu workerów:
 *  1. wiersze porzucone w `sending` dłużej niż OUTBOX_SENDING_TIMEOUT_MS wracają do `pending`,
 *  2. jedna krótka instrukcja zajmuje partię (`sending` + claimed_at, FOR UPDATE SKIP LOCKED) – bez transakcji na czas wysyłki,
 *  3. wysyłka poza transakcją, potem `sent` albo ponowienie z backoffem (send_after) / `failed`.
 * Klucz idempotencji u dostawcy to zawsze `outbox-<id>`, więc ponowienie maila, który jednak wyszedł, nie dubluje go.
 */
export async function flushOutbox(ctx: Ctx, limit = 50, opts: { dedupeKey?: string; dedupePrefix?: string; budgetMs?: number } = {}): Promise<{ sent: number; failed: number }> {
  const claimedAt = ctx.clock.now();
  await ctx.db.query(
    `UPDATE email_outbox SET status = CASE WHEN attempts >= $2 THEN 'failed' ELSE 'pending' END, claimed_at=NULL,
       last_error = COALESCE(last_error, 'interrupted while sending')
     WHERE status='sending' AND claimed_at < $1`,
    [new Date(claimedAt.getTime() - OUTBOX_SENDING_TIMEOUT_MS), OUTBOX_MAX_ATTEMPTS],
  );
  const params: unknown[] = [claimedAt, limit];
  const only = opts.dedupeKey ? (params.push(opts.dedupeKey), ' AND dedupe_key = $3') : opts.dedupePrefix ? (params.push(opts.dedupePrefix, `${opts.dedupePrefix}:%`), ' AND (dedupe_key = $3 OR dedupe_key LIKE $4)') : '';
  const rows = (
    await ctx.db.query(
      `UPDATE email_outbox SET status='sending', claimed_at=$1, attempts=attempts+1
        WHERE id IN (SELECT id FROM email_outbox WHERE status='pending' AND send_after <= $1${only} ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
      params,
    )
  ).rows.sort((a, b) => a.id - b.id);
  let sent = 0, failed = 0;
  const started = Date.now();
  for (const [i, r] of rows.entries()) {
    // budżet czasu (pętla opieki): wiersze jeszcze niewysłane wracają do kolejki od razu, bez czekania na OUTBOX_SENDING_TIMEOUT_MS
    if (opts.budgetMs !== undefined && i > 0 && Date.now() - started >= opts.budgetMs) {
      await ctx.db.query(
        `UPDATE email_outbox SET status='pending', claimed_at=NULL, attempts=attempts-1 WHERE id = ANY($1::bigint[]) AND status='sending' AND claimed_at=$2`,
        [rows.slice(i).map((x) => x.id), claimedAt],
      );
      break;
    }
    try {
      // e-mail alarmu: treść dopiero teraz (w outboxie bez danych zdrowotnych); import dynamiczny – alerts.ts importuje outbox
      const payload = r.template === 'glucose_alert' ? await (await import('./alerts.js')).alertMailPayload(ctx, r.payload) : r.payload;
      await ctx.mailer.send({ to: r.to_email, template: r.template, payload, idempotencyKey: `outbox-${r.id}` });
      await ctx.db.query(`UPDATE email_outbox SET status='sent', sent_at=$2, claimed_at=NULL WHERE id=$1 AND status='sending' AND claimed_at=$3`, [r.id, ctx.clock.now(), claimedAt]);
      sent++;
    } catch (err) {
      const dead = r.attempts >= OUTBOX_MAX_ATTEMPTS;
      await ctx.db.query(
        `UPDATE email_outbox SET status=$2, send_after=$3, last_error=$4, claimed_at=NULL WHERE id=$1 AND status='sending' AND claimed_at=$5`,
        [r.id, dead ? 'failed' : 'pending', new Date(ctx.clock.now().getTime() + outboxBackoffMs(r.attempts)), String((err as Error).message).slice(0, 500), claimedAt],
      );
      failed++;
    }
  }
  return { sent, failed };
}
