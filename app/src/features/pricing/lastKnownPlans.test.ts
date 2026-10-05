import { describe, expect, it } from 'vitest';
import { makeApi } from '@/test/render';
import { LAST_KNOWN_PLANS } from './lastKnownPlans';
import { isPlansCatalog } from './plansCache';

describe('bundled price snapshot (what the storefront shows when the API is down and nothing is cached)', () => {
  it('equals the default (mock) catalogue: same plans, tiers, trial days, features and prices – a change of the catalogue cannot leave the snapshot behind', async () => {
    const catalog = await makeApi().getPlans({});
    expect(LAST_KNOWN_PLANS.items).toEqual(catalog.items);
    expect(LAST_KNOWN_PLANS.suggestedCurrency).toBe(catalog.suggestedCurrency);
  });

  it('has the shape the price cards read', () => {
    expect(isPlansCatalog(LAST_KNOWN_PLANS)).toBe(true);
  });
});
