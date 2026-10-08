import type { Ctx } from '../ctx.js';
import type { RouteWriter } from '../ports.js';
import { hostOnDomain, isHostName, legacyLabelMatches } from '../services/instance-address.js';
import { containerNameFor, instanceHost } from '../services/instance-spec.js';

interface HostRow {
  canonical_host: string | null;
  legacy_host: string | null;
  legacy_until: Date | null;
}

function hostSuffixes(cfg: Ctx['config']): string[] {
  return [cfg.instanceHostSuffix, cfg.legacyHostSuffix];
}

/** Kanoniczny host w pliku: etykieta tej instancji i wyłącznie domena `BASE_DOMAIN`. */
function canonicalAccepted(cfg: Ctx['config'], subdomain: string, host: string): boolean {
  return isHostName(host) && legacyLabelMatches(subdomain, host, hostSuffixes(cfg)) && hostOnDomain(host, cfg.baseDomain);
}

/**
 * Stary host w pliku: etykieta tej instancji (`legacyLabelMatches`, sufiks z konfiguracji, gdy jest ustawiony).
 * Gdy `LEGACY_BASE_DOMAIN` jest ustawione, host musi być w tej domenie. Inaczej odrzucamy host z domeny procesu.
 */
export function legacyAccepted(cfg: Ctx['config'], subdomain: string, host: string): boolean {
  if (!isHostName(host) || !legacyLabelMatches(subdomain, host, hostSuffixes(cfg))) return false;
  if (cfg.legacyBaseDomain) return hostOnDomain(host, cfg.legacyBaseDomain);
  return !hostOnDomain(host, cfg.baseDomain);
}

/** Opcje pliku: zapisany adres kanoniczny (gdy różni się od aktualnego BASE_DOMAIN) i stary host, dopóki okno trwa. */
export function routeFileOpts(
  cfg: Ctx['config'],
  now: Date,
  subdomain: string,
  row: HostRow | undefined,
): { legacyHost?: string; primaryHost?: string } {
  const suffixes = hostSuffixes(cfg);
  const computed = instanceHost(cfg, subdomain);
  const stored = row?.canonical_host?.trim().toLowerCase() || null;
  const primary = stored && stored !== computed && legacyLabelMatches(subdomain, stored, suffixes) && canonicalAccepted(cfg, subdomain, stored) ? stored : undefined;
  const shown = primary ?? computed;
  const until = row?.legacy_until ? new Date(row.legacy_until).getTime() : 0;
  const legacy = row?.legacy_host?.trim().toLowerCase() || null;
  const legacyOk = !!legacy && legacyLabelMatches(subdomain, legacy, suffixes) && legacyAccepted(cfg, subdomain, legacy);
  if (!legacyOk || until <= now.getTime() || legacy === shown) return primary ? { primaryHost: primary } : {};
  return { ...(primary ? { primaryHost: primary } : {}), legacyHost: legacy! };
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

/** Statusy instancji, przy których kod sam zdejmuje trasę: zawieszenie (`stopped`), rollback sagi (`failed`), purge (`deleted`). */
const ROUTE_REMOVED_STATUSES = ['stopped', 'failed', 'deleted'];

/**
 * Uzgadnianie plików routingu z bazą (po utracie katalogu, restarcie, ręcznym skasowaniu): każda instancja `running` tego węzła ma plik,
 * a plik zarządzany przez orchestrator jest usuwany tylko wtedy, gdy baza zna jego subdomenę na TYM hoście ze statusem stopped/failed/deleted.
 * Plik subdomeny innego hosta (zły HOST_ID) albo nieznanej bazie (przywrócona starsza baza) zostaje z ostrzeżeniem (AUD-092): skasowanie
 * zdjęłoby adresy wszystkich Nightscoutów. Pliki bez znacznika orchestratora (cudze) nigdy nie są ruszane.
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
  const readable = ctx.routes as RouteWriter & {
    readRoute?(subdomain: string): Promise<string | null>;
    render?(subdomain: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }): string;
  };
  for (const row of running) {
    const opts = routeFileOpts(ctx.config, now, row.subdomain, row);
    const writeOpts = opts.legacyHost || opts.primaryHost ? opts : undefined;
    let differs = !present.has(row.subdomain);
    // Istniejący plik przepisujemy po porównaniu treści tylko dla instancji z zapisanym canonical_host (po cutoverze albo założonych po nim).
    // Bez niego (pominięte przez --except / CUTOVER_EXCLUDE, zawieszone, jeszcze nie migrowane) plik zostaje: render użyłby nowego BASE_DOMAIN
    // i zdjąłby stary Host bez okna przejściowego i bez maila.
    if (!differs && row.canonical_host && readable.readRoute && readable.render) {
      const current = await readable.readRoute(row.subdomain);
      differs = current !== readable.render(row.subdomain, writeOpts);
    }
    if (!differs) continue;
    await ctx.routes.writeRoute(row.subdomain, writeOpts);
    written++;
  }
  const extra = [...present].filter((sub) => !keep.has(sub));
  if (!extra.length) return { written, removed };
  // stan z bazy jeszcze raz, dopiero teraz: instancja mogła w międzyczasie wejść w provisioning (saga zapisuje plik przed `running`)
  const found: { subdomain: string; host_id: string; status: string }[] = (await ctx.db.query(
    `SELECT subdomain, host_id, status FROM instances WHERE subdomain = ANY($1::text[])`,
    [extra],
  )).rows;
  const known = new Map(found.map((r) => [r.subdomain, r]));
  let otherHost = 0, unknown = 0;
  for (const sub of extra) {
    const row = known.get(sub);
    if (row?.host_id === ctx.config.hostId && ROUTE_REMOVED_STATUSES.includes(row.status)) { await ctx.routes.removeRoute(sub); removed++; continue; }
    if (!row) unknown++;
    else if (row.host_id !== ctx.config.hostId) otherHost++;
  }
  const kept = extra.length - removed;
  // bez subdomen w logu (bywają imieniem osoby): tylko liczby; plik usuń ręcznie, gdy instancji naprawdę nie ma (docs/ORCHESTRATOR.md)
  if (kept) ctx.log.warn({ check: 'routes', hostId: ctx.config.hostId, kept, otherHost, unknown }, 'reconcileRoutes: kept managed route files the database does not tie to a stopped/failed/deleted instance of this host (wrong HOST_ID or an older database?)');
  return { written, removed };
}
export { containerNameFor };
