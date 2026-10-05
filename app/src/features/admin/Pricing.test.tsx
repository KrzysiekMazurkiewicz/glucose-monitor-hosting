import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import { ApiError, makeProblem } from '@/api/problem';
import { loadCatalogue, readCachedPlans } from '@/features/pricing/plansCache';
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

  it('after a price is saved the storefront catalogue cached in this browser is dropped: the next read asks the API and sees the new price', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    await loadCatalogue(api); // the storefront was read a moment ago: cached for five minutes
    expect(readCachedPlans()?.data.items.find((p) => p.id === 'standard')?.prices.month?.EUR?.priceMinor).toBe(349);
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    const price = screen.getByTestId('admin-price-standard-month-EUR');
    await user.clear(price);
    await user.type(price, '3.99');
    await user.click(screen.getByTestId('admin-plan-save'));
    await waitFor(() => expect(readCachedPlans()).toBeNull());
    const fresh = await loadCatalogue(api);
    expect(fresh.source).toBe('live');
    expect(fresh.data.items.find((p) => p.id === 'standard')?.prices.month?.EUR?.priceMinor).toBe(399);
  });

  it('a save that the API refuses leaves the cached catalogue alone (nothing changed on the storefront)', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    vi.spyOn(api, 'updateAdminPlan').mockRejectedValue(new ApiError(makeProblem('internal_error', 500, 'fail')));
    await loadCatalogue(api);
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    const price = screen.getByTestId('admin-price-standard-month-EUR');
    await user.clear(price);
    await user.type(price, '3.99');
    await user.click(screen.getByTestId('admin-plan-save'));
    await waitFor(() => expect(api.updateAdminPlan).toHaveBeenCalled());
    await screen.findByTestId('problem-alert');
    expect(readCachedPlans()).not.toBeNull();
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

  it('admin cells have the plan_prices shape: a changed amount drops its stripePriceId, untouched cells keep theirs and are not sent', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const upd = vi.spyOn(api, 'updateAdminPlan');
    const before = (await api.getAdminPlans()).items.find((p) => p.id === 'standard')!;
    expect(before.prices.month?.EUR).toEqual({ priceMinor: 349, stripePriceId: 'price_mock_standard_month_eur', editedAt: null, legacyId: 'standard-month-eur' });
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    await user.clear(screen.getByTestId('admin-price-standard-month-PLN'));
    await user.type(screen.getByTestId('admin-price-standard-month-PLN'), '15.99');
    await user.click(screen.getByTestId('admin-plan-save'));
    await waitFor(() => expect(upd).toHaveBeenCalledWith('standard', { prices: [{ interval: 'month', currency: 'PLN', priceMinor: 1599 }] }));
    const after = (await api.getAdminPlans()).items.find((p) => p.id === 'standard')!;
    expect(after.prices.month?.PLN).toMatchObject({ priceMinor: 1599, stripePriceId: null, legacyId: 'standard-month-pln' });
    expect(after.prices.month?.EUR?.stripePriceId).toBe('price_mock_standard_month_eur');
    expect(after.prices.year?.EUR?.stripePriceId).toBe('price_mock_standard_year_eur');
    expect(after.planVersion).toBe(before.planVersion + 1);
  });

  it('a name change alone does not move the plan version (backend bumps it only for prices, trial days and features)', async () => {
    const api = makeApi((db) => seedAdmin(db));
    const v = (await api.getAdminPlans()).items.find((p) => p.id === 'standard')!.planVersion;
    const saved = await api.updateAdminPlan('standard', { name: 'Standard 2' });
    expect(saved.name).toBe('Standard 2');
    expect(saved.planVersion).toBe(v);
  });

  it('offers a feature that no plan has any more, so it can be added back', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    await api.updateAdminPlan('plus', { features: ['backups', 'export', 'support'] });
    renderApp('/admin/pricing', api);
    await screen.findByTestId('admin-plan-editor');
    expect((await api.getAdminPlans()).items.some((p) => p.features.some((f) => f.key === 'aaps_build'))).toBe(false);
    await user.click(screen.getByTestId('admin-plan-plus'));
    const aaps = await screen.findByRole('checkbox', { name: 'Budowanie AAPS' });
    expect(aaps).not.toBeChecked();
    await user.click(aaps);
    expect(aaps).toBeChecked();
  });

  it('blocks a monthly price on Plus', async () => {
    const user = userEvent.setup();
    renderApp('/admin/pricing', makeApi((db) => seedAdmin(db)));
    await user.click(await screen.findByTestId('admin-plan-plus'));
    expect(screen.getByTestId('admin-plus-month')).toHaveTextContent(/miesięczn/i);
    expect(screen.getByTestId('admin-price-plus-month-EUR')).toBeDisabled();
  });

  it('while plans load, says so — not that payment methods are loading', async () => {
    const api = makeApi((db) => seedAdmin(db));
    const real = api.getAdminPlans.bind(api);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(api, 'getAdminPlans').mockImplementation(async (o) => {
      await gate;
      return real(o);
    });
    renderApp('/admin/pricing', api);
    const loading = await screen.findByTestId('admin-pricing-loading');
    expect(loading).toHaveTextContent('Wczytuję plany');
    expect(loading).not.toHaveTextContent(/płatno/i);
    release();
    expect(await screen.findByTestId('admin-plan-editor')).toBeInTheDocument();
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
