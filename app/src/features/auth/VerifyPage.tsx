import { Loader2, Mail, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { tl } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';
import { useAuth } from './AuthContext';

/** Why the link could not be redeemed. `retryable` kinds keep the token in memory so "Try again" works without a reload. */
export type VerifyFailure = 'missing' | 'invalid' | 'expired' | 'used' | 'network' | 'rate_limited' | 'server';

const RETRYABLE: readonly VerifyFailure[] = ['network', 'rate_limited', 'server'];

export function failureOf(p: ProblemDetails): VerifyFailure {
  switch (p.code) {
    case 'token_expired':
      return 'expired';
    case 'token_used':
      return 'used';
    case 'network_error':
      return 'network';
    case 'rate_limited':
      return 'rate_limited';
    case 'invalid_token':
    case 'unauthorized':
    case 'validation_error':
    case 'not_found':
    case 'forbidden':
      return 'invalid';
    default:
      return 'server';
  }
}

type State = { phase: 'verifying' } | { phase: 'success' } | { phase: 'error'; kind: VerifyFailure };

/**
 * Magic-link screen: `/auth/verify?token=…` (and `/#/auth/verify?token=…` from the e-mail, rewritten by lib/hashRoute).
 * The token is read once, removed from the URL at once (history.replace – it never stays in the history) and kept only in
 * component memory; it is never logged or stored. The session is stored by the API adapter according to VITE_AUTH_MODE
 * (bearer: sessionStorage token, cookie: set by the backend). The link is one-time, so the request is sent exactly once
 * (also under React StrictMode) – only an explicit "Try again" after a transient failure sends it again.
 */
export function VerifyPage() {
  const { t } = useTranslation();
  const api = useApi();
  const nav = useNavigate();
  const loc = useLocation();
  const [sp] = useSearchParams();
  const { refresh } = useAuth();
  const { announce } = useLive();
  const [token] = useState(() => sp.get('token')?.trim() || null);
  const [state, setState] = useState<State>({ phase: 'verifying' });
  const started = useRef(false);
  /** the one-time token was accepted; a later retry (session lookup failed) must not redeem it a second time */
  const redeemed = useRef(false);
  const mounted = useRef(false);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // read once, then drop the token from the URL (replace, no new history entry)
  const hasTokenParam = sp.has('token');
  useEffect(() => {
    if (hasTokenParam) nav({ pathname: loc.pathname }, { replace: true });
  }, [hasTokenParam, loc.pathname, nav]);

  const verify = useCallback(async () => {
    if (!token) {
      setState({ phase: 'error', kind: 'missing' });
      return;
    }
    setState({ phase: 'verifying' });
    try {
      if (!redeemed.current) {
        await api.verifyMagicLink(token);
        redeemed.current = true;
      }
      const s = await refresh();
      if (!mounted.current) return;
      if (!s.authenticated) {
        // the link was accepted but no session is visible (e.g. /me failed, cookie not stored) – do not bounce through /dashboard → /login
        setState({ phase: 'error', kind: 'server' });
        return;
      }
      setState({ phase: 'success' });
      announce(t('verify_success'));
      nav(s.role === 'admin' ? '/admin' : '/dashboard', { replace: true });
    } catch (e) {
      if (mounted.current) setState({ phase: 'error', kind: failureOf(toProblem(e)) });
    }
  }, [api, announce, nav, refresh, t, token]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void verify();
  }, [verify]);

  // errors are announced by role="alert"; focus moves to the message so keyboard users land on the actions
  useEffect(() => {
    if (state.phase === 'error') resultRef.current?.focus();
  }, [state]);

  return (
    <Page narrow={560}>
      <PageHeading title={t('verify_h')} announceTitle={false} />
      {state.phase === 'error' ? (
        <div ref={resultRef} tabIndex={-1} className="outline-hidden focus-visible:ring-2 focus-visible:ring-primary" data-testid="verify-error" data-failure={state.kind}>
          <Banner tone={state.kind === 'network' || state.kind === 'rate_limited' || state.kind === 'server' ? 'warn' : 'bad'} role="alert" title={tl(t, `verify_${state.kind}_h`)}>
            <p>{tl(t, `verify_${state.kind}_p`)}</p>
          </Banner>
          <div className="flex flex-wrap gap-3">
            {RETRYABLE.includes(state.kind) ? (
              <Button variant="secondary" size="lg" onClick={() => void verify()} data-testid="verify-retry">
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
                {t('retry')}
              </Button>
            ) : null}
            <Link to="/login" className={cn(buttonVariants({ size: 'lg' }), 'no-underline')} data-testid="verify-new-link">
              <Mail aria-hidden="true" className="h-4 w-4" />
              {t('verify_new_link')}
            </Link>
          </div>
        </div>
      ) : (
        <Card data-testid="verify-loading" aria-busy="true">
          <p className="m-0 flex items-start gap-3" role="status">
            <Loader2 aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 animate-spin motion-reduce:animate-none" />
            <span>
              <b className="block">{state.phase === 'success' ? t('verify_success') : t('verify_loading_h')}</b>
              {state.phase === 'success' ? null : t('verify_loading_p')}
            </span>
          </p>
        </Card>
      )}
    </Page>
  );
}
