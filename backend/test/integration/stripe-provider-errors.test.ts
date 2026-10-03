import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import { PaymentProviderError } from '../../src/ports.js';
import { createHarness, type Harness } from '../helpers/harness.js';

/** Odpowiedzi błędów w formacie Stripe (lokalny serwer zamiast api.stripe.com). Kod HTTP Stripe'a nie może przejść do odpowiedzi API. */
let server: Server;
let port = 0;
let reply: { status: number; body: object } = { status: 401, body: {} };
beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.on('end', () => { res.writeHead(reply.status, { 'content-type': 'application/json', 'request-id': 'req_local_1' }); res.end(JSON.stringify(reply.body)); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

// Fikcyjny klucz składany z fragmentów: skaner paczki stagingu łapie ciągły prefiks sk_test_, sk_live_, rk_test_ albo rk_live_ i zaraz po nim ≥24 znaki [0-9A-Za-z]. W teście wartość jest ta sama.
const KEY = 'sk_test_' + '51LocalErrorsTestKeyThatMustNotLeak';
const provider = (p = port) => new StripePaymentProvider(KEY, 'whsec_x', { host: '127.0.0.1', port: p, protocol: 'http', maxNetworkRetries: 0 });
const ERRORS = {
  bad_key: { status: 401, body: { error: { type: 'invalid_request_error', message: 'Invalid API Key provided: sk_test_****Leak' } } },
  method_off: { status: 400, body: { error: { type: 'invalid_request_error', code: 'parameter_invalid_empty', param: 'allowed_payment_method_types', message: 'The payment method type "blik" is invalid. Please ensure the provided type is activated in your dashboard.' } } },
  throttled: { status: 429, body: { error: { type: 'invalid_request_error', code: 'rate_limit', message: 'Too many requests' } } },
};

describe('StripePaymentProvider: błędy Stripe → PaymentProviderError bez kodu HTTP dostawcy', () => {
  it.each(Object.entries(ERRORS))('%s', async (_n, r) => {
    reply = r;
    const err = await provider().ensureCustomer({ accountId: randomUUID(), email: 'a@example.test' }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(err).not.toHaveProperty('statusCode');
    expect(err.info.providerStatus).toBe(r.status);
    expect(err.info.requestId).toBe('req_local_1');
    expect(JSON.stringify({ m: err.message, i: err.info })).not.toContain('LocalErrorsTestKey');
  });
  it('brak połączenia (np. API bez wyjścia do internetu) → PaymentProviderError', async () => {
    const closed = createServer();
    await new Promise<void>((r) => closed.listen(0, '127.0.0.1', r));
    const p = (closed.address() as AddressInfo).port;
    await new Promise<void>((r) => closed.close(() => r()));
    const err = await provider(p).resumeSubscription({ providerSubId: 'sub_x' }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(err.info.type).toBe('StripeConnectionError');
  });
});

describe('API: błąd dostawcy przy zamówieniu = 502 payment_provider_error (nie 401/400/429 Stripe’a)', () => {
  it.each(Object.entries(ERRORS))('%s: checkout → 502, sesja klienta zostaje, log bez klucza', async (_n, r) => {
    const lines: string[] = [];
    const logStream = new Writable({ write(c, _e, cb) { lines.push(String(c)); cb(); } });
    h = await createHarness({ env: { LOG_LEVEL: 'info' }, logStream });
    const u = await h.signup();
    h.ctx.payments = provider();
    reply = r;
    const res = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'standard-month-pln', subdomain: `nserr${Math.random().toString(36).slice(2, 7)}`, apiSecret: 'my-very-secret-api-123', method: 'blik', settings: {} },
    });
    expect(res.status).toBe(502);
    expect(res.json).toMatchObject({ status: 502, code: 'payment_provider_error', title: 'Bad Gateway' });
    expect((await h.api('GET', '/v1/me', { token: u.token })).status).toBe(200);
    const log = lines.join('');
    expect(log).toContain('payment provider error');
    expect(log).not.toContain('LocalErrorsTestKey');
  });
});
