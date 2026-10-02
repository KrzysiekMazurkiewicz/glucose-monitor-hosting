import type { Currency, InstanceDto, MeDto, PlanDto, SubscriptionDto } from '@/api/types';
import { findPlan } from '@/features/plans/usePlans';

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

/** access granted by GlucoHost (admin) and still running: no trial countdown, nothing to pay */
export const isGranted = (sub: SubscriptionDto) => !!sub.grant;

/** a free plan the customer has to replace with a paid one – not when GlucoHost granted the access */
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

/** currency the customer pays a new plan in: PLN for Polish, otherwise EUR – the other one when the first has no paid plan */
export function upgradeCurrency(lang: string, plans: PlanDto[] | undefined): Currency {
  const first: Currency = lang.startsWith('pl') ? 'PLN' : 'EUR';
  const other: Currency = first === 'PLN' ? 'EUR' : 'PLN';
  if (!plans || findPlan(plans, 'standard', 'month', first)) return first;
  return findPlan(plans, 'standard', 'month', other) ? other : first;
}

/** monthly price of the plan an instance pays (or would pay after the trial) */
export function monthlyPlan(sub: SubscriptionDto, plans: PlanDto[] | undefined, lang: string): PlanDto | undefined {
  if (!isTrial(sub)) {
    const cur: Currency = sub.plan.currency === 'PLN' ? 'PLN' : 'EUR';
    return findPlan(plans, 'standard', 'month', cur) ?? plans?.find((p) => p.id === sub.plan.id);
  }
  return findPlan(plans, 'standard', 'month', upgradeCurrency(lang, plans));
}

/** end of the earliest running free trial of the account */
export function trialEndOf(rows: Row[]): string | null {
  const ends = rows.filter((r) => isTrial(r.sub) && r.sub.currentPeriodEnd && r.sub.status === 'active').map((r) => r.sub.currentPeriodEnd!);
  return ends.sort()[0] ?? null;
}

