import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { PlansCatalogDto } from '@/api/types';
import { LAST_KNOWN_PLANS } from './lastKnownPlans';
import { PLANS_CACHE_KEY, PLANS_TTL_MS, clearCachedPlans, isFresh, loadPlans, readCachedPlans, writeCachedPlans } from './plansCache';

const live: PlansCatalogDto = { suggestedCurrency: 'PLN', suggestedCountry: 'PL', items: [{ ...LAST_KNOWN_PLANS.items[1]!, name: 'Standard (live)' }] };
const problem = new ApiError(makeProblem('rate_limited', 429, 'Too many requests'));

beforeEach(() => {
  window.localStorage.clear();
  clearCachedPlans();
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
    window.localStorage.setItem(PLANS_CACHE_KEY, JSON.stringify({ at: 0, data: { suggestedCurrency: 'EUR', items: [{ ...LAST_KNOWN_PLANS.items[1]!, tier: 'gold' }] } }));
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
