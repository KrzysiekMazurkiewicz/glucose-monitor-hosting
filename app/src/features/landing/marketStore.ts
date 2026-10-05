import { useSyncExternalStore } from 'react';
import { local } from '@/lib/storage';
import { normalizeCountry } from './market';

/**
 * The visitor's explicit country choice (the "Prices for" selector, or `?country=XX` in the URL for demos and tests).
 * One tiny external store so the landing sections, the price block and the footer disclaimer agree without a provider.
 * Stored in localStorage (`gh-country`), like the language. Nothing is sent to the API.
 */
export const COUNTRY_KEY = 'gh-country';

let override: string | null | undefined;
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
  override = normalizeCountry(local()?.getItem(COUNTRY_KEY));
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

/** tests reset the store between cases */
export function resetCountryOverride(): void {
  override = undefined;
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
