import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '@/api/context';
import { ApiError, makeProblem } from '@/api/problem';
import type { GlucoApi } from '@/api/ports';
import type { PlansCatalogDto } from '@/api/types';
import { LAST_KNOWN_PLANS } from '@/features/pricing/lastKnownPlans';
import { CATALOGUE_TIMEOUT_MS, PRICE_BLOCK_TIMEOUT_MS, PLANS_TTL_MS, clearCachedPlans, writeCachedPlans } from '@/features/pricing/plansCache';
import { usePlans } from './usePlans';

const live: PlansCatalogDto = { suggestedCurrency: 'PLN', items: [{ ...LAST_KNOWN_PLANS.items[1]!, name: 'Standard (live)' }] };
const wrapper = (api: Pick<GlucoApi, 'getPlans'>) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <ApiProvider api={api as GlucoApi} mode="mock">
        {children}
      </ApiProvider>
    );
  };

beforeEach(() => {
  window.localStorage.clear();
  clearCachedPlans();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('usePlans (the order, billing and panel screens) reads GET /v1/plans through the shared catalogue cache', () => {
  it('every part of a page that asks shares one request, and a visit within five minutes needs none', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue(live) };
    const parts = renderHook(() => [usePlans(), usePlans(), usePlans()], { wrapper: wrapper(api) });
    await waitFor(() => expect(parts.result.current.every((p) => p.status === 'success')).toBe(true));
    expect(api.getPlans).toHaveBeenCalledTimes(1);
    expect(parts.result.current[2]!.data).toEqual(live);
    parts.unmount();
    const next = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    await waitFor(() => expect(next.result.current.status).toBe('success'));
    expect(api.getPlans).toHaveBeenCalledTimes(1); // the cache answered
    expect(next.result.current.data).toEqual(live);
  });

  it('a failure is an error here, never the last known prices of the public price block (not the stale cache, not the bundled snapshot)', async () => {
    writeCachedPlans(live, Date.now() - 10 * PLANS_TTL_MS); // an old good catalogue, which the price block would show as "last known"
    const api = { getPlans: vi.fn().mockRejectedValue(new ApiError(makeProblem('rate_limited', 429, 'Too many requests'))) };
    const { result } = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.code).toBe('rate_limited');
    expect(result.current.data).toBeUndefined();
  });

  it('an answer that is no catalogue is an error, not rendered and not cached', async () => {
    const api = { getPlans: vi.fn().mockResolvedValue({ suggestedCurrency: 'EUR', items: [{ id: 'standard' }] }) };
    const { result } = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.data).toBeUndefined();
    const again = renderHook(() => usePlans(), { wrapper: wrapper({ getPlans: vi.fn().mockResolvedValue(live) }) });
    await waitFor(() => expect(again.result.current.status).toBe('success')); // nothing was cached from the odd answer: this one asks the API
  });

  it('an API that never answers is a network error after the 10 s limit, not "loading" for ever; the retry asks again and recovers', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let answer: PlansCatalogDto | null = null;
    const api = { getPlans: vi.fn(() => (answer ? Promise.resolve(answer) : new Promise<PlansCatalogDto>(() => undefined))) };
    const { result } = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    expect(result.current.status).toBe('loading');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CATALOGUE_TIMEOUT_MS - 1);
    });
    expect(result.current.status).toBe('loading'); // the limit of the price block (5 s) is long past, and these screens wait on
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error?.code).toBe('network_error');
    answer = live;
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.status).toBe('success'));
    expect(api.getPlans).toHaveBeenCalledTimes(2);
    expect(result.current.data).toEqual(live);
  });

  it('an API that answers late – after the price block would have given up, before the 10 s limit – still gets its prices shown: slow, not down', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let release: (c: PlansCatalogDto) => void = () => undefined;
    const api = { getPlans: vi.fn(() => new Promise<PlansCatalogDto>((resolve) => { release = resolve; })) };
    const { result } = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRICE_BLOCK_TIMEOUT_MS + 1_000);
    });
    expect(result.current.status).toBe('loading');
    await act(async () => release(live));
    await waitFor(() => expect(result.current.status).toBe('success'));
    expect(result.current.data).toEqual(live);
    expect(api.getPlans).toHaveBeenCalledTimes(1);
  });

  it('a retry after a success asks the API again even while the cache is fresh (reload is a retry, not a re-read)', async () => {
    const api = { getPlans: vi.fn().mockResolvedValueOnce(live).mockResolvedValueOnce({ ...live, suggestedCurrency: 'EUR' }) };
    const { result } = renderHook(() => usePlans(), { wrapper: wrapper(api) });
    await waitFor(() => expect(result.current.status).toBe('success'));
    expect(result.current.data?.suggestedCurrency).toBe('PLN');
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data?.suggestedCurrency).toBe('EUR'));
    expect(api.getPlans).toHaveBeenCalledTimes(2);
  });
});
