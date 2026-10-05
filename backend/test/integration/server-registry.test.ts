import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import { SERVER_ID_MAX_LENGTH, type ServerRow } from '../../src/domain/regions.js';
import { getRegion, homeRegionOf, listCountries, listRegions } from '../../src/services/regions.js';
import { ensureLocalServer } from '../../src/services/server-registry.js';
import { createHarness, instRow, placeOrder, type Harness } from '../helpers/harness.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

type Logged = { fields: Record<string, unknown>; msg: string };

/** The harness context as another process would run it: its own HOST_ID, label and location, and a log that records what it is told. */
function processAs(hostId: string, o: { label?: string | null; location?: string | null } = {}) {
  const logged = { info: [] as Logged[], warn: [] as Logged[] };
  const ctx: Ctx = {
    ...h.ctx,
    config: { ...h.ctx.config, hostId, hostLabel: o.label ?? null, hostLocation: o.location ?? null },
    log: {
      info: (fields, msg) => { logged.info.push({ fields: fields as Record<string, unknown>, msg: msg ?? '' }); },
      warn: (fields, msg) => { logged.warn.push({ fields: fields as Record<string, unknown>, msg: msg ?? '' }); },
      error() {},
    },
  };
  return { ctx, logged };
}

const servers = async () => (await h.ctx.db.query('SELECT * FROM servers ORDER BY id')).rows as ServerRow[];
const server = async (id: string) => (await h.ctx.db.query('SELECT * FROM servers WHERE id=$1', [id])).rows[0] as ServerRow;

describe('ensureLocalServer', () => {
  it('the harness host is the first server of the registry: active, in the default region, no limit of its own, no names', async () => {
    const rows = await servers();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: h.config.hostId, data_region: 'eu-central', status: 'active', label: null, location: null, max_instances: null });
  });

  it('the first server of an empty registry is active and is logged as registered, not as a warning', async () => {
    await h.ctx.db.query('DELETE FROM servers');
    const p = processAs('first-host');
    const row = await ensureLocalServer(p.ctx);
    expect(row).toMatchObject({ id: 'first-host', data_region: 'eu-central', status: 'active', max_instances: null });
    expect(p.logged.warn).toEqual([]);
    expect(p.logged.info).toEqual([{ fields: { hostId: 'first-host', region: 'eu-central', status: 'active' }, msg: 'local server registered' }]);
  });

  it('a later unknown host is registered as pending with a warning that names it; a restart does not warn again', async () => {
    const p = processAs('node-2');
    const row = await ensureLocalServer(p.ctx);
    expect(row).toMatchObject({ id: 'node-2', data_region: 'eu-central', status: 'pending', max_instances: null });
    expect(p.logged.warn).toHaveLength(1);
    expect(p.logged.warn[0]!.fields).toEqual({ hostId: 'node-2', region: 'eu-central', status: 'pending' });
    expect(p.logged.warn[0]!.msg).toMatch(/not in the server registry.*pending/);

    expect(await ensureLocalServer(p.ctx)).toEqual(row);
    expect(p.logged.warn).toHaveLength(1);
    expect(p.logged.info).toEqual([]);

    expect((await ensureLocalServer(processAs('node-3').ctx)).status).toBe('pending');
    expect((await servers()).map((s) => [s.id, s.status])).toEqual([[h.config.hostId, 'active'], ['node-2', 'pending'], ['node-3', 'pending']]);
  });

  it('is idempotent: a repeated call keeps one row and does not touch it (not even updated_at)', async () => {
    const before = await servers();
    h.clock.advance(3_600_000);
    const p = processAs(h.config.hostId);
    expect(await ensureLocalServer(p.ctx)).toEqual(before[0]);
    expect(await ensureLocalServer(p.ctx)).toEqual(before[0]);
    expect(await servers()).toEqual(before);
    expect(p.logged).toEqual({ info: [], warn: [] });
  });

  it('never overwrites an edit: status, names, limit and timestamps stay as they are', async () => {
    await h.ctx.db.query(
      `UPDATE servers SET status='retired', label='Edited by hand', location='Elsewhere', max_instances=3, updated_at='2026-02-01T00:00:00Z' WHERE id=$1`,
      [h.config.hostId],
    );
    const before = await server(h.config.hostId);
    h.clock.advance(3_600_000);
    const row = await ensureLocalServer(processAs(h.config.hostId, { label: 'From env', location: 'Env place' }).ctx);
    expect(row).toEqual(before);
    expect(row).toMatchObject({ status: 'retired', label: 'Edited by hand', location: 'Elsewhere', max_instances: 3 });
    expect(await server(h.config.hostId)).toEqual(before);
  });

  it('fills an empty label and location from HOST_LABEL and HOST_LOCATION, once', async () => {
    h.clock.advance(3_600_000);
    const filled = await ensureLocalServer(processAs(h.config.hostId, { label: 'QNAP · Dom', location: 'Polska' }).ctx);
    expect(filled).toMatchObject({ label: 'QNAP · Dom', location: 'Polska', status: 'active' });
    expect(filled.updated_at).toEqual(h.clock.now());

    h.clock.advance(3_600_000);
    const again = await ensureLocalServer(processAs(h.config.hostId, { label: 'Changed in env', location: 'Elsewhere' }).ctx);
    expect(again).toEqual(filled);
    expect(await server(h.config.hostId)).toEqual(filled);
  });

  it('fills only what is empty: a label set by hand stays, an empty string counts as empty, an unset variable fills nothing', async () => {
    await h.ctx.db.query(`UPDATE servers SET label='Mine', location='' WHERE id=$1`, [h.config.hostId]);
    const partial = await ensureLocalServer(processAs(h.config.hostId, { label: 'From env', location: 'Polska' }).ctx);
    expect(partial).toMatchObject({ label: 'Mine', location: 'Polska' });

    await h.ctx.db.query(`UPDATE servers SET label=NULL, location=NULL WHERE id=$1`, [h.config.hostId]);
    const before = await server(h.config.hostId);
    h.clock.advance(3_600_000);
    expect(await ensureLocalServer(processAs(h.config.hostId).ctx)).toEqual(before);
    expect(await server(h.config.hostId)).toEqual(before);
  });

  it('a new host takes its label and location from the environment when it is registered', async () => {
    const row = await ensureLocalServer(processAs('node-2', { label: 'Second node', location: 'Berlin' }).ctx);
    expect(row).toMatchObject({ id: 'node-2', status: 'pending', label: 'Second node', location: 'Berlin' });
  });

  it('refuses a HOST_ID the registry cannot hold and registers nothing', async () => {
    await expect(ensureLocalServer(processAs('').ctx)).rejects.toThrow(/HOST_ID must be 1-128 characters/);
    await expect(ensureLocalServer(processAs('x'.repeat(SERVER_ID_MAX_LENGTH + 1)).ctx)).rejects.toThrow(/HOST_ID/);
    expect(await servers()).toHaveLength(1);
  });

  it('registrations take turns: processes starting together on an empty registry produce one active server, the rest pending', async () => {
    await h.ctx.db.query('DELETE FROM servers');
    // widen the window between "is the registry empty?" and the commit, so that an unserialized registration cannot get through by luck
    await h.ctx.db.query(`CREATE FUNCTION slow_server_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(0.15); RETURN NEW; END $$`);
    await h.ctx.db.query('CREATE TRIGGER slow_server_insert BEFORE INSERT ON servers FOR EACH ROW EXECUTE FUNCTION slow_server_insert()');
    const rows = await Promise.all(['proc-a', 'proc-b', 'proc-c', 'proc-a'].map((id) => ensureLocalServer(processAs(id).ctx)));
    expect(rows[0]).toEqual(rows[3]); // the same host started twice: one row
    const all = await servers();
    expect(all).toHaveLength(3);
    expect(all.map((s) => s.status).sort()).toEqual(['active', 'pending', 'pending']);
  });

  it('a registry without a default region cannot take a host: a clear error, nothing registered', async () => {
    await h.ctx.db.query('DELETE FROM servers');
    await h.ctx.db.query('UPDATE regions SET is_default = false');
    await expect(ensureLocalServer(processAs('node-9').ctx)).rejects.toThrow(/no default region/);
    expect(await servers()).toEqual([]);
  });

  it('the registered host takes instances: a real checkout lands on it, in the default region (written by checkout, not left to the column default)', async () => {
    const o = await placeOrder(h);
    expect(await instRow(h, o.instanceId)).toMatchObject({ host_id: h.config.hostId, data_region: 'eu-central' });
  });
});

describe('region registry reads (services/regions)', () => {
  it('lists the seeded regions with the default one first, and the country map', async () => {
    expect((await listRegions(h.ctx.db)).map((r) => [r.key, r.name, r.status, r.is_default])).toEqual([
      ['eu-central', 'EU Central', 'active', true],
      ['us-east', 'US East', 'preparing', false],
    ]);
    expect(await listCountries(h.ctx.db)).toEqual([{ country: 'CA', region_key: 'us-east' }, { country: 'US', region_key: 'us-east' }]);
  });

  it('getRegion returns the row, or null for an unknown key', async () => {
    expect(await getRegion(h.ctx.db, 'us-east')).toMatchObject({ key: 'us-east', status: 'preparing', is_default: false });
    expect(await getRegion(h.ctx.db, 'mars')).toBeNull();
  });

  it('homeRegionOf reads the registry: Poland, no country and an unlisted one go to eu-central; US and CA wait in us-east until it opens', async () => {
    const eu = { home: 'eu-central', region: 'eu-central', open: true };
    for (const country of ['PL', 'UA', null, 'XX']) expect(await homeRegionOf(h.ctx.db, country), String(country)).toEqual(eu);
    for (const country of ['US', 'CA', 'us']) expect(await homeRegionOf(h.ctx.db, country), country).toEqual({ home: 'us-east', region: 'us-east', open: false });

    await h.ctx.db.query(`UPDATE regions SET status='active' WHERE key='us-east'`);
    await h.ctx.db.query(`INSERT INTO region_countries(country, region_key) VALUES ('MX', 'us-east')`);
    expect(await homeRegionOf(h.ctx.db, 'US')).toEqual({ home: 'us-east', region: 'us-east', open: true });
    expect(await homeRegionOf(h.ctx.db, 'MX')).toEqual({ home: 'us-east', region: 'us-east', open: true }); // a new country is a row, not a code change
    expect(await homeRegionOf(h.ctx.db, 'PL')).toEqual(eu);
  });
});
