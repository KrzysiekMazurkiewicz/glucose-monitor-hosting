import type { MeDto, SubscriptionDto } from '@/api/types';
import { rowsOf } from '@/features/account/live/billingModel';
import { usePlans } from '@/features/plans/usePlans';
import { hasFeature as hasKey, lowestPlanForFeature, plansPublishScreens, screenAllowed } from './access';
import { featureHiddenByRegion } from './regionAccess';
import { featureKeyForNav, hasFreePart } from './screenCatalog';

const keysOf = (sub: SubscriptionDto) => sub.entitlements?.map((e) => e.key) ?? [];

/**
 * Menu and screen access per PERSON (AUD-025): the keys of each person come from GET /v1/me `instances[].subscription.entitlements` (the
 * subscription rows, not the live plan table), so a newer person on a smaller plan does not lock a screen an older person has. A screen is open
 * when any person of the account has it; the screen then lists only the people who have it (`personAllows`, see ScreenGate), and `?i=` of a
 * person without it shows the upgrade prompt. An account with no person yet (an order in progress) reads `me.subscription`, as before.
 * A screen with a free part (Notifications) is open even when nobody has it (owner's decision 9.10.2026); `personAllows` still says whose plan has
 * its paid part. The catalogue is used only to name the cheapest plan that currently includes a missing feature.
 * `screen(...).hiddenByRegion` is a different question: the region of the account's people does not offer the feature at all
 * (`InstanceDto.regionFeatures`, see regionAccess.ts). The menu then leaves the row out and the screen shows RegionUnavailable, never an upgrade.
 */
export function useEntitlements(me: MeDto | null | undefined) {
  const plans = usePlans();
  const items = plans.data?.items ?? [];
  const published = plansPublishScreens(items);
  const people = rowsOf(me).filter((r) => r.instance);
  const perPerson = people.length ? people.map((r) => keysOf(r.sub)) : [me?.subscription ? keysOf(me.subscription) : []];
  const keys = [...new Set(perPerson.flat())];
  const pending = me === undefined || (plans.status === 'loading' && !plans.data);
  const opens = (entitlementKeys: readonly string[], navKey: string) => screenAllowed({ navKey, entitlementKeys, plansPublishScreens: published });
  return {
    pending,
    published,
    keys,
    hasFeature: (key: string) => (pending ? true : perPerson.some((k) => hasKey(k, key, published))),
    /** whether the plan of this person (subscription id) has the screen; a subscription that is not a person of the account has nothing */
    personAllows: (subscriptionId: string, navKey: string) => {
      const row = people.find((r) => r.sub.id === subscriptionId);
      return pending || (!!row && opens(keysOf(row.sub), navKey));
    },
    screen: (navKey: string) => {
      const featureKey = featureKeyForNav(navKey);
      const plan = featureKey ? lowestPlanForFeature(items, featureKey) ?? null : null;
      const allowed = pending || hasFreePart(navKey) || perPerson.some((k) => opens(k, navKey));
      return { allowed, pending, featureKey: featureKey ?? '', plan, hiddenByRegion: !!featureKey && featureHiddenByRegion(me, featureKey) };
    },
  };
}
