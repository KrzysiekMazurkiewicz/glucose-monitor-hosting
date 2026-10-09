import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION, StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import { syncStripePrices } from '../../src/services/stripe-price-sync.js';
import type { CheckoutRequest } from '../../src/ports.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/**
 * Prawdziwy klient SDK przeciw stripe-mock (https://github.com/stripe/stripe-mock): serwer waliduje każde żądanie schematem OpenAPI Stripe,
 * więc parametr spoza przypiętej wersji API daje 400. Uruchomienie: `docker run -d -p 12111:12111 stripe/stripe-mock` i
 * `STRIPE_MOCK_URL=http://localhost:12111 npx vitest run test/integration/stripe-mock.test.ts`. Bez zmiennej testy są pomijane.
 */
const MOCK = process.env.STRIPE_MOCK_URL;
const conn = MOCK ? (() => { const u = new URL(MOCK); return { host: u.hostname, port: Number(u.port), protocol: u.protocol.replace(':', '') as 'http' | 'https' }; })() : null;

describe.skipIf(!conn)('stripe-mock: żądania w wersji API przypiętej w SDK', () => {
  const provider = () => new StripePaymentProvider('sk_test_mock', 'whsec_mock', { ...conn!, maxNetworkRetries: 0 });
  const base: Omit<CheckoutRequest, 'billingMode' | 'method' | 'kind'> = {
    subscriptionId: '6f1d6c2a-6b8e-4c52-9a11-1c2f0c9e0a01', accountId: '1a2b3c4d-0000-4000-8000-000000000001', customerId: 'cus_mock',
    plan: { id: 'standard-month-eur', priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, providerPriceId: null },
    successUrl: 'https://glucohost.example/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://glucohost.example/payment/return?ctx=order&canceled=1',
    idempotencyKey: 'co:mock',
  };

  it.each([
    ['karta recurring, price_data', { billingMode: 'recurring', method: 'card', kind: 'initial' }],
    ['karta recurring, cena Stripe', { billingMode: 'recurring', method: 'card', kind: 'initial', plan: { ...base.plan, providerPriceId: 'price_mock' } }],
    ['karta recurring z kodem (kupon once)', { billingMode: 'recurring', method: 'card', kind: 'initial', discount: { code: 'START', amountOffMinor: 100 } }],
    ['karta przejście na plan', { billingMode: 'recurring', method: 'card', kind: 'upgrade', targetPlanId: 'plus' }],
    ['karta, wznowienie po końcu subskrypcji (subskrypcja, kind=renewal)', { billingMode: 'recurring', method: 'card', kind: 'renewal' }],
    ['BLIK jednorazowo', { billingMode: 'manual_renewal', method: 'blik', kind: 'renewal', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 } }],
    ['P24 jednorazowo z kodem', { billingMode: 'manual_renewal', method: 'p24', kind: 'initial', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 }, discount: { code: 'START', amountOffMinor: 200 } }],
    ['SEPA recurring', { billingMode: 'recurring', method: 'sepa_debit', kind: 'initial' }],
  ] as const)('createCheckout: %s', async (_n, extra) => {
    const s = await provider().createCheckout({ ...base, ...extra } as CheckoutRequest);
    expect(s.sessionId).toMatch(/^cs_/);
    expect(s.url).toMatch(/^https:\/\//);
  });

  it('klient, anulowanie, wznowienie, wstrzymanie i wznowienie pobierania, faktura PaymentIntentu', async () => {
    const p = provider();
    expect((await p.ensureCustomer({ accountId: base.accountId, email: 'a@example.test' })).customerId).toMatch(/^cus_/);
    await p.cancelSubscription({ providerSubId: 'sub_mock', atPeriodEnd: true });
    await p.cancelSubscription({ providerSubId: 'sub_mock', atPeriodEnd: false });
    await p.resumeSubscription({ providerSubId: 'sub_mock' });
    await p.pauseCollection({ providerSubId: 'sub_mock' });
    await p.resumeCollection({ providerSubId: 'sub_mock' });
    expect(await p.invoiceIdForPaymentIntent('pi_mock')).toMatch(/^in_|invoice/);
  });

  it('portal płatności: billingPortal.sessions.create z adresem powrotu zwraca adres sesji (https)', async () => {
    const r = await provider().createPortalSession({ customerId: 'cus_mock', returnUrl: 'https://glucohost.example/dashboard/billing' });
    expect(r.url).toMatch(/^https:\/\//);
  });

  it('stary parametr payment_method_types jest odrzucany przez schemat endive (stripe-mock zna tę wersję)', async () => {
    const s = new Stripe('sk_test_mock', { apiVersion: STRIPE_API_VERSION, ...conn!, maxNetworkRetries: 0 });
    await expect(s.checkout.sessions.create({ mode: 'payment', success_url: 'https://x/ok', line_items: [{ price_data: { currency: 'pln', unit_amount: 1499, product_data: { name: 'x' } }, quantity: 1 }], payment_method_types: ['blik'] } as any))
      .rejects.toMatchObject({ statusCode: 400 });
  });

  it('obiekty endive w stripe-mock: subskrypcja faktury w parent, okres na pozycjach, PaymentIntent i Charge bez invoice', async () => {
    const s = new Stripe('sk_test_mock', { apiVersion: STRIPE_API_VERSION, ...conn!, maxNetworkRetries: 0 });
    const inv = await s.invoices.retrieve('in_mock');
    expect(inv).not.toHaveProperty('subscription');
    expect(inv.parent?.subscription_details).toHaveProperty('subscription');
    const sub = await s.subscriptions.retrieve('sub_mock');
    expect(sub).not.toHaveProperty('current_period_end');
    expect(typeof sub.items.data[0]!.current_period_end).toBe('number');
    expect(await s.paymentIntents.retrieve('pi_mock')).not.toHaveProperty('invoice');
    expect(await s.charges.retrieve('ch_mock')).not.toHaveProperty('invoice');
  });

  describe('synchronizacja cen przez prawdziwy klient SDK', () => {
    let h: Harness;
    beforeEach(async () => { h = await createHarness(); });
    afterEach(async () => { await h.close(); });
    it('dry-run i zapis przechodzą walidację schematu (stripe-mock nie trzyma stanu, więc tu sprawdzamy tylko parametry)', async () => {
      const s = new Stripe('sk_test_mock', { apiVersion: STRIPE_API_VERSION, ...conn!, maxNetworkRetries: 0 });
      expect((await syncStripePrices(h.ctx.db, s, { dryRun: true })).length).toBe(3);
      const r = await syncStripePrices(h.ctx.db, s, { dryRun: false, adopt: { 'standard-month-eur': 'price_mock' } });
      expect(r.every((x) => typeof x.priceId === 'string' && x.priceId.startsWith('price_'))).toBe(true);
    });
  });
});
