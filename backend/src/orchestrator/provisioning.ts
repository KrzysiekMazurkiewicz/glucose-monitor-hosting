import { dataSourceEnv } from '../services/data-sources.js';
import { randomBytes } from 'node:crypto';
import type { Ctx } from '../ctx.js';
import { withAdvisoryLock, withTx } from '../db.js';
import { applyEvent, lockSub } from '../services/subscriptions.js';
import { enqueueEmail } from '../services/outbox.js';
import { audit } from '../services/audit.js';
import { publicInstanceUrl } from '../services/instance-address.js';
import { buildContainerSpec, containerNameFor, mongoDbNameFor, mongoUserFor } from '../services/instance-spec.js';
import { effectiveMaxInstances, usedSlots } from './capacity.js';
import { publishRoute, unpublishRoute } from './routing.js';

/** Symulacja crashu procesu w teście: propaguje się bez rollbacku (prawdziwy crash = brak rollbacku, wznowienie przez retry joba). */
export class SimulatedCrash extends Error {
  constructor(step: string) {
    super(`simulated crash after ${step}`);
    this.name = 'SimulatedCrash';
  }
}

export type ProvisionOutcome = 'active' | 'waitlisted' | 'failed' | 'already_active' | 'skipped' | 'locked';

const PROBE_ATTEMPTS = 20; // przerwy do 5 s, razem ok. 90 s: zimny start Nightscouta w 192 MB bywa wolny
const STEP_ATTEMPTS = 2;

interface InstRow {
  id: string; account_id: string; subscription_id: string; subdomain: string; status: string;
  container_id: string | null; mongo_db: string | null; mongo_user: string | null; mongo_password_enc: string | null;
  api_secret_enc: string; canonical_host?: string | null; provision_step?: string | null; provision_error?: string | null; settings: Record<string, unknown>; mem_limit_mb: number; host_id: string;
}

/**
 * Saga zakładania instancji. Każdy krok idempotentny:
 *  1 capacity  – rezerwacja slotu pod blokadą doradczą węzła (brak miejsca => waitlist, nie błąd)
 *  2 mongo     – baza + użytkownik readWrite tylko na swoją bazę (nazwy i hasło zapisane PRZED utworzeniem)
 *  3 container – ensureContainer (ta sama nazwa => ten sam kontener)
 *  4 probe     – GET /api/v1/status
 *  4b route    – (TRAEFIK_MODE=file) plik routingu Traefika
 *  5 finalize  – instancja running, subskrypcja active (PROVISION_OK), mail
 * Błąd kroku (po STEP_ATTEMPTS próbach) => rollback zasobów => subskrypcja failed.
 * `finalAttempt` = to ostatnia próba joba: nieoczekiwany wyjątek też kończy się rollbackiem.
 */
export async function provisionInstance(ctx: Ctx, instanceId: string, o: { finalAttempt?: boolean } = {}): Promise<ProvisionOutcome> {
  const lock = await withAdvisoryLock(ctx.db, `provision:${instanceId}`, () => runSaga(ctx, instanceId, o));
  return lock.acquired ? lock.value! : 'locked';
}

async function loadInstance(ctx: Ctx, id: string): Promise<{ inst: InstRow; subStatus: string; planPriceMinor: number } | null> {
  const r = await ctx.db.query(
    `SELECT i.*, s.status AS sub_status, COALESCE(s.locked_price_minor, 0) AS plan_price_minor
       FROM instances i JOIN subscriptions s ON s.id=i.subscription_id WHERE i.id=$1`,
    [id],
  );
  if (!r.rows[0]) return null;
  return { inst: r.rows[0], subStatus: r.rows[0].sub_status, planPriceMinor: Number(r.rows[0].plan_price_minor) };
}

async function step(ctx: Ctx, instanceId: string, name: string): Promise<void> {
  await ctx.db.query('UPDATE instances SET provision_step=$2, updated_at=$3 WHERE id=$1', [instanceId, name, ctx.clock.now()]);
  await ctx.hooks?.afterProvisionStep?.(name);
}

async function withRetries<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let a = 1; a <= STEP_ATTEMPTS; a++) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof SimulatedCrash) throw e;
      last = e;
      if (a < STEP_ATTEMPTS) await ctx.sleep(250 * a);
    }
  }
  throw last;
}

async function runSaga(ctx: Ctx, instanceId: string, o: { finalAttempt?: boolean }): Promise<ProvisionOutcome> {
  const loaded = await loadInstance(ctx, instanceId);
  if (!loaded) return 'skipped';
  let { inst } = loaded;
  if (inst.status === 'running' && loaded.subStatus === 'active') return 'already_active';
  if (loaded.subStatus !== 'provisioning') return 'skipped'; // nieopłacona / już failed / usunięta – nic nie zakładamy
  if (!['requested', 'waitlisted', 'provisioning', 'failed'].includes(inst.status)) return 'skipped';

  if (inst.provision_step === 'rolling_back') {
    // poprzednia próba zaczęła rollback i nie skończyła – kontynuujemy rollback, NIE idziemy „do przodu”
    await rollback(ctx, inst, inst.provision_error ?? 'previous failure');
    return 'failed';
  }
  if (ctx.config.freePlanOnlyTestMode && loaded.planPriceMinor > 0) {
    // tryb testowy: prawdziwe instancje tylko dla planu 0. Checkout to blokuje, ale saga też – np. admin retry-provisioning na starych danych z trybu fake
    ctx.log.warn({ instanceId: inst.id }, 'test mode: provisioning of a paid plan refused');
    return 'skipped';
  }
  try {
    // ---- 1. capacity (atomowo: blokada węzła + licznik + claim)
    const claim = await withTx(ctx.db, async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`capacity:${inst.host_id}`]);
      const cur = (await tx.query('SELECT status FROM instances WHERE id=$1 FOR UPDATE', [inst.id])).rows[0];
      if (cur.status === 'provisioning') return 'claimed' as const; // wznowienie – slot już nasz
      const used = await usedSlots(tx, inst.host_id);
      if (used >= await effectiveMaxInstances(ctx, tx)) {
        await tx.query(`UPDATE instances SET status='waitlisted', provision_step='capacity', updated_at=$2 WHERE id=$1`, [inst.id, ctx.clock.now()]);
        return 'full' as const;
      }
      await tx.query(`UPDATE instances SET status='provisioning', provision_step='capacity', provision_error=NULL, updated_at=$2 WHERE id=$1`, [inst.id, ctx.clock.now()]);
      return 'claimed' as const;
    });
    if (claim === 'full') {
      await withTx(ctx.db, async (tx) => {
        const acc = (await tx.query('SELECT email, locale FROM accounts WHERE id=$1', [inst.account_id])).rows[0];
        const now = ctx.clock.now();
        await tx.query(
          `INSERT INTO waitlist(email, locale, source, consent_at, instance_id, created_at) VALUES ($1,$2,'provisioning',$3,$4,$3)
           ON CONFLICT (lower(email)) DO UPDATE SET instance_id=EXCLUDED.instance_id, source='provisioning'`,
          [acc.email, acc.locale, now, inst.id],
        );
        await enqueueEmail(tx, now, { to: acc.email, template: 'waitlisted_paid', payload: { locale: acc.locale }, dedupeKey: `waitlisted:${inst.id}` });
        await audit(tx, now, { actorType: 'system', action: 'instance.waitlisted', entityType: 'instance', entityId: inst.id });
      });
      await ctx.hooks?.afterProvisionStep?.('waitlisted');
      return 'waitlisted';
    }
    await ctx.hooks?.afterProvisionStep?.('capacity');

    // ---- 2. mongo
    let password: string;
    if (inst.mongo_password_enc && inst.mongo_db && inst.mongo_user) {
      password = ctx.secretBox.decrypt(inst.mongo_password_enc, `instances.mongo_password:${inst.id}`);
    } else {
      password = randomBytes(24).toString('base64url');
      const db = mongoDbNameFor(inst.subdomain), user = mongoUserFor(inst.subdomain);
      await ctx.db.query(`UPDATE instances SET mongo_db=$2, mongo_user=$3, mongo_password_enc=$4 WHERE id=$1`, [
        inst.id, db, user, ctx.secretBox.encrypt(password, `instances.mongo_password:${inst.id}`),
      ]); // zapis przed utworzeniem: rollback zawsze wie, co sprzątać
      inst = { ...inst, mongo_db: db, mongo_user: user };
    }
    await withRetries(ctx, () => ctx.mongo.ensureTenant({ db: inst.mongo_db!, user: inst.mongo_user!, password }));
    await step(ctx, inst.id, 'mongo');

    // ---- 3. container
    const apiSecret = ctx.secretBox.decrypt(inst.api_secret_enc, `instances.api_secret:${inst.id}`);
    const spec = buildContainerSpec(ctx.config, {
      id: inst.id, subdomain: inst.subdomain, memLimitMb: inst.mem_limit_mb, mongoDb: inst.mongo_db!, mongoUser: inst.mongo_user!,
      mongoPassword: password, apiSecret, settings: inst.settings, sourceEnv: await dataSourceEnv(ctx, inst.id),
    });
    const c = await withRetries(ctx, () => ctx.runtime.ensureContainer(spec));
    await ctx.db.query('UPDATE instances SET container_id=$2, container_name=$3 WHERE id=$1', [inst.id, c.id, spec.name]);
    await step(ctx, inst.id, 'container');

    // ---- 4. probe
    let ok = false;
    let lastErr = 'no response';
    for (let a = 1; a <= PROBE_ATTEMPTS && !ok; a++) {
      const p = await ctx.runtime.probeStatus(spec.name).catch((e) => ({ ok: false, error: (e as Error).message }) as { ok: boolean; error?: string; httpStatus?: number });
      if (p.ok) ok = true;
      else {
        lastErr = p.error ?? `http ${p.httpStatus}`;
        if (a < PROBE_ATTEMPTS) await ctx.sleep(Math.min(5000, 500 * a));
      }
    }
    if (!ok) throw new Error(`status probe failed: ${lastErr}`);
    await step(ctx, inst.id, 'probe');

    // ---- 4b. routing (Traefik file provider): dopiero po udanej sondzie, żeby adres nie odpowiadał 502 przed startem Nightscouta
    await withRetries(ctx, () => publishRoute(ctx, inst.subdomain));
    await step(ctx, inst.id, 'route');

    // ---- 5. finalize
    const done = await withTx(ctx.db, async (tx, after) => {
      const sub = await lockSub(tx, inst.subscription_id);
      if (!sub) throw new Error('subscription vanished');
      if (sub.status !== 'provisioning') return 'skipped' as const;
      const now = ctx.clock.now();
      await tx.query(`UPDATE instances SET status='running', provision_step='done', provision_error=NULL, last_health_at=$2, health_ok=true, updated_at=$2 WHERE id=$1`, [inst.id, now]);
      await applyEvent(ctx, tx, after, sub, 'PROVISION_OK', { actor: { type: 'system' } });
      after(() => ctx.glucoseFeed?.instancesChanged()); // change streams: nowa baza na mapie przed pierwszym odczytem
      const acc = (await tx.query('SELECT email, locale FROM accounts WHERE id=$1', [inst.account_id])).rows[0];
      await enqueueEmail(tx, now, { to: acc.email, template: 'instance_ready', payload: { url: publicInstanceUrl(ctx.config, inst), locale: acc.locale }, dedupeKey: `ready:${inst.id}` });
      return 'active' as const;
    });
    return done === 'active' ? 'active' : 'skipped';
  } catch (e) {
    if (e instanceof SimulatedCrash) throw e;
    // Zwykła awaria: rollback i failed. (Przejściowy wyjątek np. bazy na nie-ostatniej próbie joba -> retry bez rollbacku.)
    const transientInfra = !o.finalAttempt && /ECONNREFUSED|ETIMEDOUT|connection terminated|too many clients/i.test((e as Error).message);
    if (transientInfra) throw e;
    await rollback(ctx, inst, (e as Error).message);
    return 'failed';
  }
}

/** Rollback wyłącznie zasobów tej sagi. Idempotentny; ponawialny. Nigdy nie dotyka instancji, która była kiedykolwiek `running`. */
export async function rollback(ctx: Ctx, inst: InstRow, reason: string): Promise<void> {
  const cur = (await ctx.db.query('SELECT status FROM instances WHERE id=$1', [inst.id])).rows[0];
  if (!cur || cur.status === 'running' || cur.status === 'stopped' || cur.status === 'deleted') return;
  await ctx.db.query(`UPDATE instances SET provision_step='rolling_back', provision_error=$2, updated_at=$3 WHERE id=$1`, [inst.id, reason.slice(0, 300), ctx.clock.now()]);
  const fresh = (await ctx.db.query('SELECT * FROM instances WHERE id=$1', [inst.id])).rows[0] as InstRow;
  const errors: string[] = [];
  try {
    await unpublishRoute(ctx, fresh.subdomain);
  } catch (e) {
    errors.push(`route: ${(e as Error).message}`);
  }
  try {
    await ctx.runtime.remove(containerNameFor(fresh.subdomain));
  } catch (e) {
    errors.push(`container: ${(e as Error).message}`);
  }
  if (fresh.mongo_db && fresh.mongo_user) {
    try {
      await ctx.mongo.dropTenant({ db: fresh.mongo_db, user: fresh.mongo_user });
    } catch (e) {
      errors.push(`mongo: ${(e as Error).message}`);
    }
  }
  if (errors.length) {
    // nie oznaczamy failed, dopóki zasoby nie posprzątane – job ponowi rollback
    throw new Error(`rollback incomplete: ${errors.join('; ')}`);
  }
  await withTx(ctx.db, async (tx, after) => {
    const now = ctx.clock.now();
    await tx.query(
      `UPDATE instances SET status='failed', container_id=NULL, container_name=NULL, mongo_db=NULL, mongo_user=NULL, mongo_password_enc=NULL, provision_step='rolled_back', provision_error=$2, updated_at=$3 WHERE id=$1`,
      [inst.id, reason.slice(0, 300), now],
    );
    const sub = await lockSub(tx, inst.subscription_id);
    if (sub && sub.status === 'provisioning') {
      await applyEvent(ctx, tx, after, sub, 'PROVISION_FAILED', { actor: { type: 'system' }, reason: 'provision_failed' });
      const acc = (await tx.query('SELECT email, locale FROM accounts WHERE id=$1', [inst.account_id])).rows[0];
      await enqueueEmail(tx, now, { to: acc.email, template: 'provisioning_failed', payload: { locale: acc.locale }, dedupeKey: `provfail:${inst.id}:${sub.version}` });
      // płatność została pobrana, a instancji nie ma => wymaga decyzji człowieka (zwrot / ponowienie)
      await audit(tx, now, { actorType: 'system', action: 'provision.failed_after_payment', entityType: 'subscription', entityId: sub.id, meta: { step: fresh.provision_step } });
    }
  });
}

/** Ponowienie przez admina: failed -> provisioning. */
export async function retryFailedProvisioning(ctx: Ctx, subscriptionId: string, actorId: string): Promise<boolean> {
  return withTx(ctx.db, async (tx, after) => {
    const sub = await lockSub(tx, subscriptionId);
    if (!sub) return false;
    const r = await applyEvent(ctx, tx, after, sub, 'PROVISION_RETRY', { actor: { type: 'admin', id: actorId } });
    return r.applied;
  });
}
