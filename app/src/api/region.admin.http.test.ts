import { describe, expect, it } from 'vitest';
import { createHttpApi as createRaw, type HttpOptions } from './http';

/* The HTTP adapter and the regions of the admin console (backend/openapi.yaml: GET /v1/admin/regions, `region` on accounts, instances, clients and servers). */

const createHttpApi = (o: HttpOptions = {}) => createRaw('', { readCookie: () => undefined, storage: { removeItem: () => undefined }, ...o });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call { url: string; init: RequestInit }
function api(respond: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => { const c = { url: String(input), init: init ?? {} }; calls.push(c); return respond(c); };
  return { api: createHttpApi({ fetchImpl }), calls };
}

const region = (key: string, status: 'active' | 'preparing', over: Record<string, unknown> = {}) => ({
  key, name: key, status, isDefault: key === 'eu-central', servers: { active: 1, total: 1 },
  people: { total: 2, requested: 0, waitlisted: 0, provisioning: 0, running: 2, stopped: 0, failed: 0 }, clients: 2, seats: { taken: 2, total: null }, ...over,
});

describe('GET /v1/admin/regions', () => {
  it('is a plain GET (no CSRF, no idempotency key) and hands the counters over as they are', async () => {
    const body = { items: [region('eu-central', 'active'), region('us-east', 'preparing', { servers: { active: 0, total: 0 }, seats: { taken: 0, total: 0 } })] };
    const { api: http, calls } = api(() => json(body));
    expect(await http.getAdminRegions()).toEqual(body);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/admin/regions');
    expect(calls[0]?.init.method).toBe('GET');
    expect((calls[0]?.init.headers ?? {}) as Record<string, string>).not.toHaveProperty('X-CSRF-Token');
  });

  it('a refusal (403 admin_2fa_required) is a problem, not an empty list', async () => {
    const { api: http } = api(() => new Response(JSON.stringify({ type: 'x', title: 'Forbidden', status: 403, code: 'admin_2fa_required' }), { status: 403, headers: { 'content-type': 'application/problem+json' } }));
    await expect(http.getAdminRegions()).rejects.toMatchObject({ problem: { status: 403, code: 'admin_2fa_required' } });
  });
});

describe('the region on the admin lists', () => {
  it('customers: the region of the person; null when the account has none or the server does not send it', async () => {
    const sub = (id: string) => ({ id, clientStatus: 'active', billingMode: 'recurring', planId: 'standard-month-eur', suspendedByAdmin: false });
    const { api: http } = api(() => json({ items: [
      { id: 'a', email: 'a@x.test', country: 'PL', region: 'eu-central', subdomain: 'anna', subscription: sub('s1') },
      { id: 'b', email: 'b@x.test', country: null, region: null, subdomain: null, subscription: sub('s2') },
      { id: 'c', email: 'c@x.test', subdomain: 'cc', subscription: sub('s3') },
    ] }));
    const rows = await http.listAdminCustomers({ status: 'all' });
    expect(rows.map((r) => [r.id, r.region])).toEqual([['s1', 'eu-central'], ['s2', null], ['s3', null]]);
  });

  it('instances: the region and the id of the server, null when the server does not send them', async () => {
    const inst = (id: string, extra: Record<string, unknown>) => ({ id, accountId: 'a', subscriptionId: 's', subdomain: id, status: 'running', hostId: 'Node one', memLimitMb: 192, lastHealthAt: null, healthy: true, provisionStep: null, ...extra });
    const { api: http } = api(() => json({ capacity: { total: 5, used: 2, free: 3, taken: 2, waitlist: 0 }, items: [inst('i1', { region: 'us-east', serverId: 'node-1' }), inst('i2', {})] }));
    const { items } = await http.listAdminInstances();
    expect(items.map((i) => [i.region, i.serverId, i.hostId])).toEqual([['us-east', 'node-1', 'Node one'], [null, null, 'Node one']]);
  });

  it('servers: the ids, regions and registry states of the nodes and the registry come through untouched', async () => {
    const servers = {
      nodes: [{ id: 'node-1', name: 'Node one', region: 'eu-central', registryStatus: 'active', maxInstances: null, spec: '1 GB RAM', location: '—', status: 'ok', cpuPct: 1, ramUsedGb: 1, ramTotalGb: 2, diskUsedGb: 1, diskTotalGb: 2, instances: 1, reqPerMin: 0, cpu24h: [] }],
      registry: [{ id: 'node-1', region: 'eu-central', status: 'active', label: 'Node one', location: null, maxInstances: null, instances: 1 }, { id: 'us-1', region: 'us-east', status: 'pending', label: null, location: null, maxInstances: 8, instances: 0 }],
      cpu24h: [], storage: [],
    };
    const { api: http } = api(() => json(servers));
    expect(await http.getAdminServers()).toEqual(servers);
  });

  it('the client drawer: the region of every person comes through', async () => {
    const client = { subscriptionId: 's', createdAt: '2026-10-05T00:00:00Z', country: 'DE', people: [{ instanceId: 'i', name: 'Anna', subdomain: 'anna', node: 'Node one', region: 'eu-central', state: 'running', metrics: null }], payments: [], note: '' };
    const { api: http } = api(() => json(client));
    expect((await http.getAdminClient('s')).people[0]?.region).toBe('eu-central');
  });
});
