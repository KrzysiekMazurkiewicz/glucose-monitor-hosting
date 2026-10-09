import { AAPS_FEATURE_KEY, featureKeyForNav, isAlwaysNav, isOutsidePlan, isScreenFeatureKey, navKeyFromFeature } from './screenCatalog';

/**
 * One place that answers "does this subscription have this feature?".
 * Screen keys are `screen_<nav>`. Anything else (backups, aaps_build, …) is the key itself.
 * No plan id and no tier is named here.
 */

export interface FeaturePlan {
  id: string;
  name: string;
  tier?: string;
  sortOrder: number;
  features: readonly { key: string }[];
}

/** True when the catalogue actually publishes menu features. Older backends only list module keys. */
export function plansPublishScreens(plans: readonly { features: readonly { key: string }[] }[]): boolean {
  return plans.some((p) => p.features.some((f) => isScreenFeatureKey(f.key)));
}

export function screenAllowed(input: {
  navKey: string;
  entitlementKeys: readonly string[];
  plansPublishScreens: boolean;
}): boolean {
  // Data sources are outside the plan (owner's decision 9.10.2026): every subscription has them, whatever its keys
  if (isAlwaysNav(input.navKey) || isOutsidePlan(input.navKey)) return true;
  const key = featureKeyForNav(input.navKey);
  if (!key) return true;
  // `aaps_build` is already on the backend. `screen_*` is gated only once a plan publishes those keys.
  if (key === AAPS_FEATURE_KEY || input.plansPublishScreens) return input.entitlementKeys.includes(key);
  return true;
}

export function hasFeature(entitlementKeys: readonly string[], key: string, published: boolean): boolean {
  const nav = navKeyFromFeature(key);
  if (nav) return screenAllowed({ navKey: nav, entitlementKeys, plansPublishScreens: published });
  return entitlementKeys.includes(key);
}

/** Lowest plan (sortOrder, then id) whose feature list contains the key. The name on the badge. */
export function lowestPlanForFeature<T extends FeaturePlan>(plans: readonly T[], featureKey: string): T | undefined {
  return [...plans]
    .filter((p) => p.features.some((f) => f.key === featureKey))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))[0];
}
