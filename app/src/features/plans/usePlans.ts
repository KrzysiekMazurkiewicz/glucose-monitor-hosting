import { useApi } from '@/api/context';
import type { BillingPeriod, Currency, PaymentCapabilitiesDto, PaymentMethodType, PlanDto, PlanTier } from '@/api/types';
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

/** currencies a method is accepted in, from GET /v1/billing/capabilities `currencies`; undefined = the server did not say (older backend) */
export function currenciesFor(caps: PaymentCapabilitiesDto | undefined, method: PaymentMethodType): string[] | undefined {
  return caps?.currencies?.[method];
}

/** true when the capabilities allow the method for that currency (a method without a `currencies` entry is not restricted client-side) */
export function methodSupportsCurrency(caps: PaymentCapabilitiesDto | undefined, method: PaymentMethodType, currency: string): boolean {
  const list = currenciesFor(caps, method);
  return list === undefined || list.includes(currency);
}

/**
 * Methods on offer for a plan currency, from GET /v1/billing/capabilities: `methods` filtered by `currencies[method]` (card {EUR,PLN}, BLIK {PLN}, …).
 * Nothing is hard-coded: the server decides which currency a method supports. Until the capabilities are loaded (or when they failed) only `card`
 * is offered – the safe default (a wrong guess would end in 422 `currency_not_supported_for_method`).
 */
export function methodsFor(caps: PaymentCapabilitiesDto | undefined, currency: string): PaymentMethodType[] {
  if (!caps) return ['card'];
  return caps.methods.filter((m) => methodSupportsCurrency(caps, m, currency));
}

/** methods the server offers in general but not for this currency (→ an explanatory note, e.g. BLIK with a EUR plan) */
export function methodsBlockedFor(caps: PaymentCapabilitiesDto | undefined, currency: string): PaymentMethodType[] {
  if (!caps) return [];
  return caps.methods.filter((m) => !methodSupportsCurrency(caps, m, currency));
}

export function hasMethod(caps: PaymentCapabilitiesDto | undefined, m: PaymentMethodType): boolean {
  return !!caps?.methods.includes(m);
}

/** BLIK billing mode the backend announces (recurring | manual_renewal); manual_renewal is the safe default */
export function blikModeOf(caps: PaymentCapabilitiesDto | undefined): 'recurring' | 'manual_renewal' {
  return caps?.blikMode ?? 'manual_renewal';
}
