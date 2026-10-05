import type { InstanceDto, MeDto } from '@/api/types';
import { rowsOf } from '@/features/account/live/billingModel';

/**
 * What the region that holds a person's data offers (`InstanceDto.regionFeatures`, decided by the server). Not a plan matter, so it is kept apart
 * from `access.ts`: a feature the region does not offer is not shown at all (no greyed row, no "upgrade"), and its routes answer 403
 * `feature_not_in_region`. A missing field or flag means "offered": an older backend does not send it and gates nothing.
 */

/** Whether the region of this person offers the feature. */
export function regionOffers(instance: Pick<InstanceDto, 'regionFeatures'> | null | undefined, featureKey: string): boolean {
  return instance?.regionFeatures?.[featureKey] !== false;
}

/**
 * True when the account has people and none of them is in a region that offers the feature. One person that is in such a region is enough to
 * keep the screen: the screen itself then leaves out the people it cannot serve (see `regionOffers`).
 */
export function featureHiddenByRegion(me: MeDto | null | undefined, featureKey: string): boolean {
  const people = rowsOf(me).filter((r) => r.instance);
  return people.length > 0 && people.every((r) => !regionOffers(r.instance, featureKey));
}
