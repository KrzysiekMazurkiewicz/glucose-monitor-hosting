import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { containerNameFor } from '../services/instance-spec.js';
import { publishRoute, unpublishRoute } from './routing.js';

/**
 * Dopasowanie kontenera do stanu subskrypcji. JEDYNE akcje: start / stop. Dane (Mongo, wolumeny, backupy) nigdy nie są tu ruszane.
 * active, past_due (grace) -> kontener działa; suspended, scheduled_deletion -> kontener zatrzymany.
 */
export async function reconcileInstance(ctx: Ctx, instanceId: string): Promise<'started' | 'stopped' | 'noop' | 'skipped'> {
  const r = await ctx.db.query(
    `SELECT i.id, i.subdomain, i.status AS istatus, s.status AS sstatus FROM instances i JOIN subscriptions s ON s.id=i.subscription_id WHERE i.id=$1`,
    [instanceId],
  );
  const row = r.rows[0];
  if (!row || !['running', 'stopped'].includes(row.istatus)) return 'skipped';
  const name = containerNameFor(row.subdomain);
  const shouldRun = row.sstatus === 'active' || row.sstatus === 'past_due';
  const shouldStop = row.sstatus === 'suspended' || row.sstatus === 'scheduled_deletion';
  if (!shouldRun && !shouldStop) return 'skipped';
  const now = ctx.clock.now();
  if (shouldStop) {
    await unpublishRoute(ctx, row.subdomain); // zawieszona instancja: adres przestaje odpowiadać (404), dane zostają
    await ctx.runtime.stop(name);
    await ctx.db.query(`UPDATE instances SET status='stopped', health_ok=false, updated_at=$2 WHERE id=$1`, [instanceId, now]);
    return 'stopped';
  }
  await ctx.runtime.start(name);
  await publishRoute(ctx, row.subdomain);
  await ctx.db.query(`UPDATE instances SET status='running', updated_at=$2 WHERE id=$1`, [instanceId, now]);
  return 'started';
}

export async function restartInstance(ctx: Ctx, instanceId: string): Promise<void> {
  const row = (await ctx.db.query(`SELECT subdomain, status FROM instances WHERE id=$1`, [instanceId])).rows[0];
  if (!row || row.status !== 'running') return;
  await ctx.runtime.restart(containerNameFor(row.subdomain));
  await withTx(ctx.db, async (tx) => {
    await tx.query(`UPDATE instances SET updated_at=$2 WHERE id=$1`, [instanceId, ctx.clock.now()]);
  });
}
