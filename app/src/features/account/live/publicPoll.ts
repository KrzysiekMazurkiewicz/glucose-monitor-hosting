import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbort, toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { useAsync } from '@/lib/async';

/*
 * The two public pages – the teacher view (/s/:token) and the sharing link (/v/:token) – ask the server once a minute. useAsync keeps the last data when a
 * request fails, which is right for a panel and wrong here: a green "all fine" card must not outlive the answers behind it (AUD-021). This hook keeps what the
 * pages need to be honest about it: the last GOOD view with the time it was fetched, whether the latest refresh failed, and whether the link is gone for good.
 * One instance per link (the pages are keyed by the token), so nothing of one link can show up under another.
 */

/** a reading – or the last successful refresh – older than this is no longer "current"; the same 20 minutes as the server's `stale` */
export const STALE_AFTER_MS = 20 * 60_000;
/** the pages refresh once a minute */
export const POLL_MS = 60_000;
/** this long without a successful refresh the page says so even if no request has reported a failure yet (a request that hangs on a dead connection) */
const MISSED_MS = 2.5 * POLL_MS;

/**
 * The reading is too old to be called current, or no refresh has worked for as long. The second condition does not depend on the reading's own time,
 * so a device clock that is hours off cannot keep a green card on the screen.
 */
export function isStale(readingAt: string | null, refreshedAt: number, now: number): boolean {
  if (refreshedAt > 0 && now - refreshedAt > STALE_AFTER_MS) return true;
  if (!readingAt) return false;
  const t = Date.parse(readingAt);
  return Number.isFinite(t) && now - t > STALE_AFTER_MS;
}

type Outcome<V> =
  | { kind: 'view'; view: V; okAt: number }
  | { kind: 'failed'; view: V | null; okAt: number }
  | { kind: 'gone' };

export interface PublicPoll<V> {
  /** the last good answer; null before the first one and once the link is gone */
  view: V | null;
  /** when `view` was fetched successfully (ms); 0 without a view */
  okAt: number;
  /** the latest refresh failed (network, 5xx, the request limit), or none has worked for a while: what is on the screen may be old */
  offline: boolean;
  /** 404 / 410: the link does not work. Whatever was shown before is dropped and stays dropped until an answer proves otherwise */
  gone: boolean;
  /** an answer the page shows as it is instead of treating it as a failure (`passThrough`) – the PIN codes of a sharing link */
  refused: ProblemDetails | undefined;
  /** the clock of the page: moved by every refresh and when the page comes back to the front (a phone that slept) */
  now: number;
  loading: boolean;
  /** ask again now (also what a retry button and a submitted PIN use) */
  reload: () => void;
}

/**
 * @param load the request; the page is keyed by the link, so it needs no memory of its own
 * @param deps what the request depends on (the api, the token, the PIN …)
 * @param opts.every the refresh interval for the current state, or null for none (the 14-day report does not change by the minute)
 * @param opts.passThrough errors the page wants to see itself instead of "the refresh failed"
 */
export function usePublicPoll<V>(
  load: (signal: AbortSignal) => Promise<V>,
  deps: readonly unknown[],
  opts: { every: (s: { view: V | null; gone: boolean }) => number | null; passThrough?: (p: ProblemDetails) => boolean },
): PublicPoll<V> {
  const [tick, setTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const last = useRef<Outcome<V> | null>(null);
  const res = useAsync<Outcome<V>>(async (signal) => {
    try {
      const view = await load(signal);
      return (last.current = { kind: 'view', view, okAt: Date.now() });
    } catch (e) {
      if (isAbort(e)) throw e;
      const p = toProblem(e);
      if (opts.passThrough?.(p)) throw e;
      if (p.status === 404 || p.status === 410) return (last.current = { kind: 'gone' });
      const prev = last.current;
      if (prev?.kind === 'gone') return prev;
      return (last.current = { kind: 'failed', view: prev?.view ?? null, okAt: prev?.okAt ?? 0 });
    }
  }, [...deps, tick]);

  const o = res.data;
  const gone = o?.kind === 'gone';
  const view = o && o.kind !== 'gone' ? o.view : null;
  const okAt = o && o.kind !== 'gone' ? o.okAt : 0;
  const offline = o?.kind === 'failed' || (view !== null && okAt > 0 && now - okAt > MISSED_MS);

  const reload = useCallback(() => {
    setNow(Date.now());
    setTick((x) => x + 1);
  }, []);
  const every = opts.every({ view, gone });
  useEffect(() => {
    if (every === null) return undefined;
    const id = window.setInterval(reload, every);
    // a phone that slept for an hour wakes up with the last card on the screen: ask at once instead of after the next minute
    const wake = () => {
      if (document.visibilityState === 'visible') reload();
    };
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [every, reload]);

  return { view, okAt, offline, gone, refused: res.status === 'error' ? res.error : undefined, now, loading: res.status === 'loading', reload };
}
