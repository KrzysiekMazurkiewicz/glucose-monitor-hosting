import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { SERVER_ID_MAX_LENGTH, isServerId, type ServerRow } from '../domain/regions.js';

/** Registrations take turns on this key: "the first server in the registry" must not be decided by two processes at once. */
const REGISTRY_LOCK = 'servers:registry';

/**
 * Registers this process's own host (HOST_ID) in the server registry when it is missing and returns its row. The API and the
 * orchestrator call it at startup, after the migrations; instances reference the registry, so the host has to be there before
 * the first instance is created.
 * - The first server of an empty registry is `active`. Any later unknown host is `pending` and logged as a warning: an unexpected
 *   HOST_ID usually means a renamed host, which is cut off from its existing instances, so the registry does not assume it should serve.
 * - A new server is placed in the default region.
 * - `label` and `location` are filled from HOST_LABEL / HOST_LOCATION only while empty. Nothing else is changed, so the call
 *   is idempotent and never overwrites an edit (status, limits, names, region).
 */
export async function ensureLocalServer(ctx: Pick<Ctx, 'db' | 'config' | 'clock' | 'log'>): Promise<ServerRow> {
  const { hostId, hostLabel, hostLocation } = ctx.config;
  if (!isServerId(hostId)) throw new Error(`HOST_ID must be 1-${SERVER_ID_MAX_LENGTH} characters long`);
  const now = ctx.clock.now();
  const { server, registered } = await withTx(ctx.db, async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [REGISTRY_LOCK]);
    const inserted = (await tx.query(
      `INSERT INTO servers (id, data_region, status, label, location, created_at, updated_at)
       SELECT $1::text, r.key, CASE WHEN EXISTS (SELECT 1 FROM servers) THEN 'pending' ELSE 'active' END, $2::text, $3::text, $4::timestamptz, $4::timestamptz
       FROM regions r WHERE r.is_default
       ON CONFLICT (id) DO NOTHING
       RETURNING *`,
      [hostId, hostLabel, hostLocation, now],
    )).rows[0] as ServerRow | undefined;
    if (inserted) return { server: inserted, registered: true };
    const filled = (await tx.query(
      `UPDATE servers SET
         label = CASE WHEN $2::text IS NOT NULL AND COALESCE(label, '') = '' THEN $2 ELSE label END,
         location = CASE WHEN $3::text IS NOT NULL AND COALESCE(location, '') = '' THEN $3 ELSE location END,
         updated_at = $4
       WHERE id = $1 AND (($2::text IS NOT NULL AND COALESCE(label, '') = '') OR ($3::text IS NOT NULL AND COALESCE(location, '') = ''))
       RETURNING *`,
      [hostId, hostLabel, hostLocation, now],
    )).rows[0] as ServerRow | undefined;
    const existing = filled ?? ((await tx.query('SELECT * FROM servers WHERE id=$1', [hostId])).rows[0] as ServerRow | undefined);
    // neither inserted nor found: the INSERT ... SELECT had no default region to take
    if (!existing) throw new Error('no default region in the registry to register the local server in');
    return { server: existing, registered: false };
  });
  if (registered) {
    const fields = { hostId: server.id, region: server.data_region, status: server.status };
    if (server.status === 'pending') {
      ctx.log.warn(fields, 'HOST_ID is not in the server registry: registered as pending (activate it when this host is meant to serve people, or fix HOST_ID if the host is already registered under another id)');
    } else {
      ctx.log.info(fields, 'local server registered');
    }
  }
  return server;
}
