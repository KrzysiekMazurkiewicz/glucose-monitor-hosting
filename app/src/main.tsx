import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { createBrowserRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { ApiProvider } from '@/api/context';
import { createApi } from '@/api';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { AuthProvider } from '@/features/auth/AuthContext';
import { LiveProvider } from '@/components/Live';
import i18n, { initI18n } from '@/i18n';
import { normalizeHashRoute } from '@/lib/hashRoute';
import { registerServiceWorker } from '@/lib/push';
import '@/features/account/onboarding/installPrompt';
import { ThemeProvider } from '@/lib/theme';
import { routes } from '@/router';
// self-hosted (no third-party font CDN: health-data service, GDPR); only the latin + latin-ext subsets are downloaded (unicode-range)
import '@fontsource-variable/plus-jakarta-sans/wght.css';
import './index.css';

async function bootstrap() {
  // e-mail magic link /#/auth/verify?token= → /auth/verify?token= (before the router reads the URL)
  normalizeHashRoute();
  // the current language's messages load in parallel with the API adapter; only rendering waits for them
  const messages = initI18n();
  const bundle = await createApi();
  // ?mock=<scenario> (mock mode only): reset demo data and apply the scenario, then clean the URL
  if (bundle.control) {
    const params = new URLSearchParams(window.location.search);
    if (params.has('mock')) {
      bundle.control.apply(params);
      params.delete('mock');
      const qs = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
    }
  }
  await messages;
  // Web Push (P15): the worker only shows alarms and answers their buttons; registered early so a push subscription made later finds it
  void registerServiceWorker();
  const router = createBrowserRouter(routes);
  const rootEl = document.getElementById('root');
  if (!rootEl) throw new Error('#root not found');
  createRoot(rootEl).render(
    <StrictMode>
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <ErrorBoundary>
            <ApiProvider api={bundle.api} control={bundle.control} mode={bundle.mode}>
              <LiveProvider>
                <AuthProvider>
                  <RouterProvider router={router} />
                </AuthProvider>
              </LiveProvider>
            </ApiProvider>
          </ErrorBoundary>
        </ThemeProvider>
      </I18nextProvider>
    </StrictMode>,
  );
}

void bootstrap();
