import { NAV_GROUPS } from '@/features/dashboard/AccountNav';
import { screenFeatureDto, screenRows } from '@/features/entitlements/screenCatalog';
import type { BillingMode, Currency, LocalizedText, PaymentCapabilitiesDto, PaymentMethodInfoDto, PaymentMethodType, PlanDto, PlanFeatureDto, PlanTier, PlansCatalogDto } from '../types';
import { KNOWN_FEATURES, PAYMENT_METHOD_TYPES } from '../types';

/**
 * In-memory catalogue shaped like backend/src/seed.ts plus an active Plus yearly price,
 * so the storefront can show the three modules. Plus with price 0 or `active: false`
 * drops off GET /v1/plans (same rule as `publicPlanItems`).
 * Legacy price ids (`standard-month-eur`, …) still resolve for checkout and promo,
 * because openapi accepts them beside the catalog id.
 */

/**
 * Seed only. These screen keys start on the higher catalogue plan and not on trial or standard.
 * AAPS is `aaps_build`, added on that plan beside the module keys. The UI never reads this set.
 */
const SEED_HIGHER_ONLY = new Set(['reports', 'meals', 'shifts']);

const SCREEN_FEATURES: PlanFeatureDto[] = screenRows(NAV_GROUPS)
  .filter((r) => !r.locked && r.featureKey.startsWith('screen_'))
  .map((r) => screenFeatureDto(r.navKey));

export const FEATURE_CATALOG: readonly PlanFeatureDto[] = [...KNOWN_FEATURES, ...SCREEN_FEATURES];

const feature = (key: string): PlanFeatureDto => FEATURE_CATALOG.find((f) => f.key === key)!;
const BASE_FEATURES = ['backups', 'export', 'support'].map(feature);

function seedScreenFeatures(planId: string): PlanFeatureDto[] {
  const higher = planId === 'plus';
  return SCREEN_FEATURES.filter((f) => higher || !SEED_HIGHER_ONLY.has(f.key.slice('screen_'.length)));
}

export interface PriceCell {
  priceMinor: number;
  legacyId: string | null;
  /** false only when the payment provider cannot charge this cell */
  purchasable: boolean;
  /** plan_prices.stripe_price_id: set by stripe-sync-prices, cleared when the amount changes (optional: older saved mock catalogues lack it) */
  stripePriceId?: string | null;
  editedAt?: string | null;
}

export interface CatalogPlan {
  id: string;
  name: string;
  description: string;
  tier: PlanTier;
  active: boolean;
  recommended: boolean;
  sortOrder: number;
  intervals: ('month' | 'year')[];
  trialDays: number | null;
  maxInstances: number;
  features: PlanFeatureDto[];
  prices: {
    month?: Partial<Record<Currency, PriceCell>>;
    year?: Partial<Record<Currency, PriceCell>>;
  };
  subscribers: number;
  planVersion: number;
  editedAt: string | null;
}

const cell = (priceMinor: number, legacyId: string | null = null, stripePriceId: string | null = null): PriceCell => ({ priceMinor, legacyId, purchasable: true, stripePriceId, editedAt: null });

export const DEFAULT_CATALOG: CatalogPlan[] = [
  {
    id: 'trial',
    name: 'Trial',
    description: '',
    tier: 'trial',
    active: true,
    recommended: false,
    sortOrder: 0,
    intervals: [],
    trialDays: 14,
    maxInstances: 1,
    features: [...BASE_FEATURES, ...seedScreenFeatures('trial')],
    prices: {},
    subscribers: 1,
    planVersion: 1,
    editedAt: null,
  },
  {
    id: 'standard',
    name: 'Standard',
    description: '',
    tier: 'standard',
    active: true,
    recommended: true,
    sortOrder: 10,
    intervals: ['month', 'year'],
    trialDays: null,
    maxInstances: 1,
    features: [...BASE_FEATURES, ...seedScreenFeatures('standard')],
    prices: {
      month: { EUR: cell(349, 'standard-month-eur', 'price_mock_standard_month_eur'), PLN: cell(1499, 'standard-month-pln', 'price_mock_standard_month_pln') },
      year: { EUR: cell(3490, 'standard-year-eur', 'price_mock_standard_year_eur') },
    },
    subscribers: 4,
    planVersion: 1,
    editedAt: null,
  },
  {
    id: 'plus',
    name: 'Plus',
    description: '',
    tier: 'plus',
    active: true,
    recommended: false,
    sortOrder: 20,
    intervals: ['year'],
    trialDays: null,
    maxInstances: 1,
    features: [...BASE_FEATURES, feature('aaps_build'), ...seedScreenFeatures('plus')],
    prices: {
      year: { EUR: cell(4990), PLN: cell(19900) },
    },
    subscribers: 1,
    planVersion: 1,
    editedAt: null,
  },
];

export function cloneCatalog(plans: CatalogPlan[] = DEFAULT_CATALOG): CatalogPlan[] {
  return structuredClone(plans);
}

/** provider minimum (backend minCharge). A positive price below this is 422 `too_small`. 0 means “not for sale”. */
export const MIN_CHARGE: Record<Currency, number> = { EUR: 50, PLN: 200, USD: 50 };

/** yearly hint: monthly × 12 × 0.8. A suggestion only — never written unless an admin applies it. */
export function yearlyHintMinor(monthMinor: number): number {
  return Math.round(monthMinor * 12 * 0.8);
}

export interface ResolvedOffer {
  /** what GET /me shows as plan.id: the legacy price id when the cell has one, otherwise the catalog id */
  publicId: string;
  catalogId: string;
  legacyId: string | null;
  name: string;
  tier: PlanTier;
  priceMinor: number;
  currency: Currency;
  interval: 'day' | 'month' | 'year';
  intervalCount: number;
  maxInstances: number;
  features: PlanFeatureDto[];
  active: boolean;
  purchasable: boolean;
}

export type ResolveResult =
  | { kind: 'ok'; offer: ResolvedOffer }
  | { kind: 'plus_monthly' }
  | { kind: 'missing' };

/** Same rules as backend `resolveOffer` + `assertOrderable` (the caller maps the kind to 422 / 404). */
export function resolveOffer(
  plans: CatalogPlan[],
  input: { planId: string; interval?: string | null; currency?: string | null },
): ResolveResult {
  const id = input.planId;
  for (const plan of plans) {
    for (const interval of ['month', 'year'] as const) {
      const row = plan.prices[interval];
      if (!row) continue;
      for (const currency of ['EUR', 'PLN', 'USD'] as const) {
        const c = row[currency];
        if (c?.legacyId === id) {
          return {
            kind: 'ok',
            offer: offerFrom(plan, {
              publicId: id,
              legacyId: c.legacyId,
              priceMinor: c.priceMinor,
              purchasable: c.purchasable,
              currency,
              interval,
              intervalCount: 1,
            }),
          };
        }
      }
    }
  }
  if (id === 'trial-14d' || id === 'trial') {
    const plan = plans.find((p) => p.id === 'trial');
    if (!plan) return { kind: 'missing' };
    return {
      kind: 'ok',
      offer: offerFrom(plan, {
        publicId: id,
        legacyId: id === 'trial-14d' ? 'trial-14d' : null,
        priceMinor: 0,
        currency: 'EUR',
        interval: 'day',
        intervalCount: plan.trialDays ?? 14,
      }),
    };
  }
  const plan = plans.find((p) => p.id === id);
  if (!plan) return { kind: 'missing' };
  if (plan.tier === 'trial') {
    return {
      kind: 'ok',
      offer: offerFrom(plan, {
        publicId: plan.id,
        legacyId: null,
        priceMinor: 0,
        currency: 'EUR',
        interval: 'day',
        intervalCount: plan.trialDays ?? 14,
      }),
    };
  }
  const interval = input.interval ?? null;
  const currency = (input.currency ?? null) as Currency | null;
  if (plan.tier === 'plus' && interval === 'month') return { kind: 'plus_monthly' };
  if (interval !== 'month' && interval !== 'year') return { kind: 'missing' };
  if (currency !== 'EUR' && currency !== 'PLN' && currency !== 'USD') return { kind: 'missing' };
  const found = plan.prices[interval]?.[currency];
  if (!found) return { kind: 'missing' };
  return {
    kind: 'ok',
    offer: offerFrom(plan, {
      publicId: found.legacyId ?? plan.id,
      legacyId: found.legacyId,
      priceMinor: found.priceMinor,
      currency,
      interval,
      intervalCount: 1,
      purchasable: found.purchasable,
    }),
  };
}

function offerFrom(
  plan: CatalogPlan,
  o: { publicId: string; legacyId: string | null; priceMinor: number; currency: Currency; interval: ResolvedOffer['interval']; intervalCount: number; purchasable?: boolean },
): ResolvedOffer {
  return {
    publicId: o.publicId,
    catalogId: plan.id,
    legacyId: o.legacyId,
    name: plan.name,
    tier: plan.tier,
    priceMinor: o.priceMinor,
    currency: o.currency,
    interval: o.interval,
    intervalCount: o.intervalCount,
    maxInstances: plan.maxInstances,
    features: plan.features,
    active: plan.active,
    purchasable: o.purchasable !== false,
  };
}

/** GET /v1/plans items. Inactive plans and paid plans with no positive price are omitted. Cells with price 0 are omitted. */
export function publicItems(plans: CatalogPlan[], freeOnly = false): PlanDto[] {
  const items: PlanDto[] = [];
  for (const p of [...plans].sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id))) {
    if (!p.active) continue;
    if (freeOnly && p.tier !== 'trial') continue;
    const prices: PlanDto['prices'] = {};
    for (const interval of ['month', 'year'] as const) {
      const row = p.prices[interval];
      if (!row) continue;
      for (const currency of ['EUR', 'PLN', 'USD'] as const) {
        const c = row[currency];
        if (!c || c.priceMinor <= 0) continue;
        prices[interval] ??= {};
        prices[interval]![currency] = { priceMinor: c.priceMinor, purchasable: c.purchasable };
      }
    }
    const hasPrice = !!prices.month || !!prices.year;
    if (p.tier !== 'trial' && !hasPrice) continue;
    items.push({
      id: p.id,
      name: p.name,
      description: p.description,
      tier: p.tier,
      intervals: p.intervals,
      sortOrder: p.sortOrder,
      recommended: p.recommended,
      trialDays: p.tier === 'trial' ? p.trialDays : null,
      maxInstances: p.maxInstances,
      features: p.features.map((f) => ({ ...f })),
      prices,
    });
  }
  return items;
}

/** `suggestedCountry` stays null in the mock (no CF-IPCountry here): the landing then reads the browser language, or `?country=XX`. */
export function plansResponse(plans: CatalogPlan[], suggestedCurrency: Currency = 'EUR', freeOnly = false): PlansCatalogDto {
  return { suggestedCurrency, suggestedCountry: null, items: publicItems(plans, freeOnly) };
}

/** currencies of active paid cells, alphabetical — what payment-methods reads from the catalogue */
export function activePaidCurrencies(plans: CatalogPlan[]): string[] {
  const set = new Set<string>();
  for (const p of plans) {
    if (!p.active || p.tier === 'trial') continue;
    for (const interval of ['month', 'year'] as const) {
      const row = p.prices[interval];
      if (!row) continue;
      for (const currency of ['EUR', 'PLN', 'USD'] as const) {
        const c = row[currency];
        if (c && c.priceMinor > 0) set.add(currency);
      }
    }
  }
  return [...set].sort();
}

/** default catalogue currencies (EUR, PLN). Admin edits do not rewrite this list — same as the previous constant. */
export const PLAN_CURRENCIES: string[] = activePaidCurrencies(DEFAULT_CATALOG);

/**
 * legacy helper used by the seed: resolve a price id against the default catalogue. A bare catalogue id (`plus`, `standard`) resolves
 * to that plan's first interval in EUR, so `seedCustomer(db, { planId: 'plus' })` really seeds Plus (with Dyżury in the plan) and a
 * Plus grant really adds its screens, instead of silently falling back to the standard plan.
 */
export function planById(id: string): ResolvedOffer | undefined {
  const r = resolveOffer(DEFAULT_CATALOG, { planId: id });
  if (r.kind === 'ok') return r.offer;
  const plan = DEFAULT_CATALOG.find((p) => p.id === id);
  const interval = plan?.intervals[0];
  if (!plan || !interval) return undefined;
  const byInterval = resolveOffer(DEFAULT_CATALOG, { planId: id, interval, currency: 'EUR' });
  return byInterval.kind === 'ok' ? byInterval.offer : undefined;
}

/** built-in currency restrictions of the backend (METHOD_CURRENCY_RESTRICTIONS): BLIK and P24 only PLN, SEPA Direct Debit only EUR */
export const METHOD_CURRENCY_RESTRICTIONS: Partial<Record<PaymentMethodType, readonly string[]>> = { blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] };

interface MethodFlags {
  blikRecurring: boolean;
  paypal: boolean;
  blikAnyCurrency?: boolean;
  /** ?mock=no-methods: the operator enabled no payment method at all (PAYMENT_METHODS empty) */
  noMethods?: boolean;
}

/** methods enabled by the server config, in the backend order (`card, blik, paypal, p24, sepa_debit`); default PAYMENT_METHODS=card,blik,p24,sepa_debit, PayPal via PAYPAL_ENABLED */
export function enabledMethods(flags: MethodFlags): PaymentMethodType[] {
  if (flags.noMethods) return [];
  return PAYMENT_METHOD_TYPES.filter((m) => m !== 'paypal' || flags.paypal);
}

function methodCurrencyList(method: PaymentMethodType, flags: MethodFlags): string[] {
  const allowed = flags.blikAnyCurrency && method === 'blik' ? undefined : METHOD_CURRENCY_RESTRICTIONS[method];
  return allowed ? PLAN_CURRENCIES.filter((c) => allowed.includes(c)) : [...PLAN_CURRENCIES];
}

/** billing mode of a method (backend methodMode): card, PayPal, SEPA recurring; P24 always manual_renewal; BLIK recurring only with BLIK_RECURRING_ENABLED and in PLN */
export function methodMode(method: PaymentMethodType, flags: Pick<MethodFlags, 'blikRecurring'>, currency?: string): BillingMode {
  if (method === 'blik') return flags.blikRecurring && (currency === undefined || currency === 'PLN') ? 'recurring' : 'manual_renewal';
  if (method === 'p24') return 'manual_renewal';
  return 'recurring';
}

/**
 * GET /v1/payment-methods[?currency=EUR]: `{items:[{method,currencies,recurring,manualRenewal}]}`. With `currency` only methods accepting it (and the mode for that currency);
 * a method with no currency at all is not listed. `blikAnyCurrency` (?mock=blik-any-currency) simulates a stale cached answer that still lists BLIK for EUR:
 * the checkout then answers 422 `currency_not_supported_for_method` although the UI offered the method.
 */
export function paymentMethods(flags: MethodFlags, currency?: string): PaymentMethodInfoDto[] {
  const items = enabledMethods(flags).map((method) => {
    const currencies = methodCurrencyList(method, flags);
    const mode = methodMode(method, flags, currency ?? (currencies.length === 1 ? currencies[0] : undefined));
    return { method, currencies, recurring: mode === 'recurring', manualRenewal: mode === 'manual_renewal' };
  });
  return items.filter((i) => i.currencies.length > 0 && (!currency || i.currencies.includes(currency)));
}

/**
 * GET /v1/billing/capabilities: the enabled methods, `currencies` per method (same source as /v1/payment-methods), `blikMode`, `reminderDays`.
 */
export function capabilities(flags: MethodFlags): PaymentCapabilitiesDto {
  const methods = enabledMethods(flags);
  const currencies: Partial<Record<PaymentMethodType, string[]>> = {};
  for (const m of methods) currencies[m] = methodCurrencyList(m, flags);
  return {
    methods,
    currencies,
    blikMode: flags.blikRecurring ? 'recurring' : 'manual_renewal',
    reminderDays: [7, 3, 1],
  };
}

export const RESERVED_SUBDOMAINS = ['admin', 'test', 'demo', 'anna', 'www', 'status', 'app', 'api', 'mail', 'nightscout', 'krzysiek'];

export const INCIDENTS: { id: string; daysAgo: number; status: 'monitoring' | 'resolved'; title: LocalizedText; body: LocalizedText }[] = [
  {
    id: 'inc-3',
    daysAgo: 2,
    status: 'monitoring',
    title: { en: 'Delayed e-mails', pl: 'Opóźnione e-maile', de: 'Verzögerte E-Mails' },
    body: {
      en: 'Our e-mail provider is delivering messages with delays. Reminders may arrive late.',
      pl: 'Dostawca poczty dostarcza wiadomości z opóźnieniem. Przypomnienia mogą dotrzeć później.',
      de: 'Unser E-Mail-Anbieter stellt Nachrichten verzögert zu. Erinnerungen können verspätet eintreffen.',
    },
  },
  {
    id: 'inc-2',
    daysAgo: 9,
    status: 'resolved',
    title: { en: 'One instance host restarted', pl: 'Restart jednego hosta instancji', de: 'Neustart eines Instanz-Hosts' },
    body: {
      en: 'A maintenance restart made 3 instances unavailable for 4 minutes. Resolved.',
      pl: 'Restart serwisowy wyłączył 3 instancje na 4 minuty. Rozwiązane.',
      de: 'Ein Wartungsneustart machte 3 Instanzen für 4 Minuten nicht erreichbar. Behoben.',
    },
  },
  {
    id: 'inc-1',
    daysAgo: 21,
    status: 'resolved',
    title: { en: 'Slow dashboard', pl: 'Wolny panel klienta', de: 'Langsames Kundenportal' },
    body: {
      en: 'The customer dashboard was slow for 25 minutes because of a database migration. Resolved.',
      pl: 'Panel klienta działał wolno przez 25 minut z powodu migracji bazy danych. Rozwiązane.',
      de: 'Das Kundenportal war wegen einer Datenbankmigration 25 Minuten lang langsam. Behoben.',
    },
  },
];
