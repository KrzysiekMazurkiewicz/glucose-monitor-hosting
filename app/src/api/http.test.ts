import { describe, expect, it } from 'vitest';
import { createHttpApi, TOKEN_KEY } from './http';

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (c: Call) => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const c = { url: String(input), init: init ?? {} };
    calls.push(c);
    return respond(c);
  };
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, type = 'application/json') =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });

const hdr = (c: Call | undefined) => (c?.init.headers ?? {}) as Record<string, string>;

function memStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
}

const CHECKOUT = { planId: 'standard-month-pln', subdomain: 'abc', apiSecret: 'a-very-long-secret', settings: { units: 'mg/dl' as const }, method: 'blik' as const };

describe('HTTP adapter – paths and DTO shapes from openapi.yaml', () => {
  it('prefixes every path with /v1 and unwraps {items} for GET /plans', async () => {
    const plan = { id: 'trial-14d', name: 'Trial', priceMinor: 0, currency: 'EUR', interval: 'day', intervalCount: 14, maxInstances: 1 };
    const { fetchImpl, calls } = fakeFetch(() => json({ items: [plan] }));
    const api = createHttpApi('https://api.example.test', { fetchImpl });
    expect(await api.getPlans()).toEqual([plan]);
    expect(calls[0]?.url).toBe('https://api.example.test/v1/plans');
  });

  it.each([
    ['getStatus', (a: ReturnType<typeof createHttpApi>) => a.getStatus(), '/v1/status'],
    ['checkSubdomain', (a: ReturnType<typeof createHttpApi>) => a.checkSubdomain('my-name'), '/v1/subdomain/my-name/available'],
    ['getMe', (a: ReturnType<typeof createHttpApi>) => a.getMe(), '/v1/me'],
    ['getSubscription', (a: ReturnType<typeof createHttpApi>) => a.getSubscription(), '/v1/me/subscription'],
    ['getBackups', (a: ReturnType<typeof createHttpApi>) => a.getBackups(), '/v1/me/backups'],
  ])('%s → GET %s', async (_n, call, path) => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    await call(createHttpApi('', { fetchImpl }));
    expect(calls[0]?.url).toBe(path);
    expect(calls[0]?.init.method).toBe('GET');
    expect(hdr(calls[0])['Idempotency-Key']).toBeUndefined();
  });

  it('POST /v1/checkout sends the Idempotency-Key and the CheckoutRequest body untouched', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ subscriptionId: 's', instanceId: 'i', status: 'pending', payment: {}, instanceUrl: 'u' }, 201));
    await createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'key-abc');
    expect(calls[0]?.url).toBe('/v1/checkout');
    expect(calls[0]?.init.method).toBe('POST');
    expect(hdr(calls[0])['Idempotency-Key']).toBe('key-abc');
    expect(hdr(calls[0])['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(CHECKOUT);
  });

  it('POST /v1/me/renew sends the Idempotency-Key; POST /v1/me/instance/restart too', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}, 201));
    const api = createHttpApi('', { fetchImpl });
    await api.renew({ method: 'blik' }, 'k-renew');
    await api.restartInstance('k-restart');
    expect(calls[0]?.url).toBe('/v1/me/renew');
    expect(hdr(calls[0])['Idempotency-Key']).toBe('k-renew');
    expect(calls[1]?.url).toBe('/v1/me/instance/restart');
    expect(hdr(calls[1])['Idempotency-Key']).toBe('k-restart');
  });

  it('cancel / resume / waitlist / signup / magic link use the openapi paths', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ session: { token: 't', tokenType: 'Bearer', expiresAt: 'x' }, accountId: 'a', position: 3 }));
    const api = createHttpApi('', { fetchImpl });
    await api.cancelSubscription();
    await api.resumeSubscription();
    await api.joinWaitlist({ email: 'a@b.co', locale: 'pl', consent: true });
    await api.signup({ email: 'a@b.co', locale: 'pl', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    await api.requestMagicLink('a@b.co');
    await api.verifyMagicLink('tok');
    await api.logout();
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'POST /v1/me/cancel',
      'POST /v1/me/resume',
      'POST /v1/waitlist',
      'POST /v1/signup',
      'POST /v1/auth/magic-link',
      'POST /v1/auth/magic-link/verify',
      'POST /v1/auth/logout',
    ]);
    expect(JSON.parse(String(calls[5]?.init.body))).toEqual({ token: 'tok' });
  });

  it('DELETE /v1/me sends {confirm:"DELETE"} and returns the 202 body (deletion is scheduled)', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ accepted: true, deleteAfter: '2026-10-03T00:00:00Z' }, 202));
    const r = await createHttpApi('', { fetchImpl }).deleteAccount();
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.url).toBe('/v1/me');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ confirm: 'DELETE' });
    expect(r.accepted).toBe(true);
  });

  it('GET /v1/me/subscription keeps suspensionReason (always present) and dataRetainedUntil', async () => {
    const sub = { id: 's', status: 'suspended', suspensionReason: 'admin', dataRetainedUntil: '2026-11-01T00:00:00Z' };
    const { fetchImpl } = fakeFetch(() => json(sub));
    expect(await createHttpApi('', { fetchImpl }).getSubscription()).toMatchObject({ suspensionReason: 'admin', dataRetainedUntil: '2026-11-01T00:00:00Z' });
  });

  it('admin: suspend / unsuspend / resume go to /v1/admin/subscriptions/{id}/…', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    const api = createHttpApi('', { fetchImpl });
    await api.suspendCustomer('sub 1');
    await api.resumeCustomer('sub 1', true);
    await api.resumeCustomer('sub 1', false);
    expect(calls.map((c) => c.url)).toEqual(['/v1/admin/subscriptions/sub%201/suspend', '/v1/admin/subscriptions/sub%201/unsuspend', '/v1/admin/subscriptions/sub%201/resume']);
  });
});

describe('HTTP adapter – "brak w backendzie" stays in the mock', () => {
  it.each([
    ['invoices', (a: ReturnType<typeof createHttpApi>) => a.listInvoices()],
    ['plan change', (a: ReturnType<typeof createHttpApi>) => a.changePlan({ planId: 'x' }, 'k')],
    ['API_SECRET change', (a: ReturnType<typeof createHttpApi>) => a.changeApiSecret('a-very-long-secret', 'k')],
    ['admin metrics', (a: ReturnType<typeof createHttpApi>) => a.getAdminMetrics()],
  ])('%s rejects with not_in_backend and does not call the network', async (_n, call) => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    await expect(call(createHttpApi('', { fetchImpl }))).rejects.toMatchObject({ problem: { code: 'not_in_backend' } });
    expect(calls).toHaveLength(0);
  });

  it('status extras are absent (null) so the status page hides the sections', async () => {
    expect(await createHttpApi('', { fetchImpl: fakeFetch(() => json({})).fetchImpl }).getStatusExtras()).toBeNull();
  });
});

describe('HTTP adapter – session modes (open question: cookie vs Bearer)', () => {
  it('default (cookie): credentials include + CSRF header from the cookie on unsafe methods only, no Authorization', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    const api = createHttpApi('', { fetchImpl, authMode: 'cookie', csrf: { cookie: 'gh_csrf', header: 'X-CSRF-Token' }, readCookie: (n) => (n === 'gh_csrf' ? 'csrf-123' : undefined), storage: memStorage({ [TOKEN_KEY]: 'ignored' }) });
    await api.getMe();
    await api.cancelSubscription();
    expect(calls[0]?.init.credentials).toBe('include');
    expect(hdr(calls[0])['X-CSRF-Token']).toBeUndefined();
    expect(calls[1]?.init.credentials).toBe('include');
    expect(hdr(calls[1])['X-CSRF-Token']).toBe('csrf-123');
    expect(hdr(calls[1])['Authorization']).toBeUndefined();
  });

  it('bearer: keeps the token from login, sends Authorization, no credentials/CSRF, clears it on 401', async () => {
    const storage = memStorage();
    let next = 0;
    const answers = [
      () => json({ session: { token: 'jwt-1', tokenType: 'Bearer', expiresAt: 'x' } }),
      () => json({}),
      () => json({ type: 'x', title: 'Unauthorized', status: 401, code: 'unauthorized' }, 401, 'application/problem+json'),
      () => json({}),
    ];
    const { fetchImpl, calls } = fakeFetch(() => (answers[next++] ?? answers[3]!)());
    const api = createHttpApi('', { fetchImpl, authMode: 'bearer', storage, csrf: { cookie: 'c', header: 'h' }, readCookie: () => 'csrf' });
    await api.login({ email: 'a@b.co', password: 'pw' });
    expect(storage.getItem(TOKEN_KEY)).toBe('jwt-1');
    await api.getMe();
    expect(hdr(calls[1])['Authorization']).toBe('Bearer jwt-1');
    expect(calls[1]?.init.credentials).toBeUndefined();
    expect(hdr(calls[1])['h']).toBeUndefined();
    await expect(api.getMe()).rejects.toMatchObject({ problem: { code: 'unauthorized' } });
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
    await api.getMe();
    expect(hdr(calls[3])['Authorization']).toBeUndefined();
  });
});

describe('HTTP adapter – RFC 7807 errors', () => {
  it('maps application/problem+json to ApiError keeping code, field errors and suspensionReason', async () => {
    const { fetchImpl } = fakeFetch(() =>
      json(
        {
          type: 'https://glucohost.example/problems/suspended-by-admin',
          title: 'Suspended by admin',
          status: 409,
          code: 'suspended_by_admin',
          suspensionReason: 'admin',
          errors: [{ field: 'subdomain', code: 'taken', message: 'taken' }],
        },
        409,
        'application/problem+json',
      ),
    );
    await expect(createHttpApi('', { fetchImpl }).renew({}, 'k')).rejects.toMatchObject({
      problem: { status: 409, code: 'suspended_by_admin', suspensionReason: 'admin', errors: [{ field: 'subdomain', code: 'taken' }] },
    });
  });

  it('derives suspended_by_admin from the hyphenated type URI when `code` is missing', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucohost.example/problems/suspended-by-admin', title: 'x', status: 409 }, 409, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'k')).rejects.toMatchObject({ problem: { code: 'suspended_by_admin' } });
  });

  it('maps a thrown fetch (offline) to network_error and an HTML 502 to server_error', async () => {
    await expect(createHttpApi('', { fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) }).getStatus()).rejects.toMatchObject({ problem: { code: 'network_error' } });
    const { fetchImpl } = fakeFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(createHttpApi('', { fetchImpl }).getStatus()).rejects.toMatchObject({ problem: { code: 'server_error', status: 502 } });
  });
});

describe('POST /v1/auth/magic-link/verify – session according to VITE_AUTH_MODE', () => {
  const session = { session: { token: 'jwt-magic', tokenType: 'Bearer', expiresAt: '2026-10-07T00:00:00Z' } };

  it('bearer: sends {token}, keeps the returned JWT in storage', async () => {
    const storage = memStorage();
    const { fetchImpl, calls } = fakeFetch(() => json(session));
    const r = await createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).verifyMagicLink('one-time-token');
    expect(r.token).toBe('jwt-magic');
    expect(calls[0]?.url).toBe('/v1/auth/magic-link/verify');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ token: 'one-time-token' });
    expect(storage.getItem(TOKEN_KEY)).toBe('jwt-magic');
  });

  it('cookie: includes credentials and stores nothing in JS (the backend sets the cookie)', async () => {
    const storage = memStorage();
    const { fetchImpl, calls } = fakeFetch(() => json(session));
    await createHttpApi('', { fetchImpl, authMode: 'cookie', storage, readCookie: () => undefined }).verifyMagicLink('one-time-token');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('401 invalid_token is surfaced with its code and does NOT wipe an existing bearer session', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'still-valid' });
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucohost.example/problems/invalid-token', title: 'Link is invalid, expired or already used', status: 401, code: 'invalid_token' }, 401, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).verifyMagicLink('x')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    expect(storage.getItem(TOKEN_KEY)).toBe('still-valid');
  });

  it('a short/garbage token ("abc") is 401 invalid_token; only an EMPTY token is 422 validation_error – both keep the existing session', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'still-valid' });
    const { fetchImpl } = fakeFetch((c) => {
      const tok = (JSON.parse(String(c.init.body)) as { token: string }).token;
      return tok === ''
        ? json({ type: 'https://glucohost.example/problems/validation-error', title: 'Unprocessable Entity', status: 422, code: 'validation_error', errors: [{ field: 'token', code: 'too_small', message: 'Too small' }] }, 422, 'application/problem+json')
        : json({ type: 'https://glucohost.example/problems/invalid-token', title: 'Unauthorized', status: 401, code: 'invalid_token', detail: 'Link is invalid' }, 401, 'application/problem+json');
    });
    const api = createHttpApi('', { fetchImpl, authMode: 'bearer', storage });
    await expect(api.verifyMagicLink('abc')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    await expect(api.verifyMagicLink('')).rejects.toMatchObject({ problem: { status: 422, code: 'validation_error', errors: [{ field: 'token', code: 'too_small' }] } });
    expect(storage.getItem(TOKEN_KEY)).toBe('still-valid');
  });

  it('a network failure rejects with network_error', async () => {
    const api = createHttpApi('', { fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')), authMode: 'bearer', storage: memStorage() });
    await expect(api.verifyMagicLink('x')).rejects.toMatchObject({ problem: { code: 'network_error' } });
  });
});

describe('HTTP adapter – capabilities, admin login, refunds (openapi.yaml)', () => {
  const problem = (status: number, code: string) => json({ type: `https://glucohost.example/problems/${code.replace(/_/g, '-')}`, title: code, status, code }, status, 'application/problem+json');

  it('GET /v1/billing/capabilities returns {methods:string[], blikMode, reminderDays} untouched (public, no hard-coded answer)', async () => {
    const body = { methods: ['card', 'blik', 'paypal'], blikMode: 'manual_renewal', reminderDays: [7, 3, 1] };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getPaymentCapabilities()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/billing/capabilities');
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('getSession takes the role from GET /v1/me', async () => {
    const { fetchImpl } = fakeFetch(() => json({ id: 'a', email: 'admin@x.test', role: 'admin', subscription: null, instance: null }));
    expect(await createHttpApi('', { fetchImpl }).getSession()).toEqual({ authenticated: true, email: 'admin@x.test', role: 'admin' });
  });

  it('POST /v1/admin/login sends {email,password,totp} and keeps the 2 h bearer token', async () => {
    const storage = memStorage();
    const { fetchImpl, calls } = fakeFetch(() => json({ session: { token: 'jwt-admin', tokenType: 'Bearer', expiresAt: '2026-10-01T02:00:00Z' } }));
    const r = await createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).adminLogin({ email: 'a@x.test', password: 'pw', totp: '123456' });
    expect(r.token).toBe('jwt-admin');
    expect(calls[0]?.url).toBe('/v1/admin/login');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: 'a@x.test', password: 'pw', totp: '123456' });
    expect(storage.getItem(TOKEN_KEY)).toBe('jwt-admin');
  });

  it.each([['invalid_credentials', 401], ['totp_required', 401], ['rate_limited', 429]])('admin login %s keeps its code and does NOT wipe an existing session', async (code, status) => {
    const storage = memStorage({ [TOKEN_KEY]: 'keep' });
    const { fetchImpl } = fakeFetch(() => problem(status, code));
    await expect(createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).adminLogin({ email: 'a@x.test', password: 'pw', totp: '123456' })).rejects.toMatchObject({ problem: { status, code } });
    expect(storage.getItem(TOKEN_KEY)).toBe('keep');
  });

  it('a 422 validation_error on the admin login keeps errors[] (field totp)', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'x', title: 'x', status: 422, code: 'validation_error', errors: [{ field: 'totp', code: 'invalid_string' }] }, 422, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).adminLogin({ email: 'a@x.test', password: 'pw', totp: 'abc' })).rejects.toMatchObject({ problem: { code: 'validation_error', errors: [{ field: 'totp' }] } });
  });

  it('logout: works for an admin too (POST /v1/auth/logout → 204 with the Bearer token) and drops the local token', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'admin-jwt' });
    const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    await createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).logout();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/auth/logout');
    expect(calls[0]?.init.method).toBe('POST');
    expect(hdr(calls[0])['Authorization']).toBe('Bearer admin-jwt');
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('logout: 401 (the token was already revoked / expired) is not an error – the goal is reached, the local token is dropped', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'old-jwt' });
    const { fetchImpl } = fakeFetch(() => problem(401, 'unauthorized'));
    await expect(createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).logout()).resolves.toBeUndefined();
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('logout: a 403 is NOT swallowed any more (the backend no longer answers it for an admin)', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'jwt' });
    const { fetchImpl } = fakeFetch(() => problem(403, 'forbidden'));
    await expect(createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).logout()).rejects.toMatchObject({ problem: { status: 403 } });
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('GET /v1/billing/capabilities keeps `currencies` per method', async () => {
    const body = { methods: ['card', 'blik'], currencies: { card: ['EUR', 'PLN'], blik: ['PLN'] }, blikMode: 'manual_renewal', reminderDays: [7, 3, 1] };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getPaymentCapabilities()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/billing/capabilities');
  });

  it('422 currency_not_supported_for_method keeps method, currency and allowedCurrencies (checkout and renew)', async () => {
    const body = { type: 'https://glucohost.example/problems/currency_not_supported_for_method', title: 'Unprocessable Entity', status: 422, code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] };
    for (const call of [
      (a: ReturnType<typeof createHttpApi>) => a.checkout({ ...CHECKOUT, planId: 'standard-month-eur' }, 'key-abc-123'),
      (a: ReturnType<typeof createHttpApi>) => a.renew({ method: 'blik' }, 'key-abc-123'),
    ]) {
      const { fetchImpl } = fakeFetch(() => json(body, 422, 'application/problem+json'));
      await expect(call(createHttpApi('', { fetchImpl }))).rejects.toMatchObject({
        problem: { status: 422, code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] },
      });
    }
  });

  it('logout: a real failure (500) is re-thrown, but the token is dropped anyway', async () => {
    const storage = memStorage({ [TOKEN_KEY]: 'jwt' });
    const { fetchImpl } = fakeFetch(() => problem(500, 'internal_error'));
    await expect(createHttpApi('', { fetchImpl, authMode: 'bearer', storage }).logout()).rejects.toMatchObject({ problem: { status: 500 } });
    expect(storage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('GET /v1/admin/accounts: unrefundedPayments + paidWhileAdminSuspended (boolean) are mapped; filter "refund" keeps only those', async () => {
    const pay = { id: 'p1', amountMinor: 349, currency: 'EUR', receivedAt: '2026-09-20T10:00:00Z' };
    const account = (id: string, refunds: unknown[]) => ({
      id: `acc_${id}`,
      email: `${id}@x.test`,
      subdomain: id,
      subscription: { id: `sub_${id}`, clientStatus: 'suspended', billingMode: 'recurring', planId: 'standard-month-eur', suspendedByAdmin: true, unrefundedPayments: refunds, paidWhileAdminSuspended: refunds.length > 0 },
    });
    const { fetchImpl, calls } = fakeFetch(() => json({ items: [account('lena', [pay]), account('marek', [])] }));
    const api = createHttpApi('', { fetchImpl });
    const all = await api.listAdminCustomers({ status: 'all' });
    expect(all.map((r) => [r.subdomain, r.paidWhileAdminSuspended, r.unrefundedPayments.length])).toEqual([['lena', true, 1], ['marek', false, 0]]);
    expect(all[0]?.unrefundedPayments[0]).toEqual(pay);
    expect((await api.listAdminCustomers({ status: 'refund' })).map((r) => r.subdomain)).toEqual(['lena']);
    expect(calls[0]?.url).toBe('/v1/admin/accounts?limit=200');
  });

  it('POST /v1/admin/payments/{id}/mark-refunded – no body, returns {id, refundHandledAt, alreadyMarked}', async () => {
    const res = { id: 'p1', refundHandledAt: '2026-09-30T20:00:00Z', alreadyMarked: false };
    const { fetchImpl, calls } = fakeFetch(() => json(res));
    expect(await createHttpApi('', { fetchImpl }).markPaymentRefunded('p1')).toEqual(res);
    expect(calls[0]?.url).toBe('/v1/admin/payments/p1/mark-refunded');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it.each([[404, 'payment_not_found'], [409, 'payment_not_received_on_admin_suspended'], [403, 'admin_2fa_required']])('mark-refunded %i → code %s', async (status, code) => {
    const { fetchImpl } = fakeFetch(() => problem(status, code));
    await expect(createHttpApi('', { fetchImpl }).markPaymentRefunded('p1')).rejects.toMatchObject({ problem: { status, code } });
  });

  it('POST /v1/checkout with instanceSettings + method paypal is sent untouched; 422 method_not_available / invalid_instance_settings keep code and errors[]', async () => {
    const body = { ...CHECKOUT, method: 'paypal' as const, instanceSettings: { units: 'mmol' as const, bgHigh: 40 } };
    const { fetchImpl, calls } = fakeFetch(() => json({ type: 'x', title: 'x', status: 422, code: 'invalid_instance_settings', errors: [{ field: 'instanceSettings.bgHigh', code: 'out_of_range', message: 'm' }] }, 422, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).checkout(body, 'k')).rejects.toMatchObject({
      problem: { status: 422, code: 'invalid_instance_settings', errors: [{ field: 'instanceSettings.bgHigh', code: 'out_of_range' }] },
    });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(body);
    const r = fakeFetch(() => problem(422, 'method_not_available'));
    await expect(createHttpApi('', { fetchImpl: r.fetchImpl }).checkout(body, 'k')).rejects.toMatchObject({ problem: { status: 422, code: 'method_not_available' } });
  });
});

describe('HTTP adapter – new backend problem codes and `reason` (QA contract report R3/R4)', () => {
  const pj = (status: number, body: Record<string, unknown>) => json({ title: 'x', status, ...body }, status, 'application/problem+json');

  it('checkout 422 subdomain_invalid carries `reason` into ApiError.problem', async () => {
    const { fetchImpl } = fakeFetch(() => pj(422, { code: 'subdomain_invalid', detail: 'Subdomain is not allowed: invalid_chars', reason: 'invalid_chars' }));
    await expect(createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'key-abc-123')).rejects.toMatchObject({
      problem: { status: 422, code: 'subdomain_invalid', reason: 'invalid_chars' },
    });
  });

  it.each(['too_short', 'too_long', 'invalid_chars', 'invalid_edges', 'reserved'])('subdomain_invalid reason %s passes through', async (reason) => {
    const { fetchImpl } = fakeFetch(() => pj(422, { code: 'subdomain_invalid', reason }));
    await expect(createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'key-abc-123')).rejects.toMatchObject({ problem: { reason } });
  });

  it('currency_not_supported_for_method still passes method / currency / allowedCurrencies', async () => {
    const { fetchImpl } = fakeFetch(() => pj(422, { code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] }));
    await expect(createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'key-abc-123')).rejects.toMatchObject({
      problem: { code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] },
    });
  });

  it.each([
    [400, 'invalid_signature'],
    [404, 'webhook_event_not_found'],
    [409, 'not_in_review'],
  ])('%i %s is kept as the problem code', async (status, code) => {
    const { fetchImpl } = fakeFetch(() => pj(status, { code }));
    await expect(createHttpApi('', { fetchImpl }).checkout(CHECKOUT, 'key-abc-123')).rejects.toMatchObject({ problem: { status, code } });
  });
});
