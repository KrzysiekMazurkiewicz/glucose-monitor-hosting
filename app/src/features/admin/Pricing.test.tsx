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
  it('edits a price cell in the plan table (below the minimum is refused) and the public price follows', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    const price = screen.getByTestId('admin-price-standard-month-EUR');
    expect(price).toHaveValue('3.49');
    await user.clear(price);
    await user.type(price, '0.30');
    expect(screen.getByTestId('admin-plan-save')).toBeDisabled();
    await user.clear(price);
    await user.type(price, '3.99');
    await user.click(screen.getByTestId('admin-plan-save'));
    await waitFor(() => expect(upd).toHaveBeenCalled());
    expect(upd).toHaveBeenCalledWith('standard', expect.objectContaining({ prices: [{ interval: 'month', currency: 'EUR', priceMinor: 399 }] }));
    await waitFor(async () => {
      const pub = await api.getPlans();
      expect(pub.items.find((p) => p.id === 'standard')?.prices.month?.EUR?.priceMinor).toBe(399);
    });
  });

  it('previews who loses a feature before anything is saved', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const preview = vi.spyOn(api, 'previewAdminPlanFeatures');
    const upd = vi.spyOn(api, 'updateAdminPlan');
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    await user.click(screen.getByRole('checkbox', { name: 'Eksport danych' }));
    await user.click(screen.getByTestId('admin-features-preview'));
    expect(await screen.findByTestId('admin-features-affected')).toHaveTextContent('4');
    expect(preview).toHaveBeenCalledWith('standard', expect.objectContaining({ features: expect.not.arrayContaining(['export']), featureRemoval: 'retain' }));
    expect(upd).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('admin-plan-save'));
    const confirm = await screen.findByTestId('admin-features-confirm');
    expect(confirm).toHaveTextContent('4');
    await user.click(screen.getByTestId('admin-features-confirm-go'));
    await waitFor(() => expect(upd).toHaveBeenCalledWith('standard', expect.objectContaining({ features: expect.any(Array), featureRemoval: 'retain' })));
  });

  it('blocks a monthly price on Plus', async () => {
    const user = userEvent.setup();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    await user.click(await screen.findByTestId('admin-plan-plus'));
    expect(screen.getByTestId('admin-plus-month')).toHaveTextContent(/miesięczn/i);
    expect(screen.getByTestId('admin-price-plus-month-EUR')).toBeDisabled();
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
    await user.click(within(dlg).getByRole('checkbox', { name: 'Standard' }));
    await user.type(within(dlg).getByLabelText(/Limit użyć/), '30');
    await user.click(within(dlg).getByTestId('admin-promo-save'));
    await waitFor(() => expect(screen.queryByTestId('admin-promo-dialog')).not.toBeInTheDocument());
    expect(create).toHaveBeenCalledWith({ code: 'SZKOLA25', percentOff: 25, planIds: ['standard'], maxRedemptions: 30 });
    const row = await screen.findByTestId('admin-promo-SZKOLA25');
    expect(row).toHaveTextContent('−25%');
    expect(row).toHaveTextContent('0 / 30');
    await user.click(within(row).getByRole('button', { name: /Wyłącz/ }));
    await waitFor(() => expect(screen.getByTestId('admin-promo-SZKOLA25')).toHaveTextContent('wyłączony'));
  });
});
