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

/** Wysyłka z outboxu przez Mailer (fake albo Resend – patrz mailerFromConfig). FOR UPDATE SKIP LOCKED – bezpieczne dla wielu workerów. */
export async function flushOutbox(ctx: Ctx, limit = 50): Promise<{ sent: number; failed: number }> {
  const now = ctx.clock.now();
  const client = await ctx.db.connect();
  let sent = 0, failed = 0;
  try {
    await client.query('BEGIN');
    const rows = (
      await client.query(
        `SELECT * FROM email_outbox WHERE status='pending' AND send_after <= $1 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`,
        [now, limit],
      )
    ).rows;
    for (const r of rows) {
      try {
        // e-mail alarmu: treść dopiero teraz (w outboxie bez danych zdrowotnych); import dynamiczny – alerts.ts importuje outbox
        const payload = r.template === 'glucose_alert' ? await (await import('./alerts.js')).alertMailPayload(ctx, r.payload) : r.payload;
        await ctx.mailer.send({ to: r.to_email, template: r.template, payload, idempotencyKey: `outbox-${r.id}` });
        await client.query(`UPDATE email_outbox SET status='sent', sent_at=$2, attempts=attempts+1 WHERE id=$1`, [r.id, now]);
        sent++;
      } catch (err) {
        const dead = r.attempts + 1 >= 5;
        await client.query(`UPDATE email_outbox SET status=$2, attempts=attempts+1, last_error=$3 WHERE id=$1`, [
          r.id,
          dead ? 'failed' : 'pending',
          String((err as Error).message).slice(0, 500),
        ]);
        failed++;
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
  return { sent, failed };
}
