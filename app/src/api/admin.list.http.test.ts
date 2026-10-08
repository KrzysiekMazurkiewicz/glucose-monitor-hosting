import { describe, expect, it } from 'vitest';
import { createHttpApi as createRaw, type HttpOptions } from './http';

/*
 * PR-20 (AUD-176, AUD-253): the admin lists are read from the server. The search (`q`), the status, the region and the page are query parameters, the sums come from the
 * server (count DISTINCT account_id over all pages), and the lists that must be complete (CSV, refunds, "needs attention", the grant picker) read every page.
 * Test data is made up (`kontoNNN@example.test`).
 */

const createHttpApi = (o: HttpOptions = {}) => createRaw('', { readCookie: () => undefined, storage: { removeItem: () => undefined }, ...o });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

interface Call { url: string; init: RequestInit }
function api(respond: (c: Call, params: URLSearchParams) => Response) {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const c = { url: String(input), init: init ?? {} };
    calls.push(c);
    return respond(c, new URL(c.url, 'http://x.test').searchParams);
  };
  return { api: createHttpApi({ fetchImpl }), calls };
}

const nr = (n: number) => String(n).padStart(3, '0');
/** an account of the server: one person, active, own subscription */
const account = (n: number) => ({
  id: `acc_${nr(n)}`,
  email: `konto${nr(n)}@example.test`,
  country: 'PL',
  region: 'eu-central',
  subdomain: `konto${nr(n)}`,
  peopleInAccount: 1,
  subscription: { id: `sub_${nr(n)}`, clientStatus: 'active', billingMode: 'recurring', planId: 'standard', suspendedByAdmin: false, unrefundedPayments: [], paidWhileAdminSuspended: false },
});
const counts = { all: 450, active: 440, trial: 5, granted: 1, past_due: 3, payment_failed: 2, unpaid: 1, suspended: 1, refund: 0, failed: 0 };

describe('listAdminCustomerPage: one page, and the sums as the server counted them', () => {
  it('sends the search, status, region, page and size to the server; the sums come through untouched', async () => {
    const regions = { total: 450, items: [{ key: 'eu-central', count: 449 }, { key: 'us-east', count: 1 }] };
    const { api: http, calls } = api(() => json({ items: [account(101), account(102)], total: 450, counts, regions }));
    const page = await http.listAdminCustomerPage({ q: '  konto10  ', status: 'past_due', region: 'eu-central', offset: 100, limit: 50 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/admin/accounts?status=past_due&q=konto10&region=eu-central&limit=50&offset=100');
    expect(calls[0]?.init.method).toBe('GET');
    expect(page.items.map((r) => [r.id, r.email, r.subdomain, r.peopleInAccount])).toEqual([['sub_101', 'konto101@example.test', 'konto101', 1], ['sub_102', 'konto102@example.test', 'konto102', 1]]);
    expect(page.total).toBe(450);
    expect(page.counts).toEqual(counts);
    expect(page.regions).toEqual(regions);
  });

  it('asks for the clients (status=all), the first 50 accounts, when nothing else is said; % and _ in the search are encoded, not interpreted', async () => {
    const { api: http, calls } = api(() => json({ items: [], total: 0, counts: { ...counts, all: 0 }, regions: { total: 0, items: [] } }));
    await http.listAdminCustomerPage({});
    await http.listAdminCustomerPage({ q: '50%_off', subscriptionId: 'sub_001', limit: 1 });
    await http.listAdminCustomerPage({ q: `${'a'.repeat(250)}` }); // longer than the server takes (200): cut, not a 422
    expect(calls.map((c) => c.url)).toEqual([
      '/v1/admin/accounts?status=all&limit=50&offset=0',
      '/v1/admin/accounts?status=all&q=50%25_off&subscriptionId=sub_001&limit=1&offset=0',
      `/v1/admin/accounts?status=all&q=${'a'.repeat(200)}&limit=50&offset=0`,
    ]);
  });

  it('an account without a subscription is not a client row; peopleInAccount comes from the server', async () => {
    const lead = { ...account(1), subscription: null, peopleInAccount: 0 };
    const family = { ...account(2), peopleInAccount: 3 };
    const { api: http } = api(() => json({ items: [lead, family], total: 2, counts, regions: { total: 2, items: [] } }));
    const page = await http.listAdminCustomerPage({});
    expect(page.items.map((r) => [r.email, r.peopleInAccount])).toEqual([['konto002@example.test', 3]]);
  });

  it('an answer without sums (a server older than PR-20) still gives a page: total = the rows, no per-status numbers', async () => {
    const { api: http } = api(() => json({ items: [account(1)] }));
    const page = await http.listAdminCustomerPage({});
    expect(page.total).toBe(1);
    expect(page.counts.all).toBe(1);
    expect(page.counts.past_due).toBe(0);
    expect(page.regions).toEqual({ total: 1, items: [] });
  });

  it('a refusal (403 admin_2fa_required) is a problem, not an empty page', async () => {
    const { api: http } = api(() => new Response(JSON.stringify({ type: 'x', title: 'Forbidden', status: 403, code: 'admin_2fa_required' }), { status: 403, headers: { 'content-type': 'application/problem+json' } }));
    await expect(http.listAdminCustomerPage({})).rejects.toMatchObject({ problem: { status: 403, code: 'admin_2fa_required' } });
  });
});

describe('listAdminCustomers: every page (CSV, refunds, "needs attention", the grant picker)', () => {
  /** a server with `n` accounts that answers like the real one: `limit` accounts from `offset`, `total` = all of them */
  const server = (n: number) => (_: Call, p: URLSearchParams) => {
    const limit = Number(p.get('limit'));
    const offset = Number(p.get('offset'));
    const items = Array.from({ length: Math.max(0, Math.min(limit, n - offset)) }, (_x, i) => account(offset + i + 1));
    return json({ items, total: n, counts: { ...counts, all: n }, regions: { total: n, items: [] } });
  };

  it('CSV: 450 accounts are read in 3 requests of 200 and come out whole, once each', async () => {
    const { api: http, calls } = api(server(450));
    const rows = await http.listAdminCustomers({ status: 'all' });
    expect(calls.map((c) => c.url)).toEqual([
      '/v1/admin/accounts?status=all&limit=200&offset=0',
      '/v1/admin/accounts?status=all&limit=200&offset=200',
      '/v1/admin/accounts?status=all&limit=200&offset=400',
    ]);
    expect(rows).toHaveLength(450);
    expect(new Set(rows.map((r) => r.id)).size).toBe(450);
    expect(rows[0]?.email).toBe('konto001@example.test');
    expect(rows[449]?.email).toBe('konto450@example.test');
  });

  it('the filters go with every page, and one page is one request (200 accounts exactly, 201 is two)', async () => {
    const a = api(server(200));
    expect(await a.api.listAdminCustomers({ status: 'refund', q: 'konto', region: 'eu-central' })).toHaveLength(200);
    expect(a.calls.map((c) => c.url)).toEqual(['/v1/admin/accounts?status=refund&q=konto&region=eu-central&limit=200&offset=0']);
    const b = api(server(201));
    expect(await b.api.listAdminCustomers({ status: 'refund' })).toHaveLength(201);
    expect(b.calls).toHaveLength(2);
    expect(b.calls[1]?.url).toBe('/v1/admin/accounts?status=refund&limit=200&offset=200');
  });

  it('a payment to refund of an account beyond the first 200 is found (AUD-176)', async () => {
    const old = {
      ...account(240),
      subscription: { ...account(240).subscription, clientStatus: 'suspended', suspendedByAdmin: true, unrefundedPayments: [{ id: 'pay_1', amountMinor: 1499, currency: 'PLN', receivedAt: '2026-10-01T10:00:00Z' }], paidWhileAdminSuspended: true },
    };
    // the real server filters: only the account with a payment to refund is in the answer of status=refund
    const { api: http } = api((_, p) => json({ items: p.get('status') === 'refund' ? [old] : [account(1)], total: 1, counts, regions: { total: 1, items: [] } }));
    const refunds = await http.listAdminCustomers({ status: 'refund' });
    expect(refunds.map((r) => [r.email, r.paidWhileAdminSuspended, r.unrefundedPayments[0]?.id])).toEqual([['konto240@example.test', true, 'pay_1']]);
  });

  it('a server that never says it is done is not read forever (100 pages at most)', async () => {
    const { api: http, calls } = api((_, p) => json({ items: [account(Number(p.get('offset')) + 1)], total: 1_000_000, counts, regions: { total: 1, items: [] } }));
    await http.listAdminCustomers({});
    expect(calls).toHaveLength(100);
  });
});

describe('listAdminInstances: every live instance, the total as the server counted it, the owner e-mail', () => {
  const inst = (n: number) => ({ id: `ins_${nr(n)}`, accountId: `acc_${nr(n)}`, subscriptionId: `sub_${nr(n)}`, email: `konto${nr(n)}@example.test`, subdomain: `konto${nr(n)}`, status: 'running', hostId: 'node-1', memLimitMb: 192, lastHealthAt: null, healthy: true, provisionStep: null });

  it('reads the pages after the first only when the server says there are more; the first request stays ?limit=200', async () => {
    const { api: http, calls } = api((_, p) => {
      const offset = Number(p.get('offset') ?? 0);
      return json({ capacity: { total: 500, used: 3, free: 497, taken: 3, waitlist: 1 }, total: 250, items: Array.from({ length: Math.min(200, 250 - offset) }, (_x, i) => inst(offset + i + 1)) });
    });
    const dto = await http.listAdminInstances();
    expect(calls.map((c) => c.url)).toEqual(['/v1/admin/instances?limit=200', '/v1/admin/instances?limit=200&offset=200']);
    expect(dto.items).toHaveLength(250);
    expect(dto.total).toBe(250);
    expect(dto.capacity).toEqual({ total: 500, taken: 3, waitlist: 1 });
    expect(dto.items[0]).toMatchObject({ email: 'konto001@example.test', subscriptionId: 'sub_001', metrics: null, region: null, serverId: null });
  });

  it('an answer without total or e-mail (an older server) still works: total = the rows, email null', async () => {
    const { api: http } = api(() => json({ capacity: { total: 5, taken: 1, waitlist: 0 }, items: [{ ...inst(1), email: undefined }] }));
    const dto = await http.listAdminInstances();
    expect(dto.total).toBe(1);
    expect(dto.items[0]?.email).toBeNull();
  });
});
