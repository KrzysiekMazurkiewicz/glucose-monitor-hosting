import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi } from '@/api/context';
import type { SessionDto } from '@/api/types';
import { hasPushSubscription, releasePushOnSignOut } from '@/lib/push';
import { onSessionExpired } from '@/lib/sessionEvents';
import { SignOutPushDialog, type PushOnSignOut } from './SignOutPushDialog';

interface AuthCtx {
  session: SessionDto | null; // null = still loading
  refresh: () => Promise<SessionDto>;
  /**
   * POST /v1/auth/logout (customer and admin) + local session cleanup. A browser that gets the account's push alarms asks first (AUD-026): "Keep" (the default)
   * signs out and leaves this device on the account, "Turn off" first takes this browser off the account's push devices (best effort); closing the question
   * resolves `null` – still signed in, nothing changed. Otherwise `true` when the server revoked the tokens, `false` when the request failed (the local session
   * is gone anyway). Never rejects.
   */
  signOut: () => Promise<boolean | null>;
}
const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const api = useApi();
  const [session, setSession] = useState<SessionDto | null>(null);
  // the push question of a sign-out on screen (AUD-026); its answer resolves the waiting signOut
  const [asking, setAsking] = useState(false);
  const answerRef = useRef<((choice: PushOnSignOut | null) => void) | null>(null);
  const answer = useCallback((choice: PushOnSignOut | null) => {
    const resolve = answerRef.current;
    answerRef.current = null;
    setAsking(false);
    resolve?.(choice);
  }, []);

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
    // AUD-026: this browser gets the account's push alarms – the night alarm must not stop silently, so it asks; without an answer nothing changes
    let choice: PushOnSignOut = 'keep';
    if (await hasPushSubscription()) {
      if (answerRef.current) return null; // the question is already on screen: its answer finishes the first sign-out
      const answered = await new Promise<PushOnSignOut | null>((resolve) => {
        answerRef.current = resolve;
        setAsking(true);
      });
      if (answered === null) return null;
      choice = answered;
    }
    let revoked = true;
    try {
      // "Turn off": push belongs to the signed-in account – take this browser off it while the session still exists (shared computers, QA F4)
      if (choice === 'off') await releasePushOnSignOut(api);
      await api.logout();
    } catch {
      revoked = false;
    } finally {
      setSession({ authenticated: false });
    }
    return revoked;
  }, [api]);

  const value = useMemo(() => ({ session, refresh, signOut }), [session, refresh, signOut]);
  return (
    <Ctx.Provider value={value}>
      {children}
      {asking ? <SignOutPushDialog onChoice={answer} /> : null}
    </Ctx.Provider>
  );
}

export function useAuth(): AuthCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('AuthProvider missing');
  return v;
}
