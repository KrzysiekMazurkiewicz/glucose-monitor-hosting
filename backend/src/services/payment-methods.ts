import type { Ctx } from '../ctx.js';
import type { BillingMode, PaymentMethod } from '../ports.js';
import { ProblemError } from './errors.js';

/**
 * Katalog metod płatności: które waluty obsługuje każda metoda (ograniczenia wbudowane w kod) i domyślny tryb rozliczania.
 * Które metody są WŁĄCZONE, mówi config (`PAYMENT_METHODS`, `PAYPAL_ENABLED`); tryb można nadpisać w configu (`paypal:manual_renewal`).
 * Nic z tego nie jest potwierdzone na prawdziwym koncie Stripe (patrz docs/PAYMENT-METHODS.md).
 */
export const METHOD_CURRENCY_RESTRICTIONS: Partial<Record<PaymentMethod, readonly string[]>> = { blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] };
const DEFAULT_MODE: Record<PaymentMethod, BillingMode> = { card: 'recurring', paypal: 'recurring', sepa_debit: 'recurring', blik: 'manual_renewal', p24: 'manual_renewal' };

/** Tryb testowy (FREE_PLAN_ONLY_TEST_MODE): płatności wyłączone => brak metod. */
export const availableMethods = (ctx: Ctx): PaymentMethod[] => (ctx.config.freePlanOnlyTestMode ? [] : ctx.config.paymentMethods.map((e) => e.method));

/** Tryb rozliczania metody. BLIK jest recurring tylko przy BLIK_RECURRING_ENABLED=true i w PLN (waluta nieznana => decyduje flaga); inne: config, a bez niego domyślny. */
export function methodMode(ctx: Ctx, method: PaymentMethod, currency?: string): BillingMode {
  if (method === 'blik') return ctx.config.blikRecurringEnabled && (currency === undefined || currency === 'PLN') ? 'recurring' : 'manual_renewal';
  return ctx.config.paymentMethods.find((e) => e.method === method)?.mode ?? DEFAULT_MODE[method];
}

/** 422 `method_not_available`: metoda znana (enum), ale nie włączona w configu. */
export function assertMethodAvailable(ctx: Ctx, method: PaymentMethod): void {
  if (!availableMethods(ctx).includes(method)) throw new ProblemError(422, 'method_not_available', `Payment method ${method} is not available`, { method });
}

/** 422 `currency_not_supported_for_method`: metoda dostępna, ale nie dla waluty planu (BLIK/P24 tylko PLN, SEPA tylko EUR). */
export function assertCurrencySupported(method: PaymentMethod, currency: string): void {
  const allowed = METHOD_CURRENCY_RESTRICTIONS[method];
  if (allowed && !allowed.includes(currency))
    throw new ProblemError(422, 'currency_not_supported_for_method', `Payment method ${method} does not support ${currency} (allowed: ${allowed.join(', ')})`, { method, currency, allowedCurrencies: [...allowed] });
}

export async function activePlanCurrencies(ctx: Ctx): Promise<string[]> {
  return (await ctx.db.query(
    `SELECT DISTINCT pp.currency FROM plan_prices pp JOIN plans p ON p.id=pp.plan_id
      WHERE p.is_active AND pp.price_minor > 0 ORDER BY pp.currency`,
  )).rows.map((r) => r.currency as string);
}

/** Waluty metody = waluty aktywnych planów zawężone ograniczeniem metody. */
export const methodCurrencies = (method: PaymentMethod, planCurrencies: string[]): string[] => {
  const allowed = METHOD_CURRENCY_RESTRICTIONS[method];
  return allowed ? planCurrencies.filter((c) => allowed.includes(c)) : [...planCurrencies];
};

/** GET /v1/payment-methods[?currency=EUR]: dostępne metody z walutami i trybem. `currency` filtruje do metod obsługujących tę walutę (wśród aktywnych planów). */
export async function listPaymentMethods(ctx: Ctx, currency?: string) {
  const planCurrencies = await activePlanCurrencies(ctx);
  const items = availableMethods(ctx).map((method) => {
    const currencies = methodCurrencies(method, planCurrencies);
    const mode = methodMode(ctx, method, currency ?? (currencies.length === 1 ? currencies[0] : undefined));
    return { method, currencies, recurring: mode === 'recurring', manualRenewal: mode === 'manual_renewal' };
  });
  // metoda bez żadnej aktywnej waluty (np. BLIK, gdy brak aktywnego planu PLN) nie jest „dostępna” – nie ma jej na liście
  return { items: items.filter((i) => i.currencies.length > 0 && (!currency || i.currencies.includes(currency))) };
}
