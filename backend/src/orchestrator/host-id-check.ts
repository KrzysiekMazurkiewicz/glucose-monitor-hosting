import type { Ctx } from '../ctx.js';

/**
 * Start orchestratora (AUD-092): HOST_ID, który nie jest aktywnym serwerem w rejestrze, przy nieusuniętych instancjach innego hosta bez żywego
 * heartbeatu (żaden jego orchestrator nie skończył przebiegu w czasie stale_after_ms) to najpewniej przenosiny z literówką albo bez HOST_ID.
 * Pętle filtrują po host_id, więc te instancje straciłyby sondy, alarmy, kopie i routing – odmowa startu z nazwą zmiennej. Pusty albo
 * nieaktywny rejestr nie wystarczy (API rejestruje HOST_ID jako `pending` przy starcie). Świadoma zmiana: ALLOW_HOST_ID_CHANGE=true
 * (runbook przenosin w docs/DEPLOY.md) – wtedy tylko ostrzeżenie.
 */
export async function assertHostIdKnown(ctx: Pick<Ctx, 'db' | 'config' | 'clock' | 'log'>): Promise<void> {
  const hostId = ctx.config.hostId;
  const own = (await ctx.db.query('SELECT status FROM servers WHERE id=$1', [hostId])).rows[0] as { status: string } | undefined;
  if (own?.status === 'active') return;
  const orphans = (await ctx.db.query(
    `SELECT i.host_id, count(*)::int AS n FROM instances i
      WHERE i.status <> 'deleted' AND i.host_id <> $1
        AND NOT EXISTS (SELECT 1 FROM orchestrator_heartbeats h
                         WHERE h.host_id = i.host_id AND h.finished_at >= $2::timestamptz - make_interval(secs => h.stale_after_ms / 1000.0))
      GROUP BY i.host_id ORDER BY i.host_id`,
    [hostId, ctx.clock.now()],
  )).rows as { host_id: string; n: number }[];
  if (!orphans.length) return;
  const total = orphans.reduce((a, o) => a + o.n, 0);
  const hosts = orphans.map((o) => o.host_id).join(', ');
  if (ctx.config.allowHostIdChange) {
    ctx.log.warn({ check: 'host-id', hostId, otherHosts: orphans.map((o) => o.host_id), instances: total }, 'ALLOW_HOST_ID_CHANGE=true: starting with a HOST_ID that is not an active server while instances of other hosts have no live orchestrator');
    return;
  }
  throw new Error(
    `Refusing to start: HOST_ID=${hostId} is not an active server in the registry, while ${total} instance(s) on host(s) ${hosts} have no live orchestrator heartbeat. `
    + 'Set HOST_ID to the id this host had before (the instances would otherwise lose glucose polling, alarms, backups and routing), '
    + 'or set ALLOW_HOST_ID_CHANGE=true for a deliberate move (docs/DEPLOY.md).',
  );
}
