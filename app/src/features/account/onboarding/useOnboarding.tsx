import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { MeDto, OnboardingDto, OnboardingInput, ProblemDetails } from '@/api/types';
import { useAsync } from '@/lib/async';
import { subscribePush, unsubscribePush, type PushOutcome } from '@/lib/push';

/*
 * State of "Pierwsze kroki" for the account screens. One fetch per account screen (GET /v1/me/onboarding), shared by the progress
 * pill in the menu and the list page, so hiding a step or the list updates both at once. The server computes every step from real
 * data, so this hook only reads it and sends the few things the owner can change (hide, skip, "all done" seen, standalone mode).
 */

export interface OnboardingCtx {
  /** null until the first answer (or when the server could not give one) */
  state: OnboardingDto | null;
  loading: boolean;
  /** the load error while there is no state yet */
  loadError: ProblemDetails | null;
  /** the error of the last change (hide, skip, turn on the alarm) */
  actionError: ProblemDetails | null;
  busy: boolean;
  reload: () => void;
  update: (body: OnboardingInput) => Promise<OnboardingDto | null>;
  enableAlarm: () => Promise<OnboardingDto | null>;
  /** turns browser push on for this device (permission, service worker, subscription saved on the account) and refreshes the list */
  enablePush: () => Promise<PushOutcome>;
  /** turns browser push off for this device (the device leaves the account, the browser unsubscribes) and refreshes the list; false when this browser was not subscribed */
  disablePush: () => Promise<boolean>;
  clearError: () => void;
}

const Ctx = createContext<OnboardingCtx | null>(null);

/** what a component sees outside a provider (tests of single components): nothing to show, nothing to change */
const INERT: OnboardingCtx = {
  state: null, loading: false, loadError: null, actionError: null, busy: false,
  reload: () => undefined, update: async () => null, enableAlarm: async () => null, enablePush: async () => 'unsupported', disablePush: async () => false, clearError: () => undefined,
};

/** the app runs from the home screen (Android and desktop: display-mode, iPhone: navigator.standalone) */
export function isStandalone(): boolean {
  try {
    if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) return true;
    return (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

export function OnboardingProvider({ me, children }: { me: MeDto | null | undefined; children: ReactNode }) {
  const api = useApi();
  const enabled = !!me && me.role !== 'admin';
  const data = useAsync((signal) => (enabled ? api.getOnboarding({ signal }) : Promise.resolve(null)), [api, enabled]);
  const { setData, reload } = data;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ProblemDetails | null>(null);
  const state = data.data ?? null;

  const run = useCallback(
    async (fn: () => Promise<OnboardingDto>) => {
      setBusy(true);
      setActionError(null);
      try {
        const next = await fn();
        setData(next);
        return next;
      } catch (e) {
        setActionError(toProblem(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [setData],
  );
  const update = useCallback((body: OnboardingInput) => run(() => api.updateOnboarding(body)), [api, run]);
  const enableAlarm = useCallback(() => run(() => api.enableNoDataAlarm()), [api, run]);
  const enablePush = useCallback(async (): Promise<PushOutcome> => {
    const key = state?.pushPublicKey;
    if (!key) return 'unsupported';
    setBusy(true);
    setActionError(null);
    try {
      const outcome = await subscribePush(api, key);
      if (outcome === 'ok') setData(await api.getOnboarding());
      return outcome;
    } catch (e) {
      setActionError(toProblem(e));
      return 'failed';
    } finally {
      setBusy(false);
    }
  }, [api, state?.pushPublicKey, setData]);
  const disablePush = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    setActionError(null);
    try {
      const had = await unsubscribePush(api);
      setData(await api.getOnboarding());
      return had;
    } catch (e) {
      // the account side failed; the browser is unsubscribed anyway, so the list is read again to show what is true now
      setActionError(toProblem(e));
      reload();
      return false;
    } finally {
      setBusy(false);
    }
  }, [api, setData, reload]);
  const clearError = useCallback(() => setActionError(null), []);

  // the app was opened from the home screen: tell the server once (the "install the app" step ticks itself on every device)
  const reported = useRef(false);
  const installed = state?.steps.find((s) => s.key === 'app')?.installed;
  useEffect(() => {
    if (reported.current || installed !== false || !isStandalone()) return;
    reported.current = true;
    api.updateOnboarding({ appInstalled: true }).then(setData, () => undefined);
  }, [api, installed, setData]);

  const value = useMemo<OnboardingCtx>(
    () => ({
      state,
      loading: data.status === 'loading' && !state,
      loadError: data.status === 'error' && !state ? data.error : null,
      actionError,
      busy,
      reload,
      update,
      enableAlarm,
      enablePush,
      disablePush,
      clearError,
    }),
    [state, data.status, data.error, actionError, busy, reload, update, enableAlarm, enablePush, disablePush, clearError],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useOnboarding(): OnboardingCtx {
  return useContext(Ctx) ?? INERT;
}
