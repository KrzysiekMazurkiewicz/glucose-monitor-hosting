import type { Queryable } from '../../src/db.js';
import type { ServerStatus } from '../../src/domain/regions.js';

/**
 * Puts `hostId` in the server registry so that a raw `INSERT INTO instances ... host_id` satisfies the composite foreign key
 * (`instances(host_id, data_region)` -> `servers`). The harness already registers its own `config.hostId`; this is for any other host.
 * Idempotent: an existing server keeps its row.
 */
export async function registerHost(q: Queryable, hostId: string, o: { region?: string; status?: ServerStatus } = {}): Promise<void> {
  await q.query('INSERT INTO servers (id, data_region, status) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING', [hostId, o.region ?? 'eu-central', o.status ?? 'active']);
}
