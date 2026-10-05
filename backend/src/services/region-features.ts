/**
 * The region gate of a feature (see `domain/region-rules.ts`): a person whose data lives in a region that does not offer the feature cannot
 * use it, whatever the plan says. Not a plan matter: nothing here mentions a plan, and the answer is never "upgrade".
 * Used twice for AAPS: as a hook over the whole `/v1/me/aaps*` route group, and where a service resolves its person.
 */
import type { Queryable } from '../db.js';
import { featureEnabled, type GatedFeature } from '../domain/region-rules.js';
import { ProblemError } from './errors.js';

/** 403 `feature_not_in_region`: the region that holds the person's data does not offer `feature`. Nothing is created or changed. */
export function assertFeatureInRegion(region: string, feature: GatedFeature): void {
  if (featureEnabled(region, feature)) return;
  throw new ProblemError(403, 'feature_not_in_region', 'This feature is not available in the region where the data of this person is stored', { feature, region });
}

/**
 * The gate of a route group. With `subscriptionId` that person decides; a subscription that is not on the account decides nothing here
 * (the handler answers 404 as it always did, so the gate tells nothing about other accounts). Without it the account passes when at least
 * one of its people is in a region that offers the feature; an account without people has nothing to gate.
 * People are the live subscriptions that have an instance, the same set the account screens use.
 */
export async function assertRegionFeature(q: Queryable, accountId: string, feature: GatedFeature, subscriptionId?: string): Promise<void> {
  const people = (await q.query(
    `SELECT i.data_region FROM subscriptions s
       JOIN instances i ON i.subscription_id = s.id AND i.account_id = s.account_id AND i.status <> 'deleted'
      WHERE s.account_id=$1 AND s.status <> 'deleted' AND NOT (s.status = 'scheduled_deletion' AND s.deletion_reason = 'gdpr')${subscriptionId ? ' AND s.id=$2' : ''}
      ORDER BY s.created_at DESC, s.id DESC`,
    subscriptionId ? [accountId, subscriptionId] : [accountId],
  )).rows as { data_region: string }[];
  if (people.length === 0 || people.some((p) => featureEnabled(p.data_region, feature))) return;
  assertFeatureInRegion(people[0]!.data_region, feature);
}
