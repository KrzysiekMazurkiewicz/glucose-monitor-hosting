import { useCallback, useEffect, useRef, useState } from 'react';
import { isAbort, networkProblem, toProblem } from '@/api/problem';
import { useApi } from '@/api/context';
import type { GlucoApi } from '@/api/ports';
import type { PlansCatalogDto, ProblemDetails } from '@/api/types';
import { config } from '@/config';
import { local, readJson, writeJson } from '@/lib/storage';
import { LAST_KNOWN_PLANS } from './lastKnownPlans';

/**
 * Price block that never shows an error instead of prices (P1).
 * GET /v1/plans is cached for 5 minutes (memory + localStorage, same TTL as the backend's Cache-Control). A failed fetch
 * (network, 429, 5xx, no answer in time) falls back to the last successful answer, however old, and finally to the bundled snapshot.
 * `source` tells the UI whether to add "last known prices" – the catalogue itself is always there.
 */
export const PLANS_CACHE_KEY = 'gh-plans-cache';
export const PLANS_TTL_MS = 5 * 60_000;
/**
 * How long the price block waits for GET /v1/plans. An API that takes the connection and never answers must not leave "Loading plans…" on the page
 * for ever: after this the request is dropped (aborted) and the block shows the last known prices – the cache of any age, else the bundled snapshot –
 * with the "last known" note and a retry, like after any other failure.
 */
export const PLANS_TIMEOUT_MS = 5_000;

/** the request ran out of time: a failure like any other for the price block, never taken for the caller giving up (an abort) */
class PlansTimeoutError extends Error {
  constructor() {
    super('GET /v1/plans did not answer in time');
    this.name = 'TimeoutError';
  }
}

export type PlansSource = 'live' | 'cache' | 'stale' | 'bundled';

export interface CachedPlans {
  at: number;
  data: PlansCatalogDto;
}

export interface PlansResult {
  data: PlansCatalogDto;
  source: PlansSource;
  /** the problem that made us fall back ('stale' / 'bundled'); undefined for 'live' and 'cache' */
  error?: ProblemDetails;
}

let memory: CachedPlans | null = null;

function isPlan(p: unknown): boolean {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.tier === 'string' && Array.isArray(o.intervals) && Array.isArray(o.features) && !!o.prices && typeof o.prices === 'object' && !Array.isArray(o.prices);
}

/**
 * Whether an answer has the shape the price cards read: a list of plans, each with an id, a tier (any string: a tier the backend adds later must
 * not quietly switch the page to the bundled prices) and the three collections the cards use (intervals, features, prices). A cache entry of another release, a hand-edited storage entry or an odd API answer that fails
 * this is not a catalogue: the price block then falls back to the last good one or the bundled one instead of crashing the page.
 */
export function isPlansCatalog(x: unknown): x is PlansCatalogDto {
  if (!x || typeof x !== 'object') return false;
  const o = x as Record<string, unknown>;
  return typeof o.suggestedCurrency === 'string' && Array.isArray(o.items) && o.items.every(isPlan);
}

/** length of the free trial in days: the trial plan of the catalogue (an admin setting, not a constant of the page), the front's default when the catalogue does not say */
export function trialDaysOf(catalog: PlansCatalogDto | undefined): number {
  const days = catalog?.items.find((p) => p.tier === 'trial')?.trialDays;
  return typeof days === 'number' && days > 0 ? days : config.trialDays;
}

export function readCachedPlans(): CachedPlans | null {
  if (memory) return memory;
  const stored = readJson<CachedPlans>(local(), PLANS_CACHE_KEY);
  if (stored && typeof stored.at === 'number' && isPlansCatalog(stored.data)) {
    memory = stored;
    return stored;
  }
  if (stored) {
    // an entry that is no catalogue (another release, edited by hand) is dropped for good, not parsed again on every read
    try {
      local()?.removeItem(PLANS_CACHE_KEY);
    } catch {
      /* ignore */
    }
  }
  return null;
}

export function writeCachedPlans(data: PlansCatalogDto, now: number = Date.now()): void {
  memory = { at: now, data };
  writeJson(local(), PLANS_CACHE_KEY, memory);
}

/**
 * The request in flight, shared by everybody who asks while it runs: the landing page's price block and the parts of the page that name
 * the trial length mount together and must not send two requests. Tied to the api object, so a request of another api (another test,
 * another session) is never reused.
 */
let inflight: { api: unknown; request: Promise<PlansCatalogDto> } | null = null;

function fetchCatalogue(api: Pick<GlucoApi, 'getPlans'>, force: boolean): Promise<PlansCatalogDto> {
  if (inflight && inflight.api === api && !force) return inflight.request;
  const ctl = new AbortController();
  const request: Promise<PlansCatalogDto> = new Promise<PlansCatalogDto>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new PlansTimeoutError());
      ctl.abort(); // frees the connection of an answer nobody waits for any more
    }, PLANS_TIMEOUT_MS);
    let call: Promise<PlansCatalogDto>;
    try {
      call = api.getPlans({ signal: ctl.signal });
    } catch (e) {
      clearTimeout(timer);
      reject(e);
      return;
    }
    call.then(
      (data) => {
        clearTimeout(timer);
        resolve(data);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  }).finally(() => {
    if (inflight?.request === request) inflight = null;
  });
  inflight = { api, request };
  return request;
}

/** a caller that gives up (its component unmounted) rejects with an AbortError and leaves the shared request running for the others */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

/** tests and the mock menu reset the catalogue between scenarios */
export function clearCachedPlans(): void {
  memory = null;
  inflight = null;
  try {
    local()?.removeItem(PLANS_CACHE_KEY);
  } catch {
    /* ignore */
  }
}

export function isFresh(c: CachedPlans | null, now: number = Date.now()): c is CachedPlans {
  return !!c && now - c.at >= 0 && now - c.at < PLANS_TTL_MS;
}

/**
 * The catalogue, from the freshest source that answers. `force` skips the fresh-cache shortcut (the "retry" button).
 * Never rejects: an abort is re-thrown so callers can ignore it, everything else degrades to a cached or bundled catalogue.
 */
export async function loadPlans(api: Pick<GlucoApi, 'getPlans'>, o: { signal?: AbortSignal; force?: boolean; now?: () => number } = {}): Promise<PlansResult> {
  const now = o.now ?? Date.now;
  const cached = readCachedPlans();
  if (!o.force && isFresh(cached, now())) return { data: cached.data, source: 'cache' };
  try {
    const data = await untilAborted(fetchCatalogue(api, !!o.force), o.signal);
    // an answer that is no catalogue is a failure like any other: never cached, never rendered
    if (!isPlansCatalog(data)) throw new Error('GET /v1/plans answered with something that is not a plan catalogue');
    writeCachedPlans(data, now());
    return { data, source: 'live' };
  } catch (e) {
    if (isAbort(e)) throw e;
    const error = e instanceof PlansTimeoutError ? networkProblem() : toProblem(e);
    if (cached) return { data: cached.data, source: 'stale', error };
    return { data: LAST_KNOWN_PLANS, source: 'bundled', error };
  }
}

export type PlansState =
  | { status: 'loading'; result: PlansResult | undefined }
  | { status: 'ready'; result: PlansResult };

/** React hook over `loadPlans`: ready as soon as any source answers; `reload()` forces a network fetch. */
export function useCachedPlans() {
  const api = useApi();
  const [state, setState] = useState<PlansState>({ status: 'loading', result: undefined });
  const [tick, setTick] = useState(0);
  const forced = useRef(false);
  useEffect(() => {
    const ctl = new AbortController();
    const force = forced.current;
    forced.current = false;
    loadPlans(api, { signal: ctl.signal, force }).then(
      (result) => {
        if (!ctl.signal.aborted) setState({ status: 'ready', result });
      },
      () => {
        /* aborted – a newer request owns the state */
      },
    );
    return () => ctl.abort();
  }, [api, tick]);
  const reload = useCallback(() => {
    forced.current = true;
    setState((s) => ({ status: 'loading', result: s.result }));
    setTick((t) => t + 1);
  }, []);
  return { ...state, reload };
}
