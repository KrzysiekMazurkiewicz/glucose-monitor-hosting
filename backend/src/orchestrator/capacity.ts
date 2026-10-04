import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { SEATS_TECHNICAL_MAX, computeMaxInstances } from '../domain/capacity.js';

/** Instancje zajmujące „slot” pamięci: w trakcie zakładania, działające i zatrzymane (zawieszone – wracają po płatności). */
export const SLOT_STATUSES = `('provisioning','running','stopped')`;

export const BETA_SEATS_KEY = 'beta_seats';

export async function usedSlots(q: Queryable, hostId: string): Promise<number> {
  const r = await q.query(`SELECT count(*)::int AS n FROM instances WHERE host_id=$1 AND status IN ${SLOT_STATUSES}`, [hostId]);
  return r.rows[0].n;
}

/** Ustawienie z panelu (`admin_settings.beta_seats`): liczba miejsc i wersja (kontrola współbieżnej edycji). Brak wiersza: total null, wersja 0. */
export async function readSeatsSetting(q: Queryable): Promise<{ total: number | null; version: number }> {
  const row = (await q.query(`SELECT value FROM admin_settings WHERE key=$1`, [BETA_SEATS_KEY])).rows[0] as { value?: { total?: unknown; version?: unknown } } | undefined;
  const n = row?.value?.total;
  const v = row?.value?.version;
  return {
    total: typeof n === 'number' && Number.isInteger(n) && n >= 0 ? Math.min(n, SEATS_TECHNICAL_MAX) : null,
    version: typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0,
  };
}

/** MAX_INSTANCES=0 w konfiguracji to zamrożenie (runbook cutoveru, tryb testowy): nowe instancje nie powstają, ustawienie z panelu tego nie obchodzi. */
export function seatsFrozen(ctx: Ctx): boolean {
  return ctx.config.capacity.maxInstances === 0;
}

/**
 * Limit instancji węzła. Kolejność: zamrożenie z konfiguracji (MAX_INSTANCES=0) → ustawienie z panelu (`admin_settings.beta_seats`,
 * może przekroczyć wartość startową z konfiguracji) → wartość startowa min(budżet pamięci, MAX_INSTANCES).
 * Budżet pamięci nie jest sufitem: panel pokazuje ostrzeżenie i kalkulator, a decyzja należy do właściciela węzła.
 */
export async function effectiveMaxInstances(ctx: Ctx, q: Queryable = ctx.db): Promise<number> {
  if (seatsFrozen(ctx)) return 0;
  const stored = await readSeatsSetting(q);
  return stored.total ?? computeMaxInstances(ctx.config.capacity);
}

export async function capacitySnapshot(ctx: Ctx) {
  const total = await effectiveMaxInstances(ctx);
  const used = await usedSlots(ctx.db, ctx.config.hostId);
  const waitlist = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM waitlist WHERE invited_at IS NULL`)).rows[0].n);
  return { total, used, free: Math.max(0, total - used), taken: used, waitlist };
}
