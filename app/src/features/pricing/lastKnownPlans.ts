import type { PlansCatalogDto } from '@/api/types';
import { KNOWN_FEATURES } from '@/api/types';
import { screenFeatureDto } from '@/features/entitlements/screenCatalog';

/**
 * Last line of defence for the price block (P1): the catalogue the storefront shows when GET /v1/plans fails
 * AND nothing was cached yet (first visit while the API is down or rate-limited). Any successful fetch replaces it
 * and the page says the prices are the last known ones. It is a copy of the mock catalogue (app/src/api/mock/catalog.ts, the one default
 * catalogue of the repo): one row per module, prices in minor units. `lastKnownPlans.test.ts` fails when the two differ, so a change of the
 * default catalogue cannot leave the snapshot behind. The backend seed and the live catalogue are edited in the admin console and may
 * differ (which screens a plan has, whether Plus is on sale): the snapshot is only what is shown when nothing better is known.
 */
const base = ['backups', 'export', 'support'].map((key) => KNOWN_FEATURES.find((f) => f.key === key)!);
const screens = (keys: string[]) => keys.map(screenFeatureDto);
const everyScreen = ['today', 'journal', 'reports', 'meals', 'alerts', 'shifts', 'share', 'school', 'ice', 'therapy', 'meds', 'modes', 'sources', 'gear', 'integrations'];
const standardScreens = everyScreen.filter((k) => !['reports', 'meals', 'shifts'].includes(k));

export const LAST_KNOWN_PLANS: PlansCatalogDto = {
  suggestedCurrency: 'EUR',
  suggestedCountry: null,
  items: [
    { id: 'trial', name: 'Trial', description: '', tier: 'trial', intervals: [], sortOrder: 0, recommended: false, trialDays: 14, maxInstances: 1, features: [...base, ...screens(standardScreens)], prices: {} },
    {
      id: 'standard', name: 'Standard', description: '', tier: 'standard', intervals: ['month', 'year'], sortOrder: 10, recommended: true, trialDays: null, maxInstances: 1,
      features: [...base, ...screens(standardScreens)],
      prices: { month: { EUR: { priceMinor: 349, purchasable: true }, PLN: { priceMinor: 1499, purchasable: true } }, year: { EUR: { priceMinor: 3490, purchasable: true } } },
    },
    {
      id: 'plus', name: 'Plus', description: '', tier: 'plus', intervals: ['year'], sortOrder: 20, recommended: false, trialDays: null, maxInstances: 1,
      features: [...base, KNOWN_FEATURES.find((f) => f.key === 'aaps_build')!, ...screens(everyScreen)],
      prices: { year: { EUR: { priceMinor: 4990, purchasable: true }, PLN: { priceMinor: 19900, purchasable: true } } },
    },
  ],
};
