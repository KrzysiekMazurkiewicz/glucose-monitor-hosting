/*
 * RL4: regions in the admin console, read-only. GET /v1/admin/regions gives counters per region; the admin lists carry the region of the person
 * (accounts, instances, the client drawer) and the servers screen carries the registry. Nothing here writes.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { createHarness, payRecurring, placeOrder, type Harness } from '../helpers/harness.js';
import { registerHost } from '../helpers/servers.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
  if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
  return { id, token: res.json.session.token as string };
}

/** a running person (paid and provisioned) */
async function runningPerson() {
  const o = await placeOrder(h);
  await payRecurring(h, o);
  await h.queue.drain();
  return o;
}

const regionsOf = async (token: string) => (await h.api('GET', '/v1/admin/regions', { token })).json.items as Array<Record<string, any>>;
const regionItem = (items: Array<Record<string, any>>, key: string) => items.find((r) => r.key === key)!;
const setInstance = (instanceId: string, sql: string, params: unknown[] = []) => h.ctx.db.query(`UPDATE instances SET ${sql} WHERE id=$1`, [instanceId, ...params]);
/** a server in `region` (the composite foreign key needs one for an instance to live there), optionally with its own limit and status */
async function addServer(id: string, region: string, o: { max?: number | null; status?: 'pending' | 'active' | 'retired'; label?: string } = {}) {
  await registerHost(h.ctx.db, id, { region, status: o.status ?? 'active' });
  await h.ctx.db.query('UPDATE servers SET max_instances=$2, label=$3 WHERE id=$1', [id, o.max ?? null, o.label ?? null]);
}
const moveTo = (instanceId: string, serverId: string, region: string) => setInstance(instanceId, 'host_id=$2, data_region=$3', [serverId, region]);
/** another person of the same subscription as `like`, on the same server, in `status` (raw insert: no payment and no provisioning needed for a counter) */
const addPersonLike = (like: string, status: string, prefix: string) => h.ctx.db.query(
  `INSERT INTO instances (account_id, subscription_id, subdomain, api_secret_enc, status, host_id, mem_limit_mb)
   SELECT account_id, subscription_id, $2 || '-' || substr(md5(random()::text), 1, 6), api_secret_enc, $3, host_id, mem_limit_mb FROM instances WHERE id=$1`,
  [like, prefix, status],
);

describe('GET /v1/admin/regions', () => {
  it('is for the admin console only: a customer and an anonymous caller are turned away', async () => {
    const u = await h.signup();
    const asCustomer = await h.api('GET', '/v1/admin/regions', { token: u.token });
    expect(asCustomer.status).toBe(403);
    expect(asCustomer.json.code).toBe('admin_2fa_required');
    expect((await h.api('GET', '/v1/admin/regions')).status).toBe(401);
  });

  it('today: every person is in eu-central, us-east is preparing with no server and nobody in it; the default region comes first', async () => {
    const o = await runningPerson();
    const a = await makeAdmin();
    const res = await h.api('GET', '/v1/admin/regions', { token: a.token });
    expect(res.status).toBe(200);
    expect(Object.keys(res.json)).toEqual(['items']);
    expect(res.json.items.map((r: { key: string }) => r.key)).toEqual(['eu-central', 'us-east']);
    expect(res.json.items[0]).toEqual({
      key: 'eu-central', name: 'EU Central', status: 'active', isDefault: true,
      servers: { active: 1, total: 1 },
      people: { total: 1, requested: 0, waitlisted: 0, provisioning: 0, running: 1, stopped: 0, failed: 0 },
      clients: 1,
      seats: { taken: 1, total: null }, // the server has no limit of its own: the global beta-seat limit applies
    });
    expect(res.json.items[1]).toEqual({
      key: 'us-east', name: 'US East', status: 'preparing', isDefault: false,
      servers: { active: 0, total: 0 },
      people: { total: 0, requested: 0, waitlisted: 0, provisioning: 0, running: 0, stopped: 0, failed: 0 },
      clients: 0,
      seats: { taken: 0, total: 0 },
    });
    expect(o.instanceId).toBeTruthy();
  });

  it('counts people by status, accounts once, and leaves deleted instances out; seats count only the seat statuses', async () => {
    const a = await makeAdmin();
    const p1 = await runningPerson();
    const p2 = await runningPerson();
    const p3 = await runningPerson();
    const p4 = await runningPerson();
    await setInstance(p2.instanceId, `status='stopped'`);
    await setInstance(p3.instanceId, `status='failed'`);
    await setInstance(p4.instanceId, `status='waitlisted'`);
    // a second person of the first account: one client, two people; and a deleted one, which does not count
    expect((await addPersonLike(p1.instanceId, 'provisioning', 'second')).rowCount).toBe(1);
    expect((await addPersonLike(p1.instanceId, 'deleted', 'gone')).rowCount).toBe(1);
    const eu = regionItem(await regionsOf(a.token), 'eu-central');
    expect(eu.people).toEqual({ total: 5, requested: 0, waitlisted: 1, provisioning: 1, running: 1, stopped: 1, failed: 1 });
    // PR-20 (AUD-253): klient to konto z osobą w statusie zajmującym miejsce (SLOT_STATUSES): p1 (działa i w toku) i p2 (zatrzymana); p3 (failed) i p4 (waitlisted) jeszcze nie.
    // Wcześniej liczyły się wszystkie nieusunięte instancje, więc było tu 4.
    expect(eu.clients).toBe(2);
    expect(eu.seats.taken).toBe(3); // running + stopped + provisioning; waitlisted and failed hold no seat
  });

  it('a person moved to another region, and that region\'s servers, are counted there: seats total is the sum of the active servers\' own limits', async () => {
    const a = await makeAdmin();
    const near = await runningPerson();
    const far = await runningPerson();
    await addServer('host-us-1', 'us-east', { max: 4, label: 'US 1' });
    await moveTo(far.instanceId, 'host-us-1', 'us-east');
    await addServer('host-us-2', 'us-east', { max: 6 });
    await addServer('host-us-pending', 'us-east', { max: 100, status: 'pending' }); // not active: no seats
    await addServer('host-us-old', 'us-east', { max: 50, status: 'retired' });
    const items = await regionsOf(a.token);
    const us = regionItem(items, 'us-east');
    expect(us.servers).toEqual({ active: 2, total: 4 });
    expect(us.people.total).toBe(1);
    expect(us.clients).toBe(1);
    expect(us.seats).toEqual({ taken: 1, total: 10 });
    const eu = regionItem(items, 'eu-central');
    expect(eu.people.total).toBe(1);
    expect(eu.clients).toBe(1);
    expect(near.instanceId).not.toBe(far.instanceId);
  });

  it('seats total is null as soon as one active server has no limit of its own, and 0 without an active server', async () => {
    const a = await makeAdmin();
    await addServer('host-us-1', 'us-east', { max: 4 });
    expect(regionItem(await regionsOf(a.token), 'us-east').seats.total).toBe(4);
    await addServer('host-us-2', 'us-east', { max: null });
    expect(regionItem(await regionsOf(a.token), 'us-east').seats.total).toBeNull();
    await h.ctx.db.query(`UPDATE servers SET status='retired' WHERE data_region='us-east'`);
    expect(regionItem(await regionsOf(a.token), 'us-east').seats.total).toBe(0);
  });

  it('follows the registry: a region added to it is listed (the default first, then by key) with zero counters', async () => {
    const a = await makeAdmin();
    await h.ctx.db.query(`INSERT INTO regions (key, name, status) VALUES ('ap-south', 'AP South', 'preparing')`);
    const items = await regionsOf(a.token);
    expect(items.map((r) => r.key)).toEqual(['eu-central', 'ap-south', 'us-east']);
    expect(regionItem(items, 'ap-south')).toMatchObject({ name: 'AP South', status: 'preparing', isDefault: false, clients: 0, seats: { taken: 0, total: 0 } });
  });

  it('only reads: the registry, the instances and the audit log are the same after the calls', async () => {
    await runningPerson();
    const a = await makeAdmin();
    const snapshot = async () => JSON.stringify([
      (await h.ctx.db.query('SELECT * FROM regions ORDER BY key')).rows,
      (await h.ctx.db.query('SELECT * FROM servers ORDER BY id')).rows,
      (await h.ctx.db.query('SELECT * FROM region_countries ORDER BY country')).rows,
      (await h.ctx.db.query('SELECT id, status, host_id, data_region, updated_at FROM instances ORDER BY id')).rows,
      (await h.ctx.db.query('SELECT count(*)::int AS n FROM audit_log')).rows,
    ]);
    const before = await snapshot();
    for (const path of ['/v1/admin/regions', '/v1/admin/servers', '/v1/admin/instances', '/v1/admin/accounts']) {
      expect((await h.api('GET', path, { token: a.token })).status, path).toBe(200);
    }
    expect(await snapshot()).toBe(before);
  });

  it('has no write routes for regions or servers (the registry is edited in the database)', async () => {
    const a = await makeAdmin();
    for (const [method, path] of [['PATCH', '/v1/admin/regions/eu-central'], ['POST', '/v1/admin/servers'], ['PATCH', '/v1/admin/servers/node-1'], ['PUT', '/v1/admin/regions'], ['POST', '/v1/admin/regions']] as const) {
      const r = await h.api(method, path, { token: a.token, body: {} });
      expect([404, 405], `${method} ${path}`).toContain(r.status);
    }
    expect(h.app.routeTable.filter((r) => /^\/v1\/admin\/(regions|servers)/.test(r.url)).map((r) => `${r.method} ${r.url}`).sort()).toEqual(['GET /v1/admin/regions', 'GET /v1/admin/servers']);
  });
});

describe('the region of the person in the admin lists', () => {
  it('accounts: the region of the person of the subscription; null for an account with no person', async () => {
    const o = await runningPerson();
    const lone = await h.signup();
    const a = await makeAdmin();
    const items = (await h.api('GET', '/v1/admin/accounts', { token: a.token })).json.items as Array<{ id: string; region: string | null }>;
    expect(items.find((x) => x.id === o.accountId)!.region).toBe('eu-central');
    expect(items.find((x) => x.id === lone.accountId)!.region).toBeNull();
    await addServer('host-us-1', 'us-east');
    await moveTo(o.instanceId, 'host-us-1', 'us-east');
    const after = (await h.api('GET', '/v1/admin/accounts', { token: a.token })).json.items as Array<{ id: string; region: string | null }>;
    expect(after.find((x) => x.id === o.accountId)!.region).toBe('us-east');
  });

  it('accounts: the region is the region of the person, not of the country of the account', async () => {
    const o = await runningPerson();
    const a = await makeAdmin();
    await h.api('PUT', `/v1/admin/clients/${o.subscriptionId}/country`, { token: a.token, body: { country: 'US' } }); // support may enter a country of a closed region
    const row = ((await h.api('GET', '/v1/admin/accounts', { token: a.token })).json.items as Array<{ id: string; country: string | null; region: string | null }>).find((x) => x.id === o.accountId)!;
    expect(row.country).toBe('US');
    expect(row.region).toBe('eu-central'); // the person was not moved
  });

  it('instances: region and serverId (the id of the node), hostId stays the label', async () => {
    const o = await runningPerson();
    const a = await makeAdmin();
    const row = ((await h.api('GET', '/v1/admin/instances', { token: a.token })).json.items as Array<Record<string, any>>).find((i) => i.id === o.instanceId)!;
    expect(row.region).toBe('eu-central');
    expect(row.serverId).toBe(h.config.hostId);
    expect(row.hostId).toBeTruthy();
    await addServer('host-us-1', 'us-east');
    await moveTo(o.instanceId, 'host-us-1', 'us-east');
    const moved = ((await h.api('GET', '/v1/admin/instances', { token: a.token })).json.items as Array<Record<string, any>>).find((i) => i.id === o.instanceId)!;
    expect(moved).toMatchObject({ region: 'us-east', serverId: 'host-us-1', hostId: 'host-us-1' });
  });

  it('the client drawer: the region of every person', async () => {
    const o = await runningPerson();
    const a = await makeAdmin();
    await addPersonLike(o.instanceId, 'running', 'second');
    await addServer('host-us-1', 'us-east');
    await moveTo(o.instanceId, 'host-us-1', 'us-east');
    const client = (await h.api('GET', `/v1/admin/clients/${o.subscriptionId}`, { token: a.token })).json;
    expect(client.people.map((p: { region: string }) => p.region).sort()).toEqual(['eu-central', 'us-east']);
    for (const p of client.people) expect(Object.keys(p).sort()).toEqual(['instanceId', 'metrics', 'name', 'node', 'region', 'state', 'subdomain']);
  });
});

describe('GET /v1/admin/servers: nodes with their region and the registry', () => {
  it('a node carries its id, region and state in the registry; the registry lists every server, also those without people', async () => {
    await runningPerson();
    const a = await makeAdmin();
    await addServer('host-us-1', 'us-east', { max: 4, label: 'US 1' });
    await addServer('host-us-old', 'us-east', { status: 'retired' });
    const res = await h.api('GET', '/v1/admin/servers', { token: a.token });
    expect(res.status).toBe(200);
    const node = res.json.nodes.find((n: { id: string }) => n.id === h.config.hostId);
    expect(node).toMatchObject({ id: h.config.hostId, region: 'eu-central', registryStatus: 'active', maxInstances: null, instances: 1 });
    // the registry: live servers first, then retired ones; by region and id
    expect(res.json.registry.map((r: { id: string }) => r.id)).toEqual([h.config.hostId, 'host-us-1', 'host-us-old']);
    expect(res.json.registry[0]).toMatchObject({ id: h.config.hostId, region: 'eu-central', status: 'active', maxInstances: null, instances: 1 });
    expect(res.json.registry[1]).toEqual({ id: 'host-us-1', region: 'us-east', status: 'active', label: 'US 1', location: null, maxInstances: 4, instances: 0 });
    expect(res.json.registry[2]).toMatchObject({ id: 'host-us-old', status: 'retired', instances: 0 });
    // the existing parts are unchanged
    expect(res.json.cpu24h).toHaveLength(48);
    expect(res.json.storage.map((s: { key: string }) => s.key)).toEqual(['mongo', 'backups', 'apk', 'system', 'free']);
  });

  it('a person on a server of another region makes that server a node of that region', async () => {
    const o = await runningPerson();
    const a = await makeAdmin();
    await addServer('host-us-1', 'us-east', { max: 3 });
    await moveTo(o.instanceId, 'host-us-1', 'us-east');
    const res = await h.api('GET', '/v1/admin/servers', { token: a.token });
    expect(res.json.nodes.find((n: { id: string }) => n.id === 'host-us-1')).toMatchObject({ region: 'us-east', registryStatus: 'active', maxInstances: 3, instances: 1 });
    expect(res.json.registry.find((r: { id: string }) => r.id === 'host-us-1')).toMatchObject({ instances: 1 });
  });
});

describe('the contract', () => {
  const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8')) as any;

  it('the new route is a GET with the admin responses, and the response has the documented keys', async () => {
    await runningPerson();
    const a = await makeAdmin();
    expect(Object.keys(spec.paths['/v1/admin/regions'])).toEqual(['get']);
    const schema = spec.components.schemas.AdminRegions.properties.items.items;
    const item = regionItem(await regionsOf(a.token), 'eu-central');
    expect(Object.keys(item).sort()).toEqual(Object.keys(schema.properties).sort());
    for (const key of schema.required) expect(item, key).toHaveProperty(key);
    for (const nested of ['servers', 'people', 'seats'] as const) {
      expect(Object.keys(item[nested]).sort(), nested).toEqual(Object.keys(schema.properties[nested].properties).sort());
    }
  });

  it('the servers response has the documented node and registry keys', async () => {
    await runningPerson();
    const a = await makeAdmin();
    const res = (await h.api('GET', '/v1/admin/servers', { token: a.token })).json;
    const nodeSchema = spec.components.schemas.AdminServers.properties.nodes.items;
    for (const n of res.nodes) {
      for (const key of nodeSchema.required) expect(n, key).toHaveProperty(key);
      expect(Object.keys(n).sort()).toEqual(Object.keys(nodeSchema.properties).sort());
    }
    const registrySchema = spec.components.schemas.AdminServers.properties.registry.items;
    for (const r of res.registry) {
      expect(Object.keys(r).sort()).toEqual(Object.keys(registrySchema.properties).sort());
      for (const key of registrySchema.required) expect(r, key).toHaveProperty(key);
    }
  });
});
