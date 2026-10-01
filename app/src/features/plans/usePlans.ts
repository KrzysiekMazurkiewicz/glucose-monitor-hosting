import { useCallback } from 'react';
import { useApi } from '@/api/context';
import type { BillingMode, BillingPeriod, Currency, PaymentCapabilitiesDto, PaymentMethodInfoDto, PaymentMethodType, PlanDto, PlanTier, ProblemDetails } from '@/api/types';
import { useAsync } from '@/lib/async';

/**
 * The backend lists one plan per tier × period × currency (GET /v1/plans). The UI groups them into tiers for the
 * pricing cards. Feature bullets are UI copy (the backend has none) and deliberately contain no retention/backup numbers.
 */
export type FeatureCode = 'f_inst1' | 'f_ssl' | 'f_alerts' | 'f_sources' | 'f_support_c' | 'f_backups' | 'f_export' | 'f_support_e';

export interface UiPlan {
  tier: PlanTier;
  popular: boolean;
  features: FeatureCode[];
  /** trial length in days (from the `interval: day` plan), null for paid tiers */
  trialDays: number | null;
  /** every backend plan of this tier */
  plans: PlanDto[];
}

const FEATURES: Record<PlanTier, FeatureCode[]> = {
  trial: ['f_inst1', 'f_ssl', 'f_alerts', 'f_sources', 'f_support_c'],
  standard: ['f_inst1', 'f_ssl', 'f_alerts', 'f_sources', 'f_backups', 'f_export', 'f_support_e'],
};

export function tierOf(p: Pick<PlanDto, 'priceMinor'>): PlanTier {
  return p.priceMinor === 0 ? 'trial' : 'standard';
}

export function groupPlans(plans: PlanDto[]): UiPlan[] {
  const out: UiPlan[] = [];
  for (const tier of ['trial', 'standard'] as const) {
    const list = plans.filter((p) => tierOf(p) === tier);
    if (!list.length) continue;
    const trial = tier === 'trial' ? list.find((p) => p.interval === 'day') : undefined;
    out.push({ tier, popular: tier === 'standard', features: FEATURES[tier], trialDays: trial ? trial.intervalCount : null, plans: list });
  }
  return out;
}

/** the backend plan for a tier, period and currency (trial ignores both); undefined = not offered in that combination */
export function findPlan(plans: PlanDto[] | undefined, tier: PlanTier, period: BillingPeriod, currency: Currency): PlanDto | undefined {
  if (!plans) return undefined;
  if (tier === 'trial') return plans.find((p) => tierOf(p) === 'trial');
  return plans.find((p) => tierOf(p) === 'standard' && p.interval === period && p.intervalCount === 1 && p.currency === currency);
}

/** the period actually on offer: yearly falls back to monthly where the backend has no yearly plan for the currency */
export function effectivePeriod(plans: PlanDto[] | undefined, currency: Currency, period: BillingPeriod): BillingPeriod {
  return period === 'year' && plans && !findPlan(plans, 'standard', 'year', currency) ? 'month' : period;
}

export function currenciesOf(plans: PlanDto[] | undefined): Currency[] {
  const set = new Set<Currency>();
  for (const p of plans ?? []) if (p.currency === 'EUR' || p.currency === 'PLN') set.add(p.currency);
  return (['EUR', 'PLN'] as const).filter((c) => set.has(c));
}

/** yearly saving in percent vs. 12 × monthly (0 when not comparable) */
export function yearSaving(plans: PlanDto[] | undefined, currency: Currency): number {
  const m = findPlan(plans, 'standard', 'month', currency);
  const y = findPlan(plans, 'standard', 'year', currency);
  return m && y && m.priceMinor > 0 ? Math.round((1 - y.priceMinor / (m.priceMinor * 12)) * 100) : 0;
}

export function usePlans() {
  const api = useApi();
  return useAsync((signal) => api.getPlans({ signal }), [api]);
}

export function usePaymentCapabilities() {
  const api = useApi();
  return useAsync((signal) => api.getPaymentCapabilities({ signal }), [api]);
}

/** reminder e-mail days for manual-renewal methods (GET /v1/billing/capabilities `reminderDays`); [7,3,1] until the answer arrives */
export function reminderDaysOf(caps: PaymentCapabilitiesDto | undefined): number[] {
  return caps?.reminderDays?.length ? caps.reminderDays : [7, 3, 1];
}

/**
 * The payment methods of the order / pay dialog, straight from GET /v1/payment-methods – nothing is hard-coded.
 *  - `offered` = `?currency=<plan currency>`: the methods that accept that currency, with the billing mode FOR that currency. Reloaded whenever the currency changes.
 *  - `all` = the unfiltered list: only used to explain why a method is missing ("BLIK is not offered for plans in EUR (available in: PLN)").
 * `status` follows `offered`; a failed `all` just means no explanations.
 */
export type OfferedMethods =
  | { status: 'loading'; data: undefined; error: undefined }
  | { status: 'success'; data: PaymentMethodInfoDto[]; error: undefined }
  | { status: 'error'; data: PaymentMethodInfoDto[] | undefined; error: ProblemDetails };

export function usePaymentMethods(currency: string | undefined) {
  const api = useApi();
  // the answer is tagged with the currency it was loaded for: after a currency change the old list is never shown for the new currency,
  // while a plain reload (same currency) keeps the current list on screen instead of flashing an empty one
  const raw = useAsync(
    (signal) => (currency ? api.getPaymentMethods(currency, { signal }).then((items) => ({ currency, items })) : Promise.resolve({ currency, items: [] as PaymentMethodInfoDto[] })),
    [api, currency],
  );
  const all = useAsync((signal) => api.getPaymentMethods(undefined, { signal }), [api]);
  const fresh = raw.data && raw.data.currency === currency ? raw.data.items : undefined;
  // `loading` only while there is nothing to show for THIS currency; a reload of the same currency keeps the list on screen
  const offered: OfferedMethods = raw.status === 'error' ? { status: 'error', data: fresh, error: raw.error } : fresh ? { status: 'success', data: fresh, error: undefined } : { status: 'loading', data: undefined, error: undefined };
  const reloadOffered = raw.reload;
  const reloadAll = all.reload;
  const reload = useCallback(() => {
    reloadOffered();
    reloadAll();
  }, [reloadOffered, reloadAll]);
  return { offered, all, reload };
}

/** method ids in the order the server sent them */
export function methodIds(list: PaymentMethodInfoDto[] | undefined): PaymentMethodType[] {
  return (list ?? []).map((m) => m.method);
}

export function findMethod(list: PaymentMethodInfoDto[] | undefined, method: PaymentMethodType): PaymentMethodInfoDto | undefined {
  return list?.find((m) => m.method === method);
}

/** the chosen method when it is still on the list, otherwise the first one the server offers (never a guess: undefined for an empty list) */
export function effectiveMethod(list: PaymentMethodInfoDto[] | undefined, wanted: PaymentMethodType | undefined): PaymentMethodType | undefined {
  if (!list?.length) return undefined;
  return wanted && list.some((m) => m.method === wanted) ? wanted : list[0]?.method;
}

/** 'recurring' (the provider renews) or 'manual_renewal' (one-off payment + reminders) */
export function modeOf(info: PaymentMethodInfoDto | undefined): BillingMode | undefined {
  if (!info) return undefined;
  return info.recurring ? 'recurring' : 'manual_renewal';
}

/** methods the server enables in general but that do not accept this currency (→ an explanatory note, e.g. BLIK with a EUR plan) */
export function methodsBlockedFor(all: PaymentMethodInfoDto[] | undefined, offered: PaymentMethodInfoDto[] | undefined, currency: string): PaymentMethodInfoDto[] {
  if (!all || !offered) return [];
  return all.filter((m) => !m.currencies.includes(currency) && !offered.some((o) => o.method === m.method));
}
