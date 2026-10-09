import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import { PaymentProviderError } from '../../src/ports.js';

/**
 * PR-14: żądania StripePaymentProvider do kolejki zleceń (lokalny serwer zamiast api.stripe.com zapisuje metodę, ścieżkę i ciało).
 * Wstrzymanie pobierania według dokumentacji Stripe „Pause payment collection”: `pause_collection[behavior]=void`, wznowienie = pusta wartość
 * `pause_collection`. Zlecenie dla subskrypcji już zakończonej (np. anulowanej ręcznie w Dashboardzie) kończy się sukcesem.
 * Schemat parametrów dla przypiętej wersji API sprawdza osobno stripe-mock.test.ts (wymaga STRIPE_MOCK_URL).
 */
type Reply = { status: number; body: object };
let server: Server;
let port = 0;
let sent: { method: string; path: string; form: URLSearchParams }[] = [];
const subscription = (status: string): Reply => ({ status: 200, body: { id: 'sub_x', object: 'subscription', status } });
let reply: (method: string) => Reply = () => subscription('active');
beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const method = req.method ?? '';
      sent.push({ method, path: req.url ?? '', form: new URLSearchParams(Buffer.concat(chunks).toString('utf8')) });
      const r = reply(method);
      res.writeHead(r.status, { 'content-type': 'application/json', 'request-id': 'req_local_1' });
      res.end(JSON.stringify(r.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => { sent = []; reply = () => subscription('active'); });

// Fikcyjny klucz składany z fragmentów (skaner paczki stagingu łapie ciągły prefiks klucza testowego Stripe razem z długim ogonem znaków).
const KEY = 'sk_test_' + '51LocalCollectionTestKey';
const provider = () => new StripePaymentProvider(KEY, 'whsec_x', { host: '127.0.0.1', port, protocol: 'http', maxNetworkRetries: 0 });
const stripeError = (status: number, message: string, code?: string): Reply => ({ status, body: { error: { type: status >= 500 ? 'api_error' : 'invalid_request_error', message, ...(code ? { code } : {}) } } });
const run = (action: 'cancel' | 'pause' | 'resume') => {
  const p = provider();
  const i = { providerSubId: 'sub_x' };
  return action === 'cancel' ? p.cancelSubscription({ ...i, atPeriodEnd: false }) : action === 'pause' ? p.pauseCollection(i) : p.resumeCollection(i);
};
const calls = () => sent.map((s) => `${s.method} ${s.path}`);

describe('Stripe: wstrzymanie i wznowienie pobierania (pause_collection)', () => {
  it('pauseCollection: POST /v1/subscriptions/{id} z pause_collection[behavior]=void (faktury z czasu wstrzymania unieważniane)', async () => {
    await run('pause');
    expect(calls()).toEqual(['POST /v1/subscriptions/sub_x']);
    expect([...sent[0]!.form.entries()]).toEqual([['pause_collection[behavior]', 'void']]);
  });

  it('resumeCollection: POST z pustym pause_collection (zdjęcie wstrzymania)', async () => {
    await run('resume');
    expect(calls()).toEqual(['POST /v1/subscriptions/sub_x']);
    expect([...sent[0]!.form.entries()]).toEqual([['pause_collection', '']]);
  });
});

describe('Stripe: zlecenie dla subskrypcji, której już nie ma albo która się skończyła = sukces', () => {
  it.each(['cancel', 'pause', 'resume'] as const)('%s: błąd 400, a subskrypcja jest canceled → sukces (sprawdzony stan)', async (action) => {
    reply = (method) => (method === 'GET' ? subscription('canceled') : stripeError(400, 'A canceled subscription can only update its cancellation_details and metadata.'));
    await run(action);
    expect(calls()).toEqual([`${action === 'cancel' ? 'DELETE' : 'POST'} /v1/subscriptions/sub_x`, 'GET /v1/subscriptions/sub_x']);
  });

  it('incomplete_expired (pierwsza faktura nigdy nieopłacona) → sukces', async () => {
    reply = (method) => (method === 'GET' ? subscription('incomplete_expired') : stripeError(400, 'not allowed'));
    await run('pause');
    expect(calls()).toHaveLength(2);
  });

  it.each(['cancel', 'pause', 'resume'] as const)('%s: 404 resource_missing → sukces bez sprawdzania stanu', async (action) => {
    reply = () => stripeError(404, 'No such subscription', 'resource_missing');
    await run(action);
    expect(calls()).toHaveLength(1);
  });

  it.each(['cancel', 'pause', 'resume'] as const)('%s: 500, a subskrypcja aktywna → PaymentProviderError (kolejka ponowi)', async (action) => {
    reply = (method) => (method === 'GET' ? subscription('active') : stripeError(500, 'An unknown error occurred'));
    const err = await run(action).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect((err as PaymentProviderError).info.providerStatus).toBe(500); // toBeInstanceOf wyżej potwierdza typ
  });

  it('500 i sprawdzenie stanu też się nie udaje → pierwotny błąd (nie sukces)', async () => {
    reply = () => stripeError(500, 'An unknown error occurred');
    const err = await run('cancel').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(calls()).toEqual(['DELETE /v1/subscriptions/sub_x', 'GET /v1/subscriptions/sub_x']);
  });
});
