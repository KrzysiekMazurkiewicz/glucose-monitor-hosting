import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeProblem } from '@/api/problem';
import { seedCustomer } from '@/api/mock/seed';
import i18n from '@/i18n';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { problemMessage } from '@/lib/i18nHelpers';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/*
 * RL3: a person whose data region does not offer AAPS (`instance.regionFeatures.aaps_build === false`) does not see AAPS at all: no menu row (not greyed,
 * no plan badge), RegionUnavailable instead of the screen (no "upgrade"), and the screen never asks the API for people it cannot serve.
 */

const gatedApi = (menu: 'plan' | 'all' = 'all') => makeApi((db) => {
  seedCustomer(db, { menu });
  db.instance!.regionFeatures = { aaps_build: false };
});

/** two people on one account: the first is in an ordinary region, the second (the newest) is gated when `gateSecond` */
async function twoPeople(gateSecond: boolean) {
  const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
  const first = api.getDb().subscription!.id;
  await api.checkout({ planId: 'trial-14d', subdomain: 'second-kid', apiSecret: 'free-secret-1234567', method: 'card' }, 'region-ui-0001');
  const second = api.getDb().subscription!.id;
  const sub = api.getDb().subscription!;
  if (!sub.entitlements.some((e) => e.key === 'aaps_build')) sub.entitlements.push({ key: 'aaps_build', source: 'plan' });
  if (gateSecond) api.getDb().instance!.regionFeatures = { aaps_build: false };
  return { api, first, second };
}

describe('the account menu', () => {
  it('has no AAPS row at all for a person whose region does not offer it; the rows around it stay', async () => {
    await setupI18n('en');
    renderApp('/dashboard', gatedApi());
    expect((await screen.findAllByTestId('nav-sources')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryAllByTestId('nav-aaps')).toHaveLength(0));
    expect(screen.queryAllByTestId('nav-plan-badge-aaps')).toHaveLength(0);
    expect(screen.getAllByTestId('nav-gear').length).toBeGreaterThan(0);
  });

  it('is not the plan: a plan without AAPS in a region without AAPS shows no greyed row with a plan name either', async () => {
    await setupI18n('en');
    renderApp('/dashboard', gatedApi('plan'));
    expect((await screen.findAllByTestId('nav-sources')).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryAllByTestId('nav-aaps')).toHaveLength(0));
  });

  it('keeps the row for a person in a region that offers it (the other branch of the same account)', async () => {
    await setupI18n('en');
    renderApp('/dashboard', (await twoPeople(false)).api);
    expect((await screen.findAllByTestId('nav-aaps')).length).toBeGreaterThan(0);
  });

  it('keeps the row while one person of the account is served', async () => {
    await setupI18n('en');
    renderApp('/dashboard', (await twoPeople(true)).api);
    expect((await screen.findAllByTestId('nav-sources')).length).toBeGreaterThan(0);
    expect((await screen.findAllByTestId('nav-aaps')).length).toBeGreaterThan(0);
  });
});

describe('the AAPS screen for a region without AAPS', () => {
  it('shows RegionUnavailable, not the screen and not an upgrade, and never calls the AAPS API', async () => {
    await setupI18n('pl');
    const api = gatedApi();
    const spies = (['getAaps', 'getAapsVersions', 'getAapsBuilder'] as const).map((m) => vi.spyOn(api, m));
    renderApp('/dashboard/aaps', api);
    const note = await screen.findByTestId('region-unavailable');
    expect(note).toHaveTextContent(pl.reg_unavailable_p);
    expect(within(note).getByRole('heading', { level: 1 })).toHaveTextContent('Aplikacja AAPS');
    expect(note).toHaveAttribute('data-screen', 'aaps');
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-go')).not.toBeInTheDocument();
    expect(screen.queryByTestId('aaps')).not.toBeInTheDocument();
    expect(screen.getByTestId('region-unavailable-back')).toHaveAttribute('href', '/dashboard');
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('says the same, with no plan to buy, to a plan that does not have AAPS', async () => {
    await setupI18n('en');
    renderApp('/dashboard/aaps', gatedApi('plan'));
    expect(await screen.findByTestId('region-unavailable')).toHaveTextContent(en.reg_unavailable_p);
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
  });

  it('is what the short address of old mails ends on, with or without ?download=expired', async () => {
    await setupI18n('en');
    for (const route of ['/aaps', '/aaps?download=expired']) {
      const { unmount, router } = renderApp(route, gatedApi());
      expect(await screen.findByTestId('region-unavailable'), route).toBeInTheDocument();
      expect(router.state.location.pathname).toBe('/dashboard/aaps');
      unmount();
    }
  });

  it('has the sentence in the three languages', () => {
    for (const lang of [en, pl, de]) {
      expect(lang.reg_unavailable_p.trim()).not.toBe('');
      expect(lang.reg_unavailable_back.trim()).not.toBe('');
      expect(lang.problem_feature_not_in_region.trim()).not.toBe('');
    }
  });
});

describe('an account with two people', () => {
  it('lists and asks only the person the region serves: the other one is never requested', async () => {
    await setupI18n('en');
    const { api, first, second } = await twoPeople(true);
    const getAaps = vi.spyOn(api, 'getAaps');
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    expect(screen.getAllByTestId('aaps-person')).toHaveLength(1);
    expect(screen.getByTestId('aaps-person')).not.toHaveTextContent(/second/i);
    expect(getAaps.mock.calls.map((c) => c[0])).toEqual([first]);
    expect(getAaps.mock.calls.some((c) => c[0] === second)).toBe(false);
    expect(screen.queryByTestId('region-unavailable')).not.toBeInTheDocument();
  });

  it('ignores a gated person named in the address (?i=) and stays on the served one', async () => {
    await setupI18n('en');
    const { api, first, second } = await twoPeople(true);
    const getAaps = vi.spyOn(api, 'getAaps');
    renderApp(`/dashboard/aaps?i=${second}`, api);
    await screen.findByTestId('aaps-overview');
    expect(getAaps.mock.calls.map((c) => c[0])).toEqual([first]);
  });

  it('lists both when both are served (nothing changes for an ordinary account)', async () => {
    await setupI18n('en');
    const { api, first, second } = await twoPeople(false);
    const getAaps = vi.spyOn(api, 'getAaps');
    renderApp('/dashboard/aaps', api);
    await waitFor(() => expect(screen.getAllByTestId('aaps-person')).toHaveLength(2));
    expect(new Set(getAaps.mock.calls.map((c) => c[0]))).toEqual(new Set([first, second]));
  });
});

describe('a 403 feature_not_in_region that gets through anyway', () => {
  it('is said in words in each language, not as an unknown problem', async () => {
    const p = makeProblem('feature_not_in_region', 403, 'Forbidden', { feature: 'aaps_build', region: 'us-east' });
    for (const [lang, texts] of [['en', en], ['pl', pl], ['de', de]] as const) {
      await setupI18n(lang);
      expect(problemMessage(i18n.t, p, { lang }), lang).toBe(texts.problem_feature_not_in_region);
      expect(texts.problem_feature_not_in_region, lang).not.toBe(texts.problem_unknown);
    }
  });
});
