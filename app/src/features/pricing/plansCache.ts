import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, isAbort, networkProblem, toProblem } from '@/api/problem';
import { useApi } from '@/api/context';
import type { GlucoApi } from '@/api/ports';
import type { PlansCatalogDto, ProblemDetails } from '@/api/types';
import { config } from '@/config';
import { local, readJson, writeJson } from '@/lib/storage';
import { LAST_KNOWN_PLANS } from './lastKnownPlans';

/**
 * The one place that reads GET /v1/plans (P1, N6): a 5-minute cache (memory + localStorage, same TTL as the backend's Cache-Control), one shared
 * request for everybody who asks while it runs, a shape check of the answer and a time limit.
 *  - `loadCatalogue` (the order, billing and panel screens, `usePlans`): the cache or the API; a failure is an error, never made-up prices.
 *  - `loadPlans` (the price block of the public pages, `useCachedPlans`): the same, and a failed fetch (network, 429, 5xx, no answer in time)
 *    falls back to the last successful answer, however old, and finally to the bundled snapshot – the block never shows an error instead of prices.
 *    `source` tells the UI whether to add "last known prices" – the catalogue itself is always there.
 */
export const PLANS_CACHE_KEY = 'gh-plans-cache';
export const PLANS_TTL_MS = 5 * 60_000;
/**
 * How long the PRICE BLOCK of the public pages waits for GET /v1/plans (`loadPlans`, `useCachedPlans`). An API that takes the connection and never
 * answers must not leave "Loading plans…" on a landing page for ever, and the block has something to show instead: after this it shows the last
 * known prices (the cache of any age, else the bundled snapshot) with the "last known" note and a retry. An API that answers a little later is slow,
 * not down; the retry gets its answer, and the screens below, which have nothing to fall back to, wait longer.
 */
export const PRICE_BLOCK_TIMEOUT_MS = 5_000;
/**
 * How long the order, billing, entitlement and panel screens wait for GET /v1/plans (`loadCatalogue`, `usePlans`): twice the price block's. They
 * have no last known prices to fall back to (a failure is their error with a retry, and the payment step needs the real price), so an API that
 * answers in 5–6 s – slow but right – gets its answer shown, and only one that does not answer in this time is a network error. A request lives
 * this long at most; a caller with a shorter limit (the price block) simply stops waiting, and the request goes on for the ones that wait longer.
 */
export const CATALOGUE_TIMEOUT_MS = 10_000;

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

/** one request to GET /v1/plans and the callers that wait for it */
interface Flight {
  api: unknown;
  request: Promise<PlansCatalogDto>;
  /** callers still waiting for it */
  waiters: number;
  /** ends it now: it fails with a network problem and the connection is dropped (a no-op once it has settled) */
  expire: () => void;
}

/**
 * The request in flight, shared by everybody who asks while it runs: the parts of one page that each read the catalogue (the price block, the
 * trial length, the order steps, the billing screen, the entitlements) mount together and must not send a request each. Tied to the api object,
 * so a request of another api (another test, another session) is never reused. A caller whose limit has passed takes it off this slot, so the
 * next caller starts a fresh request instead of being handed one that is already overdue.
 */
let inflight: Flight | null = null;

function startFlight(api: Pick<GlucoApi, 'getPlans'>): Flight {
  const ctl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settled = false;
  let expire: () => void = () => undefined;
  const request: Promise<PlansCatalogDto> = new Promise<PlansCatalogDto>((resolve, reject) => {
    expire = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ApiError(networkProblem())); // no answer in time: the server could not be reached, never taken for the caller giving up (an abort)
      ctl.abort(); // frees the connection of an answer nobody waits for any more
    };
    timer = setTimeout(expire, CATALOGUE_TIMEOUT_MS); // the longest any caller waits
    let call: Promise<PlansCatalogDto>;
    try {
      call = api.getPlans({ signal: ctl.signal });
    } catch (e) {
      settled = true;
      clearTimeout(timer);
      reject(e);
      return;
    }
    call.then(
      (data) => {
        settled = true;
        clearTimeout(timer);
        resolve(data);
      },
      (error: unknown) => {
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  }).finally(() => {
    if (inflight?.request === request) inflight = null;
  });
  const flight: Flight = { api, request, waiters: 0, expire: () => expire() };
  inflight = flight;
  return flight;
}

/** the request in flight for this api, or a new one (`force`: always a new one); the caller is counted as waiting for it */
function joinFlight(api: Pick<GlucoApi, 'getPlans'>, force: boolean): Flight {
  const flight = inflight && inflight.api === api && !force ? inflight : startFlight(api);
  flight.waiters += 1;
  return flight;
}

/**
 * The answer of a flight within the caller's own limit `ms` (the longest limit is the request's own, so it needs no second timer). A caller whose
 * limit passes stops waiting with a network problem – and, when no other caller waits for the request, ends it, so the connection is freed.
 */
function withDeadline(flight: Flight, ms: number, leave: () => void): Promise<PlansCatalogDto> {
  if (ms >= CATALOGUE_TIMEOUT_MS) return flight.request;
  return new Promise<PlansCatalogDto>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (inflight === flight) inflight = null;
      leave();
      if (flight.waiters <= 0) flight.expire();
      reject(new ApiError(networkProblem()));
    }, ms);
    flight.request.then(
      (data) => {
        clearTimeout(timer);
        resolve(data);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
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

/**
 * Forgets the catalogue (memory, localStorage and the request in flight): the next read asks the API. For whoever knows it is out of date: the admin
 * console after it has stored a plan, the demo scenario menu (it resets the mock database, the catalogue included) and the tests, which start every case from nothing.
 */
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

export interface LoadOptions {
  signal?: AbortSignal;
  /** skips the fresh-cache shortcut (a "retry") */
  force?: boolean;
  now?: () => number;
  /** how long this caller waits for the API; the default is the caller's own (CATALOGUE_TIMEOUT_MS here, PRICE_BLOCK_TIMEOUT_MS for `loadPlans`) and a longer value than CATALOGUE_TIMEOUT_MS is no use */
  timeoutMs?: number;
}

/**
 * The catalogue from the freshest source that answers: the cache while it is fresh, else the API (one request for everybody who asks, a time
 * limit of CATALOGUE_TIMEOUT_MS, a shape check – an answer that is no catalogue is a failure like any other: never cached, never rendered). A
 * failure rejects with its error and an abort with an AbortError, so the caller decides what to show; `loadPlans` is the one that never rejects.
 */
export async function loadCatalogue(api: Pick<GlucoApi, 'getPlans'>, o: LoadOptions = {}): Promise<{ data: PlansCatalogDto; source: 'live' | 'cache' }> {
  const now = o.now ?? Date.now;
  const cached = readCachedPlans();
  if (!o.force && isFresh(cached, now())) return { data: cached.data, source: 'cache' };
  const flight = joinFlight(api, !!o.force);
  let left = false;
  const leave = () => {
    if (left) return;
    left = true;
    flight.waiters -= 1;
  };
  try {
    const data = await untilAborted(withDeadline(flight, o.timeoutMs ?? CATALOGUE_TIMEOUT_MS, leave), o.signal);
    if (!isPlansCatalog(data)) throw new Error('GET /v1/plans answered with something that is not a plan catalogue');
    writeCachedPlans(data, now());
    return { data, source: 'live' };
  } finally {
    leave();
  }
}

/**
 * The catalogue for the price block, from the freshest source that answers, and in PRICE_BLOCK_TIMEOUT_MS at most. `force` skips the fresh-cache
 * shortcut (the "retry" button). Never rejects: an abort is re-thrown so callers can ignore it, everything else degrades to a cached or bundled catalogue.
 */
export async function loadPlans(api: Pick<GlucoApi, 'getPlans'>, o: LoadOptions = {}): Promise<PlansResult> {
  const lastGood = readCachedPlans(); // read first: a failed fetch falls back to what was known before it
  try {
    return await loadCatalogue(api, { ...o, timeoutMs: o.timeoutMs ?? PRICE_BLOCK_TIMEOUT_MS });
  } catch (e) {
    if (isAbort(e)) throw e;
    const error = toProblem(e);
    if (lastGood) return { data: lastGood.data, source: 'stale', error };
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
