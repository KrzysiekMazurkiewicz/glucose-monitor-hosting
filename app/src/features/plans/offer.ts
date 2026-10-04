import { KNOWN_FEATURES, type BillingPeriod, type Currency, type PlanDto, type PlanFeatureDto, type PlanPriceDto, type PlanTier, type PlansCatalogDto } from '@/api/types';

/** Currencies the contract allows. The switcher shows only those that have a positive price. */
export const ALL_CURRENCIES: readonly Currency[] = ['EUR', 'PLN', 'USD'];

/** Provider minimum (backend minCharge). A positive price below this is refused with 422 `too_small`. */
export const MIN_CHARGE: Record<Currency, number> = { EUR: 50, PLN: 200, USD: 50 };

/** Yearly suggestion: monthly × 12 × 0.8. Not a saved price until an admin applies it. */
export function yearlyHintMinor(monthMinor: number): number {
  return Math.round(monthMinor * 12 * 0.8);
}

/**
 * Id POST /v1/promo/check can resolve with `planId` alone when it is a legacy price id.
 * The public plan has no legacy id; these three are the seed's `legacy_id`s.
 * A cell without one (Plus) is checked as the catalog id together with interval and currency.
 */
const LEGACY_PRICE_IDS: Record<string, string> = {
  'standard|month|EUR': 'standard-month-eur',
  'standard|year|EUR': 'standard-year-eur',
  'standard|month|PLN': 'standard-month-pln',
};

export function promoPlanId(tier: PlanTier, interval: BillingPeriod, currency: Currency, catalogId: string): string {
  return LEGACY_PRICE_IDS[`${tier}|${interval}|${currency}`] ?? catalogId;
}

/**
 * First purchasable Standard cell for a trial upgrade.
 * Suggested currency first, then EUR, PLN, USD. A month before a year.
 */
export function upgradeOffer(plans: PlanDto[] | undefined, suggested: Currency = 'EUR'): PlanOffer | undefined {
  const currencies: Currency[] = [suggested, ...ALL_CURRENCIES.filter((c) => c !== suggested)];
  for (const period of ['month', 'year'] as const) {
    for (const c of currencies) {
      const offer = findPlan(plans, 'standard', period, c);
      if (offer) return offer;
    }
  }
  return undefined;
}

function cellOf(plan: PlanDto | undefined, interval: BillingPeriod, currency: Currency): PlanPriceDto | undefined {
  return plan?.prices?.[interval]?.[currency];
}

/** A listed positive price, including a cell the provider cannot charge yet. Missing or 0 stays undefined (never show 0). */
export function listedPrice(plan: PlanDto | undefined, interval: BillingPeriod, currency: Currency): number | undefined {
  const n = cellOf(plan, interval, currency)?.priceMinor;
  return n !== undefined && n > 0 ? n : undefined;
}

/** Positive price that can be bought (`purchasable === true`). */
export function priceOf(plan: PlanDto | undefined, interval: BillingPeriod, currency: Currency): number | undefined {
  const cell = cellOf(plan, interval, currency);
  if (!cell || cell.priceMinor <= 0 || cell.purchasable !== true) return undefined;
  return cell.priceMinor;
}

/** Listed price the customer cannot pay (`purchasable === false`). */
export function unpurchasablePrice(plan: PlanDto | undefined, interval: BillingPeriod, currency: Currency): number | undefined {
  const cell = cellOf(plan, interval, currency);
  if (!cell || cell.priceMinor <= 0 || cell.purchasable !== false) return undefined;
  return cell.priceMinor;
}

/**
 * German names for the catalogue features. The API has no `labelDe` (DE-1); unknown keys keep `labelEn`.
 * Polish and English stay on the feature object (`labelPl` / `labelEn`).
 */
export const FEATURE_LABEL_DE: Record<string, string> = {
  backups: 'Datensicherungen',
  export: 'Datenexport',
  support: 'Unterstützung',
  aaps_build: 'AAPS bauen',
};

export function featureLabel(f: { labelPl: string; labelEn: string; key?: string }, lang: string): string {
  if (lang.startsWith('de') && f.key) {
    const de = FEATURE_LABEL_DE[f.key];
    if (de) return de;
  }
  return lang.startsWith('pl') ? f.labelPl : f.labelEn;
}

export function labelForKey(plans: PlanDto[] | undefined, key: string, lang: string): string {
  for (const p of plans ?? []) {
    const f = p.features.find((x) => x.key === key);
    if (f) return featureLabel(f, lang);
  }
  // a key removed from every public plan still has a label (retained and end-of-period entitlements)
  const known = KNOWN_FEATURES.find((f) => f.key === key);
  return known ? featureLabel(known, lang) : key;
}

/**
 * Currency of the Plus yearly cell a Standard subscription can move to.
 * The subscription’s own currency first, then any other purchasable Plus year.
 */
export function plusYearCurrency(plans: PlanDto[] | undefined, preferred: Currency): Currency | undefined {
  if (findPlan(plans, 'plus', 'year', preferred)) return preferred;
  return ALL_CURRENCIES.find((c) => c !== preferred && !!findPlan(plans, 'plus', 'year', c));
}

export interface PlanOffer {
  plan: PlanDto;
  id: string;
  promoId: string;
  tier: PlanTier;
  priceMinor: number;
  currency: Currency;
  interval: 'day' | 'month' | 'year';
  intervalCount: number;
}

/** The sellable offer for a tier × period × currency. Undefined = not offered (do not show 0). Plus monthly is never an offer. */
export function findPlan(plans: PlanDto[] | undefined, tier: PlanTier, period: BillingPeriod, currency: Currency): PlanOffer | undefined {
  const plan = plans?.find((p) => p.tier === tier);
  if (!plan) return undefined;
  if (tier === 'trial') {
    return {
      plan,
      id: plan.id,
      promoId: plan.id,
      tier,
      priceMinor: 0,
      currency,
      interval: 'day',
      intervalCount: plan.trialDays ?? 14,
    };
  }
  if (tier === 'plus' && period === 'month') return undefined;
  const price = priceOf(plan, period, currency);
  if (price === undefined) return undefined;
  return {
    plan,
    id: plan.id,
    promoId: promoPlanId(tier, period, currency, plan.id),
    tier,
    priceMinor: price,
    currency,
    interval: period,
    intervalCount: 1,
  };
}

/** Plus is for sale only with a positive yearly price in this currency. A zero or missing cell is not a purchase. */
export function plusForSale(plans: PlanDto[] | undefined, currency: Currency): boolean {
  return findPlan(plans, 'plus', 'year', currency) !== undefined;
}

export function currenciesOf(plans: PlanDto[] | undefined): Currency[] {
  const set = new Set<Currency>();
  for (const p of plans ?? []) {
    for (const interval of ['month', 'year'] as const) {
      for (const c of ALL_CURRENCIES) {
        if (listedPrice(p, interval, c) !== undefined) set.add(c);
      }
    }
  }
  return ALL_CURRENCIES.filter((c) => set.has(c));
}

/**
 * Yearly saving vs 12 × monthly, in percent, only when both prices exist and the year is actually cheaper.
 * 0 means “do not show a saving”.
 */
export function yearSaving(plans: PlanDto[] | undefined, currency: Currency): number {
  let best = 0;
  for (const p of plans ?? []) {
    const month = priceOf(p, 'month', currency);
    const year = priceOf(p, 'year', currency);
    if (!month || !year) continue;
    const pct = Math.round((1 - year / (month * 12)) * 100);
    if (pct > best) best = pct;
  }
  return best;
}

/**
 * A positive price for `currency` in `period`.
 * When `tier` is standard or plus, only that plan counts. Trial (and a missing tier) looks at every paid plan.
 */
export function periodHasPrice(plans: PlanDto[] | undefined, period: BillingPeriod, currency: Currency, tier?: PlanTier): boolean {
  return (plans ?? []).some((p) => {
    if (p.tier === 'trial') return false;
    if (tier && tier !== 'trial' && p.tier !== tier) return false;
    return priceOf(p, period, currency) !== undefined;
  });
}

/**
 * Default currency from `suggestedCurrency` (openapi, camelCase).
 * Used only when the plan has an active price for it in the selected period. Otherwise EUR.
 * A currency the customer already picked (`touched`) is left alone.
 */
export function initialCurrency(
  suggested: Currency,
  plans: PlanDto[] | undefined,
  period: BillingPeriod,
  touched: boolean,
  current: Currency,
  tier?: PlanTier,
): Currency {
  if (touched) return current;
  if (periodHasPrice(plans, period, suggested, tier)) return suggested;
  return 'EUR';
}

/**
 * Another currency to offer when checkout fails because the payment provider
 * cannot charge the listed price (the catalogue cell exists; the operator does not).
 * EUR, then PLN, then USD — only a currency that has a purchasable price for this period.
 */
export function alternateCurrency(current: Currency, plans: PlanDto[] | undefined, period: BillingPeriod, tier?: PlanTier): Currency | null {
  for (const c of ['EUR', 'PLN', 'USD'] as const) {
    if (c === current) continue;
    if (periodHasPrice(plans, period, c, tier)) return c;
  }
  return null;
}

/**
 * 5xx from checkout, or 422 `price_not_purchasable`: the catalogue lists a price the provider will not charge.
 * 502 `payment_provider_error` is not a currency problem (provider down or misconfigured; its message says to retry later).
 */
export function providerCheckoutFailure(p: { status: number; code?: string }): boolean {
  if (p.code === 'payment_provider_error') return false;
  return p.status >= 500 || p.code === 'internal_error' || p.code === 'server_error';
}

export function currencyCheckoutFailure(p: { status: number; code?: string }): boolean {
  return p.code === 'price_not_purchasable' || providerCheckoutFailure(p);
}

export function paidOffered(catalog: PlansCatalogDto | undefined): boolean {
  if (!catalog) return true;
  return catalog.items.some((p) => p.tier !== 'trial' && (priceOf(p, 'month', 'EUR') || priceOf(p, 'month', 'PLN') || priceOf(p, 'month', 'USD') || priceOf(p, 'year', 'EUR') || priceOf(p, 'year', 'PLN') || priceOf(p, 'year', 'USD')));
}

export function tierOf(p: { tier?: PlanTier; priceMinor?: number; id?: string }): PlanTier {
  if (p.tier === 'trial' || p.tier === 'standard' || p.tier === 'plus') return p.tier;
  if (p.id === 'plus' || p.id?.startsWith('plus')) return 'plus';
  if (p.id?.startsWith('trial') || p.priceMinor === 0) return 'trial';
  return 'standard';
}

/**
 * Panel screens every plan (trial included) gets. They are not entitlements: nothing on the backend gates them,
 * so the comparison lists them as „in every plan” next to the plan modules from GET /v1/plans.
 * Keep in step with the working (not „soon”) items of the account menu.
 */
export const PANEL_FEATURES = ['nightscout', 'today', 'journal', 'reports', 'meals', 'alerts', 'school', 'therapy', 'sources', 'gear'] as const;

/** Union of feature keys in first-seen order (plans already sorted by sortOrder). */
export function featureRows(plans: PlanDto[]): PlanFeatureDto[] {
  const seen = new Map<string, PlanFeatureDto>();
  for (const p of plans) for (const f of p.features) if (!seen.has(f.key)) seen.set(f.key, f);
  return [...seen.values()];
}
