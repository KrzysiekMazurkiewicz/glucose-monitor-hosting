import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { PREVIEW_SCREENS } from './screens';
import { PREVIEW_TEXT } from './text';

/** Planned account screens: visible as previews, always under a banner that says they do not work yet. */
describe('account preview screens (/dashboard/:screen)', () => {
  for (const lang of ['pl', 'en', 'de'] as const) {
    it(`${lang}: every planned screen renders under the "does not work yet" banner, with its controls disabled`, async () => {
      await setupI18n(lang);
      for (const key of Object.keys(PREVIEW_SCREENS)) {
        const { unmount } = renderApp(`/dashboard/${key}`, makeApi((db) => seedCustomer(db)));
        expect(await screen.findByTestId(`preview-${key}`)).toBeInTheDocument();
        expect(screen.getByTestId('preview-banner')).toHaveTextContent(PREVIEW_TEXT[lang].banner_h);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(PREVIEW_TEXT[lang][key as keyof typeof PREVIEW_SCREENS].title);
        // data controls are inactive; only view switches on the example data (person, range, desktop/phone/night) respond
        for (const b of within(screen.getByTestId(`preview-${key}`)).queryAllByRole('button')) {
          if (!b.hasAttribute('aria-pressed')) expect(b).toBeDisabled();
        }
        unmount();
      }
    }, 60_000);
  }

  it('the menu marks planned screens with a "soon" badge and an unknown screen goes back to the dashboard', async () => {
    await setupI18n('en');
    const { router } = renderApp('/dashboard/nope', makeApi((db) => seedCustomer(db)));
    await waitFor(() => expect(router.state.location.pathname).toBe('/dashboard'));
    const nav = await screen.findByTestId('account-nav');
    expect(within(nav).getByRole('link', { name: /Reports/ })).toHaveTextContent(/Soon/);
    expect(within(nav).getByRole('link', { name: /^Start$/ })).toHaveAttribute('aria-current', 'page');
  });
});

describe('Today (Dziś) – 1:1 the mock-up, example data', () => {
  it('person cards switch the big value, the stale person shows the source warning, the range changes the time axis', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    expect(await screen.findByTestId('today-value')).toHaveTextContent('142');
    expect(screen.getByTestId('today-loop')).toHaveTextContent('AAPS');
    expect(screen.getByTestId('today-ticks')).toHaveTextContent('−6 h');
    await user.click(screen.getByTestId('today-person-1'));
    expect(screen.getByTestId('today-value')).toHaveTextContent('196');
    expect(screen.queryByTestId('today-loop')).not.toBeInTheDocument();
    expect(screen.getByText('8 j szybkiej o 12:30')).toBeInTheDocument();
    await user.click(screen.getByTestId('today-person-2'));
    expect(screen.getByTestId('today-stale')).toHaveAttribute('href', '/dashboard/sources');
    await user.click(screen.getByRole('button', { name: '24 h' }));
    expect(screen.getByRole('button', { name: '24 h' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('today-ticks')).toHaveTextContent('−24 h');
    expect(screen.getByTestId('today-ticks')).toHaveTextContent('teraz');
  });

  it('phone and night views draw the device illustration; the night one is black', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    await screen.findByTestId('today');
    await user.click(screen.getByRole('button', { name: 'Phone' }));
    expect(screen.getByTestId('today-phone-day')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Today on the phone' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Night' }));
    expect(screen.getByTestId('today-phone-night')).toHaveStyle({ background: '#000000' });
    expect(screen.getByRole('heading', { name: 'Night mode' })).toBeInTheDocument();
  });
});

describe('account shell (mock-up "Moje konto v4")', () => {
  it('own header: "Customer panel", initials, a way home; the landing keeps the site header', async () => {
    await setupI18n('en');
    renderApp('/dashboard/today', makeApi((db) => seedCustomer(db)));
    const header = await screen.findByTestId('panel-header');
    expect(header).toHaveTextContent('Customer panel');
    expect(within(header).getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(await within(header).findByTestId('panel-avatar')).toHaveAccessibleName(/Signed in as/);
    expect(screen.queryByTestId('site-header')).not.toBeInTheDocument();
  });

  it('menu: first-steps card with the real progress, trial badge on Plan & invoices, Sign out at the bottom', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { planId: 'trial-14d' }));
    const { router } = renderApp('/dashboard/journal', api);
    const nav = await screen.findByTestId('account-nav');
    await waitFor(() => expect(within(nav).getByTestId('first-steps-card')).toHaveTextContent('1 of 5'));
    expect(within(nav).getByRole('link', { name: /Plan & invoices/ })).toHaveTextContent(/\d+ days?/);
    expect(within(nav).getByRole('link', { name: /Logbook/ })).toHaveAttribute('aria-current', 'page');
    await user.click(within(nav).getByTestId('account-signout'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(api.getDb().counters.logouts).toBe(1);
  });

  it('first steps: step 1 is real (the account has an instance), steps 2–5 are marked "soon" with inactive buttons', async () => {
    await setupI18n('en');
    renderApp('/dashboard/steps', makeApi((db) => seedCustomer(db)));
    await waitFor(() => expect(screen.getByTestId('first-steps-done')).toHaveTextContent('1 of 5 done'));
    expect(screen.getByTestId('first-step-1')).toHaveTextContent('Add a person');
    for (const n of [2, 3, 4, 5]) expect(screen.getByTestId(`first-step-${n}`)).toHaveTextContent('Soon');
    expect(screen.getByRole('button', { name: 'Invite' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Show QR code' })).toBeDisabled();
  });
});
