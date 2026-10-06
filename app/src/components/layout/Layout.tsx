import { Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router';
import { useAuth } from '@/features/auth/AuthContext';
import { trackPageView } from '@/lib/analytics';
import { MarketHint } from '@/features/landing/MarketHint';
import { Skeleton } from '../ui/skeleton';
import { DraftBar } from './DraftBar';
import { Footer } from './Footer';
import { Header } from './Header';
import { MockMenu } from './MockMenu';
import { PanelHeader } from './PanelHeader';

const ANCHORS: Record<string, string> = { '/who': 'who-h', '/features': 'feat-h', '/how': 'how-h', '/pricing': 'pr-h', '/faq': 'faq-h' };

/**
 * App shell. On every route change (not on the first render, not on in-page hash jumps) focus moves to <main>
 * and the new page title is announced – keyboard and screen-reader users land at the top of the new page.
 */
export function Layout() {
  const { t } = useTranslation();
  const loc = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  const lastPath = useRef(loc.pathname);
  const { session } = useAuth();
  // the admin console (/admin, /admin/:screen) has its own sidebar and top bar; the gates (forbidden, 2FA) keep the site header
  const adminConsole = session?.role === 'admin' && /^\/admin(\/(?!login(\/|$))|$)/.test(loc.pathname);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (lastPath.current === loc.pathname) return;
    lastPath.current = loc.pathname;
    const anchor = ANCHORS[loc.pathname];
    if (anchor) {
      // /who, /features, /how, /pricing, /faq are sections of the landing page: scroll there and focus the section heading
      const el = document.getElementById(anchor);
      if (el) {
        el.scrollIntoView({ block: 'start' });
        el.focus({ preventScroll: true });
        return;
      }
    }
    window.scrollTo(0, 0);
    // a page may already have claimed focus (e.g. wizard step heading) – children's effects run before this one
    const active = document.activeElement;
    if (main.current && active && active !== main.current && main.current.contains(active)) return;
    main.current?.focus({ preventScroll: true });
  }, [loc.pathname]);

  useEffect(() => {
    trackPageView(loc.pathname);
  }, [loc.pathname]);

  useEffect(() => {
    // first render on a landing section path (direct link)
    const anchor = ANCHORS[window.location.pathname];
    if (anchor) document.getElementById(anchor)?.scrollIntoView({ block: 'start' });
  }, []);

  return (
    <>
      <a href="#main" className="skip-link" onClick={(e) => {
        e.preventDefault();
        main.current?.focus();
        main.current?.scrollIntoView();
      }}>
        {t('skip')}
      </a>
      <DraftBar />
      {/* the customer account (/dashboard, /dashboard/…) has its own header, as in the "Moje konto" mock-up */}
      {adminConsole ? null : /^\/dashboard(\/|$)/.test(loc.pathname) ? <PanelHeader /> : <Header />}
      <main id="main" ref={main} tabIndex={-1}>
        <Suspense fallback={<PageFallback />}>
          <Outlet />
        </Suspense>
      </main>
      {adminConsole ? null : (
        <>
          {/* the footer disclaimer and every page share one market: the API's country hint is loaded here, once for the shell */}
          <MarketHint />
          <Footer />
        </>
      )}
      <MockMenu />
    </>
  );
}

/** shown while a page chunk downloads (first visit of that page only) */
function PageFallback() {
  const { t } = useTranslation();
  return (
    <div className="wrap py-10" role="status" data-testid="page-loading">
      <span className="sr-only">{t('loading_h')}</span>
      <Skeleton className="mb-4 h-10 w-2/3 max-w-[420px]" />
      <Skeleton className="mb-2.5 h-5 w-full max-w-[640px]" />
      <Skeleton className="h-5 w-4/5 max-w-[520px]" />
    </div>
  );
}
