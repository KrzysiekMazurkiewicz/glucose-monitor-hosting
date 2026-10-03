import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { seedAdmin, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

describe('Your plan', () => {
  it('lists entitlements with plan, grant and retained sources', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db, { planId: 'standard-month-eur' });
      const sub = db.subscription!;
      sub.currentPeriodEnd = '2026-12-01T00:00:00.000Z';
      sub.entitlements = [
        { key: 'backups', source: 'plan' },
        { key: 'aaps_build', source: 'grant' },
        { key: 'export', source: 'retained' },
      ];
    });
    renderApp('/dashboard/billing', api);
    const box = await screen.findByTestId('your-plan');
    expect(box).toHaveTextContent('Twój plan');
    expect(box).toHaveTextContent('Standard');
    expect(box).toHaveTextContent('Miesięcznie');
    const plan = screen.getByTestId('entitlement-backups');
    expect(plan).toHaveTextContent('Kopie zapasowe');
    expect(plan).toHaveTextContent('W planie');
    const grant = screen.getByTestId('entitlement-aaps_build');
    expect(grant).toHaveTextContent('Budowanie AAPS');
    expect(grant).toHaveTextContent('Przyznana');
    const kept = screen.getByTestId('entitlement-export');
    expect(kept).toHaveTextContent('Eksport danych');
    expect(kept).toHaveTextContent(/Zachowana$/);
    expect(kept).not.toHaveTextContent('2026');
    expect(box).toHaveTextContent('zostaje przy odnowieniu');
    expect(screen.getByTestId('your-plan-upgrade')).toHaveTextContent('Plus roczny');
  });

  it('follows an admin feature change: retain → "Zachowana", end_of_period → until the end of the paid period', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db, { planId: 'standard-month-eur' }));
    const customer = api.getDb().session;
    seedAdmin(api.getDb());
    await api.updateAdminPlan('standard', { features: ['backups', 'support'], featureRemoval: 'retain' });
    await api.updateAdminPlan('standard', { features: ['backups'], featureRemoval: 'end_of_period' });
    api.getDb().session = customer;
    renderApp('/dashboard/billing', api);
    await screen.findByTestId('your-plan');
    expect(screen.getByTestId('entitlement-backups')).toHaveTextContent('W planie');
    expect(screen.getByTestId('entitlement-export')).toHaveAttribute('data-source', 'retained');
    expect(screen.getByTestId('entitlement-export')).toHaveTextContent(/Zachowana$/);
    expect(screen.getByTestId('entitlement-support')).toHaveAttribute('data-source', 'plan');
    expect(screen.getByTestId('entitlement-support')).toHaveTextContent('Do końca opłaconego okresu');
  });

  it('offers Standard → Plus only where POST /v1/me/upgrade accepts it', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db, { planId: 'standard-month-eur' });
      db.subscription!.status = 'pending';
    });
    renderApp('/dashboard/billing', api);
    await screen.findByTestId('your-plan');
    expect(screen.queryByTestId('your-plan-upgrade')).not.toBeInTheDocument();
  });

  it('opens the Plus yearly payment from "Your plan"', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/billing', makeApi((db) => seedCustomer(db, { planId: 'standard-month-eur' })));
    await user.click(await screen.findByTestId('your-plan-upgrade'));
    expect(await screen.findByRole('dialog')).toHaveTextContent(/Plus/);
  });

  it('opens Plus in a currency that can be bought when the subscription currency has no Plus price', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { planId: 'standard-month-pln' }));
    const catalog = await api.getPlans();
    api.getPlans = async () => ({
      ...catalog,
      items: catalog.items.map((p) => p.tier === 'plus'
        ? { ...p, prices: { year: { EUR: { priceMinor: 4990, purchasable: true } } } }
        : p),
    });
    renderApp('/dashboard/billing', api);
    await user.click(await screen.findByTestId('your-plan-upgrade'));
    const dialog = await screen.findByTestId('pay-dialog');
    expect(dialog).toHaveTextContent('€49.90');
    expect(dialog).not.toHaveTextContent('Not offered');
    expect(screen.getByTestId('pay-dialog-go')).toBeEnabled();
  });

  it('keeps the feature name after the key is removed from every public plan', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db, { planId: 'standard-month-eur' });
      db.subscription!.entitlements = [{ key: 'export', source: 'retained' }];
    });
    const catalog = await api.getPlans();
    api.getPlans = async () => ({
      ...catalog,
      items: catalog.items.map((p) => ({ ...p, features: p.features.filter((f) => f.key !== 'export') })),
    });
    renderApp('/dashboard/billing', api);
    expect(await screen.findByTestId('entitlement-export')).toHaveTextContent('Eksport danych');
  });
});
