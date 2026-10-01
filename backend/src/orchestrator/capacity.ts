import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { computeMaxInstances } from '../domain/capacity.js';

/** Instancje zajmujące „slot” pamięci: w trakcie zakładania, działające i zatrzymane (zawieszone – wracają po płatności). */
export const SLOT_STATUSES = `('provisioning','running','stopped')`;

export async function usedSlots(q: Queryable, hostId: string): Promise<number> {
  const r = await q.query(`SELECT count(*)::int AS n FROM instances WHERE host_id=$1 AND status IN ${SLOT_STATUSES}`, [hostId]);
  return r.rows[0].n;
}

export async function capacitySnapshot(ctx: Ctx) {
  const total = computeMaxInstances(ctx.config.capacity);
  const used = await usedSlots(ctx.db, ctx.config.hostId);
  return { total, used, free: Math.max(0, total - used) };
}
