import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import type { GlucoApi } from '@/api/ports';
import type { CountryHintDto } from '@/api/types';
import { COUNTRY_HINT_KEY, COUNTRY_HINT_TTL_MS, clearCountryHint, knownCountryHint, loadCountryHint } from './countryHint';

const T0 = Date.UTC(2026, 9, 5, 12, 0, 0);

/** an API whose `GET /v1/country/hint` answers what `respond` says (a throw is a failed request) */
function fakeApi(respond: () => unknown | Promise<unknown>) {
  return { getCountryHint: vi.fn(async () => (await respond()) as CountryHintDto) };
}
const answer = (country: unknown, source: unknown = 'ip') => ({ country, source });
const stored = () => window.sessionStorage.getItem(COUNTRY_HINT_KEY);

beforeEach(() => {
  window.sessionStorage.clear();
  clearCountryHint();
});
afterEach(() => {
  vi.restoreAllMocks();
  clearCountryHint();
});

describe('the country hint of the app shell (GET /v1/country/hint, kept for five minutes)', () => {
  it('asks the API once and remembers the answer for five minutes, in memory and in sessionStorage', async () => {
    const api = fakeApi(() => answer('DE'));
    expect(await loadCountryHint(api, () => T0)).toBe('DE');
    expect(JSON.parse(stored() ?? 'null')).toEqual({ country: 'DE', at: T0 });
    expect(await loadCountryHint(api, () => T0 + COUNTRY_HINT_TTL_MS - 1)).toBe('DE');
    expect(api.getCountryHint).toHaveBeenCalledTimes(1);
    expect(await loadCountryHint(api, () => T0 + COUNTRY_HINT_TTL_MS)).toBe('DE'); // the five minutes are over: it asks again
    expect(api.getCountryHint).toHaveBeenCalledTimes(2);
  });

  it('a page load with only the tab\'s sessionStorage left (the memory is gone) still knows the hint, until it is five minutes old', async () => {
    await loadCountryHint(fakeApi(() => answer('GB')), () => T0);
    vi.resetModules();
    const reloaded = await import('./countryHint');
    expect(reloaded.knownCountryHint(T0 + 60_000)).toBe('GB');
    expect(reloaded.knownCountryHint(T0 + COUNTRY_HINT_TTL_MS + 1)).toBeUndefined();
  });

  it('"no hint" is an answer too: it is remembered and not asked again within the five minutes', async () => {
    const api = fakeApi(() => answer(null, null));
    expect(await loadCountryHint(api, () => T0)).toBeNull();
    expect(knownCountryHint(T0 + 1000)).toBeNull();
    expect(await loadCountryHint(api, () => T0 + 1000)).toBeNull();
    expect(api.getCountryHint).toHaveBeenCalledTimes(1);
  });

  it('everybody who asks while the request runs shares it; the request of another api is never reused', async () => {
    let release!: (value: unknown) => void;
    const api = fakeApi(() => new Promise((resolve) => (release = resolve)));
    const first = loadCountryHint(api, () => T0);
    const second = loadCountryHint(api, () => T0);
    expect(api.getCountryHint).toHaveBeenCalledTimes(1);
    const other = fakeApi(() => answer('PL'));
    const third = loadCountryHint(other, () => T0);
    expect(other.getCountryHint).toHaveBeenCalledTimes(1);
    release(answer('DE'));
    expect(await first).toBe('DE');
    expect(await second).toBe('DE');
    expect(await third).toBe('PL');
  });

  it('no answer (a failed request, a 429, a throw before any promise) is no hint and is not remembered: the next page asks again', async () => {
    const rejecting = fakeApi(() => {
      throw new ApiError(makeProblem('rate_limited', 429, 'Too many requests'));
    });
    const throwing = {
      getCountryHint: vi.fn(() => {
        throw new Error('no network layer');
      }),
    } as unknown as Pick<GlucoApi, 'getCountryHint'>;
    expect(await loadCountryHint(rejecting, () => T0)).toBeNull();
    expect(await loadCountryHint(throwing, () => T0)).toBeNull();
    expect(stored()).toBeNull();
    expect(knownCountryHint(T0)).toBeUndefined();
    expect(await loadCountryHint(fakeApi(() => answer('FR')), () => T0 + 1000)).toBe('FR');
  });

  it('a body of the wrong shape is no answer; a code that is no country is no hint (but an answer); UK is read as GB, as the backend does', async () => {
    for (const bad of [null, 'DE', 5, {}, { country: 5 }, { country: ['DE'] }]) {
      clearCountryHint();
      expect(await loadCountryHint(fakeApi(() => bad), () => T0), JSON.stringify(bad)).toBeNull();
      expect(stored(), JSON.stringify(bad)).toBeNull();
    }
    clearCountryHint();
    expect(await loadCountryHint(fakeApi(() => answer('ZZ')), () => T0)).toBeNull();
    expect(knownCountryHint(T0)).toBeNull(); // it was an answer: nothing more to ask for five minutes
    clearCountryHint();
    expect(await loadCountryHint(fakeApi(() => answer(' uk ')), () => T0)).toBe('GB');
  });

  it('a stored entry of another shape, older than five minutes or from the future is nothing, never an error', () => {
    const put = (value: unknown) => window.sessionStorage.setItem(COUNTRY_HINT_KEY, typeof value === 'string' ? value : JSON.stringify(value));
    for (const entry of ['not json', { country: 'PL' }, { country: 5, at: T0 }, { country: 'PL', at: T0 - COUNTRY_HINT_TTL_MS }, { country: 'PL', at: T0 + 60_000 }]) {
      clearCountryHint();
      put(entry);
      expect(knownCountryHint(T0), JSON.stringify(entry)).toBeUndefined();
    }
    clearCountryHint();
    put({ country: 'pl', at: T0 - 1000 });
    expect(knownCountryHint(T0)).toBe('PL');
  });

  it('storage that throws only costs the persistence: the hint still comes from the API and from memory', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    const api = fakeApi(() => answer('DE'));
    expect(await loadCountryHint(api, () => T0)).toBe('DE');
    expect(await loadCountryHint(api, () => T0 + 1000)).toBe('DE');
    expect(api.getCountryHint).toHaveBeenCalledTimes(1);
  });
});
