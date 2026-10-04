import { afterEach, describe, expect, it } from 'vitest';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { restoreInstances } from '../../src/services/restore-instances.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const fileMode = { TRAEFIK_MODE: 'file' };

async function active(sub: string) {
  const o = await placeOrder(h!, { subdomain: sub });
  await payRecurring(h!, o, { providerSubId: `sub_${sub}` });
  await h!.queue.drain();
  return o;
}

/** Nowy sprzęt: baza wróciła z kopii, ale nie ma kontenerów, użytkowników Mongo ani plików tras. */
function newHardware() {
  h!.runtime.containers.clear();
  h!.mongo.tenants.clear();
  h!.routes.routes.clear();
}

describe('restore-instances: odtworzenie instancji po przywróceniu baz na nowym sprzęcie', () => {
  it('podgląd niczego nie zmienia, apply odtwarza użytkownika Mongo, kontener i trasę, ponowny przebieg jest idempotentny', async () => {
    h = await createHarness({ env: fileMode });
    await active('rest-one');
    const row = (await h.ctx.db.query(`SELECT mongo_db, mongo_user FROM instances WHERE subdomain='rest-one'`)).rows[0] as { mongo_db: string; mongo_user: string };
    newHardware();

    const dry = await restoreInstances(h.ctx, { apply: false });
    expect(dry.apply).toBe(false);
    expect(dry.results).toEqual([
      { subdomain: 'rest-one', status: 'running', mongoTenant: 'would_ensure', container: 'would_create', route: 'would_publish' },
    ]);
    expect(h.runtime.containers.size).toBe(0);
    expect(h.mongo.tenants.size).toBe(0);
    expect(await h.routes.listRoutes()).toEqual([]);

    const rep = await restoreInstances(h.ctx, { apply: true });
    expect(rep.errors).toBe(0);
    expect(rep.results).toEqual([
      { subdomain: 'rest-one', status: 'running', mongoTenant: 'ensured', container: 'created', route: 'published' },
    ]);
    expect(h.mongo.tenants.get(row.mongo_db)?.user).toBe(row.mongo_user);
    expect(h.runtime.containers.get('ns-rest-one')?.running).toBe(true);
    expect(await h.routes.listRoutes()).toEqual(['rest-one']);
    const stored = (await h.ctx.db.query(`SELECT container_id FROM instances WHERE subdomain='rest-one'`)).rows[0] as { container_id: string };
    expect(stored.container_id).toBe(h.runtime.containers.get('ns-rest-one')!.id);

    // licznik utworzeń: raz w sadze, raz po „utracie hosta”
    const createdOnce = h.runtime.created.get('ns-rest-one');
    expect(createdOnce).toBe(2);

    // drugi przebieg: nic nie tworzy ponownie, istniejący kontener zostaje
    const again = await restoreInstances(h.ctx, { apply: true });
    expect(again.results[0]).toMatchObject({ mongoTenant: 'ensured', container: 'present', route: 'published' });
    expect(h.runtime.created.get('ns-rest-one')).toBe(createdOnce);
    expect(h.runtime.containers.size).toBe(1);
  });

  it('zawieszona instancja dostaje użytkownika i kontener zatrzymany, bez trasy; --only zawęża zakres', async () => {
    h = await createHarness({ env: fileMode });
    await active('rest-live');
    await active('rest-stop');
    await h.ctx.db.query(`UPDATE instances SET status='stopped' WHERE subdomain='rest-stop'`);
    newHardware();

    const only = await restoreInstances(h.ctx, { apply: true, only: ['rest-stop'] });
    expect(only.considered).toBe(1);
    expect(only.results).toEqual([
      { subdomain: 'rest-stop', status: 'stopped', mongoTenant: 'ensured', container: 'created_stopped', route: 'not_needed' },
    ]);
    expect(h.runtime.containers.get('ns-rest-stop')?.running).toBe(false);
    expect(h.runtime.containers.has('ns-rest-live')).toBe(false);
    expect(await h.routes.listRoutes()).toEqual([]);

    const rest = await restoreInstances(h.ctx, { apply: true });
    expect(rest.results.map((x) => [x.subdomain, x.container])).toEqual([['rest-live', 'created'], ['rest-stop', 'present']]);
    expect(await h.routes.listRoutes()).toEqual(['rest-live']);
  });

  it('nieodszyfrowywalny sekret (zły ENCRYPTION_KEY) to błąd tej instancji z jasnym komunikatem; reszta jest odtworzona', async () => {
    h = await createHarness({ env: fileMode });
    await active('rest-good');
    await active('rest-bad');
    await h.ctx.db.query(`UPDATE instances SET mongo_password_enc='v1:AAAA:AAAA:AAAA' WHERE subdomain='rest-bad'`);
    newHardware();

    const rep = await restoreInstances(h.ctx, { apply: true });
    expect(rep.errors).toBe(1);
    const bad = rep.results.find((x) => x.subdomain === 'rest-bad')!;
    expect(bad.error).toContain('ENCRYPTION_KEY');
    expect(bad.error).not.toMatch(/AAAA/);
    expect(h.runtime.containers.has('ns-rest-bad')).toBe(false);
    expect(h.runtime.containers.get('ns-rest-good')?.running).toBe(true);
    expect(await h.routes.listRoutes()).toEqual(['rest-good']);
  });

  it('pomija instancje w provisioning i bez danych dostępowych oraz nie rusza kontenera, który już działa', async () => {
    h = await createHarness({ env: fileMode });
    await active('rest-keep');
    await active('rest-prov');
    await active('rest-empty');
    await h.ctx.db.query(`UPDATE instances SET status='provisioning' WHERE subdomain='rest-prov'`);
    await h.ctx.db.query(`UPDATE instances SET mongo_password_enc=NULL WHERE subdomain='rest-empty'`);
    const before = h.runtime.containers.get('ns-rest-keep')!.id;

    const rep = await restoreInstances(h.ctx, { apply: true });
    expect(rep.skipped.map((x) => x.subdomain).sort()).toEqual(['rest-empty', 'rest-prov']);
    expect(rep.results.map((x) => [x.subdomain, x.container])).toEqual([['rest-keep', 'present']]);
    expect(h.runtime.containers.get('ns-rest-keep')!.id).toBe(before);
    expect(h.runtime.created.get('ns-rest-keep')).toBe(1);
  });
});
