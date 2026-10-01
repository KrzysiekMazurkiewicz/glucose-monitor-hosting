import { PAYMENT_METHOD_TYPES } from '../types';
import type { BillingMode, LocalizedText, PaymentCapabilitiesDto, PaymentMethodInfoDto, PaymentMethodType, PlanDto } from '../types';

/** Mirrors backend/src/seed.ts DEFAULT_PLANS (one plan per period × currency; there is no PLN yearly plan, no `plus`, no USD). */
export const BACKEND_PLANS: PlanDto[] = [
  { id: 'trial-14d', name: 'Trial 14 dni', priceMinor: 0, currency: 'EUR', interval: 'day', intervalCount: 14, maxInstances: 1 },
  { id: 'standard-month-eur', name: 'Standard', priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, maxInstances: 1 },
  { id: 'standard-year-eur', name: 'Standard (rok)', priceMinor: 3490, currency: 'EUR', interval: 'year', intervalCount: 1, maxInstances: 1 },
  { id: 'standard-month-pln', name: 'Standard', priceMinor: 1499, currency: 'PLN', interval: 'month', intervalCount: 1, maxInstances: 1 },
];

export function planById(id: string): PlanDto | undefined {
  return BACKEND_PLANS.find((p) => p.id === id);
}

/** built-in currency restrictions of the backend (METHOD_CURRENCY_RESTRICTIONS in src/services/payment-methods.ts): BLIK and P24 only PLN, SEPA Direct Debit only EUR */
export const METHOD_CURRENCY_RESTRICTIONS: Partial<Record<PaymentMethodType, readonly string[]>> = { blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] };

/** currencies of the active plans, alphabetical (what the backend reads from `plans.active`) */
export const PLAN_CURRENCIES: string[] = [...new Set(BACKEND_PLANS.map((p) => p.currency))].sort();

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
