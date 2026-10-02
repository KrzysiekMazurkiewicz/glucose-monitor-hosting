import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { computeMaxInstances } from '../domain/capacity.js';

/** Instancje zajmujące „slot” pamięci: w trakcie zakładania, działające i zatrzymane (zawieszone – wracają po płatności). */
export const SLOT_STATUSES = `('provisioning','running','stopped')`;

export async function usedSlots(q: Queryable, hostId: string): Promise<number> {
  const r = await q.query(`SELECT count(*)::int AS n FROM instances WHERE host_id=$1 AND status IN ${SLOT_STATUSES}`, [hostId]);
  return r.rows[0].n;
}

/**
 * Twardy sufit węzła to budżet pamięci (i MAX_INSTANCES). Wiersz `admin_settings.beta_seats` może go tylko obniżyć
 * (limit miejsc w becie z panelu). Brak wiersza = dotychczasowe zachowanie.
 */
export async function effectiveMaxInstances(ctx: Ctx, q: Queryable = ctx.db): Promise<number> {
  const hardware = computeMaxInstances(ctx.config.capacity);
  const row = (await q.query(`SELECT value FROM admin_settings WHERE key='beta_seats'`)).rows[0] as { value?: { total?: unknown } } | undefined;
  const n = row?.value?.total;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) return hardware;
  return Math.min(hardware, n);
}

export async function capacitySnapshot(ctx: Ctx) {
  const total = await effectiveMaxInstances(ctx);
  const used = await usedSlots(ctx.db, ctx.config.hostId);
  const waitlist = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM waitlist WHERE invited_at IS NULL`)).rows[0].n);
  return { total, used, free: Math.max(0, total - used), taken: used, waitlist };
}
