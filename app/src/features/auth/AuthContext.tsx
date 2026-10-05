import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useApi } from '@/api/context';
import type { SessionDto } from '@/api/types';
import { releasePushOnSignOut } from '@/lib/push';
import { onSessionExpired } from '@/lib/sessionEvents';

interface AuthCtx {
  session: SessionDto | null; // null = still loading
  refresh: () => Promise<SessionDto>;
  /** POST /v1/auth/logout (customer and admin) + local session cleanup; first it takes this browser off the account's push devices (best effort). Resolves `true` when the server revoked the tokens, `false` when the request failed (the local session is gone anyway). Never rejects. */
  signOut: () => Promise<boolean>;
}
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const [session, setSession] = useState<SessionDto | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await api.getSession();
      setSession(s);
      return s;
    } catch {
      const s: SessionDto = { authenticated: false };
      setSession(s);
      return s;
    }
  }, [api]);

  // the server says the session is gone (401 invalid_token on an authenticated call): flip to "signed out" – pages then show the sign-in screen
  useEffect(() => onSessionExpired(() => setSession({ authenticated: false })), []);

  useEffect(() => {
    let alive = true;
    // CSRF token for the first mutation (GET /v1/auth/csrf); runs next to the session lookup and never blocks it
    api.initSession().catch(() => { /* best effort: the token is fetched again lazily before the first mutation */ });
    api.getSession().then(
      (s) => alive && setSession(s),
      () => alive && setSession({ authenticated: false }),
    );
    return () => {
      alive = false;
    };
  }, [api]);

  const signOut = useCallback(async () => {
    let revoked = true;
    try {
      // push belongs to the signed-in account: take this browser off it while the session still exists (shared computers)
      await releasePushOnSignOut(api);
      await api.logout();
    } catch {
      revoked = false;
    } finally {
      setSession({ authenticated: false });
    }
    return revoked;
  }, [api]);

  const value = useMemo(() => ({ session, refresh, signOut }), [session, refresh, signOut]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider missing');
  return v;
}
