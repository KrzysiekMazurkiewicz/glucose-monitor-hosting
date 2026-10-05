import { useEffect } from 'react';
import { useApi } from '@/api/context';
import { loadCountryHint } from './countryHint';
import { setSuggestedCountry } from './marketStore';

/**
 * Brings the API's country hint (`GET /v1/country/hint`) into the market store for the whole app shell, so that the footer disclaimer and
 * every page agree with the landing page about the visitor's market. `loadCountryHint` keeps the answer for five minutes (memory and
 * sessionStorage), so the shell asks the API once per visit, not once per page. A failed or unavailable answer changes nothing: the market
 * then falls back to the language, as before, and the page says nothing about it.
 */
export function MarketHint() {
  const api = useApi();
  useEffect(() => {
    let live = true;
    void loadCountryHint(api).then((country) => {
      if (live) setSuggestedCountry(country);
    });
    return () => {
      live = false;
    };
  }, [api]);
  return null;
}
