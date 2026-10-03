import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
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
    expect(kept).toHaveTextContent('Zachowana do');
    expect(box).toHaveTextContent('Zostaje to, za co już zapłacono');
    expect(screen.getByTestId('your-plan-upgrade')).toHaveTextContent('Plus roczny');
  });
});
