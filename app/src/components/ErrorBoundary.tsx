import { Component, useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useRouteError } from 'react-router-dom';
import { buttonVariants } from '@/components/ui/button';
import { isChunkLoadError, page, reloadOnceForNewVersion } from '@/lib/chunkReload';
import { cn } from '@/lib/utils';
import { Page, usePageTitle } from './PageShell';

/** Replaces the whole screen, so it must not need the router, the Live region or the API. */
export function ErrorScreen({ error }: { error: unknown }) {
  const { t } = useTranslation();
  usePageTitle(t('err_h'));
  return (
    <Page narrow>
      <div role="alert" className="py-10 text-center" data-testid="error-screen">
        <h1 className="mb-4 text-[clamp(1.7rem,3.5vw,2.4rem)]">{t('err_h')}</h1>
        <p className="text-muted">{t(isChunkLoadError(error) ? 'crash_update_p' : 'crash_p')}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button type="button" className={buttonVariants()} onClick={() => page.reload()}>{t('crash_reload')}</button>
          <a href="/" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('nav_home')}</a>
        </div>
      </div>
    </Page>
  );
}

function useReloadOnChunkError(error: unknown) {
  useEffect(() => {
    if (isChunkLoadError(error)) reloadOnceForNewVersion();
  }, [error]);
}

/** `errorElement` of the root routes: render errors and failed lazy pages. */
export function RouteError() {
  const error = useRouteError();
  useReloadOnChunkError(error);
  useEffect(() => {
    console.error(error);
  }, [error]);
  return <ErrorScreen error={error} />;
}

function ChunkReload({ error }: { error: unknown }) {
  useReloadOnChunkError(error);
  return <ErrorScreen error={error} />;
}

/** Errors outside the router (providers in main.tsx). */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean; error: unknown }> {
  override state = { failed: false, error: undefined as unknown };

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  override render() {
    return this.state.failed ? <ChunkReload error={this.state.error} /> : this.props.children;
  }
}
