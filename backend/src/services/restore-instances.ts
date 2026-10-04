import type { Ctx } from '../ctx.js';
import { publishRoute } from '../orchestrator/routing.js';
import { dataSourceEnv } from './data-sources.js';
import { buildContainerSpec, containerNameFor } from './instance-spec.js';

/**
 * Odtworzenie instancji Nightscout na NOWYM sprzęcie, po przywróceniu Postgresa (pg_restore) i baz Mongo (mongorestore ns_*).
 * Kopia nie niesie użytkowników Mongo ani kontenerów. Hasła instancji są w Postgresie zaszyfrowane (ENCRYPTION_KEY z .env), więc z samej
 * bazy odbudowujemy: użytkownika Mongo (ensureTenant: tworzy albo ustawia to samo hasło), kontener ns-<sub> (ensureContainer) i plik trasy.
 * Niczego nie kasuje. Istniejący kontener zostaje nietknięty. `apply: false` (domyślnie w skrypcie) = podgląd bez zmian.
 */
export interface RestoreInstanceResult {
  subdomain: string;
  status: 'running' | 'stopped';
  mongoTenant: 'present' | 'ensured' | 'would_ensure';
  container: 'present' | 'created' | 'created_stopped' | 'would_create' | 'would_create_stopped';
  route: 'published' | 'would_publish' | 'not_needed';
  error?: string;
}

export interface RestoreInstancesReport {
  apply: boolean;
  considered: number;
  results: RestoreInstanceResult[];
  skipped: { subdomain: string; reason: string }[];
  errors: number;
}

interface Row {
  id: string;
  subdomain: string;
  status: string;
  mem_limit_mb: number;
  mongo_db: string | null;
  mongo_user: string | null;
  mongo_password_enc: string | null;
  api_secret_enc: string | null;
  settings: Record<string, unknown>;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 200);

/** Zły ENCRYPTION_KEY daje kryptyczne „unable to authenticate data": operator po awarii ma dostać jasną wskazówkę. */
function decryptOrExplain(ctx: Ctx, blob: string, aad: string): string {
  try {
    return ctx.secretBox.decrypt(blob, aad);
  } catch {
    throw new Error('nie odszyfrowano sekretu instancji (zły ENCRYPTION_KEY albo uszkodzona baza)');
  }
}

export async function restoreInstances(ctx: Ctx, opts: { apply: boolean; only?: string[] }): Promise<RestoreInstancesReport> {
  const only = new Set((opts.only ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean));
  const rows = (await ctx.db.query(
    `SELECT id, subdomain, status, mem_limit_mb, mongo_db, mongo_user, mongo_password_enc, api_secret_enc, settings
       FROM instances WHERE host_id=$1 AND status IN ('running','stopped','provisioning') ORDER BY subdomain`,
    [ctx.config.hostId],
  )).rows as Row[];
  const report: RestoreInstancesReport = { apply: opts.apply, considered: 0, results: [], skipped: [], errors: 0 };

  for (const r of rows) {
    if (only.size && !only.has(r.subdomain)) continue;
    report.considered++;
    if (r.status === 'provisioning') {
      report.skipped.push({ subdomain: r.subdomain, reason: 'provisioning: zajmie się nią saga' });
      continue;
    }
    if (!r.mongo_db || !r.mongo_user || !r.mongo_password_enc || !r.api_secret_enc) {
      report.skipped.push({ subdomain: r.subdomain, reason: 'brak danych dostępowych w bazie (instancja nieukończona)' });
      continue;
    }
    const stopped = r.status === 'stopped';
    const res: RestoreInstanceResult = {
      subdomain: r.subdomain, status: stopped ? 'stopped' : 'running',
      mongoTenant: 'would_ensure', container: stopped ? 'would_create_stopped' : 'would_create', route: 'not_needed',
    };
    try {
      const name = containerNameFor(r.subdomain);
      const password = decryptOrExplain(ctx, r.mongo_password_enc, `instances.mongo_password:${r.id}`);
      const existing = await ctx.runtime.inspect(name);

      // 1. użytkownik Mongo najpierw: kontener musi móc się uwierzytelnić przy starcie
      if (opts.apply) {
        await ctx.mongo.ensureTenant({ db: r.mongo_db, user: r.mongo_user, password });
        res.mongoTenant = 'ensured';
      } else {
        res.mongoTenant = (await ctx.mongo.tenantExists(r.mongo_db, r.mongo_user)) ? 'present' : 'would_ensure';
      }

      // 2. kontener (tylko brakujący; istniejący zostaje)
      if (existing) {
        res.container = 'present';
      } else if (opts.apply) {
        const spec = buildContainerSpec(ctx.config, {
          id: r.id, subdomain: r.subdomain, memLimitMb: r.mem_limit_mb, mongoDb: r.mongo_db, mongoUser: r.mongo_user,
          mongoPassword: password,
          apiSecret: decryptOrExplain(ctx, r.api_secret_enc, `instances.api_secret:${r.id}`),
          settings: r.settings, sourceEnv: await dataSourceEnv(ctx, r.id),
        });
        const c = await ctx.runtime.ensureContainer(spec);
        await ctx.db.query('UPDATE instances SET container_id=$2, container_name=$3, updated_at=$4 WHERE id=$1', [r.id, c.id, spec.name, ctx.clock.now()]);
        if (stopped) {
          await ctx.runtime.stop(spec.name);
          res.container = 'created_stopped';
        } else {
          res.container = 'created';
        }
      }

      // 3. trasa Traefika (tryb file): tylko dla działających; w trybie labels routing niesie kontener
      if (!stopped && ctx.config.traefik.mode === 'file') {
        if (opts.apply) {
          await publishRoute(ctx, r.subdomain);
          res.route = 'published';
        } else {
          res.route = 'would_publish';
        }
      }
    } catch (e) {
      res.error = msg(e);
      report.errors++;
    }
    report.results.push(res);
  }
  return report;
}
