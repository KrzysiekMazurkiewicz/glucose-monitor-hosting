import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { MockApi } from '@/api/mock/mockApi';
import { seedAdmin } from '@/api/mock/seed';
import type { AdminServersDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { csv } from './console/Clients';

/*
 * RL4: the regions in the admin console, read-only. The Region column and filter of the clients (?region= in the address, CSV), the country and
 * the regions in the client drawer, the Regions card of the overview, node ids and regions and the server registry of the resources screen.
 */

afterEach(() => vi.restoreAllMocks());

/** the demo clients: anna (DE) goes to us-east, piotr has no person (no region), everybody else stays in eu-central */
const regionApi = () => makeApi((db) => {
  seedAdmin(db);
  db.adminCustomers.find((c) => c.subdomain === 'anna')!.region = 'us-east';
  db.adminCustomers.find((c) => c.subdomain === 'piotr-t1d')!.region = null;
});
const plainApi = () => makeApi((db) => seedAdmin(db));

beforeEach(async () => {
  await setupI18n('en');
});

const rowOf = (subdomain: string) => document.querySelector(`tr[data-customer="${subdomain}"]`) as HTMLElement | null;
const chip = (key: string) => screen.getByTestId(`client-region-chip-${key}`);
const chipCount = (key: string) => chip(key).querySelector('span[aria-hidden="true"]')!.textContent;

describe('clients: the Region column', () => {
  it('shows the region of the person of every client, a dash for a client without a person', async () => {
    renderApp('/admin/clients', regionApi());
    await screen.findByTestId('client-anna');
    expect(screen.getByTestId('client-region-anna')).toHaveTextContent('us-east');
    expect(screen.getByTestId('client-region-mikej')).toHaveTextContent('eu-central');
    expect(screen.getByTestId('client-region-piotr-t1d')).toHaveTextContent('—');
    expect(within(screen.getByTestId('customers')).getByRole('columnheader', { name: 'Region' })).toBeInTheDocument();
  });
});

describe('clients: the region filter', () => {
  it('lists the regions the clients are in, with counts, and "All regions"; nothing is filtered at first', async () => {
    renderApp('/admin/clients', regionApi());
    await screen.findByTestId('client-anna');
    const group = screen.getByRole('group', { name: 'Region' });
    expect(within(group).getAllByRole('button').map((b) => b.dataset.testid)).toEqual(['client-region-chip-all', 'client-region-chip-eu-central', 'client-region-chip-us-east']);
    expect(chipCount('all')).toBe('10');
    expect(chipCount('eu-central')).toBe('8'); // 10 clients: one in us-east, one without a person
    expect(chipCount('us-east')).toBe('1');
    expect(chip('all')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(10);
  });

  it('a region chip narrows the table and puts ?region= in the address; "All regions" takes it out', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/admin/clients', regionApi());
    await screen.findByTestId('client-anna');
    await user.click(chip('us-east'));
    expect(router.state.location.search).toBe('?region=us-east');
    expect(chip('us-east')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(1);
    expect(rowOf('anna')).not.toBeNull();
    await user.click(chip('all'));
    expect(router.state.location.search).toBe('');
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(10);
  });

  it('opens already filtered from the address (the link of the overview), and keeps the filter when the drawer opens and closes', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/admin/clients?region=eu-central', regionApi());
    await screen.findByTestId('client-mikej');
    expect(chip('eu-central')).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(8);
    expect(rowOf('anna')).toBeNull();
    expect(rowOf('piotr-t1d')).toBeNull(); // no person: no region
    await user.click(screen.getByTestId('client-mikej'));
    await screen.findByTestId('admin-client');
    expect(router.state.location.search).toMatch(/region=eu-central/);
    expect(router.state.location.search).toMatch(/client=/);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).toBe('?region=eu-central'));
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(8);
  });

  it('a region that has no clients (in the address) still shows as a chip with 0, and the empty message', async () => {
    renderApp('/admin/clients?region=ap-south', plainApi());
    await screen.findByTestId('customers');
    await waitFor(() => expect(chipCount('all')).toBe('10')); // the clients have loaded
    expect(chip('ap-south')).toHaveAttribute('aria-pressed', 'true');
    expect(chipCount('ap-south')).toBe('0');
    expect(screen.getByText('No clients for this filter.')).toBeInTheDocument();
  });

  it('the counts are faceted with the status chips: a status counts inside the chosen region, a region inside the chosen status', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', regionApi());
    await screen.findByTestId('client-anna');
    const statusGroup = screen.getByRole('group', { name: 'Filter by status' });
    const statusCount = (name: RegExp) => within(within(statusGroup).getByRole('button', { name })).getByText(/\d+/, { selector: 'span[aria-hidden="true"]' }).textContent;
    expect(statusCount(/^All/)).toBe('10');
    await user.click(chip('us-east'));
    expect(statusCount(/^All/)).toBe('1'); // only anna is in us-east
    await user.click(chip('all'));
    await user.click(within(statusGroup).getByRole('button', { name: /^Suspended/ }));
    const suspended = [...document.querySelectorAll('tr[data-customer]')].length;
    expect(Number(chipCount('all'))).toBe(suspended);
    expect(Number(chipCount('eu-central')) + Number(chipCount('us-east'))).toBeLessThanOrEqual(suspended);
  });

  it('is there with one region too (the chip shows how many clients the region has)', async () => {
    renderApp('/admin/clients', plainApi());
    await screen.findByTestId('client-anna');
    expect(chipCount('eu-central')).toBe('10');
    expect(screen.queryByTestId('client-region-chip-us-east')).not.toBeInTheDocument();
  });
});

describe('clients: CSV', () => {
  it('has a region column, last, so the columns that were there keep their place', () => {
    const api = regionApi();
    const rows = api.getDb().adminCustomers;
    const text = csv(rows, () => 'active');
    const [header, ...lines] = text.split('\n');
    expect(header).toBe('email,subdomain,plan,status,billing,region');
    const anna = lines.find((l) => l.startsWith('anna.k@'))!;
    expect(anna.split(',').at(-1)).toBe('us-east');
    const piotr = lines.find((l) => l.startsWith('piotr@'))!;
    expect(piotr.endsWith(',')).toBe(true); // no person: an empty value, not "null"
    expect(text).not.toMatch(/null|undefined/);
  });

  it('the export button writes only what the filters show', async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    const original = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
    URL.createObjectURL = (b: Blob | MediaSource) => { blobs.push(b as Blob); return 'blob:csv'; };
    URL.revokeObjectURL = () => undefined;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      renderApp('/admin/clients', regionApi());
      await screen.findByTestId('client-anna');
      await user.click(chip('us-east'));
      await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    } finally {
      URL.createObjectURL = original.create;
      URL.revokeObjectURL = original.revoke;
    }
    expect(blobs).toHaveLength(1);
    const text = await new Promise<string>((resolve) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.readAsText(blobs[0]!); });
    expect(text.split('\n')).toHaveLength(2); // the header and the one client of us-east
    expect(text).toContain('anna.k@example.de');
    expect(text.split('\n')[1]!.endsWith(',us-east')).toBe(true);
  });
});

describe('the client drawer: country and region', () => {
  it('shows the country of the account (name and code) and the regions of its people; each person has a region', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', regionApi());
    await user.click(await screen.findByTestId('client-anna'));
    const drawer = await screen.findByTestId('admin-client');
    await within(drawer).findByText('People & instances');
    const fact = (name: string) => within(drawer).getByText(name).parentElement!;
    expect(fact('Country')).toHaveTextContent('Germany (DE)');
    expect(fact('Region')).toHaveTextContent('us-east');
    const people = within(drawer).getAllByRole('listitem').filter((li) => li.textContent?.includes('us-east'));
    expect(people.length).toBeGreaterThan(0);
  });

  it('has a dash where the account has no country, and no way to change it here (support does it with the API)', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.adminCustomers.find((c) => c.subdomain === 'anna')!.country = null;
    });
    renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-anna'));
    const drawer = await screen.findByTestId('admin-client');
    await within(drawer).findByText('People & instances');
    expect(within(drawer).getByText('Country').parentElement).toHaveTextContent('—');
    expect(within(drawer).queryByRole('combobox', { name: /country/i })).not.toBeInTheDocument();
  });

  it('is in the language of the console', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/admin/clients', plainApi());
    await user.click(await screen.findByTestId('client-anna'));
    const drawer = await screen.findByTestId('admin-client');
    await within(drawer).findByText('Osoby i instancje');
    expect(within(drawer).getByText('Kraj').parentElement).toHaveTextContent('Niemcy (DE)');
  });
});

describe('resources: node ids and regions, instance regions, the server registry', () => {
  it('every node card shows its id and region', async () => {
    renderApp('/admin/resources', plainApi());
    const nodes = await screen.findByTestId('admin-nodes');
    expect(within(nodes).getByTestId('node-id-ns-1')).toHaveTextContent('ID ns-1');
    expect(within(nodes).getByTestId('node-region-ns-1')).toHaveTextContent('eu-central');
    expect(within(nodes).getByTestId('node-id-ns-2')).toHaveTextContent('ns-2');
  });

  it('the instance table has a Region column', async () => {
    const api = regionApi();
    renderApp('/admin/resources', api);
    const table = await screen.findByTestId('admin-instances');
    expect(within(table).getByRole('columnheader', { name: 'Region' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('instance-region-anna')).toHaveTextContent('us-east'));
    expect(screen.getByTestId('instance-region-mikej')).toHaveTextContent('eu-central');
  });

  it('the registry is read-only: id, region, state, label, location, instance limit and how many instances; no form, no edit, no add', async () => {
    renderApp('/admin/resources', plainApi());
    const registry = await screen.findByTestId('admin-registry');
    expect(within(registry).getByRole('heading', { name: 'Server registry' })).toBeInTheDocument();
    expect(registry).toHaveTextContent('Read-only');
    const row = within(registry).getByTestId('registry-ns-1');
    expect(row).toHaveTextContent('ns-1');
    expect(row).toHaveTextContent('eu-central');
    expect(row).toHaveTextContent('Active');
    expect(row).toHaveTextContent('Frankfurt');
    expect(row).toHaveTextContent('no limit of its own');
    expect(within(registry).getAllByRole('row')).toHaveLength(3); // the header and the two demo servers
    expect(within(registry).queryAllByRole('button')).toHaveLength(0);
    expect(within(registry).queryAllByRole('textbox')).toHaveLength(0);
    expect(within(registry).queryAllByRole('link')).toHaveLength(0);
  });

  it('shows pending and retired servers, a limit of its own, and a server without instances', async () => {
    const api = plainApi();
    const real = api.getAdminServers.bind(api);
    vi.spyOn(api, 'getAdminServers').mockImplementation(async (o) => {
      const s = await real(o);
      return {
        ...s,
        registry: [
          ...s.registry!,
          { id: 'us-1', region: 'us-east', status: 'pending', label: null, location: null, maxInstances: 12, instances: 0 },
          { id: 'old-1', region: 'eu-central', status: 'retired', label: 'Old box', location: 'Warsaw', maxInstances: null, instances: 0 },
        ],
      };
    });
    renderApp('/admin/resources', api);
    const registry = await screen.findByTestId('admin-registry');
    const pending = within(registry).getByTestId('registry-us-1');
    expect(pending).toHaveTextContent('us-east');
    expect(pending).toHaveTextContent('Pending');
    expect(pending).toHaveTextContent('12');
    expect(within(registry).getByTestId('registry-old-1')).toHaveTextContent('Retired');
    expect(within(registry).getByTestId('registry-old-1')).toHaveTextContent('Old box');
  });

  it('a server older than the regions (no ids, no registry): the cards and the table still render, without the new parts', async () => {
    const api = plainApi();
    const real = api.getAdminServers.bind(api);
    vi.spyOn(api, 'getAdminServers').mockImplementation(async (o) => {
      const s: AdminServersDto = structuredClone(await real(o));
      delete s.registry;
      for (const n of s.nodes) { delete n.id; delete n.region; delete n.registryStatus; delete n.maxInstances; }
      return s;
    });
    renderApp('/admin/resources', api);
    const nodes = await screen.findByTestId('admin-nodes');
    expect(within(nodes).getAllByRole('heading', { level: 2 })).toHaveLength(2);
    expect(screen.queryByTestId('admin-registry')).not.toBeInTheDocument();
    expect(document.querySelector('[data-testid^="node-id-"]')).toBeNull();
  });
});

describe('overview: the Regions card', () => {
  it('lists the regions: people, clients, servers and seats; a region that is being prepared says so and has nobody', async () => {
    renderApp('/admin', plainApi());
    const card = await screen.findByTestId('admin-regions');
    const eu = await within(card).findByTestId('admin-region-eu-central');
    expect(eu).toHaveTextContent('EU Central');
    expect(eu).toHaveTextContent('Active');
    expect(eu).toHaveTextContent(/\d+ running of \d+/);
    expect(eu).toHaveTextContent('2 of 2 active');
    expect(eu).toHaveTextContent('(global limit)');
    const us = within(card).getByTestId('admin-region-us-east');
    expect(us).toHaveTextContent('US East');
    expect(us).toHaveTextContent('Being prepared');
    expect(us).toHaveTextContent('does not take people yet');
    expect(us).toHaveTextContent('0 running of 0');
    expect(us).toHaveTextContent('0 of 0 active');
    expect(us).toHaveTextContent(/Seats\s*0 of 0/);
  });

  it('counts the people of the region from the data: one client moved to us-east is one person there', async () => {
    renderApp('/admin', regionApi());
    const us = await screen.findByTestId('admin-region-us-east');
    await waitFor(() => expect(us).toHaveTextContent(/\d+ running of \d+/));
    const text = us.textContent ?? '';
    const [, running, total] = /(\d+) running of (\d+)/.exec(text)!;
    expect(Number(total)).toBeGreaterThan(0);
    expect(Number(running)).toBeLessThanOrEqual(Number(total));
  });

  it('a link per region opens the clients of that region (?region=)', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/admin', regionApi());
    await user.click(await screen.findByTestId('admin-region-link-us-east'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/clients'));
    expect(router.state.location.search).toBe('?region=us-east');
    await screen.findByTestId('customers');
    await waitFor(() => expect(chip('us-east')).toHaveAttribute('aria-pressed', 'true'));
    expect(document.querySelectorAll('tr[data-customer]')).toHaveLength(1);
  });

  it('when the counters fail, the card says so and the rest of the overview works', async () => {
    const api = plainApi();
    vi.spyOn(api, 'getAdminRegions').mockRejectedValue(new ApiError(makeProblem('internal_error', 500, 'Boom')));
    renderApp('/admin', api);
    const card = await screen.findByTestId('admin-regions');
    expect(await within(card).findByTestId('problem-alert')).toBeInTheDocument();
    expect(await screen.findByTestId('admin-kpis')).toBeInTheDocument();
    expect(screen.getByTestId('admin-attention')).toBeInTheDocument();
  });

  it('is in Polish and in German', async () => {
    for (const [lang, heading, preparing] of [['pl', 'Regiony', 'W przygotowaniu'], ['de', 'Regionen', 'In Vorbereitung']] as const) {
      await setupI18n(lang);
      const { unmount } = renderApp('/admin', plainApi());
      const card = await screen.findByTestId('admin-regions');
      expect(within(card).getByRole('heading', { name: heading })).toBeInTheDocument();
      expect(await within(card).findByText(preparing)).toBeInTheDocument();
      unmount();
    }
  });
});

describe('read-only: the console has no control that changes a region or a server', () => {
  it('no screen offers to create or edit a server, change a region, or edit the country', async () => {
    const api: MockApi = plainApi();
    for (const method of ['createAdminServer', 'updateAdminServer', 'patchAdminRegion', 'setAdminCountry', 'updateAdminRegion'] as const) {
      expect((api as unknown as Record<string, unknown>)[method], method).toBeUndefined();
    }
    renderApp('/admin/resources', api);
    await screen.findByTestId('admin-registry');
    for (const name of [/add server/i, /new server/i, /create server/i, /edit/i, /change region/i]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});
