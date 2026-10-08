import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileRouteWriter } from '../../src/infra/traefik-file.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness } from '../helpers/harness.js';
import { runMaintenanceTick, runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { reconcileRoutes } from '../../src/orchestrator/routing.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const fileMode = { TRAEFIK_MODE: 'file', GRACE_DAYS: '7', RETENTION_DAYS: '60', DELETION_WARNING_DAYS: '14' };

async function active(sub: string) {
  const o = await placeOrder(h!, { subdomain: sub });
  await payRecurring(h!, o, { providerSubId: `sub_${sub}` });
  await h!.queue.drain();
  return o;
}

describe('TRAEFIK_MODE=file w sadze i cyklu życia instancji', () => {
  it('po udanej sondzie powstaje trasa, a kontener nie niesie etykiet traefik.*', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-one');
    expect(await h.routes.listRoutes()).toEqual(['route-one']);
    const labels = h.runtime.containers.get('ns-route-one')!.spec.labels;
    expect(Object.keys(labels).filter((k) => k.startsWith('traefik'))).toEqual([]);
    expect(labels.saas).toBe('true');
  });
  it('tryb labels (domyślny): żadnych tras, etykiety traefik.* na kontenerze', async () => {
    h = await createHarness();
    await active('route-two');
    expect(h.routes.writes).toEqual([]);
    expect(h.runtime.containers.get('ns-route-two')!.spec.labels['traefik.enable']).toBe('true');
  });
  it('nieudana sonda => rollback usuwa trasę i kontener; trasa nie powstała przed sondą', async () => {
    h = await createHarness({ env: fileMode });
    h.runtime.probeOk = false;
    await active('route-bad');
    expect(h.routes.writes).toEqual([]);
    expect(await h.routes.listRoutes()).toEqual([]);
    expect(h.runtime.containers.size).toBe(0);
  });
  it('błąd zapisu trasy => rollback (kontener i baza posprzątane), instancja failed', async () => {
    h = await createHarness({ env: fileMode });
    h.routes.failWrite = true;
    const o = await active('route-fail');
    expect((await subRow(h, o.subscriptionId)).status).toBe('failed');
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    expect(h.routes.removes).toContain('route-fail');
  });
  it('zawieszenie (brak płatności) zdejmuje trasę, ale zostawia dane; płatność przywraca trasę', async () => {
    h = await createHarness({ env: fileMode });
    const o = await active('route-susp');
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_1', subscriptionId: o.subscriptionId, providerSubId: 'sub_route-susp', amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    expect((await subRow(h, o.subscriptionId)).status).toBe('suspended');
    expect(await h.routes.listRoutes()).toEqual([]);
    expect(h.mongo.tenants.size).toBe(1); // dane nietknięte
    await payRecurring(h, o, { providerSubId: 'sub_route-susp', invoiceId: 'in_rescue_1' });
    await h.queue.drain();
    expect(await h.routes.listRoutes()).toEqual(['route-susp']);
  });
  it('purge po delete_after usuwa trasę razem z kontenerem', async () => {
    h = await createHarness({ env: fileMode });
    const o = await active('route-purge');
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_f_2', subscriptionId: o.subscriptionId, providerSubId: 'sub_route-purge', amount: 349, currency: 'eur' }), { created: h.clock.now() }));
    await h.queue.drain();
    h.clock.advanceDays(8);
    await runSchedulerTick(h.ctx);
    await h.queue.drain();
    h.clock.set((await subRow(h, o.subscriptionId)).warn_deletion_at);
    await runSchedulerTick(h.ctx);
    h.clock.set((await subRow(h, o.subscriptionId)).delete_after);
    h.routes.routes.add('route-purge'); // trasa wróciła (np. ręcznie) – purge i tak ją sprząta
    const r = await runSchedulerTick(h.ctx);
    expect(r.purged).toBe(1);
    expect(h.routes.removes).toContain('route-purge');
    expect(await h.routes.listRoutes()).toEqual([]);
  });
  it('reconcileRoutes: dopisuje brakującą trasę running, plik bez wiersza w bazie zostawia; w trybie labels nic nie robi', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-keep');
    h.routes.routes.delete('route-keep');        // plik zniknął
    h.routes.routes.add('route-orphan');         // plik bez instancji: baza go nie zna, więc zostaje (AUD-092; usuwane są stopped/failed/deleted)
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 1, removed: 0 });
    expect(await h.routes.listRoutes()).toEqual(['route-keep', 'route-orphan']);
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
    await h.close();
    h = await createHarness();
    h.routes.routes.add('x-orphan');
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
  });
  it('reconcileRoutes przepisuje plik running, gdy treść różni się od routeFileOpts', async () => {
    h = await createHarness({ env: { ...fileMode, BASE_DOMAIN: 'glucarehub.com', INSTANCE_HOST_SUFFIX: '', LEGACY_BASE_DOMAIN: 'old.example', LEGACY_INSTANCE_HOST_SUFFIX: '-gh' } });
    await active('route-keep');
    const dir = await mkdtemp(join(tmpdir(), 'reconcile-'));
    try {
      const w = new FileRouteWriter({
        dir, baseDomain: 'glucarehub.com', hostSuffix: '', entryPoint: h.config.traefik.entryPoint,
        tls: h.config.traefik.tls, middlewares: h.config.traefik.middlewares,
      });
      await h.ctx.db.query(
        `UPDATE instances SET canonical_host=$2, legacy_host=NULL, legacy_until=NULL WHERE subdomain=$1`,
        ['route-keep', 'route-keep.glucarehub.com'],
      );
      await w.writeRoute('route-keep', { legacyHost: 'route-keep-gh.old.example' });
      h.ctx.routes = w;
      expect(await reconcileRoutes(h.ctx)).toEqual({ written: 1, removed: 0 });
      const y = await readFile(join(dir, 'ns-route-keep.yml'), 'utf8');
      expect(y).toContain('rule: "Host(`route-keep.glucarehub.com`)"');
      expect(y).not.toContain('old.example');
      expect(y).not.toContain('-legacy:');
      expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('reconcileRoutes przy złym HOST_ID albo starszej bazie (AUD-092)', () => {
  /** ctx z innym HOST_ID i podsłuchem warn (jak orchestrator uruchomiony z literówką albo ALLOW_HOST_ID_CHANGE) */
  function asHost(hostId: string) {
    const warns: unknown[] = [];
    const ctx = { ...h!.ctx, config: { ...h!.ctx.config, hostId }, log: { ...h!.ctx.log, warn: (obj: unknown) => { warns.push(obj); } } };
    return { ctx, warns };
  }

  it('instancja running na hoście A i jej plik; reconcileRoutes z HOST_ID=B zostawia plik (warn z samą liczbą)', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-host-a');
    const b = asHost('host-b');
    expect(await reconcileRoutes(b.ctx)).toEqual({ written: 0, removed: 0 });
    expect(await h.routes.listRoutes()).toEqual(['route-host-a']);
    expect(h.routes.removes).toEqual([]);
    expect(b.warns).toEqual([expect.objectContaining({ hostId: 'host-b', kept: 1, otherHost: 1, unknown: 0 })]);
    expect(JSON.stringify(b.warns)).not.toContain('route-host-a'); // subdomena bywa imieniem osoby: w logu tylko liczby
    expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 }); // właściwy HOST_ID: wszystko na miejscu
  });

  it('plik subdomeny nieznanej bazie (przywrócona starsza baza) i plik instancji jeszcze nieutworzonej zostają', async () => {
    h = await createHarness({ env: fileMode });
    await active('route-known');
    h.routes.routes.add('route-newer');                // instancja założona po zrzucie bazy: kontener i plik są, wiersza nie ma
    await placeOrder(h, { subdomain: 'route-pending' }); // w tej bazie dopiero `requested` (bez kontenera), a plik już jest
    h.routes.routes.add('route-pending');
    const self = asHost(h.config.hostId);
    expect(await reconcileRoutes(self.ctx)).toEqual({ written: 0, removed: 0 });
    expect(await h.routes.listRoutes()).toEqual(['route-known', 'route-newer', 'route-pending']);
    expect(self.warns).toEqual([expect.objectContaining({ kept: 2, otherHost: 0, unknown: 1 })]);
  });

  it('instancja zatrzymana, nieudana albo usunięta na tym hoście: plik usunięty jak dotąd, bez warn', async () => {
    h = await createHarness({ env: fileMode });
    for (const s of ['route-stopped', 'route-failed', 'route-deleted', 'route-live']) await active(s);
    await h.ctx.db.query(
      `UPDATE instances SET status = CASE subdomain WHEN 'route-stopped' THEN 'stopped' WHEN 'route-failed' THEN 'failed' ELSE 'deleted' END
        WHERE subdomain IN ('route-stopped', 'route-failed', 'route-deleted')`,
    );
    const self = asHost(h.config.hostId);
    expect(await reconcileRoutes(self.ctx)).toEqual({ written: 0, removed: 3 });
    expect(await h.routes.listRoutes()).toEqual(['route-live']);
    expect(self.warns).toEqual([]);
  });
});

describe('okno starego hosta w orchestratorze', () => {
  const envNew = { ...fileMode, BASE_DOMAIN: 'glucarehub.com', INSTANCE_HOST_SUFFIX: '', LEGACY_BASE_DOMAIN: 'old.example', LEGACY_INSTANCE_HOST_SUFFIX: '-gh' };
  async function withDualFile(dir: string) {
    await active('route-keep');
    const w = new FileRouteWriter({
      dir, baseDomain: 'glucarehub.com', hostSuffix: '', entryPoint: h!.config.traefik.entryPoint,
      tls: h!.config.traefik.tls, middlewares: h!.config.traefik.middlewares,
    });
    await w.writeRoute('route-keep', { legacyHost: 'route-keep-gh.old.example' });
    h!.ctx.routes = w;
    return w;
  }

  it('tick legacyHosts sam wygasza stary router po legacy_until, bez bramki --only / --all-confirmed', async () => {
    h = await createHarness({ env: envNew });
    const dir = await mkdtemp(join(tmpdir(), 'tick-'));
    try {
      await withDualFile(dir);
      const until = new Date(h.clock.now().getTime() + 60 * 86_400_000);
      await h.ctx.db.query(
        `UPDATE instances SET canonical_host='route-keep.glucarehub.com', legacy_host='route-keep-gh.old.example', legacy_until=$1 WHERE subdomain='route-keep'`,
        [until],
      );
      const early = await runMaintenanceTick(h.ctx);
      expect(early.legacyExpired).toBe(0);
      expect(await readFile(join(dir, 'ns-route-keep.yml'), 'utf8')).toContain('old.example');
      h.clock.advanceDays(61);
      const late = await runMaintenanceTick(h.ctx);
      expect(late.legacyExpired).toBe(1);
      const y = await readFile(join(dir, 'ns-route-keep.yml'), 'utf8');
      expect(y).toContain('Host(`route-keep.glucarehub.com`)');
      expect(y).not.toContain('old.example');
      const r = (await h.ctx.db.query(`SELECT legacy_host, legacy_until, canonical_host FROM instances WHERE subdomain='route-keep'`)).rows[0];
      expect(r).toMatchObject({ legacy_host: null, legacy_until: null, canonical_host: 'route-keep.glucarehub.com' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('reconcileRoutes nie ruszy istniejącego pliku instancji bez canonical_host (pominięta przez cutover), nawet po zmianie BASE_DOMAIN', async () => {
    h = await createHarness({ env: envNew });
    const dir = await mkdtemp(join(tmpdir(), 'excluded-'));
    try {
      await active('route-keep');
      const old = new FileRouteWriter({
        dir, baseDomain: 'old.example', hostSuffix: '-gh', entryPoint: h.config.traefik.entryPoint,
        tls: h.config.traefik.tls, middlewares: h.config.traefik.middlewares,
      });
      await old.writeRoute('route-keep');
      h.ctx.routes = new FileRouteWriter({
        dir, baseDomain: 'glucarehub.com', hostSuffix: '', entryPoint: h.config.traefik.entryPoint,
        tls: h.config.traefik.tls, middlewares: h.config.traefik.middlewares,
      });
      await h.ctx.db.query(`UPDATE instances SET canonical_host=NULL, legacy_host=NULL, legacy_until=NULL WHERE subdomain='route-keep'`);
      const before = await readFile(join(dir, 'ns-route-keep.yml'), 'utf8');
      expect(before).toContain('route-keep-gh.old.example');
      expect(await reconcileRoutes(h.ctx)).toEqual({ written: 0, removed: 0 });
      expect(await readFile(join(dir, 'ns-route-keep.yml'), 'utf8')).toBe(before);
      // brak pliku: dopisany jak dotąd, z hostem z aktualnego BASE_DOMAIN
      await h.ctx.routes.removeRoute('route-keep');
      expect(await reconcileRoutes(h.ctx)).toEqual({ written: 1, removed: 0 });
      expect(await readFile(join(dir, 'ns-route-keep.yml'), 'utf8')).toContain('route-keep.glucarehub.com');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('pad po commicie wygaszenia, a przed zapisem pliku: najbliższy reconcileRoutes zdejmuje stary router', async () => {
    h = await createHarness({ env: envNew });
    const dir = await mkdtemp(join(tmpdir(), 'crash-'));
    try {
      await withDualFile(dir);
      // baza już wygaszona (commit się udał), plik jeszcze z dwoma Host
      await h.ctx.db.query(
        `UPDATE instances SET canonical_host='route-keep.glucarehub.com', legacy_host=NULL, legacy_until=NULL WHERE subdomain='route-keep'`,
      );
      expect(await readFile(join(dir, 'ns-route-keep.yml'), 'utf8')).toContain('old.example');
      expect(await reconcileRoutes(h.ctx)).toEqual({ written: 1, removed: 0 });
      expect(await readFile(join(dir, 'ns-route-keep.yml'), 'utf8')).not.toContain('old.example');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
