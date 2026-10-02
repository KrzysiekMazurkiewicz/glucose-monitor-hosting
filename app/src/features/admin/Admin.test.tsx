import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { REGULAR_PAYMENT_ID, UNKNOWN_PAYMENT_ID, seedAdmin, seedCustomer } from '@/api/mock/seed';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';

type User = ReturnType<typeof userEvent.setup>;
const adminApi = () => makeApi((db) => seedAdmin(db));

async function adminLogin(user: User, o: { email?: string; password?: string; totp?: string } = {}) {
  await user.type(await screen.findByLabelText('E-mail'), o.email ?? 'admin@glucohost.example');
  await user.type(screen.getByLabelText('Password'), o.password ?? 'pw');
  const totp = screen.getByLabelText(/Authenticator code/i);
  if (o.totp) await user.type(totp, o.totp);
  await user.click(screen.getByRole('button', { name: /sign in as administrator/i }));
}

beforeEach(async () => {
  await setupI18n('en');
});

describe('administrator sign-in (/admin/login): e-mail + password + TOTP in one step', () => {
  it('has labelled fields; the TOTP field is numeric, one-time-code, 6 digits and only takes digits', async () => {
    const user = userEvent.setup();
    renderApp('/admin/login');
    const totp = await screen.findByLabelText(/Authenticator code/i);
    expect(totp).toHaveAttribute('inputmode', 'numeric');
    expect(totp).toHaveAttribute('autocomplete', 'one-time-code');
    expect(totp).toHaveAttribute('maxlength', '6');
    expect(totp).toHaveAccessibleDescription(/6 digits/i);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    await user.type(totp, '12a3 456789');
    expect(totp).toHaveValue('123456');
    expect(screen.getByRole('heading', { level: 1, name: /administrator sign-in/i })).toBeInTheDocument();
  });

  it('empty / malformed fields are caught before any request, with aria-invalid and focus on the first one', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    api.getDb().session = null;
    let calls = 0;
    const orig = api.adminLogin.bind(api);
    api.adminLogin = (r) => (calls++, orig(r));
    renderApp('/admin/login', api);
    await user.click(await screen.findByRole('button', { name: /sign in as administrator/i }));
    const email = screen.getByLabelText('E-mail');
    expect(email).toHaveFocus();
    expect(email).toHaveAttribute('aria-invalid', 'true');
    await user.type(email, 'admin@glucohost.example');
    await user.click(screen.getByRole('button', { name: /sign in as administrator/i }));
    expect(screen.getByLabelText('Password')).toHaveFocus();
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.type(screen.getByLabelText(/Authenticator code/i), '123');
    await user.click(screen.getByRole('button', { name: /sign in as administrator/i }));
    const totp = screen.getByLabelText(/Authenticator code/i);
    expect(totp).toHaveFocus();
    expect(totp).toHaveAttribute('aria-invalid', 'true');
    expect(totp).toHaveAccessibleDescription(/Enter the 6-digit code/);
    expect(calls).toBe(0);
  });

  it('success → POST /admin/login once, session role=admin, redirect to /admin (replace)', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    const { router } = renderApp('/admin/login', api);
    await adminLogin(user, { totp: '654321' });
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await api.getSession()).toMatchObject({ authenticated: true, role: 'admin' });
    expect(await screen.findByTestId('admin-console')).toBeInTheDocument();
  });

  it('401 invalid_credentials → one generic alert (no hint which part was wrong), the password is cleared and focused', async () => {
    const user = userEvent.setup();
    renderApp('/admin/login');
    await adminLogin(user, { password: 'wrong', totp: '111111' });
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveAttribute('data-problem-code', 'invalid_credentials');
    expect(alert).toHaveTextContent('Wrong e-mail or password.');
    await waitFor(() => expect(screen.getByLabelText('Password')).toHaveFocus());
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('401 totp_required (wrong / 000000 / already used) → asks for a NEW code, clears and focuses the code field', async () => {
    const user = userEvent.setup();
    renderApp('/admin/login');
    await adminLogin(user, { totp: '000000' });
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', 'totp_required');
    expect(alert).toHaveTextContent(/NEW code/);
    const totp = screen.getByLabelText(/Authenticator code/i);
    await waitFor(() => expect(totp).toHaveFocus());
    expect(totp).toHaveValue('');
    // a fresh code works
    await user.type(totp, '222222');
    await user.click(screen.getByRole('button', { name: /sign in as administrator/i }));
    await waitFor(() => expect(screen.queryByTestId('problem-alert')).not.toBeInTheDocument());
  });

  it('replayed code: the same TOTP is refused the second time (anti-replay)', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    await api.adminLogin({ email: 'admin@glucohost.example', password: 'pw', totp: '123123' });
    api.getDb().session = null;
    renderApp('/admin/login', api);
    await adminLogin(user, { totp: '123123' });
    expect((await screen.findByTestId('problem-alert')).getAttribute('data-problem-code')).toBe('totp_required');
  });

  it.each([
    ['rate_limited', 429, /Too many attempts/],
    ['network_error', 0, /network|connection|reach/i],
  ] as const)('%s is shown as a translated alert, not as a raw code', async (code, status, text) => {
    const user = userEvent.setup();
    const api = makeApi();
    api.adminLogin = () => Promise.reject(new ApiError(makeProblem(code, status, 'x')));
    renderApp('/admin/login', api);
    await adminLogin(user, { totp: '123456' });
    const alert = await screen.findByTestId('problem-alert');
    expect(alert).toHaveAttribute('data-problem-code', code);
    expect(alert).toHaveTextContent(text);
  });

  it('a 422 on `totp` from the server marks the code field', async () => {
    const user = userEvent.setup();
    const api = makeApi();
    api.adminLogin = () => Promise.reject(new ApiError(makeProblem('validation_error', 422, 'x', { errors: [{ field: 'totp', code: 'invalid_string' }] })));
    renderApp('/admin/login', api);
    await adminLogin(user, { totp: '123456' });
    const totp = screen.getByLabelText(/Authenticator code/i);
    await waitFor(() => expect(totp).toHaveAttribute('aria-invalid', 'true'));
  });

  it('the customer form links to it, and it links back', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/login');
    await user.click(await screen.findByTestId('admin-login-link'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/login'));
    await user.click(screen.getByRole('link', { name: /customer sign-in/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });

  it('the customer form never opens the admin panel: an admin address is refused (401)', async () => {
    const user = userEvent.setup();
    const { router } = renderApp('/login');
    await user.type(await screen.findByLabelText('E-mail'), 'admin@glucohost.example');
    await user.type(screen.getByLabelText('Password'), 'secret-pass');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByTestId('problem-alert')).toHaveAttribute('data-problem-code', 'invalid_credentials');
    expect(router.state.location.pathname).toBe('/login');
  });
});

describe('roles', () => {
  it('an admin who opens /dashboard lands on /admin (no subscription, no /me/* calls)', async () => {
    const api = adminApi();
    let subCalls = 0;
    const orig = api.getSubscription.bind(api);
    api.getSubscription = (o) => (subCalls++, orig(o));
    const { router } = renderApp('/dashboard', api);
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin'));
    expect(await screen.findByTestId('admin-console')).toBeInTheDocument();
    expect(subCalls).toBe(0);
  });

  it('after a magic-link / login as customer → /dashboard; a customer has no admin link and /admin says "forbidden" with a way back', async () => {
    const api = makeApi((db) => seedCustomer(db, {}));
    const { router } = renderApp('/admin', api);
    const box = await screen.findByTestId('admin-forbidden');
    expect(box).toHaveAttribute('role', 'alert');
    expect(box).toHaveTextContent(/only for administrators/i);
    expect(screen.queryByTestId('customers')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^admin$/i })).not.toBeInTheDocument();
    expect(within(box).getByRole('link', { name: /sign in as administrator/i })).toHaveAttribute('href', '/admin/login');
    expect(router.state.location.pathname).toBe('/admin');
  });

  it('a signed-out visitor on /admin sees the same gate (no data), linking to the admin sign-in', async () => {
    renderApp('/admin');
    const box = await screen.findByTestId('admin-forbidden');
    expect(within(box).getByRole('link', { name: /sign in as administrator/i })).toBeInTheDocument();
  });

  it('an admin session WITHOUT 2FA (403 admin_2fa_required) gets an explanation and a link to /admin/login', async () => {
    const api = makeApi((db) => seedAdmin(db, { otp: false }));
    // GET /me answers 403 admin_2fa_required for such a session too → the session is not authenticated; force the panel state
    api.getSession = () => Promise.resolve({ authenticated: true, email: 'admin@glucohost.example', role: 'admin' });
    renderApp('/admin', api);
    const box = await screen.findByTestId('admin-2fa-required');
    expect(box).toHaveTextContent(/two-factor/i);
    expect(within(box).getByRole('link', { name: /sign in as administrator/i })).toHaveAttribute('href', '/admin/login');
  });
});

describe('admin panel – payments to refund', () => {
  it('lists unrefunded payments with amount, currency and date, and a "To refund" badge on the customer row', async () => {
    const { router } = renderApp('/admin/payments', adminApi());
    const box = await screen.findByTestId('refunds');
    await waitFor(() => expect(within(box).getAllByTestId('refund-amount')).toHaveLength(3));
    expect(within(box).getAllByTestId('refund-amount').map((n) => n.textContent)).toEqual(expect.arrayContaining(['€3.49', expect.stringMatching(/PLN|zł/)]));
    expect(box).toHaveTextContent(/EUR/);
    expect(box).toHaveTextContent(/received /i);
    expect(box).toHaveTextContent(/3 to refund/);
    await act(() => router.navigate('/admin/clients'));
    const rows = await screen.findAllByTestId('refund-badge');
    expect(rows.length).toBe(2); // lena-s and marek-w
    expect(within(screen.getByTestId('customers')).getAllByText('To refund').length).toBe(2);
  });

  it('filter "To refund" keeps only the customers with open payments', async () => {
    const user = userEvent.setup();
    renderApp('/admin/clients', adminApi());
    const table = await screen.findByTestId('customers');
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBeGreaterThan(4));
    await user.click(screen.getByRole('button', { name: 'To refund', pressed: false }));
    await waitFor(() => expect(within(table).getAllByRole('row').length).toBe(3)); // header + 2
    expect(within(table).getByText('lena.s@example.de')).toBeInTheDocument();
    expect(within(table).queryByText('krzysztof@example.com')).not.toBeInTheDocument();
  });

  it('"Mark as refunded" asks for confirmation (dialog: focus, Escape cancels, nothing is sent), then marks once, updates the list and toasts', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    let calls = 0;
    const orig = api.markPaymentRefunded.bind(api);
    api.markPaymentRefunded = (id) => (calls++, orig(id));
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('refunds');
    await waitFor(() => expect(within(box).getAllByRole('button', { name: /mark as refunded/i })).toHaveLength(3));
    const opener = within(box).getAllByRole('button', { name: /mark as refunded/i })[0]!;
    await user.click(opener);
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveAccessibleName(/mark this payment as refunded/i);
    expect(dialog).toHaveTextContent(/does not send any money/i);
    expect(calls).toBe(0);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(opener).toHaveFocus());
    expect(calls).toBe(0);

    await user.click(opener);
    await user.click(within(await screen.findByRole('dialog')).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(calls).toBe(1);
    await waitFor(() => expect(within(screen.getByTestId('refunds')).getAllByTestId('refund-amount')).toHaveLength(2));
    expect(screen.getByTestId('live-region')).toHaveTextContent(/Marked as refunded/);
    expect(api.getDb().counters.refundAudits).toBe(1);
  });

  it('a marked payment disappears at once, even while the list refresh is still in flight (no second click on a stale row)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('refunds');
    await waitFor(() => expect(within(box).getAllByRole('button', { name: /mark as refunded/i })).toHaveLength(3));
    // from now on the list refresh never answers
    api.listAdminCustomers = () => new Promise(() => {});
    await user.click(within(box).getAllByRole('button', { name: /mark as refunded/i })[0]!);
    await user.click(within(await screen.findByRole('dialog')).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(within(screen.getByTestId('refunds')).getAllByTestId('refund-amount')).toHaveLength(2);
  });

  it('an already-marked payment (idempotent repeat) says so; 404 / 409 from the server are shown inside the dialog, translated', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    renderApp('/admin/payments', api);
    const box = await screen.findByTestId('refunds');
    await waitFor(() => expect(within(box).getAllByRole('button', { name: /mark as refunded/i })).toHaveLength(3));
    // the same payment was marked in another tab meanwhile → alreadyMarked=true
    const first = Object.keys(api.getDb().payments).find((id) => api.getDb().payments[id]?.receivedOnAdminSuspended)!;
    await api.markPaymentRefunded(first);
    await user.click(within(box).getAllByRole('button', { name: /mark as refunded/i })[0]!);
    await user.click(within(await screen.findByRole('dialog')).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.getByTestId('live-region')).toHaveTextContent(/already marked as refunded/i));

    for (const [code, status, text] of [
      ['payment_not_found', 404, /no longer exists/],
      ['payment_not_received_on_admin_suspended', 409, /cannot be marked as refunded/],
    ] as const) {
      api.markPaymentRefunded = () => Promise.reject(new ApiError(makeProblem(code, status, 'x')));
      await user.click(within(screen.getByTestId('refunds')).getAllByRole('button', { name: /mark as refunded/i })[0]!);
      const dlg = await screen.findByRole('dialog');
      await user.click(within(dlg).getByTestId('dlg-confirm'));
      const alert = await within(dlg).findByTestId('problem-alert');
      expect(alert).toHaveAttribute('data-problem-code', code);
      expect(alert).toHaveTextContent(text);
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    }
    expect(REGULAR_PAYMENT_ID).not.toBe(UNKNOWN_PAYMENT_ID);
  });

  it('admin-suspended customers have no payments to refund unless the backend says so: empty state', async () => {
    const api = adminApi();
    for (const c of api.getDb().adminCustomers) {
      c.unrefundedPayments = [];
      c.paidWhileAdminSuspended = false;
    }
    const { router } = renderApp('/admin/payments', api);
    expect(await screen.findByTestId('refunds-none')).toHaveTextContent(/No payments waiting/);
    await act(() => router.navigate('/admin/clients'));
    await waitFor(() => expect(within(screen.getByTestId('customers')).getAllByRole('row').length).toBeGreaterThan(4));
    expect(screen.queryByTestId('refund-badge')).not.toBeInTheDocument();
  });

  it('PL and DE: badge, filter, button and dialog are translated', async () => {
    const user = userEvent.setup();
    for (const [lang, badge, btn, title] of [
      ['pl', 'Do zwrotu', /oznacz jako zwrócone/i, /oznaczyć tę płatność jako zwróconą/i],
      ['de', 'Zu erstatten', /als erstattet markieren/i, /diese zahlung als erstattet markieren/i],
    ] as const) {
      await act(() => i18n.changeLanguage(lang));
      const { unmount, router } = renderApp('/admin/clients', adminApi());
      await waitFor(() => expect(within(screen.getByTestId('customers')).getAllByText(badge).length).toBe(2));
      expect(screen.getByRole('button', { name: badge, pressed: false })).toBeInTheDocument();
      await act(() => router.navigate('/admin/payments'));
      const box = await screen.findByTestId('refunds');
      await waitFor(() => expect(within(box).getAllByRole('button', { name: btn }).length).toBe(3));
      await user.click(within(box).getAllByRole('button', { name: btn })[0]!);
      expect(await screen.findByRole('dialog')).toHaveAccessibleName(title);
      await user.keyboard('{Escape}');
      unmount();
    }
    await act(() => i18n.changeLanguage('en'));
  });
});

describe('administrator sign-out (POST /v1/auth/logout)', () => {
  it('the button calls logout once, clears the session and leads to /admin/login; /admin then shows no data', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    let calls = 0;
    const orig = api.logout.bind(api);
    api.logout = () => (calls++, orig());
    const { router } = renderApp('/admin', api);
    await user.click(await screen.findByTestId('admin-signout'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/login'));
    expect(calls).toBe(1);
    expect(api.getDb().counters.logouts).toBe(1);
    expect(await screen.findByTestId('toast')).toHaveTextContent('Signed out on all devices.');
    expect(await api.getSession()).toEqual({ authenticated: false });
    // going back to the panel: no admin data, only the "forbidden" screen
    await act(() => router.navigate('/admin'));
    expect(await screen.findByTestId('admin-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('customers')).not.toBeInTheDocument();
  });

  it('a failed request (network) still clears the local session and tells the admin the server could not confirm it', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    api.logout = () => Promise.reject(new ApiError(makeProblem('network_error', 0, 'x')));
    const { router } = renderApp('/admin', api);
    await user.click(await screen.findByTestId('admin-signout'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/login'));
    expect(await screen.findByText(/could not confirm sign-out on all devices/i)).toBeInTheDocument();
    await act(() => router.navigate('/admin'));
    expect(await screen.findByTestId('admin-forbidden')).toBeInTheDocument();
  });

  it('the console replaces the site header and footer: its sidebar holds the only "Sign out" (same POST /auth/logout)', async () => {
    const user = userEvent.setup();
    const api = adminApi();
    renderApp('/admin', api);
    const side = await screen.findByTestId('admin-sidebar');
    expect(screen.queryByTestId('site-header')).not.toBeInTheDocument();
    expect(document.querySelector('footer')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Sign out' })).toHaveLength(1);
    await user.click(within(side).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(api.getDb().counters.logouts).toBe(1));
    expect(await screen.findByTestId('toast')).toHaveTextContent('Signed out on all devices.');
  });

  it('the sign-out button tells (tooltip) that it signs out on all devices', async () => {
    renderApp('/admin', adminApi());
    expect(await screen.findByTestId('admin-signout')).toHaveAttribute('title', 'Signs you out on all devices, not just this one.');
  });

  it('PL and DE: the button and its all-devices tooltip are translated', async () => {
    for (const [lang, name, hint] of [['pl', 'Wyloguj', 'ze wszystkich urządzeń'], ['de', 'Abmelden', 'auf allen geräten']] as const) {
      await act(() => i18n.changeLanguage(lang));
      const { unmount } = renderApp('/admin', adminApi());
      expect(await screen.findByTestId('admin-signout')).toHaveTextContent(name);
      expect((await screen.findByTestId('admin-signout')).getAttribute('title')?.toLowerCase()).toContain(hint);
      unmount();
    }
    await act(() => i18n.changeLanguage('en'));
  });
});
