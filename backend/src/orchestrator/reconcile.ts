import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { buildContainerSpec, containerNameFor } from '../services/instance-spec.js';
import { dataSourceEnv } from '../services/data-sources.js';
import { publishRoute, unpublishRoute } from './routing.js';

/**
 * Dopasowanie kontenera do stanu subskrypcji. JEDYNE akcje: start / stop. Dane (Mongo, wolumeny, backupy) nigdy nie są tu ruszane.
 * active, past_due (grace) -> kontener działa; suspended, scheduled_deletion -> kontener zatrzymany.
 */
export async function reconcileInstance(ctx: Ctx, instanceId: string): Promise<'started' | 'stopped' | 'noop' | 'skipped'> {
  const r = await ctx.db.query(
    `SELECT i.id, i.subdomain, i.status AS istatus, s.status AS sstatus FROM instances i JOIN subscriptions s ON s.id=i.subscription_id WHERE i.id=$1`,
    [instanceId],
  );
  const row = r.rows[0];
  if (!row || !['running', 'stopped'].includes(row.istatus)) return 'skipped';
  const name = containerNameFor(row.subdomain);
  const shouldRun = row.sstatus === 'active' || row.sstatus === 'past_due';
  const shouldStop = row.sstatus === 'suspended' || row.sstatus === 'scheduled_deletion';
  if (!shouldRun && !shouldStop) return 'skipped';
  const now = ctx.clock.now();
  if (shouldStop) {
    await unpublishRoute(ctx, row.subdomain); // zawieszona instancja: adres przestaje odpowiadać (404), dane zostają
    await ctx.runtime.stop(name);
    await ctx.db.query(`UPDATE instances SET status='stopped', health_ok=false, updated_at=$2 WHERE id=$1`, [instanceId, now]);
    ctx.glucoseFeed?.instancesChanged(); // change streams: mapa baz działających instancji
    return 'stopped';
  }
  await ctx.runtime.start(name);
  await publishRoute(ctx, row.subdomain);
  await ctx.db.query(`UPDATE instances SET status='running', updated_at=$2 WHERE id=$1`, [instanceId, now]);
  ctx.glucoseFeed?.instancesChanged();
  return 'started';
}

export async function restartInstance(ctx: Ctx, instanceId: string): Promise<void> {
  const row = (await ctx.db.query(`SELECT subdomain, status FROM instances WHERE id=$1`, [instanceId])).rows[0];
  if (!row || row.status !== 'running') return;
  await ctx.runtime.restart(containerNameFor(row.subdomain));
  await withTx(ctx.db, async (tx) => {
    await tx.query(`UPDATE instances SET updated_at=$2 WHERE id=$1`, [instanceId, ctx.clock.now()]);
  });
}

/**
 * Kontener od nowa z aktualnym ENV (Źródła danych: CONNECT_* wtyczki `connect`). ENV Dockera nie da się zmienić w działającym
 * kontenerze, więc: usuń kontener i utwórz go z tej samej specyfikacji + nowe ENV. Mongo, backupy i adres zostają.
 * Tylko instancja `running` (zawieszonej nie budzimy); ponowienie jest bezpieczne (ensureContainer jest idempotentne).
 */
export async function recreateInstance(ctx: Ctx, instanceId: string): Promise<'recreated' | 'skipped'> {
  const i = (await ctx.db.query(
    `SELECT id, subdomain, status, mem_limit_mb, mongo_db, mongo_user, mongo_password_enc, api_secret_enc, settings FROM instances WHERE id=$1`,
    [instanceId],
  )).rows[0];
  if (!i || i.status !== 'running' || !i.mongo_db || !i.mongo_password_enc) return 'skipped';
  const spec = buildContainerSpec(ctx.config, {
    id: i.id, subdomain: i.subdomain, memLimitMb: i.mem_limit_mb, mongoDb: i.mongo_db, mongoUser: i.mongo_user,
    mongoPassword: ctx.secretBox.decrypt(i.mongo_password_enc, `instances.mongo_password:${i.id}`),
    apiSecret: ctx.secretBox.decrypt(i.api_secret_enc, `instances.api_secret:${i.id}`),
    settings: i.settings, sourceEnv: await dataSourceEnv(ctx, i.id),
  });
  await ctx.runtime.remove(spec.name);
  const c = await ctx.runtime.ensureContainer(spec);
  await ctx.db.query('UPDATE instances SET container_id=$2, container_name=$3, updated_at=$4 WHERE id=$1', [i.id, c.id, spec.name, ctx.clock.now()]);
  return 'recreated';
}
