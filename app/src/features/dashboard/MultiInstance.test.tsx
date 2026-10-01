import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { redirect } from '@/lib/redirect';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/** Several Nightscout instances on one account (each its own subscription): switcher on the dashboard + "add another" in the wizard. */
describe('several Nightscout instances per account', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  const withTwo = async () => {
    const api = makeApi((db) => seedCustomer(db));
    const first = api.getDb().subscription!.id;
    await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'multi-ui-0001');
    return { api, first, second: api.getDb().subscription!.id };
  };

  it('the dashboard always offers "Add another Nightscout" (a clean wizard)', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('add-instance')).toHaveAttribute('href', '/order/1?new=1');
    expect(within(screen.getByTestId('instance-list')).getAllByRole('link')).toHaveLength(1); // one instance: listed under "People"
  });

  it('with two instances the switcher lists both; picking one shows it and actions go to that subscription', async () => {
    const user = userEvent.setup();
    const { api, first } = await withTwo();
    const restart = vi.spyOn(api, 'restartInstance');
    renderApp('/dashboard/people', api);
    const list = await screen.findByTestId('instance-list');
    const links = within(list).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[1]).toHaveAttribute('aria-current', 'page'); // the newest is the main one
    await user.click(links[0]!);
    await waitFor(() => expect(within(screen.getByTestId('instance-list')).getAllByRole('link')[0]).toHaveAttribute('aria-current', 'page'));
    await user.click(screen.getByTestId('restart'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(restart).toHaveBeenCalled());
    expect(restart.mock.calls[0]?.[1]).toBe(first);
  });

  it('a signed-in customer skips the account step: plan → Nightscout → payment, no second signup', async () => {
    const user = userEvent.setup();
    vi.spyOn(redirect, 'to').mockImplementation(() => undefined);
    const api = makeApi((db) => seedCustomer(db));
    const { router } = renderApp('/order/1', api);
    expect(await screen.findByTestId('add-instance-note')).toBeInTheDocument();
    await user.click(await screen.findByRole('radio', { name: /Standard/ }));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/order/3'));
    await user.type(await screen.findByLabelText('Your address'), 'another-one');
    await user.type(screen.getByLabelText('API_SECRET'), 'correct-horse-battery');
    await waitFor(() => expect(screen.getByTestId('sub-status')).toHaveTextContent(/Available/));
    await user.click(screen.getByRole('button', { name: /continue/i }));
    await screen.findByRole('heading', { name: 'Payment' });
    await user.click(screen.getByRole('checkbox', { name: /authorize automatic renewal/i }));
    await user.click(screen.getByTestId('pay-submit'));
    await waitFor(() => expect(redirect.to).toHaveBeenCalledTimes(1));
    expect(api.getDb().counters.signups).toBe(0);
    expect(api.getDb().others).toHaveLength(1); // the first instance is kept
    expect(api.getDb().instance?.subdomain).toBe('another-one');
  });

  it('/order/2 is skipped for a signed-in customer', async () => {
    const { router } = renderApp('/order/2', makeApi((db) => seedCustomer(db)));
    await waitFor(() => expect(router.state.location.pathname).not.toBe('/order/2'));
  });
});
