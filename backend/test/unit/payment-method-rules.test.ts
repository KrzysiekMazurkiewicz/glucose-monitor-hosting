import { describe, expect, it } from 'vitest';
import { methodSupports, PAYMENT_METHODS } from '../../src/ports.js';
import { StripePaymentProvider } from '../../src/infra/stripe-provider.js';

/** Tabela z konta testowego Stripe (internal/stripe-real-events.md §2): niezgodna metoda = 400 całej sesji Checkout, więc nie może do Stripe trafić. */
describe('metoda × waluta × tryb', () => {
  it.each([
    ['card', 'PLN', 'recurring', true], ['card', 'EUR', 'manual_renewal', true], ['paypal', 'EUR', 'recurring', true], ['paypal', 'PLN', 'manual_renewal', true],
    ['blik', 'PLN', 'manual_renewal', true], ['blik', 'PLN', 'recurring', true], ['blik', 'EUR', 'manual_renewal', false], ['blik', 'EUR', 'recurring', false],
    ['p24', 'PLN', 'manual_renewal', true], ['p24', 'PLN', 'recurring', false], ['p24', 'EUR', 'manual_renewal', false],
    ['sepa_debit', 'EUR', 'recurring', true], ['sepa_debit', 'EUR', 'manual_renewal', true], ['sepa_debit', 'PLN', 'recurring', false], ['sepa_debit', 'pln', 'manual_renewal', false],
  ] as const)('%s %s %s → %s', (m, c, mode, ok) => expect(methodSupports(m, c, mode)).toBe(ok));
  it('każda metoda ma przynajmniej jedną poprawną kombinację', () => {
    for (const m of PAYMENT_METHODS) expect(['PLN', 'EUR'].some((c) => methodSupports(m, c, 'manual_renewal')), m).toBe(true);
  });
  it('StripePaymentProvider nie wysyła do Stripe niezgodnej metody (błąd przed żądaniem)', async () => {
    const p = new StripePaymentProvider('sk_test_x', 'whsec_x', { host: '127.0.0.1', port: 9, protocol: 'http', maxNetworkRetries: 0 });
    const base = { subscriptionId: 's', accountId: 'a', customerId: 'cus_x', kind: 'initial' as const, successUrl: 'https://x/ok', cancelUrl: 'https://x/no', idempotencyKey: 'k' };
    await expect(p.createCheckout({ ...base, billingMode: 'manual_renewal', method: 'blik', plan: { id: 'standard-month-eur', priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, providerPriceId: null } })).rejects.toThrow(/blik cannot be used for EUR/);
    await expect(p.createCheckout({ ...base, billingMode: 'recurring', method: 'p24', plan: { id: 'standard-month-pln', priceMinor: 1499, currency: 'PLN', interval: 'month', intervalCount: 1, providerPriceId: null } })).rejects.toThrow(/p24 cannot be used for PLN recurring/);
  });
});
