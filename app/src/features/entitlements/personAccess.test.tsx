import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Db } from '@/api/mock/db';
import { DEMO_SUB_ID, seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/*
 * AUD-025 (PR-22): a plan screen is counted per person from GET /v1/me `instances[].subscription.entitlements`, not from the newest person of the
 * account. The menu opens a screen when any person has it, the screen lists only the people who have it, and `?i=` of a person without it shows the
 * upgrade prompt. Notifications keep every person: the "no data" and urgent-low alarms and the recipients are free (owner's decision 5.10.2026).
 * R2B-3 (owner's decisions 9.10.2026): Logbook, Medication and Reports keep every person too (the entries stay read-only, see readOnlyEntries.test.tsx),
 * and Data sources are outside the plan.
 */

const A = DEMO_SUB_ID;
const B = 'sub_newer';

/** A (older, „ala”): AAPS and every screen. B (newer – the account's newest subscription, `me.subscription`): a smaller plan without `drop`. */
function family(db: Db, drop: string[] = ['aaps_build', 'screen_reports', 'screen_today', 'screen_sources', 'screen_share']) {
  seedCustomer(db, { menu: 'all' });
  db.others = [{ subscription: structuredClone(db.subscription!), instance: { ...structuredClone(db.instance!), subdomain: 'ala', url: 'https://ala.example.test' }, backups: [], provisioning: null }];
  db.subscription = { ...structuredClone(db.subscription!), id: B, entitlements: db.subscription!.entitlements.filter((e) => !drop.includes(e.key)) };
  db.instance = { ...structuredClone(db.instance!), id: 'ins_newer', subdomain: 'bartek', url: 'https://bartek.example.test' };
  db.instanceOrder = [A, B];
}

describe('AUD-025: screen access per person', () => {
  it('A with AAPS and a newer B without it: /dashboard/aaps?i=A renders the AAPS screen of A, not the upgrade prompt', async () => {
    await setupI18n('en');
    renderApp(`/dashboard/aaps?i=${A}`, makeApi((db) => family(db)));
    expect(await screen.findByTestId('aaps')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    // only the people whose plan has AAPS are on the screen
    const people = await screen.findAllByTestId('aaps-person');
    expect(people).toHaveLength(1);
    expect(people[0]).toHaveTextContent('Ala');
    expect(people[0]).toHaveAttribute('aria-pressed', 'true');
  });

  it('without ?i= the screen opens for a person who has it, and the menu does not lock what any person has', async () => {
    await setupI18n('en');
    renderApp('/dashboard/aaps', makeApi((db) => family(db)));
    expect(await screen.findByTestId('aaps')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    for (const k of ['aaps', 'reports', 'today', 'sources', 'share']) {
      await waitFor(() => expect(screen.getAllByTestId(`nav-${k}`)[0]).not.toHaveAttribute('data-locked'));
    }
  });

  it('?i= of the person whose plan lacks the screen shows the upgrade prompt', async () => {
    await setupI18n('en');
    renderApp(`/dashboard/reports?i=${B}`, makeApi((db) => family(db)));
    const prompt = await screen.findByTestId('plan-upgrade-prompt');
    expect(prompt).toHaveAttribute('data-feature', 'screen_reports');
    expect(screen.queryByTestId('reports')).not.toBeInTheDocument();
  });

  it('Reports and Logbook keep both people (the entries of a person without the screen stay read-only, R2B-3); Reports opens on A, who has it', async () => {
    await setupI18n('en');
    const api = makeApi((db) => family(db));
    const first = renderApp('/dashboard/reports', api);
    expect(await screen.findByTestId('reports')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    const reportsPicker = await screen.findByTestId('person-picker');
    expect(within(reportsPicker).getAllByRole('button')).toHaveLength(2);
    expect(within(reportsPicker).getByRole('button', { name: 'Ala' })).toHaveAttribute('aria-pressed', 'true');
    first.unmount();
    renderApp('/dashboard/journal', api);
    expect(await screen.findByTestId('journal')).toBeInTheDocument();
    const picker = await screen.findByTestId('person-picker');
    expect(within(picker).getAllByRole('button')).toHaveLength(2);
    expect(within(picker).getByRole('button', { name: 'Bartek' })).toBeInTheDocument();
  });

  it('Today and a new share link leave out the people without the screen; Data sources list everybody (outside the plan, R2B-3)', async () => {
    await setupI18n('en');
    const api = makeApi((db) => family(db));
    const today = renderApp('/dashboard/today', api);
    const people = await screen.findByTestId('today-people');
    expect(within(people).getAllByTestId('person-avatar')).toHaveLength(1);
    expect(people).toHaveTextContent('Ala');
    today.unmount();

    const sources = renderApp('/dashboard/sources', api);
    expect(await screen.findByTestId('source-ala')).toBeInTheDocument();
    expect(screen.getByTestId('source-bartek')).toBeInTheDocument();
    sources.unmount();

    renderApp('/dashboard/share', api);
    const select = await screen.findByTestId('share-person');
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Ala']);
  });

  it('Notifications keep every person (the free part), also when the newest person has no Notifications screen', async () => {
    await setupI18n('en');
    renderApp('/dashboard/alerts', makeApi((db) => family(db, ['screen_alerts'])));
    expect(await screen.findByTestId('alerts')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-upgrade-prompt')).not.toBeInTheDocument();
    const picker = await screen.findByTestId('person-picker');
    expect(within(picker).getAllByRole('button')).toHaveLength(2);
    expect(within(picker).getByRole('button', { name: 'Bartek' })).toBeInTheDocument();
  });
});
