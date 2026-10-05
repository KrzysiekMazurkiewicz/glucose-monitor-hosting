import { screen, waitFor, within } from '@testing-library/react';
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
        // data controls are inactive; only view switches on the example data respond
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
    expect(within(nav).getByRole('link', { name: /^Integrations/ })).toHaveTextContent(/Soon/);
    expect(within(nav).getByRole('link', { name: /^ICE card/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /^On-call/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /^Sharing/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /^Notifications/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /Meal cards/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /Devices & supplies/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /^Reports/ })).not.toHaveTextContent(/Soon/); // a real screen now
    expect(within(nav).getByRole('link', { name: /^Start$/ })).toHaveAttribute('aria-current', 'page');
  });
});
