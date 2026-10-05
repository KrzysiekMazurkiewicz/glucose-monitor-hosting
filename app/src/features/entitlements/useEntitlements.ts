import { useApi } from '@/api/context';
import type { MeDto } from '@/api/types';
import { usePlans } from '@/features/plans/usePlans';
import { useAsync } from '@/lib/async';
import { hasFeature as hasKey, lowestPlanForFeature, plansPublishScreens, screenAllowed } from './access';
import { featureHiddenByRegion } from './regionAccess';
import { featureKeyForNav } from './screenCatalog';

/**
 * Menu access comes from GET /v1/me/subscription `entitlements[]` (the subscription row,
 * not the live plan table). The catalogue is used only to name the cheapest plan that
 * currently includes a missing feature. Until the backend lists `screen_*` in `features`,
 * the mock fills that array.
 * `screen(...).hiddenByRegion` is a different question: the region of the account's people does not offer the feature at all
 * (`InstanceDto.regionFeatures`, see regionAccess.ts). The menu then leaves the row out and the screen shows RegionUnavailable, never an upgrade.
 */
export function useEntitlements(me: MeDto | null | undefined) {
  const api = useApi();
  const plans = usePlans();
  const subId = me?.subscription?.id;
  const sub = useAsync(
    (signal) => (subId ? api.getSubscription({ signal, subscriptionId: subId }) : Promise.resolve(null)),
    [api, subId ?? ''],
  );
  const items = plans.data?.items ?? [];
  const published = plansPublishScreens(items);
  const keys = sub.data?.entitlements?.map((e) => e.key)
    ?? (sub.status === 'error' ? me?.subscription?.entitlements?.map((e) => e.key) ?? [] : []);
  const pending = me === undefined
    || (plans.status === 'loading' && !plans.data)
    || (!!subId && sub.status === 'loading' && !sub.data);
  return {
    pending,
    published,
    keys,
    hasFeature: (key: string) => (pending ? true : hasKey(keys, key, published)),
    screen: (navKey: string) => {
      const featureKey = featureKeyForNav(navKey);
      const plan = featureKey ? lowestPlanForFeature(items, featureKey) ?? null : null;
      const allowed = pending || screenAllowed({ navKey, entitlementKeys: keys, plansPublishScreens: published });
      return { allowed, pending, featureKey: featureKey ?? '', plan, hiddenByRegion: !!featureKey && featureHiddenByRegion(me, featureKey) };
    },
  };
}
