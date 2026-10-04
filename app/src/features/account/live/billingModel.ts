import type { Currency, InstanceDto, MeDto, PlanDto, PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { findPlan, tierOf, upgradeOffer, type PlanOffer } from '@/features/plans/usePlans';

/* Plan and payment state shared by Start and Plan & invoices: one row per Nightscout instance (= subscription). */

export interface Row {
  sub: SubscriptionDto;
  instance: InstanceDto | null;
}

/** every instance of the account, oldest first (older backends: the single subscription of GET /me) */
export function rowsOf(me: MeDto | null | undefined): Row[] {
  if (!me) return [];
  const list = me.instances?.length ? me.instances : me.subscription ? [{ subscription: me.subscription, instance: me.instance }] : [];
  return list.filter((x) => x.subscription.status !== 'deleted').map((x) => ({ sub: x.subscription, instance: x.instance }));
}

/** access granted by GlucareHub (admin) and still running: no trial countdown, nothing to pay */
export const isGranted = (sub: SubscriptionDto) => !!sub.grant;

/** a free plan the customer has to replace with a paid one – not when GlucareHub granted the access */
export const isTrial = (sub: SubscriptionDto) => sub.plan.priceMinor === 0 && !isGranted(sub);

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

/** The price this subscription is already on, when the live catalog cell cannot be bought. */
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
 * Catalog charge for this subscription’s own interval (a yearly plan stays yearly),
 * or the monthly Standard price a trial would move to.
 * A paid plan whose cell is missing or not for sale keeps the price already on the subscription.
 */
export function monthlyPlan(sub: SubscriptionDto, catalog: PlansCatalogDto | undefined, _lang: string): PlanOffer | undefined {
  const items = catalog?.items;
  if (!isTrial(sub)) {
    const cur = moneyCurrency(sub.plan.currency);
    const period = sub.plan.interval === 'year' ? 'year' : 'month';
    const tier = tierOf(sub.plan);
    if (tier !== 'plus' && tier !== 'standard') return undefined;
    return findPlan(items, tier, period, cur) ?? snapshotOffer(sub, items?.find((p) => p.tier === tier), tier, period, cur);
  }
  return upgradeOffer(items, catalog?.suggestedCurrency ?? 'EUR');
}

/** end of the earliest running free trial of the account */
export function trialEndOf(rows: Row[]): string | null {
  const ends = rows.filter((r) => isTrial(r.sub) && r.sub.currentPeriodEnd && r.sub.status === 'active').map((r) => r.sub.currentPeriodEnd!);
  return ends.sort()[0] ?? null;
}

