import { render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ApiProvider } from '@/api/context';
import { MockApi } from '@/api/mock/mockApi';
import type { Db } from '@/api/mock/db';
import { emptyDb } from '@/api/mock/seed';
import type { MockControl } from '@/api/ports';
import { LiveProvider } from '@/components/Live';
import { AuthProvider } from '@/features/auth/AuthContext';
import i18n, { initI18n } from '@/i18n';
import { ThemeProvider } from '@/lib/theme';
import { routes } from '@/router';

let ready = false;
export async function setupI18n(lang: 'en' | 'pl' | 'de' = 'en') {
  if (!ready) {
    await initI18n(lang);
    // tests switch languages synchronously inside act(): have all three loaded up front
    await i18n.loadLanguages(['en', 'pl', 'de']);
    ready = true;
  }
  await i18n.changeLanguage(lang);
}

/** Fresh in-memory backend with zero latency and fast provisioning – no timers to wait for in tests. */
export function makeApi(prepare?: (db: Db) => void): MockApi {
  const db = emptyDb({ latencyMs: 0, stepMs: 5, confirmMs: 5 });
  prepare?.(db);
  return new MockApi(db, () => undefined);
}

const noControl: MockControl | undefined = undefined;

/** `keepStorage` = a "reload": the sessionStorage (wizard draft) survives, memory (secrets) does not */
/** `mode: 'http'` renders what a real-backend build shows (no mock-only extras), still on the in-memory MockApi */
export function renderApp(route: string, api: MockApi = makeApi(), keepStorage = false, mode: 'mock' | 'http' = 'mock') {
  if (!keepStorage) window.sessionStorage.clear();
  const router = createMemoryRouter(routes, { initialEntries: [route] });
  const utils = render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <ApiProvider api={api} control={noControl} mode={mode}>
          <LiveProvider>
            <AuthProvider>
              <RouterProvider router={router} />
            </AuthProvider>
          </LiveProvider>
        </ApiProvider>
      </ThemeProvider>
    </I18nextProvider>,
  );
  return { ...utils, router, api };
}

/**
 * A new account waits in the payment step for the e-mail confirmation (AUD-001): the customer clicks the link from the e-mail (here: the mock confirms
 * the address) and presses "Go to payment" again – the step goes on to the checkout as before. Call it right after the click that signs the customer up.
 */
export async function confirmEmailInWizard(user: { click: (el: Element) => Promise<void> }, api: MockApi): Promise<void> {
  await screen.findByTestId('email-check');
  api.confirmEmail();
  await user.click(screen.getByTestId('pay-submit'));
}
