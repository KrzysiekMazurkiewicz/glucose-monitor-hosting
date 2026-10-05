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
});
