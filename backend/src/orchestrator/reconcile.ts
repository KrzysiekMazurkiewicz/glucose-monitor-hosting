import type { Ctx } from '../ctx.js';
import { withAdvisoryLock, withTx } from '../db.js';
import { ContainerRenameRefused, type ContainerInfo, type ContainerSpec } from '../ports.js';
import { audit } from '../services/audit.js';
import { buildContainerSpec, containerNameFor } from '../services/instance-spec.js';
import { dataSourceEnv } from '../services/data-sources.js';
import { SimulatedCrash } from './provisioning.js';
import { publishRoute, unpublishRoute } from './routing.js';

/**
 * Dopasowanie kontenera do stanu subskrypcji. JEDYNE akcje: start / stop, a brakujący kontener (prune, przenosiny, przerwana operacja)
 * powstaje od nowa ze specyfikacji w bazie (AUD-010). Dane (Mongo, wolumeny, backupy) nigdy nie są tu ruszane.
 * active, past_due (grace) -> kontener działa; suspended, scheduled_deletion -> kontener zatrzymany.
 */
export async function reconcileInstance(ctx: Ctx, instanceId: string): Promise<'started' | 'stopped' | 'noop' | 'skipped'> {
  return withInstanceLock(ctx, instanceId, async () => {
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
    await settleRecreate(ctx, name); // po przerwanym recreate: jeden kontener o właściwej nazwie, zanim cokolwiek zrobimy
    const now = ctx.clock.now();
    if (shouldStop) {
      await unpublishRoute(ctx, row.subdomain); // zawieszona instancja: adres przestaje odpowiadać (404), dane zostają
      await ctx.runtime.stop(name);
      await ctx.db.query(`UPDATE instances SET status='stopped', health_ok=false, reconcile_failures=0, reconcile_failed_at=NULL, updated_at=$2 WHERE id=$1`, [instanceId, now]);
      ctx.glucoseFeed?.instancesChanged(); // change streams: mapa baz działających instancji
      return 'stopped';
    }
    if (await ctx.runtime.inspect(name)) await ctx.runtime.start(name);
    else await createFromDb(ctx, instanceId); // opłacona instancja bez kontenera: utworzony ze specyfikacji w bazie i uruchomiony
    await publishRoute(ctx, row.subdomain);
    await ctx.db.query(`UPDATE instances SET status='running', reconcile_failures=0, reconcile_failed_at=NULL, updated_at=$2 WHERE id=$1`, [instanceId, now]);
    ctx.glucoseFeed?.instancesChanged();
    return 'started';
  });
}

export async function restartInstance(ctx: Ctx, instanceId: string): Promise<void> {
  return withInstanceLock(ctx, instanceId, async () => {
    const row = (await ctx.db.query(`SELECT subdomain, status FROM instances WHERE id=$1`, [instanceId])).rows[0];
    if (!row || row.status !== 'running') return;
    const name = containerNameFor(row.subdomain);
    await settleRecreate(ctx, name);
    if (await ctx.runtime.inspect(name)) await ctx.runtime.restart(name);
    else await createFromDb(ctx, instanceId); // brakujący kontener: restart z panelu tworzy go ze specyfikacji w bazie (AUD-010)
    await withTx(ctx.db, async (tx) => {
      await tx.query(`UPDATE instances SET reconcile_failures=0, reconcile_failed_at=NULL, updated_at=$2 WHERE id=$1`, [instanceId, ctx.clock.now()]);
    });
  });
}

/**
 * Kontener od nowa z aktualnym ENV (Źródła danych: CONNECT_* wtyczki `connect`). ENV Dockera nie da się zmienić w działającym
 * kontenerze, więc nowy kontener powstaje z tej samej specyfikacji + nowe ENV. Mongo, backupy i adres zostają.
 * Tylko instancja `running` (zawieszonej nie budzimy). Kolejność (AUD-010): stary dostaje nazwę `ns-<sub>.old` i działa dalej, nowy powstaje i przechodzi
 * sondę, dopiero potem stary jest usuwany. Brak obrazu albo nieudana sonda = nowy usunięty, stary wraca pod właściwą nazwę. Proces przerwany w połowie
 * zostawia stan, który następny reconcile, restart albo recreate sprowadza do jednego kontenera (settleRecreate), bez tworzenia trzeciego.
 */
export async function recreateInstance(ctx: Ctx, instanceId: string): Promise<'recreated' | 'skipped'> {
  return withInstanceLock(ctx, instanceId, async () => {
    const i = await storedInstance(ctx, instanceId);
    if (!i || i.status !== 'running') return 'skipped';
    const spec = await storedSpec(ctx, i);
    if (!spec) return 'skipped';
    await settleRecreate(ctx, spec.name);
    const old = previousContainerName(spec.name);
    let moved = false;
    if (await ctx.runtime.inspect(spec.name)) {
      try {
        await ctx.runtime.rename(spec.name, old);
        moved = true;
      } catch (e) {
        if (!(e instanceof ContainerRenameRefused)) throw e;
        // docker-guard bez reguły zmiany nazwy: jak dotąd usuń i utwórz, ale najpierw próbne create (brak obrazu albo odmowa guarda = stary zostaje);
        // nieudany start nowego zostawia instancję bez kontenera, który odtworzy reconcile
        ctx.log.warn({ instanceId }, 'docker-guard refuses container rename: recreating without a fallback container, update docker-guard');
        await ctx.runtime.checkCreatable(spec);
        await ctx.runtime.remove(spec.name);
      }
    }
    await ctx.hooks?.afterRecreateStep?.('rename');
    let c: ContainerInfo;
    try {
      c = await ctx.runtime.ensureContainer(spec);
      await ctx.hooks?.afterRecreateStep?.('create');
      if (moved) await probeUntilAlive(ctx, spec.name); // bez starego nie ma do czego wracać: nowy zostaje, sonda zdrowia go obserwuje
    } catch (e) {
      if (e instanceof SimulatedCrash) throw e; // test przerwania w połowie: prawdziwy crash też nie sprząta
      if (moved) {
        await restorePrevious(ctx, spec.name).catch((re) => ctx.log.error({ instanceId, err: msg(re) }, 'recreate: previous container not restored (the next reconcile settles it)'));
      }
      throw e;
    }
    await ctx.db.query(
      'UPDATE instances SET container_id=$2, container_name=$3, reconcile_failures=0, reconcile_failed_at=NULL, updated_at=$4 WHERE id=$1',
      [i.id, c.id, spec.name, ctx.clock.now()],
    );
    if (moved) await ctx.runtime.remove(old); // błąd tutaj: ponowione zadanie zastanie oba kontenery i zostawi nowy (settleRecreate)
    return 'recreated';
  });
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Tymczasowa nazwa starego kontenera na czas recreate. Kropki nie ma w żadnej subdomenie, więc nazwa nie należy do innej instancji. */
export const previousContainerName = (name: string) => `${name}.old`;

/** Po tylu kolejnych nieudanych zadaniach instance.reconcile powstaje wpis audytu instance.reconcile_failed dla admina („Wymaga uwagi”, AUD-010). */
export const RECONCILE_FAILED_AFTER = 3;

/**
 * Ostatnia próba zadania instance.reconcile nie powiodła się: licznik kolejnych porażek instancji (zeruje go udany reconcile, restart albo recreate,
 * bo po nich kontener działa), log, a przy RECONCILE_FAILED_AFTER wpis audytu. Pola wpisu: id instancji, id subskrypcji, statusy i skrócony błąd,
 * bez danych osobowych.
 */
export async function recordReconcileFailure(ctx: Ctx, instanceId: string, err: unknown): Promise<void> {
  const now = ctx.clock.now();
  const r = (await ctx.db.query(
    `UPDATE instances i SET reconcile_failures=i.reconcile_failures+1, reconcile_failed_at=$2 FROM subscriptions s
      WHERE i.id=$1 AND s.id=i.subscription_id RETURNING i.reconcile_failures, i.status, i.subscription_id, s.status AS sstatus`,
    [instanceId, now],
  )).rows[0];
  if (!r) return;
  const error = msg(err).replace(/\s+/g, ' ').slice(0, 200);
  ctx.log.error({ instanceId, failures: r.reconcile_failures, err: error }, 'instance reconcile failed after all attempts');
  if (r.reconcile_failures !== RECONCILE_FAILED_AFTER) return;
  await audit(ctx.db, now, {
    actorType: 'system', action: 'instance.reconcile_failed', entityType: 'instance', entityId: instanceId,
    meta: { failures: r.reconcile_failures, subscriptionId: r.subscription_id, instanceStatus: r.status, subscriptionStatus: r.sstatus, error },
  });
}

/** Ile razy i co ile próbujemy wziąć blokadę instancji, zanim zadanie odda się kolejce do ponowienia (saga kończy się zwykle w tej chwili). */
const LOCK_TRIES = 5;
const LOCK_WAIT_MS = 1000;

/**
 * Jedna operacja na kontenerze instancji naraz: reconcile, restart, recreate i saga zakładania biorą tę samą blokadę doradczą `provision:<id>`.
 * Dwa reconcile (zadanie po płatności i ze sweepa) nie utworzą dwóch kontenerów ani nie wejdą w recreate w połowie zmiany nazwy.
 * Zajęta po kilku próbach = błąd; kolejka ponowi zadanie z odstępem.
 */
async function withInstanceLock<T>(ctx: Ctx, instanceId: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const r = await withAdvisoryLock(ctx.db, `provision:${instanceId}`, fn);
    if (r.acquired) return r.value!;
    if (attempt >= LOCK_TRIES) throw new Error(`instance ${instanceId} busy: another container operation is in progress, retry later`);
    await ctx.sleep(LOCK_WAIT_MS);
  }
}

interface StoredInstance {
  id: string; subdomain: string; status: string; mem_limit_mb: number;
  mongo_db: string | null; mongo_user: string | null; mongo_password_enc: string | null; api_secret_enc: string; settings: Record<string, unknown>;
}

async function storedInstance(ctx: Ctx, instanceId: string): Promise<StoredInstance | undefined> {
  return (await ctx.db.query(
    `SELECT id, subdomain, status, mem_limit_mb, mongo_db, mongo_user, mongo_password_enc, api_secret_enc, settings FROM instances WHERE id=$1`,
    [instanceId],
  )).rows[0];
}

/**
 * Specyfikacja kontenera z bazy (sekrety odszyfrowane, ENV źródła danych): ta sama dla recreate, reconcile i restartu brakującego kontenera.
 * null = instancja bez danych dostępowych (saga nieukończona), nie ma z czego zbudować kontenera.
 */
async function storedSpec(ctx: Ctx, i: StoredInstance): Promise<ContainerSpec | null> {
  if (!i.mongo_db || !i.mongo_user || !i.mongo_password_enc) return null;
  return buildContainerSpec(ctx.config, {
    id: i.id, subdomain: i.subdomain, memLimitMb: i.mem_limit_mb, mongoDb: i.mongo_db, mongoUser: i.mongo_user,
    mongoPassword: ctx.secretBox.decrypt(i.mongo_password_enc, `instances.mongo_password:${i.id}`),
    apiSecret: ctx.secretBox.decrypt(i.api_secret_enc, `instances.api_secret:${i.id}`),
    settings: i.settings, sourceEnv: await dataSourceEnv(ctx, i.id),
  });
}

/** Brakujący kontener powstaje ze specyfikacji w bazie i startuje. Obrazu nie pobieramy (docker-guard tego nie przepuszcza). */
async function createFromDb(ctx: Ctx, instanceId: string): Promise<void> {
  const i = await storedInstance(ctx, instanceId);
  const spec = i ? await storedSpec(ctx, i) : null;
  if (!spec) throw new Error(`instance ${instanceId}: container is missing and the database has no credentials to rebuild it`);
  const c = await ctx.runtime.ensureContainer(spec);
  await ctx.db.query('UPDATE instances SET container_id=$2, container_name=$3, updated_at=$4 WHERE id=$1', [instanceId, c.id, spec.name, ctx.clock.now()]);
}

/**
 * Porządek po przerwanym recreate (restart orchestratora, błąd przywracania); żaden kontener nie powstaje:
 *  - jest tylko stary (`ns-<sub>.old`): wraca pod właściwą nazwę (cały czas działał);
 *  - są oba: zostaje nowy, jeśli odpowiada na sondę, inaczej nowy jest usuwany, a stary wraca.
 */
async function settleRecreate(ctx: Ctx, name: string): Promise<void> {
  const old = previousContainerName(name);
  if (!(await ctx.runtime.inspect(old))) return;
  if (!(await ctx.runtime.inspect(name))) return ctx.runtime.rename(old, name);
  const alive = await probeUntilAlive(ctx, name).then(() => true, () => false);
  if (alive) return ctx.runtime.remove(old);
  await restorePrevious(ctx, name);
}

/** Nowy kontener (jeśli powstał) usunięty, stary wraca pod właściwą nazwę. */
async function restorePrevious(ctx: Ctx, name: string): Promise<void> {
  await ctx.runtime.remove(name);
  await ctx.runtime.rename(previousContainerName(name), name);
}

const PROBE_ATTEMPTS = 20; // jak w sadze: przerwy do 5 s, razem ok. 90 s (zimny start Nightscouta w 192 MB bywa wolny)

/** GET /api/v1/status nowego kontenera, aż odpowie; brak odpowiedzi po PROBE_ATTEMPTS = błąd z ostatnią przyczyną. */
async function probeUntilAlive(ctx: Ctx, name: string): Promise<void> {
  let lastErr = 'no response';
  for (let a = 1; a <= PROBE_ATTEMPTS; a++) {
    let p: { ok: boolean; error?: string; httpStatus?: number };
    try {
      p = await ctx.runtime.probeStatus(name);
    } catch (e) {
      p = { ok: false, error: msg(e) };
    }
    if (p.ok) return;
    lastErr = p.error ?? `http ${p.httpStatus}`;
    if (a < PROBE_ATTEMPTS) await ctx.sleep(Math.min(5000, 500 * a));
  }
  throw new Error(`status probe failed: ${lastErr}`);
}
