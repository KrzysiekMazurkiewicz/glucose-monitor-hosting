import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem, notInBackend } from '@/api/problem';
import { settingsOf } from '@/api/mock/adminConsole';
import { seedAdmin } from '@/api/mock/seed';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { consoleText } from './consoleText';

/* the admin console (Panel admina): sidebar navigation, screens, client drawer, grant dialog, "not in the backend" notices */

const adminApi = () => makeApi((db) => seedAdmin(db));

beforeEach(async () => {
  await setupI18n('en');
});

describe('admin console – shell', () => {
  it('the sidebar lists the 10 screens in 3 groups, marks the current one and every screen renders', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/admin', adminApi());
    const side = await screen.findByTestId('admin-sidebar');
    expect(within(side).getAllByRole('link').filter((l) => l.dataset.testid?.startsWith('admin-nav-'))).toHaveLength(10);
    expect(within(side).getByText('Business')).toBeInTheDocument();
    expect(within(side).getByText('System')).toBeInTheDocument();
    expect(within(side).getByTestId('admin-nav-overview')).toHaveAttribute('aria-current', 'page');
    expect(await screen.findByTestId('admin-kpis')).toBeInTheDocument();
    for (const [s, path] of [['clients', '/admin/clients'], ['resources', '/admin/resources'], ['grants', '/admin/grants'], ['payments', '/admin/payments'], ['builds', '/admin/builds'], ['backups', '/admin/backups'], ['logs', '/admin/logs'], ['pricing', '/admin/pricing'], ['settings', '/admin/settings']] as const) {
      await user.click(within(side).getByTestId(`admin-nav-${s}`));
      await waitFor(() => expect(router.state.location.pathname).toBe(path));
      expect(await screen.findByTestId(`admin-screen-${s}`)).toBeInTheDocument();
      expect(within(side).getByTestId(`admin-nav-${s}`)).toHaveAttribute('aria-current', 'page');
    }
  });

  it('Activity & logs shows the rejected requests (429) per route from the last hour', async () => {
    renderApp('/admin/logs', adminApi());
    const card = await screen.findByTestId('admin-rate-limits');
    expect(card).toHaveTextContent('Rejected requests (429)');
    expect(await within(card).findByText('/v1/me/glucose')).toBeInTheDocument();
    expect(within(card).getByText('7')).toBeInTheDocument();
    expect(await screen.findByTestId('admin-logs')).toBeInTheDocument();
  });

  it('an unknown screen goes back to the overview', async () => {
    const { router } = renderApp('/admin/nope', adminApi());
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
  });

  it('a screen whose endpoint is missing in the backend says so (not_in_backend), the rest of the console works', async () => {
    const api = adminApi();
    vi.spyOn(api, 'getAdminServers').mockRejectedValue(notInBackend('GET /v1/admin/servers'));
    renderApp('/admin/resources', api);
    const note = await screen.findByTestId('admin-missing');
    expect(note).toHaveTextContent(/Not in the backend yet/);
    expect(note).toHaveTextContent('GET /v1/admin/servers');
    expect(await screen.findByTestId('admin-instances')).toBeInTheDocument();
  });

  it('the top search narrows the client list', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', adminApi());
    const table = await screen.findByTestId('customers');
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBeGreaterThan(4));
    await user.type(screen.getByRole('searchbox', { name: /search a client/i }), 'lena');
    await waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(2));
    expect(within(table).getByText('lena.s@example.de')).toBeInTheDocument();
  });
});

describe('admin console – delete account', () => {
  it('"Delete account" asks for the account e-mail, then the whole account leaves the console', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const del = vi.spyOn(api, 'deleteCustomerAccount');
    const { router } = renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-anna'));
    const drawer = await screen.findByTestId('admin-client');
    await user.click(within(drawer).getByTestId('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    expect(dlg).toHaveAccessibleName('Delete the account anna.k@example.de?');
    const confirm = within(dlg).getByTestId('adm-delete-confirm');
    expect(confirm).toBeDisabled(); // nothing to delete blind: the people of the account are read from the server first
    await within(dlg).findByTestId('adm-delete-people');
    expect(dlg).toHaveTextContent('This cannot be undone.');
    expect(confirm).toBeDisabled(); // the list is there, the e-mail is not typed yet
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'anna.k@example.com');
    expect(confirm).toBeDisabled(); // a different e-mail
    await user.clear(within(dlg).getByTestId('adm-delete-email'));
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'Anna.K@example.de');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() => expect(del).toHaveBeenCalledWith(expect.any(String), 'Anna.K@example.de'));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Account anna.k@example.de deleted.'));
    await waitFor(() => expect(router.state.location.search).not.toMatch(/client=/));
    expect(api.getDb().adminCustomers.some((c) => c.email === 'anna.k@example.de')).toBe(false);
    await waitFor(() => expect(screen.queryByTestId('client-anna')).not.toBeInTheDocument());
  });

  it('a refusal of the server (e.g. support role: 403) stays in the dialog', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'deleteCustomerAccount').mockRejectedValue(new ApiError(makeProblem('forbidden', 403, 'Only the owner of the panel can delete accounts')));
    renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-anna'));
    await user.click(within(await screen.findByTestId('admin-client')).getByTestId('adm-delete-account'));
    const dlg = await screen.findByTestId('adm-delete-dialog');
    await within(dlg).findByTestId('adm-delete-people');
    await user.type(within(dlg).getByTestId('adm-delete-email'), 'anna.k@example.de');
    await user.click(within(dlg).getByTestId('adm-delete-confirm'));
    expect(await within(dlg).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('adm-delete-dialog')).toBeInTheDocument();
    expect(api.getDb().adminCustomers.some((c) => c.email === 'anna.k@example.de')).toBe(true);
  });
});

describe('admin console – client drawer and grants', () => {
  it('a client row opens the drawer (?client=), the admin note is saved', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const { router } = renderApp('/admin/clients', api);
    await user.click(await screen.findByTestId('client-anna'));
    const drawer = await screen.findByTestId('admin-client');
    expect(router.state.location.search).toMatch(/client=/);
    expect(drawer).toHaveAccessibleName(/anna\.k@example\.de/);
    expect(await within(drawer).findByText('People & instances')).toBeInTheDocument();
    const note = within(drawer).getByLabelText('Admin note');
    await user.type(note, 'VIP tester');
    await user.click(within(drawer).getByRole('button', { name: 'Save the note' }));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent('Note saved'));
    expect(Object.values(api.getDb().adminConsole?.notes ?? {})).toContain('VIP tester');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.search).not.toMatch(/client=/));
  });

  it('"Grant access" gives a client Plus without payment: summary, POST, the grant is listed', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const create = vi.spyOn(api, 'createAdminGrant');
    renderApp('/admin/grants', api);
    await waitFor(() => expect(screen.getAllByTestId('admin-grant-row')).toHaveLength(2));
    await user.click(screen.getByTestId('admin-grant-open'));
    const dlg = await screen.findByTestId('admin-grant-dialog');
    // a client who pays by hand (a card subscription cannot get a grant: AUD-024)
    const target = api.getDb().adminCustomers.find((c) => c.billingMode === 'manual_renewal' && c.accountStatus === 'active')!;
    await user.selectOptions(within(dlg).getByTestId('admin-grant-client'), target.id);
    await user.click(within(dlg).getByRole('radio', { name: '12 months' }));
    await user.click(within(dlg).getByRole('radio', { name: 'Foundation' }));
    const summary = within(dlg).getByTestId('admin-grant-summary');
    expect(summary).toHaveTextContent(`${target.email} gets the Plus plan`);
    expect(summary).toHaveTextContent('an unpaid or suspended account starts working again');
    expect(summary).not.toHaveTextContent(/paused/i);
    await user.click(within(dlg).getByTestId('admin-grant-submit'));
    await waitFor(() => expect(screen.queryByTestId('admin-grant-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: target.id, plan: 'plus', months: 12, reason: 'foundation', instanceIds: null, notify: true }));
    await waitFor(() => expect(screen.getAllByTestId('admin-grant-row')).toHaveLength(3));
    expect(screen.getByTestId('live-region')).toHaveTextContent(`Access granted: ${target.email}`);
  });

  it('a client who pays by card cannot get a grant: the dialog says why and the button stays off (AUD-024)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const create = vi.spyOn(api, 'createAdminGrant');
    renderApp('/admin/grants', api);
    await user.click(await screen.findByTestId('admin-grant-open'));
    const dlg = await screen.findByTestId('admin-grant-dialog');
    const select = within(dlg).getByTestId<HTMLSelectElement>('admin-grant-client');
    await waitFor(() => expect(select.value).not.toBe(''));
    const card = api.getDb().adminCustomers.find((c) => c.billingMode === 'recurring')!;
    await user.selectOptions(select, card.id);
    expect(within(dlg).getByTestId('admin-grant-summary')).toHaveTextContent('This client pays by card with a subscription that renews automatically');
    expect(within(dlg).getByTestId('admin-grant-submit')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('the dialog opens on a client who can get a grant (not a card subscription)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    renderApp('/admin/grants', api);
    await user.click(await screen.findByTestId('admin-grant-open'));
    const dlg = await screen.findByTestId('admin-grant-dialog');
    const select = within(dlg).getByTestId<HTMLSelectElement>('admin-grant-client');
    await waitFor(() => expect(select.value).not.toBe(''));
    expect(api.getDb().adminCustomers.find((c) => c.id === select.value)?.billingMode).toBe('manual_renewal');
    expect(within(dlg).getByTestId('admin-grant-submit')).toBeEnabled();
  });

  it('the grant summary promises no paused payments, in every language (AUD-024)', () => {
    for (const lang of ['pl', 'en', 'de']) {
      const T = consoleText(lang);
      expect(T.gSummary, lang).not.toMatch(/wstrzyman|paused|pausiert|ausgesetzt/i);
      expect(T.gRecurring, lang).toBeTruthy();
    }
    expect(consoleText('de').gSummary).not.toBe(consoleText('en').gSummary);
    expect(consoleText('de').gRecurring).not.toBe(consoleText('en').gRecurring);
  });

  it('"Selected people" with nobody picked cannot be submitted', async () => {
    const user = userEvent.setup();
    renderApp('/admin/grants', adminApi());
    await user.click(await screen.findByTestId('admin-grant-open'));
    const dlg = await screen.findByTestId('admin-grant-dialog');
    await user.click(within(dlg).getByRole('radio', { name: 'Selected people' }));
    expect(within(dlg).getByTestId('admin-grant-summary')).toHaveTextContent('Pick at least one person.');
    expect(within(dlg).getByTestId('admin-grant-submit')).toBeDisabled();
  });

  it('revoking a grant asks first', async () => {
    const user = userEvent.setup();
    renderApp('/admin/grants', adminApi());
    await waitFor(() => expect(screen.getAllByTestId('admin-grant-row')).toHaveLength(2));
    await user.click(within(screen.getAllByTestId('admin-grant-row')[0]!).getByRole('button', { name: 'Revoke' }));
    const dlg = await screen.findByRole('dialog');
    await user.click(within(dlg).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.getAllByTestId('admin-grant-row')).toHaveLength(1));
  });
});

describe('admin console – settings and webhooks', () => {
  it('the beta seat limit is changed with − / + and saved (never below the taken seats)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    renderApp('/admin/settings', api);
    const total = await screen.findByTestId('admin-seats-total');
    const start = Number(total.textContent);
    await user.click(screen.getByRole('button', { name: 'Raise the limit' }));
    await user.click(screen.getByRole('button', { name: 'Raise the limit' }));
    expect(total).toHaveTextContent(String(start + 2));
    await user.click(screen.getByRole('button', { name: 'Save the limit' }));
    await waitFor(() => expect(api.getDb().capacity.total).toBe(start + 2));
  });

  it('a webhook in manual review is approved from the payments screen: a dialog with the amounts first, then the reason of the admin goes with the approval', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    const resolve = vi.spyOn(api, 'resolveAdminWebhook');
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('admin-webhooks');
    await user.click(await within(box).findByRole('button', { name: 'Approve' }));
    expect(resolve).not.toHaveBeenCalled(); // one click no longer approves
    const dlg = await screen.findByTestId('adm-wh-dialog');
    await within(dlg).findByTestId('adm-wh-amounts');
    await user.type(within(dlg).getByTestId('adm-wh-note'), 'Customer paid after a discount');
    await user.click(within(dlg).getByTestId('adm-wh-confirm'));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith(expect.any(Number), 'approve', 'Customer paid after a discount'));
    await waitFor(() => expect(within(box).queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument());
  });

  it('saving 20 when the server allows at most 10 names the bound of the field at the field', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'getAdminSettings').mockResolvedValue(settingsOf({ total: 19, taken: 8, waitlist: 0 }, null));
    vi.spyOn(api, 'updateAdminSeats').mockRejectedValue(new ApiError(makeProblem('validation_failed', 422, 'Seat limit is out of range', {
      errors: [{ field: 'total', code: 'max', message: 'Must be at most 10' }],
    })));
    renderApp('/admin/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Zwiększ limit' }));
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('20');
    await user.click(screen.getByRole('button', { name: 'Zapisz limit' }));
    const err = await screen.findByTestId('admin-seats-error');
    // the text no longer says “memory limit”: the bound is only the technical one (the node memory budget is a warning, not a cap)
    expect(err).toHaveTextContent('Maksymalnie 10 miejsc (górna granica pola).');
    expect(err).not.toHaveTextContent('Must be at most');
    expect(screen.queryByText(/Nieoczekiwany błąd/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument();
    await act(() => i18n.changeLanguage('en'));
  });

  it('a total below the taken seats names how many are taken', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const user = userEvent.setup();
    const api = adminApi();
    vi.spyOn(api, 'getAdminSettings').mockResolvedValue(settingsOf({ total: 20, taken: 5, waitlist: 0 }, null));
    vi.spyOn(api, 'updateAdminSeats').mockRejectedValue(new ApiError(makeProblem('validation_failed', 422, 'Seat limit is out of range', {
      errors: [{ field: 'total', code: 'min', message: 'Must be at least 12' }],
    })));
    renderApp('/admin/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Zmniejsz limit' }));
    expect(screen.getByTestId('admin-seats-total')).toHaveTextContent('19');
    await user.click(screen.getByRole('button', { name: 'Zapisz limit' }));
    expect(await screen.findByTestId('admin-seats-error')).toHaveTextContent('Co najmniej 12 (tyle jest zajętych)');
    expect(screen.queryByText(/Nieoczekiwany błąd/)).not.toBeInTheDocument();
    await act(() => i18n.changeLanguage('en'));
  });

  it('the plus button stops at seats.max', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedAdmin(db);
      db.capacity = { total: 10, taken: 4, waitlist: 0 };
      db.seatMax = 12;
    });
    renderApp('/admin/settings', api);
    const plus = await screen.findByRole('button', { name: 'Raise the limit' });
    const total = screen.getByTestId('admin-seats-total');
    expect(screen.getByTestId('admin-seats-max')).toHaveTextContent('max. 12');
    expect(plus).toBeEnabled();
    expect(plus).toHaveAttribute('aria-disabled', 'false');
    await user.click(plus);
    await user.click(plus);
    expect(total).toHaveTextContent('12');
    expect(plus).toBeDisabled();
    expect(plus).toHaveAttribute('aria-disabled', 'true');
    await user.click(plus);
    expect(total).toHaveTextContent('12');
  });

  it('settings show no amounts and the link opens the price list', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const user = userEvent.setup();
    const { router } = renderApp('/admin/settings', adminApi());
    const page = await screen.findByTestId('admin-screen-settings');
    expect(await within(page).findByTestId('admin-settings-plans')).toBeInTheDocument();
    expect(page).toHaveTextContent('Beta, limity i administratorzy.');
    expect(page).toHaveTextContent('Ceny i funkcje planów ustawiasz w Cenniku i promocjach.');
    expect(page).toHaveTextContent(/Okres próbny: \d+ dni \(zmiana w Cenniku\)/);
    expect(page).not.toHaveTextContent('Ceny planów');
    expect(page.textContent ?? '').not.toMatch(/14[,.]99|zł|€|\$|\bEUR\b|\bUSD\b|\bPLN\b|\/\s*mies/);
    expect(page).not.toHaveTextContent('Tylko do odczytu. Zmiana jest w konfiguracji serwera.');
    expect(within(page).getByRole('heading', { name: 'Limity' })).toBeInTheDocument();
    expect(within(page).getByRole('heading', { name: 'Czy się zmieści?' })).toBeInTheDocument();
    expect(within(page).getByRole('heading', { name: 'Klient' })).toBeInTheDocument();
    expect(within(page).getByRole('heading', { name: 'Serwer' })).toBeInTheDocument();
    expect(page).toHaveTextContent('Pliki APK');
    expect(page).toHaveTextContent('Rozmiar APK');
    expect(page).toHaveTextContent('Przechowywanie plików');
    expect(page).toHaveTextContent('Dane po zawieszeniu');
    expect(page).toHaveTextContent('Buildy APK dziennie');
    const add = within(page).getByRole('button', { name: 'Dodaj · wkrótce' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(add.getAttribute('aria-describedby') ?? '')).toHaveTextContent('Dodawanie administratorów nie jest jeszcze dostępne.');
    const link = within(page).getByRole('link', { name: 'Cenniku i promocjach' });
    expect(link).toHaveAttribute('href', '/admin/pricing');
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/pricing'));
    expect(await screen.findByTestId('admin-screen-pricing')).toBeInTheDocument();
    await act(() => i18n.changeLanguage('en'));
  });

  it('is translated (pl)', async () => {
    await act(() => i18n.changeLanguage('pl'));
    const { unmount } = renderApp('/admin', adminApi());
    const side = await screen.findByTestId('admin-sidebar');
    expect(within(side).getByText('Dostępy specjalne')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 1, name: 'Przegląd' })).toBeInTheDocument();
    unmount();
    await act(() => i18n.changeLanguage('en'));
  });
});
