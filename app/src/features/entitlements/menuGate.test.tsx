import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { cloneCatalog } from '@/api/mock/catalog';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

describe('account menu follows the subscription snapshot', () => {
  it('greys a missing item with the plan name from the catalogue and opens the upgrade dialog', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard', makeApi((db) => seedCustomer(db)));
    await screen.findByTestId('start-hero-paid');
    const link = () => screen.getAllByTestId('nav-reports')[0]!;
    await waitFor(() => expect(link()).toHaveAttribute('data-locked', 'true'));
    expect(link()).toHaveTextContent('Plus');
    await waitFor(() => expect(screen.getAllByTestId('nav-aaps')[0]).toHaveAttribute('data-locked', 'true'));
    const desc = document.getElementById(link().getAttribute('aria-describedby') ?? '');
    expect(desc).toHaveTextContent('Dostępne w planie Plus');
    await user.click(link());
    const prompt = await screen.findByTestId('plan-upgrade-prompt');
    expect(prompt).toHaveTextContent('Raporty');
    expect(prompt).toHaveTextContent('Raport dla lekarza');
    expect(within(prompt).getByTestId('plan-upgrade-go')).toHaveTextContent('Przejdź na Plus');
    await user.click(within(prompt).getByTestId('plan-upgrade-go'));
    expect(await screen.findByTestId('pay-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('billing')).toBeInTheDocument();
  });

  it('changes the badge and the gate when the data changes, with no change to the menu code', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db);
      db.planCatalog = cloneCatalog();
      const higher = db.planCatalog.find((p) => p.features.some((f) => f.key === 'screen_reports'))!;
      higher.name = 'Opieka';
    });
    const first = renderApp('/dashboard', api);
    await screen.findByTestId('start-hero-paid');
    const locked = () => screen.getAllByTestId('nav-reports')[0]!;
    await waitFor(() => expect(locked()).toHaveAttribute('data-locked', 'true'));
    expect(locked()).toHaveTextContent('Opieka');
    expect(document.getElementById(locked().getAttribute('aria-describedby') ?? '')).toHaveTextContent('Dostępne w planie Opieka');
    expect((await screen.findAllByTestId('nav-today'))[0]).not.toHaveAttribute('data-locked');
    first.unmount();

    api.getDb().subscription!.entitlements.push({ key: 'screen_reports', source: 'plan' });
    renderApp('/dashboard/reports', api);
    expect(await screen.findByTestId('reports')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('nav-reports')[0]).not.toHaveAttribute('data-locked');
  });

  it('uses the entitlements of each person from GET /v1/me instances[], not GET /v1/me/subscription of the newest one (AUD-025)', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => seedCustomer(db));
    const orig = api.getMe.bind(api);
    api.getMe = async (o) => {
      const me = await orig(o);
      const instances = (me.instances ?? []).map((x) => ({ ...x, subscription: { ...x.subscription, entitlements: [...x.subscription.entitlements, { key: 'screen_reports', source: 'plan' as const }] } }));
      return { ...me, instances };
    };
    renderApp('/dashboard', api);
    await screen.findByTestId('start-hero-paid');
    await waitFor(() => expect(screen.getAllByTestId('nav-reports')[0]).not.toHaveAttribute('data-locked'));
    expect(api.getDb().subscription!.entitlements.some((e) => e.key === 'screen_reports')).toBe(false);
  });
});
