import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * Konto › Hasło (/dashboard/password, AUD-001): set or change the account password. A change needs the current password or a fresh sign-in
 * with a link from the e-mail (15 min); other devices are signed out; the rules are the ones of the sign-up. The forgotten current password
 * is replaced by a sign-in link sent to the account address.
 */
describe('Password screen (/dashboard/password)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  afterEach(() => vi.restoreAllMocks());

  it('the account menu links to it', async () => {
    renderApp('/dashboard/password', makeApi((db) => seedCustomer(db)));
    const nav = await screen.findByTestId('account-nav');
    expect(within(nav).getByRole('link', { name: 'Password' })).toHaveAttribute('href', '/dashboard/password');
    expect(within(nav).getByRole('link', { name: 'Password' })).toHaveAttribute('aria-current', 'page');
  });

  it('with a password: a wrong current one is refused at the field; the right one saves the new password and other devices are signed out', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const set = vi.spyOn(api, 'setPassword');
    renderApp('/dashboard/password', api);
    const form = await screen.findByTestId('password-form');
    const current = within(form).getByLabelText('Current password');
    expect(current).toHaveAttribute('autocomplete', 'current-password');
    const next = within(form).getByLabelText('New password');
    expect(next).toHaveAttribute('autocomplete', 'new-password');
    await user.type(current, 'wrong');
    await user.type(next, 'Another long passphrase 7');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    expect(await within(form).findByText('This is not your current password.')).toBeInTheDocument();
    expect(current).toHaveAttribute('aria-invalid', 'true');
    await user.clear(current);
    await user.type(current, 'my current password');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith({ currentPassword: 'my current password', newPassword: 'Another long passphrase 7' }));
    expect(await screen.findByTestId('password-saved')).toHaveTextContent('Password saved. Other devices where you were signed in have been signed out.');
  });

  it('a weak new password never leaves the browser (the rules of the sign-up)', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const set = vi.spyOn(api, 'setPassword');
    renderApp('/dashboard/password', api);
    const form = await screen.findByTestId('password-form');
    await user.type(within(form).getByLabelText('Current password'), 'my current password');
    await user.type(within(form).getByLabelText('New password'), 'short');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    expect(await within(form).findByText('Password is too weak – use at least 12 characters.')).toBeInTheDocument();
    expect(set).not.toHaveBeenCalled();
  });

  it('without the current password and without a fresh sign-in link: the screen explains it and sends a sign-in link to the account address', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db));
    const magic = vi.spyOn(api, 'requestMagicLink');
    renderApp('/dashboard/password', api);
    const form = await screen.findByTestId('password-form');
    await user.type(within(form).getByLabelText('New password'), 'Another long passphrase 7');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    const reauth = await screen.findByTestId('password-reauth');
    expect(reauth).toHaveTextContent('Enter your current password');
    await user.click(within(reauth).getByRole('button', { name: 'Send me a sign-in link' }));
    await waitFor(() => expect(magic).toHaveBeenCalledWith('krzysztof@example.com'));
    expect(await within(reauth).findByTestId('password-link-sent')).toHaveTextContent('within 15 minutes');
  });

  it('right after a sign-in link from the e-mail: a new password without the old one', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.account!.emailAuthAt = Date.now();
    });
    const set = vi.spyOn(api, 'setPassword');
    renderApp('/dashboard/password', api);
    const form = await screen.findByTestId('password-form');
    await user.type(within(form).getByLabelText('New password'), 'Another long passphrase 7');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ newPassword: 'Another long passphrase 7' }));
    expect(await screen.findByTestId('password-saved')).toBeInTheDocument();
  });

  it('an account without a password (confirmed in another browser, or signed up with links only): only the new password is asked', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db);
      db.account!.passwordSet = false;
      db.account!.emailAuthAt = Date.now();
    });
    renderApp('/dashboard/password', api);
    const form = await screen.findByTestId('password-form');
    expect(screen.getByTestId('password-none')).toHaveTextContent('Your account has no password yet');
    expect(within(form).queryByLabelText('Current password')).not.toBeInTheDocument();
    await user.type(within(form).getByLabelText('New password'), 'Another long passphrase 7');
    await user.click(within(form).getByRole('button', { name: 'Save the password' }));
    expect(await screen.findByTestId('password-saved')).toBeInTheDocument();
    expect(await api.getMe()).toMatchObject({ passwordSet: true });
  });

  it.each([
    ['pl', 'Hasło', 'Obecne hasło', 'Nowe hasło', 'Zapisz hasło'],
    ['de', 'Passwort', 'Aktuelles Passwort', 'Neues Passwort', 'Passwort speichern'],
  ] as const)('%s: the screen is translated', async (lang, h, current, next, save) => {
    await setupI18n(lang);
    renderApp('/dashboard/password', makeApi((db) => seedCustomer(db)));
    const form = await screen.findByTestId('password-form');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(h);
    expect(within(form).getByLabelText(current)).toBeInTheDocument();
    expect(within(form).getByLabelText(next)).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: save })).toBeInTheDocument();
    await setupI18n('en');
  });
});
