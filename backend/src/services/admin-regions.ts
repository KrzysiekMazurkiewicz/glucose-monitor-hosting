/**
 * Admin console, regions and the server registry: read-only views (RL4). Counters per region for the overview card and the registry of servers
 * for the resources screen. Nothing here writes: the registry is edited in the database until the move to hosting (see docs/plans, "lite" scope).
 */
import type { Queryable } from '../db.js';
import { SLOT_STATUSES } from '../orchestrator/capacity.js';
import type { RegionStatus, ServerStatus } from '../domain/regions.js';
import { listRegions } from './regions.js';

/** People counted per instance status (a deleted instance is gone for the console). */
const PEOPLE_STATUSES = ['requested', 'waitlisted', 'provisioning', 'running', 'stopped', 'failed'] as const;

export interface AdminRegionCounters {
  key: string;
  name: string;
  status: RegionStatus;
  isDefault: boolean;
  /** registry rows of the region: `active` ones and all of them (pending and retired too) */
  servers: { active: number; total: number };
  /** instances (people) that are not deleted, by status */
  people: { total: number } & Record<(typeof PEOPLE_STATUSES)[number], number>;
  /** accounts that own at least one person in the region in a seat status (SLOT_STATUSES): an abandoned checkout or a failed setup is not a client yet */
  clients: number;
  /**
   * Seats taken in the region (instances in a seat status, see SLOT_STATUSES) and the seats its active servers can hold:
   * the sum of their own limits, 0 without an active server, and null as soon as one active server has no limit of its own
   * (then only the global beta-seat limit of the settings applies).
   */
  seats: { taken: number; total: number | null };
}

/** `GET /v1/admin/regions`: one entry per region of the registry, the default one first. Counters only. */
export async function adminRegions(q: Queryable): Promise<{ items: AdminRegionCounters[] }> {
  const regions = await listRegions(q);
  const servers = (await q.query('SELECT data_region, status, max_instances FROM servers')).rows as { data_region: string; status: ServerStatus; max_instances: number | null }[];
  const people = (await q.query(
    `SELECT data_region, status, count(*)::int AS n FROM instances WHERE status <> 'deleted' GROUP BY data_region, status`,
  )).rows as { data_region: string; status: string; n: number }[];
  const perRegion = (await q.query(
    `SELECT data_region, count(DISTINCT account_id) FILTER (WHERE status IN ${SLOT_STATUSES})::int AS clients, count(*) FILTER (WHERE status IN ${SLOT_STATUSES})::int AS seats
       FROM instances WHERE status <> 'deleted' GROUP BY data_region`,
  )).rows as { data_region: string; clients: number; seats: number }[];

  return {
    items: regions.map((r) => {
      const own = servers.filter((s) => s.data_region === r.key);
      const active = own.filter((s) => s.status === 'active');
      const byStatus = people.filter((p) => p.data_region === r.key);
      const count = (status: string) => byStatus.find((p) => p.status === status)?.n ?? 0;
      return {
        key: r.key,
        name: r.name,
        status: r.status,
        isDefault: r.is_default,
        servers: { active: active.length, total: own.length },
        people: {
          total: byStatus.reduce((sum, p) => sum + p.n, 0),
          ...(Object.fromEntries(PEOPLE_STATUSES.map((s) => [s, count(s)])) as Record<(typeof PEOPLE_STATUSES)[number], number>),
        },
        clients: perRegion.find((c) => c.data_region === r.key)?.clients ?? 0,
        seats: {
          taken: perRegion.find((c) => c.data_region === r.key)?.seats ?? 0,
          total: active.some((s) => s.max_instances === null) ? null : active.reduce((sum, s) => sum + (s.max_instances ?? 0), 0),
        },
      };
    }),
  };
}

export interface AdminRegistryServer {
  /** the HOST_ID the instances of this server carry */
  id: string;
  region: string;
  status: ServerStatus;
  label: string | null;
  location: string | null;
  /** null = no limit of its own (only the global beta-seat limit applies) */
  maxInstances: number | null;
  /** instances (people) that are not deleted and live on this server */
  instances: number;
}

/** The server registry for the resources screen, read-only: live servers first, then retired ones, by region and id. */
export async function adminRegistry(q: Queryable): Promise<AdminRegistryServer[]> {
  const rows = (await q.query(
    `SELECT s.id, s.data_region, s.status, s.label, s.location, s.max_instances,
            (SELECT count(*)::int FROM instances i WHERE i.host_id = s.id AND i.status <> 'deleted') AS instances
       FROM servers s ORDER BY (s.status = 'retired'), s.data_region, s.id`,
  )).rows as { id: string; data_region: string; status: ServerStatus; label: string | null; location: string | null; max_instances: number | null; instances: number }[];
  return rows.map((r) => ({ id: r.id, region: r.data_region, status: r.status, label: r.label, location: r.location, maxInstances: r.max_instances, instances: r.instances }));
}
