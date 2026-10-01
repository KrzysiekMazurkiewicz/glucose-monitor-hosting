import type { Ctx } from '../ctx.js';
import { containerNameFor } from '../services/instance-spec.js';

/** TRAEFIK_MODE=file: zapis/usunięcie pliku routingu instancji. W trybie labels nic nie robi (routing niesie kontener). */
export async function publishRoute(ctx: Ctx, subdomain: string): Promise<void> {
  if (ctx.config.traefik.mode !== 'file') return;
  if (!ctx.routes) throw new Error('TRAEFIK_MODE=file but no RouteWriter configured');
  await ctx.routes.writeRoute(subdomain);
}
export async function unpublishRoute(ctx: Ctx, subdomain: string): Promise<void> {
  if (ctx.config.traefik.mode !== 'file' || !ctx.routes) return;
  await ctx.routes.removeRoute(subdomain);
}

/**
 * Uzgadnianie plików routingu z bazą (po utracie katalogu, restarcie, ręcznym skasowaniu): każda instancja `running` tego węzła ma plik,
 * a plik zarządzany przez orchestrator bez instancji running/provisioning jest usuwany. Pliki bez znacznika orchestratora (cudze) nigdy nie są ruszane.
 */
export async function reconcileRoutes(ctx: Ctx): Promise<{ written: number; removed: number }> {
  if (ctx.config.traefik.mode !== 'file' || !ctx.routes) return { written: 0, removed: 0 };
  const rows = (await ctx.db.query(`SELECT subdomain, status FROM instances WHERE status IN ('running','provisioning') AND host_id=$1`, [ctx.config.hostId])).rows;
  // `provisioning` NIE jest sprzątane: saga zapisuje plik przed oznaczeniem instancji jako running (wyścig z tickiem schedulera)
  const keep = new Set(rows.map((r) => r.subdomain as string));
  const running = new Set(rows.filter((r) => r.status === 'running').map((r) => r.subdomain as string));
  const present = new Set(await ctx.routes.listRoutes());
  let written = 0, removed = 0;
  for (const sub of running) if (!present.has(sub)) { await ctx.routes.writeRoute(sub); written++; }
  for (const sub of present) if (!keep.has(sub)) { await ctx.routes.removeRoute(sub); removed++; }
  return { written, removed };
}
export { containerNameFor };
