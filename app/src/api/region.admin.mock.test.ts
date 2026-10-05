import { describe, expect, it } from 'vitest';
import { seedAdmin, seedCustomer } from '@/api/mock/seed';
import { makeApi } from '@/test/render';

/*
 * The mock answers like the backend for the regions of the admin console (RL4): GET /v1/admin/regions (counters only) and the region on the
 * customers, the instances, the client drawer and the servers (nodes with ids and regions, the registry). Read-only: the port has no write for them.
 */

const admin = () => makeApi((db) => seedAdmin(db));

describe('mock API: GET /admin/regions', () => {
  it('eu-central is active and the default, with the two demo servers and no limit of its own; us-east is being prepared and empty', async () => {
    const { items } = await admin().getAdminRegions();
    expect(items.map((r) => r.key)).toEqual(['eu-central', 'us-east']);
    const [eu, us] = items;
    expect(eu).toMatchObject({ key: 'eu-central', name: 'EU Central', status: 'active', isDefault: true, servers: { active: 2, total: 2 } });
    expect(eu!.seats.total).toBeNull();
    expect(eu!.people.total).toBeGreaterThan(0);
    expect(eu!.clients).toBe(10);
    expect(us).toEqual({
      key: 'us-east', name: 'US East', status: 'preparing', isDefault: false, servers: { active: 0, total: 0 },
      people: { total: 0, requested: 0, waitlisted: 0, provisioning: 0, running: 0, stopped: 0, failed: 0 }, clients: 0, seats: { taken: 0, total: 0 },
    });
  });

  it('counts the people and the clients of a region from the customers: moving one client moves its people', async () => {
    const api = admin();
    const before = (await api.getAdminRegions()).items;
    api.getDb().adminCustomers.find((c) => c.subdomain === 'anna')!.region = 'us-east';
    const after = (await api.getAdminRegions()).items;
    const [eu0, us0] = before;
    const [eu1, us1] = after;
    expect(us1!.clients).toBe(1);
    expect(us1!.people.total).toBeGreaterThan(0);
    expect(eu1!.clients).toBe(eu0!.clients - 1);
    expect(eu1!.people.total + us1!.people.total).toBe(eu0!.people.total + us0!.people.total); // nobody is lost or counted twice
  });

  it('a person counts by status; a suspended client\'s people are stopped, and stopped people still hold a seat', async () => {
    const api = admin();
    const { items } = await api.getAdminRegions();
    const eu = items[0]!;
    const { total, running, stopped, provisioning, failed, waitlisted, requested } = eu.people;
    expect(total).toBe(running + stopped + provisioning + failed + waitlisted + requested);
    expect(stopped).toBeGreaterThan(0);
    expect(eu.seats.taken).toBe(running + stopped + provisioning);
  });

  it('a region only the data knows is listed after the registry ones, as active, with no server', async () => {
    const api = admin();
    api.getDb().adminCustomers.find((c) => c.subdomain === 'anna')!.region = 'ap-south';
    const { items } = await api.getAdminRegions();
    expect(items.map((r) => r.key)).toEqual(['eu-central', 'us-east', 'ap-south']);
    expect(items[2]).toMatchObject({ key: 'ap-south', name: 'ap-south', status: 'active', isDefault: false, servers: { active: 0, total: 0 }, clients: 1 });
  });

  it('is for an admin session: nobody signed in, and a customer, are refused like for the other admin calls', async () => {
    await expect(makeApi().getAdminRegions()).rejects.toMatchObject({ problem: { status: 401 } });
    const customer = makeApi((db) => seedCustomer(db));
    await expect(customer.getAdminRegions()).rejects.toMatchObject({ problem: { status: 403, code: 'admin_2fa_required' } });
  });

  it('has nothing that writes a region or a server', () => {
    const api = admin() as unknown as Record<string, unknown>;
    for (const name of ['createAdminServer', 'updateAdminServer', 'patchAdminRegion', 'updateAdminRegion', 'setAdminCountry']) expect(api[name], name).toBeUndefined();
  });
});

describe('mock API: the region on the admin lists', () => {
  it('customers have a region (the demo ones: eu-central) and instances carry the region and the id of the server', async () => {
    const api = admin();
    const customers = await api.listAdminCustomers({ status: 'all' });
    expect(customers.every((c) => c.region === 'eu-central')).toBe(true);
    const { items } = await api.listAdminInstances();
    expect(items.every((i) => i.region === 'eu-central' && i.serverId === i.hostId && ['ns-1', 'ns-2'].includes(i.serverId!))).toBe(true);
  });

  it('the instances of a client follow the region of the client', async () => {
    const api = admin();
    api.getDb().adminCustomers.find((c) => c.subdomain === 'anna')!.region = 'us-east';
    const { items } = await api.listAdminInstances();
    const own = items.filter((i) => i.subscriptionId === api.getDb().adminCustomers.find((c) => c.subdomain === 'anna')!.id);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((i) => i.region === 'us-east')).toBe(true);
    expect(items.filter((i) => i.region === 'us-east')).toHaveLength(own.length);
  });

  it('the client drawer: every person has the region of the client, and the country is there', async () => {
    const api = admin();
    const anna = api.getDb().adminCustomers.find((c) => c.subdomain === 'anna')!;
    anna.region = 'us-east';
    const client = await api.getAdminClient(anna.id);
    expect(client.country).toBe('DE');
    expect(client.people.length).toBeGreaterThan(0);
    expect(client.people.every((p) => p.region === 'us-east')).toBe(true);
  });

  it('servers: every node has an id, a region and its state in the registry; the registry lists the same servers with their instance counts', async () => {
    const s = await admin().getAdminServers();
    expect(s.nodes.map((n) => [n.id, n.region, n.registryStatus, n.maxInstances])).toEqual([['ns-1', 'eu-central', 'active', null], ['ns-2', 'eu-central', 'active', null]]);
    expect(s.registry!.map((r) => r.id)).toEqual(['ns-1', 'ns-2']);
    expect(s.registry!.map((r) => r.instances)).toEqual(s.nodes.map((n) => n.instances));
    expect(s.registry![0]).toMatchObject({ region: 'eu-central', status: 'active', label: 'ns-1', location: 'Frankfurt', maxInstances: null });
  });
});
