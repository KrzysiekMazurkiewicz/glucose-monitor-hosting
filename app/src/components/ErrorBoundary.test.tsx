import { act, lazy, Suspense, type ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, type RouteObject } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary, RouteError } from '@/components/ErrorBoundary';
import i18n from '@/i18n';
import { page } from '@/lib/chunkReload';
import { routes } from '@/router';
import { setupI18n } from '@/test/render';

const chunkError = () => new TypeError('Failed to fetch dynamically imported module: https://app.example.com/assets/TodayPage-3f1a.js');

function Boom({ error }: { error: Error }): never {
  throw error;
}

function renderRoute(element: ReactNode) {
  const router = createMemoryRouter([{ path: '/', element, errorElement: <RouteError /> }], { initialEntries: ['/'] });
  return render(<RouterProvider router={router} />);
}

describe('error screens', () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(async () => {
    await setupI18n('en');
    window.sessionStorage.clear();
    reload = vi.spyOn(page, 'reload').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('every top-level route has an errorElement (a crash never leaves a blank page)', () => {
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes as RouteObject[]) expect(r.errorElement, r.path ?? '(layout)').toBeTruthy();
  });

  it('render error: error screen with reload and home, no automatic reload', () => {
    renderRoute(<Boom error={new Error('x is undefined')} />);
    const box = screen.getByTestId('error-screen');
    expect(box).toHaveTextContent('Something went wrong');
    expect(box).toHaveTextContent('This page could not be displayed');
    expect(box).not.toHaveTextContent('x is undefined');
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('href', '/');
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('failed lazy page after a deploy: one automatic reload, then the "new version" screen without a loop', async () => {
    const Page = lazy(() => Promise.reject(chunkError()));
    const first = renderRoute(<Suspense fallback={null}><Page /></Suspense>);
    expect(await screen.findByTestId('error-screen')).toHaveTextContent('A new version of this site has been released');
    expect(reload).toHaveBeenCalledTimes(1);
    first.unmount();
    // the reloaded tab hits the same missing file: no second automatic reload
    const Again = lazy(() => Promise.reject(chunkError()));
    renderRoute(<Suspense fallback={null}><Again /></Suspense>);
    expect(await screen.findByTestId('error-screen')).toBeInTheDocument();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('ErrorBoundary outside the router: fallback screen; a chunk error reloads once', () => {
    const { unmount } = render(<ErrorBoundary><Boom error={new Error('provider failed')} /></ErrorBoundary>);
    expect(screen.getByTestId('error-screen')).toHaveTextContent('This page could not be displayed');
    expect(reload).not.toHaveBeenCalled();
    unmount();
    render(<ErrorBoundary><Boom error={chunkError()} /></ErrorBoundary>);
    expect(screen.getByTestId('error-screen')).toHaveTextContent('A new version');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pl', 'Coś poszło nie tak', 'Odśwież stronę'],
    ['de', 'Etwas ist schiefgelaufen', 'Seite neu laden'],
  ] as const)('%s texts', async (lang, title, button) => {
    await act(() => i18n.changeLanguage(lang));
    render(<ErrorBoundary><Boom error={new Error('x')} /></ErrorBoundary>);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(title);
    expect(screen.getByRole('button', { name: button })).toBeInTheDocument();
    await act(() => i18n.changeLanguage('en'));
  });
});
