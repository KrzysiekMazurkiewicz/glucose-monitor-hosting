import type { Ctx } from '../ctx.js';
import { containerNameFor, instanceHost } from '../services/instance-spec.js';

interface HostRow {
  canonical_host: string | null;
  legacy_host: string | null;
  legacy_until: Date | null;
}

/** Opcje pliku: zapisany adres kanoniczny (gdy różni się od aktualnego BASE_DOMAIN) i stary host, dopóki okno trwa. */
export function routeFileOpts(
  cfg: Ctx['config'],
  now: Date,
  subdomain: string,
  row: HostRow | undefined,
): { legacyHost?: string; primaryHost?: string } {
  const computed = instanceHost(cfg, subdomain);
  const stored = row?.canonical_host?.trim().toLowerCase() || null;
  const primary = stored && stored !== computed ? stored : undefined;
  const shown = primary ?? computed;
  const until = row?.legacy_until ? new Date(row.legacy_until).getTime() : 0;
  const legacy = row?.legacy_host?.trim().toLowerCase() || null;
  if (!legacy || until <= now.getTime() || legacy === shown) return primary ? { primaryHost: primary } : {};
  return { ...(primary ? { primaryHost: primary } : {}), legacyHost: legacy };
}

/** TRAEFIK_MODE=file: zapis/usunięcie pliku routingu instancji. W trybie labels nic nie robi (routing niesie kontener). */
export async function publishRoute(ctx: Ctx, subdomain: string): Promise<void> {
  if (ctx.config.traefik.mode !== 'file') return;
  if (!ctx.routes) throw new Error('TRAEFIK_MODE=file but no RouteWriter configured');
  const row = (await ctx.db.query(
    `SELECT canonical_host, legacy_host, legacy_until FROM instances WHERE subdomain=$1 AND host_id=$2`,
    [subdomain, ctx.config.hostId],
  )).rows[0] as HostRow | undefined;
  const opts = routeFileOpts(ctx.config, ctx.clock.now(), subdomain, row);
  await ctx.routes.writeRoute(subdomain, opts.legacyHost || opts.primaryHost ? opts : undefined);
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
  const rows = (await ctx.db.query(
    `SELECT subdomain, status, canonical_host, legacy_host, legacy_until FROM instances WHERE status IN ('running','provisioning') AND host_id=$1`,
    [ctx.config.hostId],
  )).rows as { subdomain: string; status: string; canonical_host: string | null; legacy_host: string | null; legacy_until: Date | null }[];
  // `provisioning` NIE jest sprzątane: saga zapisuje plik przed oznaczeniem instancji jako running (wyścig z tickiem schedulera)
  const keep = new Set(rows.map((r) => r.subdomain));
  const running = rows.filter((r) => r.status === 'running');
  const present = new Set(await ctx.routes.listRoutes());
  const now = ctx.clock.now();
  let written = 0, removed = 0;
  for (const row of running) if (!present.has(row.subdomain)) {
    const opts = routeFileOpts(ctx.config, now, row.subdomain, row);
    await ctx.routes.writeRoute(row.subdomain, opts.legacyHost || opts.primaryHost ? opts : undefined);
    written++;
  }
  for (const sub of present) if (!keep.has(sub)) { await ctx.routes.removeRoute(sub); removed++; }
  return { written, removed };
}
export { containerNameFor };
