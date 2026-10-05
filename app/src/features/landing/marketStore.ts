import { useSyncExternalStore } from 'react';
import { local } from '@/lib/storage';
import { clearCountryHint, knownCountryHint } from './countryHint';
import { normalizeMarketKey } from './market';

/**
 * What the market of the page is made of, in two tiny external stores, so the landing sections, the price block, the migration page
 * and the footer disclaimer of the app shell agree for the same visitor without a provider:
 *  - the visitor's explicit country choice (the "Prices for" selector, or `?country=XX` in the URL for demos and tests), kept in
 *    localStorage (`gh-country`) like the language;
 *  - the API's country hint (`GET /v1/country/hint`, from CF-IPCountry or Accept-Language), kept in memory here; `<MarketHint />` loads it
 *    and `countryHint.ts` keeps the answer for five minutes in sessionStorage, which is where a fresh page load starts from.
 * Nothing here is sent to the API.
 */
export const COUNTRY_KEY = 'gh-country';

let override: string | null | undefined;
/** undefined = not read from the hint cache yet */
let suggested: string | null | undefined;
const listeners = new Set<() => void>();

function read(): string | null {
  if (override !== undefined) return override;
  let fromUrl: string | null = null;
  try {
    fromUrl = normalizeMarketKey(new URLSearchParams(window.location.search).get('country'));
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
    override = normalizeMarketKey(local()?.getItem(COUNTRY_KEY));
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
  override = normalizeMarketKey(country);
  try {
    if (override) local()?.setItem(COUNTRY_KEY, override);
    else local()?.removeItem(COUNTRY_KEY);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

/** the API's hint; before the first answer, what the five-minute hint cache still knows (nothing: no hint) */
export function getSuggestedCountry(): string | null {
  if (suggested === undefined) suggested = normalizeMarketKey(knownCountryHint());
  return suggested;
}

export function setSuggestedCountry(country: string | null | undefined): void {
  const next = normalizeMarketKey(country);
  if (next === getSuggestedCountry()) return;
  suggested = next;
  listeners.forEach((l) => l());
}

/** tests reset the stores between cases */
export function resetMarketStore(): void {
  override = undefined;
  suggested = undefined;
  clearCountryHint();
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
