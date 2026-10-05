import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { CallOptions } from '@/api/ports';
import type { PlansCatalogDto } from '@/api/types';
import { LAST_KNOWN_PLANS } from './lastKnownPlans';
import { CATALOGUE_TIMEOUT_MS, PLANS_CACHE_KEY, PLANS_TTL_MS, PRICE_BLOCK_TIMEOUT_MS, type PlansResult, clearCachedPlans, isFresh, isPlansCatalog, loadCatalogue, loadPlans, readCachedPlans, writeCachedPlans } from './plansCache';

const live: PlansCatalogDto = { suggestedCurrency: 'PLN', items: [{ ...LAST_KNOWN_PLANS.items[1]!, name: 'Standard (live)' }] };
const problem = new ApiError(makeProblem('rate_limited', 429, 'Too many requests'));

beforeEach(() => {
  window.localStorage.clear();
  clearCachedPlans();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('price catalogue cache (P1: never an error instead of prices)', () => {
  it('first visit, API up: fetches, returns live and stores the answer', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue(live) };
    const r = await loadPlans(api, { now: () => 1_000 });
    expect(r.source).toBe('live');
    expect(r.data.items[0]!.name).toBe('Standard (live)');
    expect(readCachedPlans()).toEqual({ at: 1_000, data: live });
    expect(JSON.parse(window.localStorage.getItem(PLANS_CACHE_KEY)!).at).toBe(1_000);
  });

  it('within 5 minutes the cache answers without a request; after the TTL it fetches again', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue(live) };
    writeCachedPlans(live, 1_000);
    expect((await loadPlans(api, { now: () => 1_000 + PLANS_TTL_MS - 1 })).source).toBe('cache');
    expect(api.getPlans).not.toHaveBeenCalled();
    expect((await loadPlans(api, { now: () => 1_000 + PLANS_TTL_MS })).source).toBe('live');
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });

  it('force (retry button) always asks the API even with a fresh cache', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue(live) };
    writeCachedPlans(live, 1_000);
    expect((await loadPlans(api, { now: () => 1_000, force: true })).source).toBe('live');
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });

  it('API down (429) with an old cache: the last known prices come back as stale, with the problem attached', async () => {
    const api = { getPlans: vi.fn().mockRejectedValue(problem) };
    writeCachedPlans(live, 0);
    const r = await loadPlans(api, { now: () => 10 * PLANS_TTL_MS });
    expect(r.source).toBe('stale');
    expect(r.data).toEqual(live);
    expect(r.error?.code).toBe('rate_limited');
  });

  it('API down on the very first visit: the bundled snapshot renders, marked bundled', async () => {
    const api = { getPlans: vi.fn().mockRejectedValue(problem) };
    const r = await loadPlans(api);
    expect(r.source).toBe('bundled');
    expect(r.data).toBe(LAST_KNOWN_PLANS);
    expect(r.data.items.map((p) => p.tier)).toEqual(['trial', 'standard', 'plus']);
    expect(r.error?.status).toBe(429);
  });

  it('the stored cache survives a reload (memory empty, localStorage full) and a broken entry is ignored', () => {
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify({ at: 5, data: live }));
    expect(readCachedPlans()?.at).toBe(5);
    clearCachedPlans();
    window.localStorage.setItem(PLANS_CACHE_KEY, '{"at":"x"}');
    expect(readCachedPlans()).toBeNull();
    expect(isFresh(null)).toBe(false);
    expect(isFresh({ at: 100, data: live }, 50)).toBe(false); // clock went backwards → refetch
  });

  it('an aborted request is re-thrown, never turned into a fallback catalogue', async () => {
    const api = { getPlans: vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')) };
    await expect(loadPlans(api)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('a cache entry that is no catalogue (another release, hand-edited) is dropped for good, and the price block falls back instead of crashing', async () => {
    const poisoned = { at: 0, data: { suggestedCurrency: 'EUR', items: [{ id: 'standard', name: 'Standard', tier: 'standard' }] } }; // no prices, features, intervals
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify(poisoned));
    expect(readCachedPlans()).toBeNull();
    expect(window.localStorage.getItem(PLANS_CACHE_KEY)).toBeNull(); // not parsed again on every read
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify({ at: 0, data: { suggestedCurrency: 'EUR', items: [{ ...LAST_KNOWN_PLANS.items[1]!, tier: 5 }] } })); // a tier that is no string
    expect(readCachedPlans()).toBeNull();
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify({ at: 0, data: { items: [] } })); // no suggestedCurrency
    expect(readCachedPlans()).toBeNull();
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify({ at: 1, data: { suggestedCurrency: 'EUR', items: [] } })); // "no plans on sale" is a catalogue
    expect(readCachedPlans()?.at).toBe(1);
    clearCachedPlans();
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify(poisoned));
    const r = await loadPlans({ getPlans: vi.fn().mockRejectedValue(problem) }); // API down too: the bundled snapshot, not a crash
    expect(r.source).toBe('bundled');
    expect(r.data).toBe(LAST_KNOWN_PLANS);
  });

  it('a tier the front does not know is still a catalogue: a tier the backend adds later never quietly switches the page to the bundled prices', async () => {
    const gold = { suggestedCurrency: 'EUR', items: [{ ...LAST_KNOWN_PLANS.items[1]!, id: 'gold', tier: 'gold' }] };
    expect(isPlansCatalog(gold)).toBe(true);
    const r = await loadPlans({ getPlans: vi.fn().mockResolvedValue(gold) });
    expect(r.source).toBe('live');
    expect(r.data.items[0]!.id).toBe('gold');
    expect(readCachedPlans()?.data.items[0]!.id).toBe('gold'); // cached like any other answer
    // what is still no plan: a tier that is missing or no string (the cards read nothing else than a string from it)
    for (const tier of [undefined, null, 5, {}, ['standard']]) {
      expect(isPlansCatalog({ ...gold, items: [{ ...gold.items[0], tier }] }), JSON.stringify(tier)).toBe(false);
    }
  });

  it('an answer of the API that is no catalogue is a failure: not cached, not rendered; the last good catalogue comes back as stale', async () => {
    writeCachedPlans(live, 0);
    const api = { getPlans: vi.fn().mockResolvedValue({ suggestedCurrency: 'EUR', items: [{}] }) };
    const r = await loadPlans(api, { now: () => 10 * PLANS_TTL_MS });
    expect(r.source).toBe('stale');
    expect(r.data).toEqual(live);
    expect(readCachedPlans()).toEqual({ at: 0, data: live }); // the odd answer did not replace it
    clearCachedPlans();
    expect((await loadPlans(api)).source).toBe('bundled');
  });

  it('callers that ask while a request runs share it (the app shell and the price block mount together); a forced reload sends its own', async () => {
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const a = loadPlans(api);
    const b = loadPlans(api);
    expect(api.getPlans).toHaveBeenCalledTimes(1);
    release(live);
    expect((await a).source).toBe('live');
    expect((await b).source).toBe('live');
    const c = loadPlans(api, { force: true });
    expect(api.getPlans).toHaveBeenCalledTimes(2);
    release(live);
    await c;
  });

  it('a caller that gives up does not cancel the request for the others', async () => {
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const quitter = new AbortController();
    const first = loadPlans(api, { signal: quitter.signal });
    const second = loadPlans(api);
    quitter.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    release(live);
    expect((await second).source).toBe('live');
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });
});

/** an API whose GET /v1/plans never answers; `signal()` is the abort signal the last request carried */
function hangingApi() {
  let signal: AbortSignal | undefined;
  const getPlans = vi.fn((o?: CallOptions) => {
    signal = o?.signal;
    return new Promise<PlansCatalogDto>(() => undefined);
  });
  return { api: { getPlans }, signal: () => signal };
}

describe('a time limit for GET /v1/plans: an API that never answers cannot hold the price block on "Loading plans…"', () => {
  it('first visit: after PRICE_BLOCK_TIMEOUT_MS the bundled snapshot comes back with a network problem attached, and the request is aborted', async () => {
    vi.useFakeTimers();
    const { api, signal } = hangingApi();
    let result: PlansResult | undefined;
    const pending = loadPlans(api).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS - 1);
    expect(result).toBeUndefined(); // still waiting: the limit is not over
    expect(signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(result?.source).toBe('bundled');
    expect(result?.data).toBe(LAST_KNOWN_PLANS);
    expect(result?.error?.code).toBe('network_error');
    expect(signal()?.aborted).toBe(true);
  });

  it('with a cache of any age the last good catalogue comes back as stale instead', async () => {
    vi.useFakeTimers();
    writeCachedPlans(live, 0);
    const { api } = hangingApi();
    const pending = loadPlans(api, { now: () => 10 * PLANS_TTL_MS });
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    const result = await pending;
    expect(result.source).toBe('stale');
    expect(result.data).toEqual(live);
  });

  it('the hung request does not block the next load, and everybody who waited for it gets the same fallback', async () => {
    vi.useFakeTimers();
    const { api } = hangingApi();
    const a = loadPlans(api);
    const b = loadPlans(api);
    expect(api.getPlans).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    expect((await a).source).toBe('bundled');
    expect((await b).source).toBe('bundled');
    const next = loadPlans(api);
    expect(api.getPlans).toHaveBeenCalledTimes(2); // asks again, the dead request is gone
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    expect((await next).source).toBe('bundled');
  });

  it('an answer in time cancels the timer: nothing is aborted afterwards, and no timer is left behind', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const api = {
      getPlans: vi.fn((o?: CallOptions) => {
        signal = o?.signal;
        return Promise.resolve(live);
      }),
    };
    expect((await loadPlans(api)).source).toBe('live');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2 * PRICE_BLOCK_TIMEOUT_MS);
    expect(signal?.aborted).toBe(false);
  });

  it('a client that throws before it returns a promise is a failure like any other, not a crash, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    const api = {
      getPlans: vi.fn((): Promise<PlansCatalogDto> => {
        throw new Error('no network layer');
      }),
    };
    const result = await loadPlans(api);
    expect(result.source).toBe('bundled');
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('loadCatalogue: the cache or the API, and a failure stays a failure (the order, billing and panel screens, usePlans)', () => {
  it('a fresh cache answers without a request; after the TTL (or forced) the API answers and the answer is cached', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue(live) };
    writeCachedPlans(live, 1_000);
    expect((await loadCatalogue(api, { now: () => 1_000 + PLANS_TTL_MS - 1 })).source).toBe('cache');
    expect(api.getPlans).not.toHaveBeenCalled();
    expect((await loadCatalogue(api, { now: () => 1_000 + PLANS_TTL_MS })).source).toBe('live');
    expect(readCachedPlans()?.at).toBe(1_000 + PLANS_TTL_MS);
    expect((await loadCatalogue(api, { now: () => 1_000 + PLANS_TTL_MS + 1, force: true })).source).toBe('live');
    expect(api.getPlans).toHaveBeenCalledTimes(2);
  });

  it('a failure rejects with its own error – no stale catalogue and no bundled snapshot, whatever the cache holds: the caller decides what to show', async () => {
    writeCachedPlans(live, 0);
    await expect(loadCatalogue({ getPlans: vi.fn().mockRejectedValue(problem) }, { now: () => 10 * PLANS_TTL_MS })).rejects.toBe(problem);
    clearCachedPlans();
    await expect(loadCatalogue({ getPlans: vi.fn().mockRejectedValue(problem) })).rejects.toBe(problem);
  });

  it('an answer that is no catalogue rejects and is not cached; an abort is an AbortError', async () => {
    await expect(loadCatalogue({ getPlans: vi.fn().mockResolvedValue({ suggestedCurrency: 'EUR', items: [{}] }) })).rejects.toThrow(/not a plan catalogue/);
    expect(readCachedPlans()).toBeNull();
    await expect(loadCatalogue({ getPlans: vi.fn().mockRejectedValue(new DOMException('Aborted', 'AbortError')) })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('an API that never answers rejects with a network problem after CATALOGUE_TIMEOUT_MS (10 s), not after the 5 s of the price block', async () => {
    vi.useFakeTimers();
    const { api, signal } = hangingApi();
    let outcome: unknown = 'pending';
    void loadCatalogue(api).then(() => (outcome = 'answered'), (e: unknown) => (outcome = e));
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS + 1_000);
    expect(outcome).toBe('pending'); // 6 s: slow is not down
    await vi.advanceTimersByTimeAsync(CATALOGUE_TIMEOUT_MS - PRICE_BLOCK_TIMEOUT_MS - 1_000 - 1);
    expect(outcome).toBe('pending');
    expect(signal()?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(outcome).toMatchObject({ problem: { code: 'network_error' } });
    expect(signal()?.aborted).toBe(true);
  });

  it('an API that answers in 6 s gives the screens their prices (it used to be a network error), and the answer is cached', async () => {
    vi.useFakeTimers();
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const pending = loadCatalogue(api);
    await vi.advanceTimersByTimeAsync(6_000);
    release(live);
    expect((await pending).source).toBe('live');
    expect(readCachedPlans()?.data).toEqual(live);
  });
});

describe('two limits for one endpoint: the price block gives up after 5 s, the order, billing and panel screens after 10 s', () => {
  it('they share one request: the price block shows the last known prices at 5 s, and an answer at 6 s still reaches the screen', async () => {
    vi.useFakeTimers();
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const screen = loadCatalogue(api);
    const block = loadPlans(api);
    expect(api.getPlans).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    expect((await block).source).toBe('bundled'); // the price block gave up and says so
    await vi.advanceTimersByTimeAsync(1_000);
    release(live);
    expect((await screen).data).toEqual(live); // the screen did not
  });

  it('a silent API: the price block at 5 s, the screen at 10 s, and the connection is dropped when the last of them has given up', async () => {
    vi.useFakeTimers();
    const { api, signal } = hangingApi();
    let screen: unknown = 'pending';
    void loadCatalogue(api).then(() => (screen = 'answered'), (e: unknown) => (screen = e));
    const block = loadPlans(api);
    expect(api.getPlans).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    expect((await block).source).toBe('bundled');
    expect(screen).toBe('pending');
    expect(signal()?.aborted).toBe(false); // the screen still waits for it
    await vi.advanceTimersByTimeAsync(CATALOGUE_TIMEOUT_MS - PRICE_BLOCK_TIMEOUT_MS);
    expect(screen).toMatchObject({ problem: { code: 'network_error' } });
    expect(signal()?.aborted).toBe(true);
  });

  it('a caller that comes after the price block gave up is not handed the overdue request: it asks again, and the first one still serves the screen', async () => {
    vi.useFakeTimers();
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const first = loadCatalogue(api);
    const block = loadPlans(api);
    await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS);
    await block;
    const answerOfFirst = release;
    const second = loadPlans(api); // the next page of the visitor
    expect(api.getPlans).toHaveBeenCalledTimes(2);
    answerOfFirst(live); // the request the screen waits for answers
    expect((await first).data).toEqual(live);
    release(live);
    expect((await second).source).toBe('live');
  });

  it('a limit shorter than the request\'s own can be set by the caller; a longer one is no use', async () => {
    vi.useFakeTimers();
    const { api } = hangingApi();
    let short: unknown = 'pending';
    void loadCatalogue(api, { timeoutMs: 2_000 }).then(() => (short = 'answered'), (e: unknown) => (short = e));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(short).toMatchObject({ problem: { code: 'network_error' } });
    const longer = hangingApi();
    let long: unknown = 'pending';
    void loadCatalogue(longer.api, { timeoutMs: 60_000 }).then(() => (long = 'answered'), (e: unknown) => (long = e));
    await vi.advanceTimersByTimeAsync(CATALOGUE_TIMEOUT_MS);
    expect(long).toMatchObject({ problem: { code: 'network_error' } });
  });
});
