import type { Ctx } from '../../ctx.js';
import type { Queryable } from '../../db.js';
import { getBuildWindow } from './settings.js';
import type { BuildRow } from './types.js';
import { nextAllowedStart, type BuildWindow } from './window.js';

/** Model kolejki do liczenia ETA: jedno budowanie naraz, FIFO wg queue_seq, start dozwolony tylko w oknie budowania. */
export interface QueueModel {
  now: Date;
  window: BuildWindow;
  building: BuildRow | null;
  queued: BuildRow[];
  medianMs: number;
  etaStart: Map<string, Date>;
}

export async function medianBuildMs(ctx: Ctx, q: Queryable): Promise<number> {
  const r = await q.query(
    `SELECT EXTRACT(EPOCH FROM (finished_at - started_at)) * 1000 AS ms FROM aaps_builds
      WHERE status='done' AND started_at IS NOT NULL AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 10`,
  );
  const xs = (r.rows as { ms: string | number }[]).map((x) => Number(x.ms)).filter((x) => x > 0).sort((a, b) => a - b);
  if (xs.length === 0) return ctx.config.aaps.defaultBuildMs;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : Math.round((xs[mid - 1]! + xs[mid]!) / 2);
}

export async function loadQueueModel(ctx: Ctx, q: Queryable = ctx.db): Promise<QueueModel> {
  const now = ctx.clock.now();
  const window = await getBuildWindow(ctx, q);
  const rows = (await q.query(`SELECT * FROM aaps_builds WHERE status IN ('queued','building') ORDER BY queue_seq`)).rows as BuildRow[];
  const building = rows.find((r) => r.status === 'building') ?? null;
  const queued = rows.filter((r) => r.status === 'queued');
  const medianMs = await medianBuildMs(ctx, q);
  const etaStart = new Map<string, Date>();
  // symulacja: od końca trwającego budowania; każde kolejne zlecenie startuje najwcześniej w oknie budowania (i nie przed backoffem)
  let t = building ? Math.max(now.getTime(), (building.started_at ?? now).getTime() + medianMs) : now.getTime();
  for (const b of queued) {
    const earliest = new Date(Math.max(t, b.not_before.getTime(), now.getTime()));
    const start = nextAllowedStart(window, earliest) ?? earliest;
    etaStart.set(b.id, start);
    t = start.getTime() + medianMs;
  }
  return { now, window, building, queued, medianMs, etaStart };
}
