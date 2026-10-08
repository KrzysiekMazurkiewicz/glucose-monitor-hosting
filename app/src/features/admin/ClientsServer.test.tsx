import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import type { AdminCustomerDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { PAGE_SIZE } from './console/Clients';

/*
 * PR-20 (AUD-176, AUD-253): the list of clients is read from the server. The search, the status chip, the region and the page are parameters of GET /v1/admin/accounts,
 * the numbers on the chips and on the Overview tiles are the server's sums over ALL clients, the CSV reads every page, and the drawer finds its client by id.
 * Made-up data: `kontoNNN@example.test`, 250 of them, so most are far beyond the first page (and beyond the first 200 rows the panel used to read).
 */

afterEach(() => vi.restoreAllMocks());
beforeEach(async () => {
  await setupI18n('en');
});

const nr = (n: number) => String(n).padStart(3, '0');
const client = (n: number, over: Partial<AdminCustomerDto> = {}): AdminCustomerDto => ({
  id: `sub_${nr(n)}`,
  email: `konto${nr(n)}@example.test`,
  subdomain: `konto${nr(n)}`,
  plan: 'standard',
  accountStatus: 'active',
  suspendedByAdmin: false,
  billingMode: 'recurring',
  unrefundedPayments: [],
  paidWhileAdminSuspended: false,
  country: 'PL',
  region: 'eu-central',
  peopleInAccount: 1,
  mrrMinorEur: null,
  instanceState: 'online',
  ...over,
});
/** `n` clients; `tweak` changes them (a past-due one, a payment to refund…) */
const manyApi = (n: number, tweak?: (rows: AdminCustomerDto[]) => void) => makeApi((db) => {
  seedAdmin(db);
  db.adminCustomers = Array.from({ length: n }, (_, i) => client(i + 1));
  tweak?.(db.adminCustomers);
});

const rowsInTable = () => document.querySelectorAll('tr[data-customer]');
const chipCount = (name: RegExp) => within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name }).querySelector('span[aria-hidden="true"]')!.textContent;
const regionChipCount = (key: string) => screen.getByTestId(`client-region-chip-${key}`).querySelector('span[aria-hidden="true"]')!.textContent;
const shown = () => screen.getByTestId('clients-shown').textContent;

describe('clients: the search is the server\'s', () => {
  it('the top search sends q to the API (debounced, once) and the table shows what the server found, not what was loaded', async () => {
    const user = userEvent.setup();
    const api = manyApi(250);
    const page = vi.spyOn(api, 'listAdminCustomerPage');
    renderApp('/admin/clients', api);
    await screen.findByTestId('client-konto001');
    expect(screen.queryByTestId('client-konto240')).not.toBeInTheDocument(); // not on the first page
    await user.type(screen.getByRole('searchbox', { name: /search a client/i }), 'konto240');
    await waitFor(() => expect(rowsInTable()).toHaveLength(1));
    expect(screen.getByTestId('client-konto240')).toBeInTheDocument();
    const asked = page.mock.calls.map(([q]) => q).filter((q) => q.q);
    expect(asked).toEqual([expect.objectContaining({ q: 'konto240', status: 'all', offset: 0, limit: PAGE_SIZE })]); // one request, for the whole word
    expect(shown()).toBe('Showing 1–1 of 1');
  });

  it('a search that finds nobody says so, and the sums go to zero', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', manyApi(30));
    await screen.findByTestId('client-konto001');
    await user.type(screen.getByRole('searchbox', { name: /search a client/i }), 'nie-ma-takiego');
    expect(await screen.findByText('No clients for this filter.')).toBeInTheDocument();
    expect(rowsInTable()).toHaveLength(0);
    expect(screen.queryByTestId('clients-pager')).not.toBeInTheDocument();
    expect(chipCount(/^All/)).toBe('0');
  });
});

describe('clients: pages and "showing X of N"', () => {
  it('250 clients: 50 on a page, "Showing 1–50 of 250", the chips count all 250, next and previous move by a page', async () => {
    const user = userEvent.setup();
    const api = manyApi(250, (rows) => {
      rows[239]!.accountStatus = 'past_due'; // konto240, far from the first page
    });
    const page = vi.spyOn(api, 'listAdminCustomerPage');
    renderApp('/admin/clients', api);
    await screen.findByTestId('client-konto001');
    expect(rowsInTable()).toHaveLength(PAGE_SIZE);
    expect(shown()).toBe('Showing 1–50 of 250');
    expect(screen.getByTestId('admin-count')).toHaveTextContent('50 customers shown'); // what a screen reader is told: this page, not all 250
    expect(chipCount(/^All/)).toBe('250');
    expect(chipCount(/^Payment failed/)).toBe('1'); // counted by the server over all pages
    expect(screen.getByTestId('clients-prev')).toBeDisabled();

    await user.click(screen.getByTestId('clients-next'));
    await waitFor(() => expect(shown()).toBe('Showing 51–100 of 250'));
    await screen.findByTestId('client-konto051');
    expect(screen.queryByTestId('client-konto001')).not.toBeInTheDocument();
    expect(page.mock.calls.at(-1)![0]).toMatchObject({ offset: 50, limit: PAGE_SIZE, status: 'all' });
    expect(screen.getByTestId('clients-prev')).toBeEnabled();

    await user.click(screen.getByTestId('clients-prev'));
    await waitFor(() => expect(shown()).toBe('Showing 1–50 of 250'));
    await screen.findByTestId('client-konto001');
  });

  it('the last page is short and has no next; a chip, a search or a region starts again from the first page', async () => {
    const user = userEvent.setup();
    const api = manyApi(120, (rows) => {
      for (const r of rows.slice(100, 105)) r.accountStatus = 'suspended';
    });
    const page = vi.spyOn(api, 'listAdminCustomerPage');
    renderApp('/admin/clients', api);
    await screen.findByTestId('client-konto001');
    await user.click(screen.getByTestId('clients-next'));
    await user.click(await screen.findByTestId('clients-next'));
    await waitFor(() => expect(shown()).toBe('Showing 101–120 of 120'));
    expect(screen.getByTestId('admin-count')).toHaveTextContent('20 customers shown');
    expect(screen.getByTestId('clients-next')).toBeDisabled();
    expect(rowsInTable()).toHaveLength(20);

    await user.click(within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: /^Suspended/ }));
    await waitFor(() => expect(shown()).toBe('Showing 1–5 of 5'));
    expect(page.mock.calls.at(-1)![0]).toMatchObject({ status: 'suspended', offset: 0 });
    expect(screen.queryByTestId('clients-next')).not.toBeInTheDocument(); // everything fits on one page
  });

  it('the chips and the region chips are the server\'s numbers: a status counts inside the region, a region inside the status', async () => {
    const user = userEvent.setup();
    const api = manyApi(80, (rows) => {
      for (const r of rows.slice(0, 10)) r.region = 'us-east';
      for (const r of rows.slice(0, 3)) r.accountStatus = 'suspended';
    });
    renderApp('/admin/clients', api);
    await screen.findByTestId('client-konto001');
    expect(regionChipCount('all')).toBe('80');
    expect(regionChipCount('eu-central')).toBe('70');
    expect(regionChipCount('us-east')).toBe('10');
    await user.click(screen.getByTestId('client-region-chip-us-east'));
    await waitFor(() => expect(chipCount(/^All/)).toBe('10'));
    expect(chipCount(/^Suspended/)).toBe('3');
    await user.click(within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: /^Suspended/ }));
    await waitFor(() => expect(regionChipCount('all')).toBe('3')); // the suspended ones of every region
    expect(regionChipCount('us-east')).toBe('3');
    expect(regionChipCount('eu-central')).toBe('0');
  });
});

describe('clients: CSV is every client, not the page', () => {
  async function exported(api: ReturnType<typeof manyApi>, click: (user: ReturnType<typeof userEvent.setup>) => Promise<void> = async () => undefined) {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:csv'; };
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      renderApp('/admin/clients', api);
      await screen.findByTestId('client-konto001');
      await click(user);
      await user.click(screen.getByRole('button', { name: 'Export CSV' }));
      await waitFor(() => expect(blobs).toHaveLength(1));
    } finally {
      URL.createObjectURL = original.create;
      URL.revokeObjectURL = original.revoke;
    }
    const text = await new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blobs[0]!); });
    return text.split('\n');
  }

  /** the reads of "every row" the export asked for (the console itself asks for the refunds and the past-due ones when it opens) */
  const exportReads = (spy: { mock: { calls: Array<[{ status?: string }, ...unknown[]]> } }) => spy.mock.calls.filter(([q]) => q.status === 'all' || q.status === undefined || q.status === 'suspended');

  it('250 clients on 5 pages: the file has all of them', async () => {
    const api = manyApi(250);
    const all = vi.spyOn(api, 'listAdminCustomers');
    const lines = await exported(api);
    expect(lines).toHaveLength(251); // the header and every client
    expect(lines.at(-1)).toMatch(/^konto250@example.test,konto250,/);
    expect(exportReads(all)).toHaveLength(1);
    expect(exportReads(all)[0]![0]).toMatchObject({ status: 'all' });
  });

  it('with a filter it is every client of the filter, from every page', async () => {
    const api = manyApi(250, (rows) => {
      for (const r of rows.filter((_, i) => i % 3 === 0)) r.accountStatus = 'suspended';
    });
    const all = vi.spyOn(api, 'listAdminCustomers');
    const lines = await exported(api, async (user) => {
      await user.click(within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: /^Suspended/ }));
      await waitFor(() => expect(shown()).toBe('Showing 1–50 of 84'));
    });
    expect(lines).toHaveLength(85); // the header and the 84 suspended clients: two pages of the list, one file
    expect(lines.every((l, i) => i === 0 || /,suspended,/.test(l))).toBe(true);
    expect(exportReads(all)).toHaveLength(1);
    expect(exportReads(all)[0]![0]).toMatchObject({ status: 'suspended' });
  });

  it('a single page needs no second request', async () => {
    const api = manyApi(12);
    const all = vi.spyOn(api, 'listAdminCustomers');
    const lines = await exported(api);
    expect(lines).toHaveLength(13);
    expect(exportReads(all)).toHaveLength(0);
  });
});

describe('overview: the tiles are the server\'s sums', () => {
  it('"Clients" shows all 250, not the page; the trial and at-risk numbers count clients beyond the first page', async () => {
    const api = manyApi(250, (rows) => {
      for (const r of rows.slice(200, 210)) { r.plan = 'trial'; }
      rows[249]!.accountStatus = 'past_due';
    });
    renderApp('/admin', api);
    const kpis = await screen.findByTestId('admin-kpis');
    const tile = (label: string) => within(kpis).getByText(label).closest('button')!;
    await waitFor(() => expect(tile('Clients')).toHaveTextContent('250'));
    expect(tile('Clients')).toHaveTextContent('10 on trial');
    expect(tile('Trial')).toHaveTextContent('10');
  });

  it('the badge of the sidebar and the "needs attention" list know a past-due client beyond the first page', async () => {
    const api = manyApi(250, (rows) => {
      rows[239]!.accountStatus = 'past_due';
    });
    renderApp('/admin', api);
    await waitFor(() => expect(within(screen.getByTestId('admin-nav-clients')).getByText('1')).toBeInTheDocument());
    const list = within(screen.getByTestId('admin-attention'));
    await waitFor(() => expect(list.getAllByTestId('admin-attention-item').some((li) => li.textContent?.includes('konto240@example.test'))).toBe(true));
  });
});

describe('refunds and grants: not limited to a page', () => {
  it('a payment to refund of client 240 is on the refund list and the "To refund" chip counts it', async () => {
    const user = userEvent.setup();
    const pay = { id: 'pay-240', amountMinor: 1499, currency: 'PLN', receivedAt: new Date().toISOString() };
    const api = manyApi(250, (rows) => {
      rows[239] = client(240, { accountStatus: 'suspended', suspendedByAdmin: true, unrefundedPayments: [pay], paidWhileAdminSuspended: true });
    });
    const { router } = renderApp('/admin/payments', api);
    const box = await screen.findByTestId('refunds');
    expect(await within(box).findByTestId('refund-konto240')).toBeInTheDocument();
    await act(() => router.navigate('/admin/clients'));
    await screen.findByTestId('client-konto001');
    await waitFor(() => expect(chipCount(/^To refund/)).toBe('1'));
    await user.click(within(screen.getByRole('group', { name: 'Filter by status' })).getByRole('button', { name: /^To refund/ }));
    await screen.findByTestId('client-konto240');
    expect(rowsInTable()).toHaveLength(1);
  });

  it('the grant dialog lets you pick any client, also one the list has not got on its page', async () => {
    const user = userEvent.setup();
    renderApp('/admin/grants', manyApi(250));
    await user.click(await screen.findByTestId('admin-grant-open'));
    const dlg = await screen.findByTestId('admin-grant-dialog');
    const options = within(dlg).getAllByRole('option');
    expect(options).toHaveLength(250);
    expect(options.some((o) => o.textContent?.startsWith('konto240@example.test'))).toBe(true);
  });
});

describe('the client drawer finds its client by id', () => {
  it('opens for a client that is not on the page of the list (?client= in the address), with its country and status', async () => {
    const api = manyApi(250, (rows) => {
      rows[239]!.accountStatus = 'suspended';
    });
    renderApp('/admin/clients?client=sub_240', api);
    const drawer = await screen.findByTestId('admin-client');
    expect(drawer).toHaveAccessibleName(/konto240@example\.test/);
    expect(await within(drawer).findByText('Suspended')).toBeInTheDocument();
  });

  it('says so when there is no such client', async () => {
    renderApp('/admin/clients?client=sub_999', manyApi(20));
    const drawer = await screen.findByTestId('admin-client');
    expect(await within(drawer).findByText('No clients for this filter.')).toBeInTheDocument();
  });

  it('the delete dialog counts all the people of the account, though the search narrowed the list to one of them', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.adminCustomers = [
        client(1),
        client(2, { email: 'rodzina@example.test', subdomain: 'rodzina-1' }),
        client(3, { email: 'rodzina@example.test', subdomain: 'rodzina-2' }),
        client(4, { email: 'rodzina@example.test', subdomain: 'rodzina-3' }),
      ];
    });
    renderApp('/admin/clients', api);
    await screen.findByTestId('client-konto001');
    await user.type(screen.getByRole('searchbox', { name: /search a client/i }), 'rodzina-2');
    await waitFor(() => expect(rowsInTable()).toHaveLength(1));
    await user.click(screen.getByTestId('client-rodzina-2'));
    const drawer = await screen.findByTestId('admin-client');
    await user.click(await within(drawer).findByTestId('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    const people = await within(dlg).findByTestId('adm-delete-people'); // the people of the account come from the server, not from the narrowed list
    expect(dlg).toHaveTextContent('every person (3)');
    expect([...people.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      expect.stringContaining('rodzina-1'),
      expect.stringContaining('rodzina-2'),
      expect.stringContaining('rodzina-3'),
    ]);
  });
});
