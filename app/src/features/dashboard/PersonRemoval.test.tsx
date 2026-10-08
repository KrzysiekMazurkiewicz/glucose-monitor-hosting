import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/** Osoby: end one trial Nightscout. Cancel is the existing route; removal then drops that person. The login stays. */
describe('remove one person from the account', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  // the first person pays, so the second can still start the account's one free trial (AUD-058) – the trial is the one removed below
  async function twoTrials() {
    const api = makeApi((db) => seedCustomer(db, { subdomain: 'patrycja' }));
    const first = api.getDb().subscription!.id;
    await api.checkout({ planId: 'trial-14d', subdomain: 'antek1', apiSecret: 'free-secret-1234567', method: 'card' }, 'person-rm-0001');
    return { api, first, second: api.getDb().subscription!.id };
  }

  it('confirmation names that Nightscout, says the login stays, and dismissing it removes nothing', async () => {
    const user = userEvent.setup();
    const { api, second } = await twoTrials();
    const cancel = vi.spyOn(api, 'cancelSubscription');
    const remove = vi.spyOn(api, 'removeInstance');
    renderApp('/dashboard/people', api);
    const list = await screen.findByTestId('instance-list');
    expect(within(list).getAllByRole('link')).toHaveLength(2);
    await user.click(screen.getByTestId('remove-person-antek1'));
    const dialog = await screen.findByTestId('remove-person-dialog');
    expect(dialog).toHaveTextContent('Nightscout antek1 and its data will be removed');
    expect(dialog).toHaveTextContent('Your login stays');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('remove-person-dialog')).not.toBeInTheDocument());
    expect(cancel).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(within(screen.getByTestId('instance-list')).getAllByRole('link')).toHaveLength(2);
    expect(api.getDb().session?.email).toBe('krzysztof@example.com');
    expect(second).toBeTruthy();
  });

  it('confirm cancels that trial, drops only that person, and keeps the signed-in account', async () => {
    const user = userEvent.setup();
    const { api, first, second } = await twoTrials();
    const cancel = vi.spyOn(api, 'cancelSubscription');
    const remove = vi.spyOn(api, 'removeInstance');
    const { router } = renderApp(`/dashboard/people?i=${second}`, api);
    expect(await screen.findByText('krzysztof@example.com')).toBeInTheDocument();
    await user.click(screen.getByTestId('remove-person-antek1'));
    await user.click(within(await screen.findByTestId('remove-person-dialog')).getByTestId('dlg-confirm'));
    await waitFor(() => expect(screen.queryByTestId('remove-person-antek1')).not.toBeInTheDocument());
    const links = within(screen.getByTestId('instance-list')).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveTextContent('patrycja');
    expect(cancel).toHaveBeenCalledWith(second);
    expect(remove).toHaveBeenCalledWith(second, expect.any(String));
    expect(router.state.location.search).not.toContain(second);
    expect(screen.getByText('krzysztof@example.com')).toBeInTheDocument();
    expect(api.getDb().session?.email).toBe('krzysztof@example.com');
    expect(api.getDb().subscription?.id).toBe(first);
    expect(api.getDb().others ?? []).toHaveLength(0);
  });
});
