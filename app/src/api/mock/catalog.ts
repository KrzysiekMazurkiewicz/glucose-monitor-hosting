import type { LocalizedText, PaymentCapabilitiesDto, PaymentMethodType, PlanDto } from '../types';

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

/** the one built-in currency restriction of the backend (METHOD_CURRENCY_RESTRICTIONS): BLIK only in PLN */
export const METHOD_CURRENCY_RESTRICTIONS: Partial<Record<PaymentMethodType, readonly string[]>> = { blik: ['PLN'] };

/** currencies of the active plans, alphabetical (what the backend reads from `plans.active`) */
export const PLAN_CURRENCIES: string[] = [...new Set(BACKEND_PLANS.map((p) => p.currency))].sort();

/**
 * GET /v1/billing/capabilities: card + BLIK always, PayPal only when the server enables it (PAYPAL_ENABLED);
 * `currencies` = per method the currencies of the active plans, BLIK narrowed to PLN → `{card:[EUR,PLN], blik:[PLN]}`.
 * `blikAnyCurrency` (?mock=blik-any-currency) simulates a stale/cached answer that still lists BLIK for EUR: the checkout then answers 422
 * `currency_not_supported_for_method` although the UI offered the method.
 */
export function capabilities(flags: { blikRecurring: boolean; paypal: boolean; blikAnyCurrency?: boolean }): PaymentCapabilitiesDto {
  const methods: PaymentMethodType[] = flags.paypal ? ['card', 'blik', 'paypal'] : ['card', 'blik'];
  const currencies: Partial<Record<PaymentMethodType, string[]>> = {};
  for (const m of methods) {
    const allowed = flags.blikAnyCurrency && m === 'blik' ? undefined : METHOD_CURRENCY_RESTRICTIONS[m];
    currencies[m] = allowed ? PLAN_CURRENCIES.filter((c) => allowed.includes(c)) : [...PLAN_CURRENCIES];
  }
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
