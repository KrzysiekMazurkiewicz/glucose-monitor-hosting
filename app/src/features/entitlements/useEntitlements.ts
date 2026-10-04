import type { MeDto } from '@/api/types';
import { usePlans } from '@/features/plans/usePlans';
import { hasFeature as hasKey, lowestPlanForFeature, plansPublishScreens, screenAllowed } from './access';
import { screenFeatureKey } from './screenCatalog';

/**
 * Subscription entitlements (the snapshot taken at purchase) plus the live catalogue,
 * used only to name the cheapest plan that currently includes a missing feature.
 */
export function useEntitlements(me: MeDto | null | undefined) {
  const plans = usePlans();
  const items = plans.data?.items ?? [];
  const published = plansPublishScreens(items);
  const keys = me?.subscription?.entitlements?.map((e) => e.key) ?? [];
  const pending = me === undefined || (plans.status === 'loading' && !plans.data);
  return {
    pending,
    published,
    keys,
    hasFeature: (key: string) => (pending ? true : hasKey(keys, key, published)),
    screen: (navKey: string) => {
      const featureKey = screenFeatureKey(navKey);
      const plan = lowestPlanForFeature(items, featureKey) ?? null;
      const allowed = pending || screenAllowed({ navKey, entitlementKeys: keys, plansPublishScreens: published });
      return { allowed, pending, featureKey, plan };
    },
  };
}
