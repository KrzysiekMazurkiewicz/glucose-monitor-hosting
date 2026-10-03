import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* Konfiguracja › Cennik i promocje: plan prices (provider minimum), trial length, promo codes (create, disable) */

beforeEach(async () => {
  await setupI18n('pl');
});

describe('admin console – Cennik i promocje', () => {
  it('changes the price of a plan (below the minimum is refused) and the public price list follows', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    const row = await screen.findByTestId('admin-plan-standard-month-eur');
    expect(row).toHaveTextContent('3,49');
    await user.click(within(row).getByRole('button', { name: /Zmień/ }));
    const dlg = await screen.findByTestId('admin-plan-dialog');
    const price = within(dlg).getByTestId('admin-plan-price');
    await user.clear(price);
    await user.type(price, '0.30');
    expect(within(dlg).getByTestId('admin-plan-save')).toBeDisabled();
    await user.clear(price);
    await user.type(price, '3,99');
    await user.click(within(dlg).getByTestId('admin-plan-save'));
    await waitFor(() => expect(screen.queryByTestId('admin-plan-dialog')).not.toBeInTheDocument());
    expect(upd).toHaveBeenCalledWith('standard-month-eur', { priceMinor: 399 });
    await waitFor(() => expect(screen.getByTestId('admin-plan-standard-month-eur')).toHaveTextContent('3,99'));
    expect((await api.getPlans()).find((p) => p.id === 'standard-month-eur')?.priceMinor).toBe(399);
  });

  it('creates a promo code (percent, one plan, limit), lists it and disables it', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const create = vi.spyOn(api, 'createPromoCode');
    renderApp('/admin/pricing', api);
    expect(await screen.findByTestId('admin-promos')).toHaveTextContent('Nie ma jeszcze kodów');
    await user.click(screen.getByTestId('admin-promo-new'));
    const dlg = await screen.findByTestId('admin-promo-dialog');
    await user.type(within(dlg).getByTestId('admin-promo-code'), 'szkola25');
    await user.clear(within(dlg).getByTestId('admin-promo-pct'));
    await user.type(within(dlg).getByTestId('admin-promo-pct'), '25');
    await user.click(within(dlg).getByRole('checkbox', { name: /Standard · 14,99/ }));
    await user.type(within(dlg).getByLabelText(/Limit użyć/), '30');
    await user.click(within(dlg).getByTestId('admin-promo-save'));
    await waitFor(() => expect(screen.queryByTestId('admin-promo-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith({ code: 'SZKOLA25', percentOff: 25, planIds: ['standard-month-pln'], maxRedemptions: 30 });
    const row = await screen.findByTestId('admin-promo-SZKOLA25');
    expect(row).toHaveTextContent('−25%');
    expect(row).toHaveTextContent('0 / 30');
    await user.click(within(row).getByRole('button', { name: /Wyłącz/ }));
    await waitFor(() => expect(screen.getByTestId('admin-promo-SZKOLA25')).toHaveTextContent('wyłączony'));
  });
});
