import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';

beforeEach(async () => {
  window.localStorage.clear();
  await setupI18n('pl');
});
afterEach(async () => {
  await act(() => i18n.changeLanguage('en'));
});

describe('panel header: the initials open the account menu with sign-out', () => {
  it('shows who is signed in and signs out on all devices from the top bar', async () => {
    const user = userEvent.setup();
    const { router, api } = renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    const avatar = await screen.findByTestId('panel-avatar');
    const email = avatar.getAttribute('title')!;
    expect(email).toContain('@');
    expect(avatar).toHaveAccessibleName(`Menu konta ${email}`);

    await user.click(avatar);
    const menu = await screen.findByTestId('panel-account-menu');
    expect(within(menu).getByText(`Zalogowano jako ${email}`)).toBeInTheDocument();
    const item = within(menu).getByRole('menuitem', { name: 'Wyloguj' });
    expect(item).toHaveAttribute('title', 'Wylogowuje ze wszystkich urządzeń, nie tylko z tego.');

    await user.click(item);
    await waitFor(() => expect(api.getDb().counters.logouts).toBe(1));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(await screen.findByText('Wylogowano ze wszystkich urządzeń.')).toBeInTheDocument();
  });

  it('the side menu keeps its own sign-out button', async () => {
    renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    await screen.findByTestId('panel-avatar');
    expect(screen.getAllByTestId('account-signout').length).toBeGreaterThan(0);
  });
});
