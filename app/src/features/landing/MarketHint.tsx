import { useEffect } from 'react';
import { useCachedPlans } from '@/features/pricing/plansCache';
import { setSuggestedCountry } from './marketStore';

/**
 * Brings the API's country hint (`suggestedCountry` of GET /v1/plans) into the market store for the whole app shell, so that the footer
 * disclaimer and every page agree with the landing page about the visitor's market. It reads the shared 5-minute plans cache, so it
 * costs a request only when the cache is empty or stale (and then the landing page's price block shares the same answer).
 * A failed or unavailable answer changes nothing: the market then falls back to the language, as before.
 */
export function MarketHint() {
  const catalog = useCachedPlans();
  const source = catalog.result?.source;
  const hint = catalog.result?.data.suggestedCountry;
  useEffect(() => {
    // the bundled snapshot is no answer of the API: it must not erase a hint the cache still knows
    if (source && source !== 'bundled') setSuggestedCountry(hint ?? null);
  }, [source, hint]);
  return null;
}
