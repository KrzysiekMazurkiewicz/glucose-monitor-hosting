import { useSyncExternalStore } from 'react';
import { readCachedPlans } from '@/features/pricing/plansCache';
import { local } from '@/lib/storage';
import { normalizeCountry } from './market';

/**
 * What the market of the page is made of, in two tiny external stores, so the landing sections, the price block, the migration page
 * and the footer disclaimer of the app shell agree for the same visitor without a provider:
 *  - the visitor's explicit country choice (the "Prices for" selector, or `?country=XX` in the URL for demos and tests), kept in
 *    localStorage (`gh-country`) like the language;
 *  - the API's country hint (`suggestedCountry` of GET /v1/plans, from CF-IPCountry), kept in memory only (it is re-read from the plans
 *    cache and refreshed by `<MarketHint />`).
 * Nothing here is sent to the API.
 */
export const COUNTRY_KEY = 'gh-country';

let override: string | null | undefined;
/** undefined = not read from the plans cache yet */
let suggested: string | null | undefined;
const listeners = new Set<() => void>();

function read(): string | null {
  if (override !== undefined) return override;
  let fromUrl: string | null = null;
  try {
    fromUrl = normalizeCountry(new URLSearchParams(window.location.search).get('country'));
  } catch {
    /* no window */
  }
  if (fromUrl) {
    override = fromUrl;
    try {
      local()?.setItem(COUNTRY_KEY, fromUrl);
    } catch {
      /* ignore */
    }
    return fromUrl;
  }
  try {
    override = normalizeCountry(local()?.getItem(COUNTRY_KEY));
  } catch {
    // storage that answers with an error is no choice: the footer of every page reads this, so it must never take the page down
    override = null;
  }
  return override;
}

export function getCountryOverride(): string | null {
  return read();
}

export function setCountryOverride(country: string | null): void {
  override = normalizeCountry(country);
  try {
    if (override) local()?.setItem(COUNTRY_KEY, override);
    else local()?.removeItem(COUNTRY_KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

/** the API's hint; before the first answer, whatever the plans cache last knew (any age: it is only a hint) */
export function getSuggestedCountry(): string | null {
  if (suggested === undefined) suggested = normalizeCountry(readCachedPlans()?.data.suggestedCountry);
  return suggested;
}

export function setSuggestedCountry(country: string | null | undefined): void {
  const next = normalizeCountry(country);
  if (next === getSuggestedCountry()) return;
  suggested = next;
  listeners.forEach((l) => l());
}

/** tests reset the stores between cases */
export function resetMarketStore(): void {
  override = undefined;
  suggested = undefined;
  try {
    local()?.removeItem(COUNTRY_KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function useCountryOverride(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

export function useSuggestedCountry(): string | null {
  return useSyncExternalStore(subscribe, getSuggestedCountry, () => null);
}
