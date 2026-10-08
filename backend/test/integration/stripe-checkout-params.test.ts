import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import type { CheckoutRequest } from '../../src/ports.js';

/**
 * Parametry sesji Checkout wysyłane do Stripe (lokalny serwer zamiast api.stripe.com zapisuje ciało żądania).
 * Dane do faktury (firma, NIP, adres) zbiera Stripe, ale tylko przy subskrypcji kartą: BLIK, P24 i SEPA nie dostają pola „kupuję jako firma”.
 * Schemat parametrów dla przypiętej wersji API sprawdza osobno stripe-mock.test.ts (wymaga STRIPE_MOCK_URL).
 */
let server: Server;
let port = 0;
let sent: { path: string; form: URLSearchParams }[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      sent.push({ path: req.url ?? '', form: new URLSearchParams(Buffer.concat(chunks).toString('utf8')) });
      res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_local_1' });
      res.end(JSON.stringify({ id: 'cs_test_local', object: 'checkout.session', url: 'https://checkout.stripe.test/c/pay/cs_test_local' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { sent = []; });

// Fikcyjny klucz składany z fragmentów (skaner paczki stagingu łapie ciągły prefiks klucza testowego Stripe razem z długim ogonem znaków).
const KEY = 'sk_test_' + '51LocalCheckoutParamsTestKey';
const provider = () => new StripePaymentProvider(KEY, 'whsec_x', { host: '127.0.0.1', port, protocol: 'http', maxNetworkRetries: 0 });
const base: Omit<CheckoutRequest, 'billingMode' | 'method' | 'kind'> = {
  subscriptionId: '6f1d6c2a-6b8e-4c52-9a11-1c2f0c9e0a01', accountId: '1a2b3c4d-0000-4000-8000-000000000001', customerId: 'cus_local',
  plan: { id: 'standard-month-eur', priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, providerPriceId: null },
  successUrl: 'https://glucohost.example/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID}', cancelUrl: 'https://glucohost.example/payment/return?ctx=order&canceled=1',
  idempotencyKey: 'co:local',
};
const checkout = async (extra: Partial<CheckoutRequest>) => {
  await provider().createCheckout({ ...base, ...extra } as CheckoutRequest);
  const call = sent.find((x) => x.path === '/v1/checkout/sessions');
  expect(call, 'żądanie POST /v1/checkout/sessions').toBeDefined();
  return call!.form;
};

describe('Checkout: dane do faktury zbiera Stripe (subskrypcja kartą)', () => {
  it('karta, subskrypcja: pole „kupuję jako firma”, zapis nazwy i adresu w kliencie Stripe', async () => {
    const f = await checkout({ billingMode: 'recurring', method: 'card', kind: 'initial' });
    expect(f.get('mode')).toBe('subscription');
    expect(f.get('tax_id_collection[enabled]')).toBe('true');
    // klient już istnieje: bez customer_update.name Stripe odrzuca sesję z tax_id_collection
    expect(f.get('customer_update[name]')).toBe('auto');
    expect(f.get('customer_update[address]')).toBe('auto');
    expect(f.get('customer')).toBe('cus_local');
  });

  it('karta, przejście z okresu próbnego na plan płatny (upgrade): to samo', async () => {
    const f = await checkout({ billingMode: 'recurring', method: 'card', kind: 'upgrade', targetPlanId: 'plus' });
    expect(f.get('tax_id_collection[enabled]')).toBe('true');
    expect(f.get('customer_update[name]')).toBe('auto');
  });

  it.each([
    ['SEPA, subskrypcja', { billingMode: 'recurring', method: 'sepa_debit', kind: 'initial' }],
    ['BLIK, jednorazowo', { billingMode: 'manual_renewal', method: 'blik', kind: 'renewal', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 } }],
    ['P24, jednorazowo', { billingMode: 'manual_renewal', method: 'p24', kind: 'initial', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 } }],
  ] as const)('%s: bez pola NIP i bez customer_update', async (_n, extra) => {
    const f = await checkout(extra as Partial<CheckoutRequest>);
    expect([...f.keys()].filter((k) => k.startsWith('tax_id_collection') || k.startsWith('customer_update'))).toEqual([]);
  });
});

describe('Checkout: sesja zamówienia kończy się przed TTL zamówienia (AUD-037)', () => {
  it('expiresAt → expires_at (sekundy) w sesji subskrypcji i jednorazowej; bez expiresAt pole nie jest wysyłane', async () => {
    const at = new Date('2026-10-07T10:00:00.000Z');
    const sub = await checkout({ billingMode: 'recurring', method: 'card', kind: 'initial', expiresAt: at });
    expect(sub.get('expires_at')).toBe(String(at.getTime() / 1000));
    sent = [];
    const once = await checkout({ billingMode: 'manual_renewal', method: 'blik', kind: 'initial', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 }, expiresAt: at });
    expect(once.get('expires_at')).toBe(String(at.getTime() / 1000));
    sent = [];
    expect((await checkout({ billingMode: 'recurring', method: 'card', kind: 'renewal' })).has('expires_at')).toBe(false);
  });

  it('expireCheckout: POST /v1/checkout/sessions/{id}/expire', async () => {
    await provider().expireCheckout({ sessionId: 'cs_test_local' });
    expect(sent.map((x) => x.path)).toEqual(['/v1/checkout/sessions/cs_test_local/expire']);
  });
});

describe('Checkout: wznowienie po końcu subskrypcji cyklicznej (AUD-013)', () => {
  it('tryb subskrypcji, ta sama cena (price_data) i gh_kind=renewal w metadanych sesji i subskrypcji: z subskrypcji biorą je faktury, po nich webhook przepina provider_sub_id', async () => {
    const f = await checkout({ billingMode: 'recurring', method: 'card', kind: 'renewal' });
    expect(f.get('mode')).toBe('subscription');
    expect(f.get('line_items[0][price_data][unit_amount]')).toBe('349');
    expect(f.get('line_items[0][price_data][recurring][interval]')).toBe('month');
    for (const k of ['metadata', 'subscription_data[metadata]']) {
      expect(f.get(`${k}[gh_kind]`), k).toBe('renewal');
      expect(f.get(`${k}[gh_billing_mode]`), k).toBe('recurring');
      expect(f.get(`${k}[gh_subscription_id]`), k).toBe(base.subscriptionId);
    }
  });
});
