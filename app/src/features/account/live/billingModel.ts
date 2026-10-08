import { accessOf, deriveAccess } from '@/api/access';
import type { Currency, InstanceDto, MeDto, PlanDto, PlanTier, PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { findPlan, tierOf, upgradeOffer, type PlanOffer } from '@/features/plans/usePlans';

/* Plan and payment state shared by Start and Plan & invoices: one row per Nightscout instance (= subscription). */

export interface Row {
  sub: SubscriptionDto;
  instance: InstanceDto | null;
}

/**
 * The subscription as it applies to ONE person. A grant limited to some instances (`grant.instanceIds`) does not cover the other people of
 * the same subscription: for them the grant is dropped, so every screen shows their normal billing state.
 */
export function personSub(sub: SubscriptionDto, instance: InstanceDto | null | undefined): SubscriptionDto {
  const ids = sub.grant?.instanceIds;
  if (!sub.grant || !ids || !instance || ids.includes(instance.id)) return sub;
  const without = { ...sub, grant: null };
  return { ...without, access: deriveAccess(without) };
}

/** GET /me with one subscription replaced by a fresher copy (the answer of cancel / resume), in `subscription` and in `instances[]` */
export function withSubscription(me: MeDto, s: SubscriptionDto): MeDto {
  return {
    ...me,
    subscription: !me.subscription || me.subscription.id === s.id ? s : me.subscription,
    ...(me.instances ? { instances: me.instances.map((x) => (x.subscription.id === s.id ? { ...x, subscription: s } : x)) } : {}),
  };
}

/** every instance of the account, oldest first (older backends: the single subscription of GET /me) */
export function rowsOf(me: MeDto | null | undefined): Row[] {
  if (!me) return [];
  const list = me.instances?.length ? me.instances : me.subscription ? [{ subscription: me.subscription, instance: me.instance }] : [];
  return list.filter((x) => x.subscription.status !== 'deleted').map((x) => ({ sub: personSub(x.subscription, x.instance), instance: x.instance }));
}

/* Every screen reads the plan state from `access` (the server's single source of truth), never from `grant` / `plan.priceMinor` / `status` on its own. */

/** access granted by GlucareHub (admin) and still running: no trial countdown, nothing to pay */
export const isGranted = (sub: SubscriptionDto) => accessOf(sub).source === 'grant';

/** a free plan the customer has to replace with a paid one – not when GlucareHub granted the access */
export const isTrial = (sub: SubscriptionDto) => sub.plan.priceMinor === 0 && !isGranted(sub);

/** the tier shown to the customer: a grant shows the plan it gives (Hosting = standard), not the free trial it sits on */
export function shownTier(sub: SubscriptionDto): PlanTier {
  const a = accessOf(sub);
  return a.source === 'grant' ? a.tier : tierOf(sub.plan);
}

/**
 * an automatic renewal that ended at the payment provider (an expired card after the provider gave up, a cancelled renewal): "Pay and resume"
 * opens a new checkout of the same subscription (POST /v1/me/renew), because the provider's payment portal cannot restart it
 */
export const renewalEnded = (sub: SubscriptionDto) => sub.billingMode === 'recurring' && sub.providerSubscriptionEnded === true;

/** what the customer can do about the payment of one instance; `renew` = pay ahead (manual renewal), opens the same dialog as `pay` */
export type RowAction = 'upgrade' | 'pay' | 'resume' | 'renew' | null;

export function actionOf(sub: SubscriptionDto, paidOffered: boolean): RowAction {
  if (sub.suspensionReason === 'admin' || sub.status === 'deleted' || sub.status === 'pending') return null;
  if (isGranted(sub) && sub.status === 'active') return null;
  if (sub.deletionScheduled && sub.status !== 'suspended') return null;
  if (isTrial(sub)) return paidOffered && ['active', 'past_due', 'suspended'].includes(sub.status) ? 'upgrade' : null;
  if (sub.status === 'past_due') return 'pay';
  if (sub.status === 'suspended') return 'resume';
  if (sub.status === 'active' && sub.billingMode === 'manual_renewal') return 'renew';
  return null;
}

/** Currency of the Standard cell a trial would move to. Suggested first, then any purchasable month, then a year. */
export function upgradeCurrency(_lang: string, catalog: PlansCatalogDto | undefined): Currency {
  return upgradeOffer(catalog?.items, catalog?.suggestedCurrency ?? 'EUR')?.currency ?? catalog?.suggestedCurrency ?? 'EUR';
}

function moneyCurrency(code: string): Currency {
  return code === 'PLN' || code === 'USD' ? code : 'EUR';
}

/** The price this subscription is already on (locked at purchase). */
function snapshotOffer(sub: SubscriptionDto, plan: PlanDto | undefined, tier: 'standard' | 'plus', period: 'month' | 'year', currency: Currency): PlanOffer | undefined {
  if (sub.plan.priceMinor <= 0) return undefined;
  const holder: PlanDto = plan ?? {
    id: tier, name: tier, description: '', tier, intervals: [period], sortOrder: 0, recommended: false, trialDays: null, features: [], prices: {},
  };
  return {
    plan: holder,
    id: holder.id,
    promoId: sub.plan.id,
    tier,
    priceMinor: sub.plan.priceMinor,
    currency,
    interval: period,
    intervalCount: sub.plan.intervalCount || 1,
  };
}

/**
 * The charge for this subscription’s own interval (a yearly plan stays yearly): the price it is locked on, falling back to the catalog
 * cell only when the subscription carries none; for a trial, the monthly Standard price it would move to.
 */
export function monthlyPlan(sub: SubscriptionDto, catalog: PlansCatalogDto | undefined, _lang: string): PlanOffer | undefined {
  const items = catalog?.items;
  if (!isTrial(sub)) {
    const cur = moneyCurrency(sub.plan.currency);
    const period = sub.plan.interval === 'year' ? 'year' : 'month';
    const tier = tierOf(sub.plan);
    if (tier !== 'plus' && tier !== 'standard') return undefined;
    // the price this customer is on (locked at purchase), not today's catalog price; the catalog only when the subscription carries no price
    return snapshotOffer(sub, items?.find((p) => p.tier === tier), tier, period, cur) ?? findPlan(items, tier, period, cur);
  }
  return upgradeOffer(items, catalog?.suggestedCurrency ?? 'EUR');
}

/** end of the earliest running free trial of the account (from `access.until`, so a granted person never shows a countdown) */
export function trialEndOf(rows: Row[]): string | null {
  const ends = rows
    .filter((r) => isTrial(r.sub) && r.sub.status === 'active')
    .map((r) => accessOf(r.sub).until ?? r.sub.currentPeriodEnd)
    .filter((x): x is string => !!x);
  return ends.sort()[0] ?? null;
}

