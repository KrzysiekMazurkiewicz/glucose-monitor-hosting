import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/** What a real-backend build (mode http) shows in FREE_PLAN_ONLY_TEST_MODE: no promises the backend cannot keep. */
describe('dashboard on a real backend in test mode (only the free plan is offered)', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });
  const trialOnly = () => {
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d' }));
    const all = api.getPlans.bind(api);
    api.getPlans = async (o) => {
      const cat = await all(o);
      return { ...cat, items: cat.items.filter((p) => p.tier === 'trial') };
    };
    return api;
  };

  it('trial banner explains the test version instead of "choose plan and pay"; no e-mail templates link, no fake export', async () => {
    renderApp('/dashboard/people', trialOnly(), false, 'http');
    expect(await screen.findByTestId('trial-test-mode')).toHaveTextContent(/test version/i);
    expect(screen.queryByTestId('trial-upgrade')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /choose plan and pay/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /e-mail templates|email templates/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('export-now')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
    expect(within(screen.getByRole('contentinfo')).queryByRole('link', { name: /templates/i })).not.toBeInTheDocument();
  });

  it('mock/demo build keeps the extras (export, e-mail templates) and the upgrade button when paid plans exist', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { planId: 'trial-14d' })));
    expect(await screen.findByTestId('trial-upgrade')).toBeInTheDocument();
    expect(screen.getByTestId('export-now')).toBeInTheDocument();
  });
});
