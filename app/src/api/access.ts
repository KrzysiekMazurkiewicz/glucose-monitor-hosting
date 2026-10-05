import type { AccessDto, SubscriptionDto } from './types';
import { tierOf } from '@/features/plans/offer';

/**
 * The plan state of one person. The server sends it as `subscription.access` (openapi Access); an older backend or a hand-made
 * subscription does not, so the same rule runs here: a grant wins, then a free plan is a trial, a paid plan is paid, kept features are
 * `retained`, anything else is `none`. Keep this in step with backend `accessOf` (src/services/plans.ts).
 */
export function deriveAccess(sub: Pick<SubscriptionDto, 'status' | 'plan' | 'grant' | 'entitlements' | 'currentPeriodEnd'>): AccessDto {
  const features = [...sub.entitlements]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((e) => ({ key: e.key, enabled: true, reason: e.source }));
  const live = sub.status === 'active' || sub.status === 'past_due';
  const tier = tierOf(sub.plan);
  if (sub.grant) return { source: 'grant', tier: sub.grant.plan === 'plus' ? 'plus' : 'standard', until: sub.grant.until, features };
  if (live && sub.plan.priceMinor === 0) return { source: 'trial', tier: 'trial', until: sub.currentPeriodEnd, features };
  if (live && sub.plan.priceMinor > 0) return { source: 'paid', tier, until: sub.currentPeriodEnd, features };
  if (sub.entitlements.some((e) => e.source === 'retained') && !sub.entitlements.some((e) => e.source === 'plan')) {
    return { source: 'retained', tier, until: sub.currentPeriodEnd, features };
  }
  return { source: 'none', tier, until: null, features };
}

/** the server's `access` when it is there, otherwise the local derivation */
export const accessOf = (sub: SubscriptionDto): AccessDto => sub.access ?? deriveAccess(sub);

/** a subscription with `access` recomputed from its other fields (mocks and local edits of grant / status) */
export const withAccess = (sub: SubscriptionDto): SubscriptionDto => ({ ...sub, access: deriveAccess(sub) });
