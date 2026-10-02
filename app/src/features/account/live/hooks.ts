import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useApi } from '@/api/context';
import { isSessionLost } from '@/api/problem';
import { useAuth } from '@/features/auth/AuthContext';
import { useAsync } from '@/lib/async';

/**
 * GET /v1/me for an account screen. Like the dashboard it always asks the API (the auth context can lag behind a
 * sign-up made in the wizard): a lost session (401) goes to /login, an administrator to /admin.
 */
export function useAccountMe() {
  const api = useApi();
  const { session } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const isAdmin = session?.role === 'admin';
  useEffect(() => {
    if (isAdmin) nav('/admin', { replace: true });
  }, [isAdmin, nav]);
  const me = useAsync((signal) => (isAdmin ? Promise.resolve(null) : api.getMe({ signal })), [api, isAdmin, session?.email]);
  useEffect(() => {
    if (me.status === 'error' && isSessionLost(me.error)) nav('/login', { replace: true, state: { reason: 'expired', from: `${loc.pathname}${loc.search}` } });
  }, [me.status, me.error, nav, loc.pathname, loc.search]);
  return me;
}

/** GET /v1/me/glucose, refreshed every `everyMs` (the orchestrator fetches new readings once a minute) */
export function useGlucose(enabled: boolean, everyMs = 60_000) {
  const api = useApi();
  const g = useAsync((signal) => (enabled ? api.getGlucose({ signal }) : Promise.resolve([])), [api, enabled]);
  const { reload } = g;
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') reload();
    }, everyMs);
    return () => window.clearInterval(id);
  }, [enabled, everyMs, reload]);
  return g;
}

/** the current time, re-read every `everyMs` (relative times such as "3 min ago" stay right) */
export function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(id);
  }, [everyMs]);
  return now;
}
