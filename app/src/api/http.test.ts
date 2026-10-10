import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHttpApi as createRaw, LEGACY_TOKEN_KEY, type HttpOptions } from './http';
import { onSessionExpired } from '@/lib/sessionEvents';

/** default test setup: the CSRF cookie is present (no extra GET /auth/csrf), nothing in storage; tests override what they study */
const createHttpApi = (baseUrl: string, o: HttpOptions = {}) =>
  createRaw(baseUrl, { readCookie: (n) => (n === 'gh_csrf' ? 'csrf-test' : undefined), storage: memStorage(), ...o });

/** the calls that are not the CSRF fetch */
const real = (calls: Call[]) => calls.filter((c) => !c.url.endsWith('/v1/auth/csrf'));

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
  it('prefixes every path with /v1 and returns suggestedCurrency with items for GET /plans', async () => {
    const body = { suggestedCurrency: 'EUR' as const, items: [{ id: 'trial', name: 'Trial', description: '', tier: 'trial' as const, intervals: [], sortOrder: 0, recommended: false, trialDays: 14, features: [], prices: {} }] };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    const api = createHttpApi('https://api.example.test', { fetchImpl });
    expect(await api.getPlans()).toEqual(body);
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

  it('GET /v1/version returns SystemVersion, including builtAt null, without CSRF or an idempotency key', async () => {
    const body = { version: '0.9.0-beta.1', commit: 'a1b2c3d4e5f6', builtAt: null, env: 'staging', extra: 'dropped' };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    await expect(createHttpApi('', { fetchImpl }).getSystemVersion()).resolves.toEqual({
      version: '0.9.0-beta.1',
      commit: 'a1b2c3d4e5f6',
      builtAt: null,
      env: 'staging',
    });
    expect(calls[0]?.url).toBe('/v1/version');
    expect(calls[0]?.init.method).toBe('GET');
    expect(hdr(calls[0])['Idempotency-Key']).toBeUndefined();
    expect(hdr(calls[0])['X-CSRF-Token']).toBeUndefined();
  });

  it('GET /v1/version rejects a body that is not the contract (builtAt is null or ISO, never the string unknown)', async () => {
    const { fetchImpl } = fakeFetch(() => json({ version: '0.9.0-beta.1', commit: 'a1b2c3d4e5f6', builtAt: 'unknown', env: 'staging' }));
    await expect(createHttpApi('', { fetchImpl }).getSystemVersion()).rejects.toMatchObject({ problem: { code: 'server_error', status: 502 } });
  });

  it('a GET answered with 429 is retried exactly once after Retry-After (capped at 3 s); a second 429 is the error', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => { waits.push(ms); };
    let n = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      n++;
      return n === 1
        ? new Response(JSON.stringify({ code: 'rate_limited', status: 429, retryAfterSeconds: 2 }), { status: 429, headers: { 'content-type': 'application/problem+json', 'retry-after': '2' } })
        : json({ suggestedCurrency: 'PLN', items: [] });
    });
    const api = createHttpApi('', { fetchImpl, sleep });
    await expect(api.getPlans()).resolves.toEqual({ suggestedCurrency: 'PLN', items: [] });
    expect(real(calls)).toHaveLength(2);
    expect(waits).toEqual([2000]);

    const always429 = fakeFetch(() => new Response(JSON.stringify({ code: 'rate_limited', status: 429 }), { status: 429, headers: { 'content-type': 'application/problem+json', 'retry-after': '30' } }));
    const waits2: number[] = [];
    await expect(createHttpApi('', { fetchImpl: always429.fetchImpl, sleep: async (ms) => { waits2.push(ms); } }).getPlans()).rejects.toMatchObject({ problem: { code: 'rate_limited', status: 429 } });
    expect(real(always429.calls)).toHaveLength(2); // one retry, not more
    expect(waits2).toEqual([3000]); // Retry-After 30 s capped at 3 s
  });

  it('a GET that meets a passing outage (gateway 502 without our problem body, dropped connection) is repeated after 1.5 s and 4 s', async () => {
    const waits: number[] = [];
    let n = 0;
    const { fetchImpl, calls } = fakeFetch(() => {
      n++;
      if (n === 1) return new Response('Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain' } }); // API restarting behind the edge proxy
      if (n === 2) throw new TypeError('Failed to fetch'); // connection dropped
      return json({ suggestedCurrency: 'PLN', items: [] });
    });
    await expect(createHttpApi('', { fetchImpl, sleep: async (ms) => { waits.push(ms); } }).getPlans()).resolves.toEqual({ suggestedCurrency: 'PLN', items: [] });
    expect(real(calls)).toHaveLength(3);
    expect(waits).toEqual([1500, 4000]);
  });

  it('after two repeats the outage is the error; our own 5xx (problem+json with a code) and writes are never repeated', async () => {
    const down = fakeFetch(() => new Response('<html>origin unreachable</html>', { status: 522, headers: { 'content-type': 'text/html' } }));
    await expect(createHttpApi('', { fetchImpl: down.fetchImpl, sleep: async () => {} }).getPlans()).rejects.toMatchObject({ problem: { status: 522 } });
    expect(real(down.calls)).toHaveLength(3);

    const waits: number[] = [];
    const ours = fakeFetch(() => json({ code: 'backup_not_configured', status: 503 }, 503, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl: ours.fetchImpl, sleep: async (ms) => { waits.push(ms); } }).getPlans()).rejects.toMatchObject({ problem: { status: 503 } }); // our 503 with a code: a state, not an outage
    expect(real(ours.calls)).toHaveLength(1);

    const write = fakeFetch(() => new Response('Bad Gateway', { status: 502, headers: { 'content-type': 'text/plain' } }));
    await expect(createHttpApi('', { fetchImpl: write.fetchImpl, sleep: async (ms) => { waits.push(ms); } }).suspendCustomer('sub 1', 'Powód testowy')).rejects.toMatchObject({ problem: { status: 502 } });
    expect(real(write.calls)).toHaveLength(1);
    expect(waits).toEqual([]);
  });

  it('a GET aborted during the Retry-After pause ends at once with an AbortError, without the retry', async () => {
    const ctl = new AbortController();
    const { fetchImpl, calls } = fakeFetch(() => {
      setTimeout(() => ctl.abort(), 20); // while the adapter waits the 3 s the server asked for
      return new Response(JSON.stringify({ code: 'rate_limited', status: 429 }), { status: 429, headers: { 'content-type': 'application/problem+json', 'retry-after': '3' } });
    });
    const started = Date.now();
    await expect(createHttpApi('', { fetchImpl }).getPlans({ signal: ctl.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(1500);
    expect(real(calls)).toHaveLength(1);
  });

  it('a write answered with 429 is not retried', async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(JSON.stringify({ code: 'rate_limited', status: 429 }), { status: 429, headers: { 'content-type': 'application/problem+json', 'retry-after': '1' } }));
    const waits: number[] = [];
    await expect(createHttpApi('', { fetchImpl, sleep: async (ms) => { waits.push(ms); } }).joinWaitlist({ email: 'a@example.test' } as never)).rejects.toMatchObject({ problem: { status: 429 } });
    expect(real(calls)).toHaveLength(1);
    expect(waits).toEqual([]);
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

  it('POST /v1/me/payment-method opens the payment portal of the chosen person and returns the portal address as checkoutUrl', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ subscriptionId: 'sub 2', payment: { method: 'card', checkoutUrl: 'https://billing.stripe.com/p/session/x', billingMode: 'recurring' } }, 200));
    const api = createHttpApi('', { fetchImpl });
    const r = await api.updatePaymentMethod('k-pm', 'sub 2');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe('/v1/me/payment-method?subscriptionId=sub%202');
    expect(r.payment.checkoutUrl).toBe('https://billing.stripe.com/p/session/x');
    await api.updatePaymentMethod('k-pm2');
    expect(calls[1]?.url).toBe('/v1/me/payment-method');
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
    expect(real(calls).map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'POST /v1/me/cancel',
      'POST /v1/me/resume',
      'POST /v1/waitlist',
      'POST /v1/signup',
      'POST /v1/auth/magic-link',
      'POST /v1/auth/magic-link/verify',
      'POST /v1/auth/logout',
    ]);
    expect(JSON.parse(String(real(calls)[5]?.init.body))).toEqual({ token: 'tok' });
  });

  it('DELETE /v1/me sends {confirm:"DELETE"} and returns the 202 body (deletion is scheduled)', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ accepted: true, deleteAfter: '2026-10-03T00:00:00Z' }, 202));
    const r = await createHttpApi('', { fetchImpl }).deleteAccount();
    expect(calls[0]?.init.method).toBe('DELETE');
    expect(calls[0]?.url).toBe('/v1/me');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ confirm: 'DELETE' });
    expect(r.accepted).toBe(true);
  });

  it('POST /v1/me/instance/remove sends confirm, the subscription id and Idempotency-Key', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ accepted: true, subscriptionId: 'sub-1', deleteAfter: '2026-10-05T00:00:00Z' }, 202));
    const r = await createHttpApi('', { fetchImpl }).removeInstance('sub-1', 'remove-key-1');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.url).toBe('/v1/me/instance/remove?subscriptionId=sub-1');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ confirm: 'DELETE' });
    expect(hdr(calls[0])['Idempotency-Key']).toBe('remove-key-1');
    expect(r).toMatchObject({ accepted: true, subscriptionId: 'sub-1' });
  });

  it('GET /v1/me/subscription keeps suspensionReason (always present) and dataRetainedUntil', async () => {
    const sub = { id: 's', status: 'suspended', suspensionReason: 'admin', dataRetainedUntil: '2026-11-01T00:00:00Z' };
    const { fetchImpl } = fakeFetch(() => json(sub));
    expect(await createHttpApi('', { fetchImpl }).getSubscription()).toMatchObject({ suspensionReason: 'admin', dataRetainedUntil: '2026-11-01T00:00:00Z' });
  });

  it('admin: suspend / unsuspend / resume go to /v1/admin/subscriptions/{id}/… and carry the reason of the admin', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ id: 'sub 1', status: 'suspended', deleteAfter: '2026-12-20T10:00:00.000Z' }));
    const api = createHttpApi('', { fetchImpl });
    expect(await api.suspendCustomer('sub 1', 'Prośba rodziny')).toEqual({ id: 'sub 1', status: 'suspended', deleteAfter: '2026-12-20T10:00:00.000Z' });
    await api.resumeCustomer('sub 1', true, 'Wyjazd się skończył');
    await api.resumeCustomer('sub 1', false, 'Klient poprosił');
    expect(calls.map((c) => c.url)).toEqual(['/v1/admin/subscriptions/sub%201/suspend', '/v1/admin/subscriptions/sub%201/unsuspend', '/v1/admin/subscriptions/sub%201/resume']);
    expect(calls.map((c) => JSON.parse(String(c.init.body)))).toEqual([{ reason: 'Prośba rodziny' }, { reason: 'Wyjazd się skończył' }, { reason: 'Klient poprosił' }]);
  });

  it('admin: the impact of the drawer actions, one person removal and the review of a webhook go to their routes', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ ok: true }));
    const api = createHttpApi('', { fetchImpl });
    await api.getAdminClientImpact('sub 1');
    await api.deleteCustomerPerson('sub 1', 'rodzina@example.test');
    await api.getAdminWebhookReview(12);
    await api.resolveAdminWebhook(12, 'approve', 'Klient zapłacił po rabacie');
    expect(calls.map((c) => `${c.init.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET /v1/admin/clients/sub%201/impact',
      'POST /v1/admin/clients/sub%201/delete-person',
      'GET /v1/admin/webhooks/12/review',
      'POST /v1/admin/webhooks/12/resolve',
    ]);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ confirmEmail: 'rodzina@example.test' });
    expect(JSON.parse(String(calls[3]!.init.body))).toEqual({ resolution: 'approve', reason: 'Klient zapłacił po rabacie' });
  });

  it('admin: the answer of an approval that changed nothing reaches the screen as it is (status manual_review, no resolution)', async () => {
    const { fetchImpl } = fakeFetch(() => json({ id: 7, status: 'manual_review', resolution: null, lastError: 'dispute_opened' }));
    expect(await createHttpApi('', { fetchImpl }).resolveAdminWebhook(7, 'approve', 'Sprawdzone w panelu operatora')).toEqual({ id: 7, status: 'manual_review', resolution: null, lastError: 'dispute_opened' });
  });

  it('admin: a rejection carries the reason of the admin (the same body as an approval) and the answer reaches the screen as it is', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ id: 9, status: 'rejected', resolution: 'rejected', lastError: 'amount_or_currency_mismatch' }));
    expect(await createHttpApi('', { fetchImpl }).resolveAdminWebhook(9, 'reject', 'Sprawa załatwiona poza systemem')).toEqual({ id: 9, status: 'rejected', resolution: 'rejected', lastError: 'amount_or_currency_mismatch' });
    expect(calls[0]?.url).toBe('/v1/admin/webhooks/9/resolve');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ resolution: 'reject', reason: 'Sprawa załatwiona poza systemem' });
  });
});

describe('HTTP adapter – Karta ICE (openapi: /me/ice, /me/ice/link, /ice/{token})', () => {
  const CARD = {
    fullName: 'Zosia', birthDate: null, diabetesType: 'type1' as const, helps: '', equipment: '', allergies: '', medications: '', doctorName: '', doctorPhone: '',
    contacts: [{ name: 'Kamil', relation: 'tata', phone: '600100200' }], notes: '', lang: 'pl' as const,
  };

  it('the owner calls take ?subscriptionId=, the card goes out untouched with the CSRF header, the public call has none and encodes the token', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ items: [] }));
    const api = createHttpApi('', { fetchImpl });
    await api.listIce();
    await api.listIce('sub 1');
    await api.saveIce(CARD, 'sub-1');
    await api.getIcePublicCard('a/b c');
    expect(calls.map((c) => c.url)).toEqual(['/v1/me/ice', '/v1/me/ice?subscriptionId=sub%201', '/v1/me/ice?subscriptionId=sub-1', '/v1/ice/a%2Fb%20c']);
    expect(calls[2]?.init.method).toBe('PUT');
    expect(JSON.parse(String(calls[2]?.init.body))).toEqual(CARD);
    expect(hdr(calls[2])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(calls[3])['X-CSRF-Token']).toBeUndefined();
  });

  it('POST /me/ice/link always carries the consent; DELETE /me/ice/link is a 204 without a body', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.init.method === 'DELETE' ? new Response(null, { status: 204 }) : json({ subscriptionId: 's' })));
    const api = createHttpApi('', { fetchImpl });
    await api.createIceLink('sub-1');
    await expect(api.revokeIceLink('sub-1')).resolves.toBeUndefined();
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([['POST', '/v1/me/ice/link?subscriptionId=sub-1'], ['DELETE', '/v1/me/ice/link?subscriptionId=sub-1']]);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ consent: true });
    expect(calls[1]?.init.body).toBeUndefined();
  });

  it('403 screen_not_entitled keeps its code; an unknown public link is a 404 not_found', async () => {
    const problem = (status: number, code: string, extra: object = {}) => json({ type: `https://glucarehub.com/problems/${code.replace(/_/g, '-')}`, title: 'x', status, code, ...extra }, status, 'application/problem+json');
    const api = createHttpApi('', { fetchImpl: fakeFetch((c) => (c.url.startsWith('/v1/ice/') ? problem(404, 'not_found') : problem(403, 'screen_not_entitled', { feature: 'screen_ice' }))).fetchImpl });
    await expect(api.listIce()).rejects.toMatchObject({ problem: { status: 403, code: 'screen_not_entitled' } });
    await expect(api.getIcePublicCard('nope')).rejects.toMatchObject({ problem: { status: 404, code: 'not_found' } });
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

describe('HTTP adapter – cookie session + CSRF (openapi: gh_session httpOnly, gh_csrf double submit)', () => {
  const csrfBody = (t: string) => json({ csrfToken: t });
  const csrf403 = () => json({ type: 'x', title: 'Forbidden', status: 403, code: 'csrf_invalid' }, 403, 'application/problem+json');
  const unauth401 = (code = 'invalid_token') => json({ type: 'x', title: 'Unauthorized', status: 401, code }, 401, 'application/problem+json');
  const paths = (calls: Call[]) => calls.map((c) => `${c.init.method} ${c.url}`);

  it('every request goes out with credentials: include; no Authorization header is ever sent', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    const api = createHttpApi('', { fetchImpl });
    await api.getMe();
    await api.cancelSubscription();
    for (const c of calls) {
      expect(c.init.credentials).toBe('include');
      expect(hdr(c)['Authorization']).toBeUndefined();
    }
  });

  it('initSession: GET /v1/auth/csrf at start, removes the old Bearer key from sessionStorage', async () => {
    const storage = memStorage({ [LEGACY_TOKEN_KEY]: 'old-jwt' });
    const { fetchImpl, calls } = fakeFetch(() => csrfBody('tok-1'));
    await createHttpApi('', { fetchImpl, storage, readCookie: () => undefined }).initSession();
    expect(paths(calls)).toEqual(['GET /v1/auth/csrf']);
    expect(calls[0]?.init.credentials).toBe('include');
    expect(storage.getItem(LEGACY_TOKEN_KEY)).toBeNull();
  });

  it('a failing GET /auth/csrf at start does not break the app (initSession resolves)', async () => {
    const { fetchImpl } = fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(createHttpApi('', { fetchImpl, readCookie: () => undefined }).initSession()).resolves.toBeUndefined();
  });

  it('X-CSRF-Token (value of the gh_csrf cookie) goes on POST / PUT / PATCH / DELETE – and not on GET', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({}));
    const api = createHttpApi('', { fetchImpl });
    await api.getMe();
    await api.cancelSubscription(); // POST
    await api.deleteAccount(); // DELETE
    await api.logout(); // POST
    expect(hdr(calls[0])['X-CSRF-Token']).toBeUndefined();
    expect(calls.slice(1).filter((c) => c.url !== '/v1/auth/csrf').map((c) => [c.init.method, hdr(c)['X-CSRF-Token']])).toEqual([
      ['POST', 'csrf-test'],
      ['DELETE', 'csrf-test'],
      ['POST', 'csrf-test'],
    ]);
  });

  it('the public sign-in calls (signup, login, magic link, waitlist, admin login) need no CSRF header and trigger no CSRF fetch before them', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ session: { tokenType: 'cookie', expiresAt: 'x' }, accountId: 'a', position: 1 }));
    const api = createHttpApi('', { fetchImpl, readCookie: () => undefined });
    await api.joinWaitlist({ email: 'a@b.co', locale: 'pl', consent: true });
    await api.requestMagicLink('a@b.co');
    expect(paths(calls)).toEqual(['POST /v1/waitlist', 'POST /v1/auth/magic-link']);
    for (const c of calls) expect(hdr(c)['X-CSRF-Token']).toBeUndefined();
  });

  it('without a cookie (cross-origin API) the token from GET /auth/csrf is fetched ONCE and used for the mutation', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('from-body') : json({})));
    const api = createHttpApi('', { fetchImpl, readCookie: () => undefined });
    await api.cancelSubscription();
    await api.resumeSubscription();
    expect(paths(calls)).toEqual(['GET /v1/auth/csrf', 'POST /v1/me/cancel', 'POST /v1/me/resume']);
    expect(hdr(calls[1])['X-CSRF-Token']).toBe('from-body');
    expect(hdr(calls[2])['X-CSRF-Token']).toBe('from-body');
  });

  it('concurrent mutations without a token share ONE GET /auth/csrf', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('shared') : json({})));
    const api = createHttpApi('', { fetchImpl, readCookie: () => undefined });
    await Promise.all([api.cancelSubscription(), api.resumeSubscription(), api.restartInstance('restart-key-1')]);
    expect(calls.filter((c) => c.url === '/v1/auth/csrf')).toHaveLength(1);
    expect(calls.filter((c) => c.url !== '/v1/auth/csrf').every((c) => hdr(c)['X-CSRF-Token'] === 'shared')).toBe(true);
  });

  it('403 csrf_invalid: refreshes the token and repeats the request exactly ONCE with the SAME Idempotency-Key and body → success', async () => {
    let token = 'server-rotated'; // the server no longer accepts what the cookie holds
    let post = 0;
    const { fetchImpl, calls } = fakeFetch((c) => {
      if (c.url === '/v1/auth/csrf') {
        token = 'fresh';
        return csrfBody('fresh');
      }
      post += 1;
      return hdr(c)['X-CSRF-Token'] === token ? json({ subscriptionId: 's', instanceId: 'i', status: 'pending', payment: {}, instanceUrl: 'u' }, 201) : csrf403();
    });
    // the cookie still holds the stale value when the request is built; the retry uses the token that GET /auth/csrf just returned (= the new cookie)
    const api = createHttpApi('', { fetchImpl, readCookie: () => 'stale' });
    await expect(api.checkout(CHECKOUT, 'idem-key-123')).resolves.toMatchObject({ status: 'pending' });
    expect(paths(calls)).toEqual(['POST /v1/checkout', 'GET /v1/auth/csrf', 'POST /v1/checkout']);
    expect(post).toBe(2);
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('stale');
    expect(hdr(calls[2])['X-CSRF-Token']).toBe('fresh');
    expect(hdr(calls[0])['Idempotency-Key']).toBe('idem-key-123');
    expect(hdr(calls[2])['Idempotency-Key']).toBe('idem-key-123');
    expect(calls[2]?.init.body).toBe(calls[0]?.init.body);
  });

  it('403 csrf_invalid TWICE: one retry only, no loop – the second 403 reaches the caller as an ApiError', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('t2') : csrf403()));
    const api = createHttpApi('', { fetchImpl });
    await expect(api.cancelSubscription()).rejects.toMatchObject({ problem: { status: 403, code: 'csrf_invalid' } });
    expect(paths(calls)).toEqual(['POST /v1/me/cancel', 'GET /v1/auth/csrf', 'POST /v1/me/cancel']);
  });

  it('a 403 with another code (forbidden) is NOT retried and does not fetch a token', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ type: 'x', title: 'Forbidden', status: 403, code: 'forbidden' }, 403, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).cancelSubscription()).rejects.toMatchObject({ problem: { code: 'forbidden' } });
    expect(paths(calls)).toEqual(['POST /v1/me/cancel']);
  });

  it('if the token refresh itself fails, that error is thrown (no endless retry)', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({}, 500) : csrf403()));
    await expect(createHttpApi('', { fetchImpl }).cancelSubscription()).rejects.toMatchObject({ problem: { status: 500 } });
    expect(paths(calls)).toEqual(['POST /v1/me/cancel', 'GET /v1/auth/csrf']);
  });

  describe('401 invalid_token on an authenticated call = the session is gone', () => {
    let seen = 0;
    let off: () => void = () => undefined;
    beforeEach(() => {
      seen = 0;
      off();
      off = onSessionExpired(() => void (seen += 1));
    });

    it('emits ONE session-expired event (after a successful call proved a session) and fetches a fresh CSRF token', async () => {
      let n = 0;
      const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('new') : ++n === 1 ? json({ id: 'a' }) : unauth401()));
      const api = createHttpApi('', { fetchImpl });
      await api.getMe();
      await expect(api.getMe()).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
      await vi.waitFor(() => expect(calls.some((c) => c.url === '/v1/auth/csrf')).toBe(true));
      expect(seen).toBe(1);
      await expect(api.getMe()).rejects.toMatchObject({ problem: { status: 401 } });
      expect(seen).toBe(1); // already signed out: no second event
    });

    it('a 401 without any earlier session (never signed in) emits nothing', async () => {
      const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('x') : unauth401()));
      await expect(createHttpApi('', { fetchImpl }).getMe()).rejects.toMatchObject({ problem: { status: 401 } });
      expect(seen).toBe(0);
    });

    it('Bearer-era `unauthorized` is treated the same way', async () => {
      let n = 0;
      const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('x') : ++n === 1 ? json({}) : unauth401('unauthorized')));
      const api = createHttpApi('', { fetchImpl });
      await api.getMe();
      await expect(api.getMe()).rejects.toMatchObject({ problem: { code: 'unauthorized' } });
      expect(seen).toBe(1);
    });

    it('a failed sign-in (401 invalid_credentials / invalid_token of a dead magic link) is NOT "session expired"', async () => {
      let n = 0;
      const { fetchImpl } = fakeFetch(() => (++n === 1 ? json({}) : unauth401()));
      const api = createHttpApi('', { fetchImpl });
      await api.getMe(); // a session exists
      await expect(api.verifyMagicLink('dead-token-1')).rejects.toMatchObject({ problem: { code: 'invalid_token' } });
      await expect(api.login({ email: 'a@b.co', password: 'x' })).rejects.toMatchObject({ problem: { status: 401 } });
      expect(seen).toBe(0);
    });

    it('a dead alarm link (401 invalid_token on POST /alerts/act) does NOT sign a signed-in owner out of the UI', async () => {
      let n = 0;
      const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('x') : ++n === 1 ? json({}) : unauth401()));
      const api = createHttpApi('', { fetchImpl });
      await api.getMe(); // a session exists
      await expect(api.actOnAlert({ token: 'v1.dead', action: 'ack' })).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
      expect(seen).toBe(0);
      // the session itself is untouched: a real 401 on an authenticated call afterwards still ends it (once)
      await expect(api.getMe()).rejects.toMatchObject({ problem: { status: 401 } });
      expect(seen).toBe(1);
    });
  });

  it('sign-in WITH a transitional Bearer token (SESSION_BEARER_ENABLED=true): the token is neither stored, nor returned, nor sent', async () => {
    const storage = memStorage();
    const setItem = vi.spyOn(storage, 'setItem');
    const { fetchImpl, calls } = fakeFetch((c) =>
      c.url === '/v1/auth/login' ? json({ session: { token: 'jwt-secret', tokenType: 'Bearer', expiresAt: '2026-10-08T00:00:00Z' } }) : c.url === '/v1/auth/csrf' ? csrfBody('c1') : json({}),
    );
    const api = createHttpApi('', { fetchImpl, storage, readCookie: () => undefined });
    const r = await api.login({ email: 'a@b.co', password: 'pw' });
    expect(r).toEqual({ tokenType: 'Bearer', expiresAt: '2026-10-08T00:00:00Z' });
    expect(JSON.stringify(r)).not.toContain('jwt-secret');
    await api.getMe();
    await api.cancelSubscription();
    expect(calls.some((c) => hdr(c)['Authorization'] !== undefined)).toBe(false);
    expect(setItem).not.toHaveBeenCalled();
    expect(calls.map((c) => c.init.credentials)).toEqual(calls.map(() => 'include'));
  });

  it('sign-in WITHOUT a token (SESSION_BEARER_ENABLED=false → {tokenType:"cookie", expiresAt}) works; the CSRF token is fetched after it', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? csrfBody('after-login') : json({ session: { tokenType: 'cookie', expiresAt: '2026-10-08T00:00:00Z' }, accountId: 'acc_1' })));
    const api = createHttpApi('', { fetchImpl, readCookie: () => undefined });
    expect(await api.login({ email: 'a@b.co', password: 'pw' })).toEqual({ tokenType: 'cookie', expiresAt: '2026-10-08T00:00:00Z' });
    expect((await api.signup({ email: 'a@b.co', locale: 'pl', timezone: 'UTC', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } })).session).toEqual({
      tokenType: 'cookie',
      expiresAt: '2026-10-08T00:00:00Z',
    });
    expect(paths(calls)).toEqual(['POST /v1/auth/login', 'GET /v1/auth/csrf', 'POST /v1/signup', 'GET /v1/auth/csrf']);
  });

  it('GET /v1/payment-methods[?currency=] → {items} is unwrapped; the currency is URL-encoded', async () => {
    const items = [
      { method: 'card', currencies: ['EUR', 'PLN'], recurring: true, manualRenewal: false },
      { method: 'p24', currencies: ['PLN'], recurring: false, manualRenewal: true },
    ];
    const { fetchImpl, calls } = fakeFetch(() => json({ items }));
    const api = createHttpApi('', { fetchImpl });
    expect(await api.getPaymentMethods('PLN')).toEqual(items);
    expect(await api.getPaymentMethods()).toEqual(items);
    expect(await api.getPaymentMethods('E/R')).toEqual(items);
    expect(calls.map((c) => c.url)).toEqual(['/v1/payment-methods?currency=PLN', '/v1/payment-methods', '/v1/payment-methods?currency=E%2FR']);
  });

  it.each([
    ['method_not_available', { method: 'paypal' }],
    ['currency_not_supported_for_method', { method: 'p24', currency: 'EUR', allowedCurrencies: ['PLN'] }],
  ])('422 %s keeps its extension members', async (code, extra) => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'x', title: 'Unprocessable', status: 422, code, ...extra }, 422, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).renew({ method: 'p24' }, 'key-abc-123')).rejects.toMatchObject({ problem: { status: 422, code, ...extra } });
  });

  it('GET /v1/me keeps suspendedAt and dataDeletionAt', async () => {
    const me = { id: 'a', email: 'a@b.co', role: 'customer', suspendedAt: '2026-09-01T00:00:00Z', dataDeletionAt: '2026-11-14T00:00:00Z', subscription: null, instance: null };
    const { fetchImpl } = fakeFetch(() => json(me));
    expect(await createHttpApi('', { fetchImpl }).getMe()).toMatchObject({ suspendedAt: '2026-09-01T00:00:00Z', dataDeletionAt: '2026-11-14T00:00:00Z' });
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

  it('500 internal_error: code kept, X-Request-Id header exposed as problem.requestId (no technical detail needed)', async () => {
    const { fetchImpl } = fakeFetch(
      () => new Response(JSON.stringify({ type: 'https://glucohost.example/problems/internal-error', title: 'Internal Server Error', status: 500, code: 'internal_error', instance: '/v1/status' }), { status: 500, headers: { 'content-type': 'application/problem+json', 'x-request-id': 'req-abc123' } }),
    );
    await expect(createHttpApi('', { fetchImpl }).getStatus()).rejects.toMatchObject({ problem: { code: 'internal_error', status: 500, requestId: 'req-abc123' } });
  });

  it('maps a thrown fetch (offline) to network_error and an HTML 502 to server_error', async () => {
    await expect(createHttpApi('', { fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) }).getStatus()).rejects.toMatchObject({ problem: { code: 'network_error' } });
    const { fetchImpl } = fakeFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(createHttpApi('', { fetchImpl }).getStatus()).rejects.toMatchObject({ problem: { code: 'server_error', status: 502 } });
  });
});

describe('POST /v1/auth/magic-link/verify – cookie session', () => {
  const session = { session: { token: 'jwt-magic', tokenType: 'Bearer', expiresAt: '2026-10-07T00:00:00Z' } };

  it('sends {token} with credentials, returns the session WITHOUT the token and stores nothing in JS', async () => {
    const storage = memStorage();
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : json(session)));
    const r = await createHttpApi('', { fetchImpl, storage }).verifyMagicLink('one-time-token');
    expect(r).toEqual({ tokenType: 'Bearer', expiresAt: '2026-10-07T00:00:00Z' });
    expect(calls[0]?.url).toBe('/v1/auth/magic-link/verify');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ token: 'one-time-token' });
    expect(storage.getItem(LEGACY_TOKEN_KEY)).toBeNull();
  });

  it('401 invalid_token is surfaced with its code', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucohost.example/problems/invalid-token', title: 'Link is invalid, expired or already used', status: 401, code: 'invalid_token' }, 401, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).verifyMagicLink('x')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
  });

  it('a short/garbage token ("abc") is 401 invalid_token; only an EMPTY token is 422 validation_error', async () => {
    const { fetchImpl } = fakeFetch((c) => {
      const tok = (JSON.parse(String(c.init.body)) as { token: string }).token;
      return tok === ''
        ? json({ type: 'https://glucohost.example/problems/validation-error', title: 'Unprocessable Entity', status: 422, code: 'validation_error', errors: [{ field: 'token', code: 'too_small', message: 'Too small' }] }, 422, 'application/problem+json')
        : json({ type: 'https://glucohost.example/problems/invalid-token', title: 'Unauthorized', status: 401, code: 'invalid_token', detail: 'Link is invalid' }, 401, 'application/problem+json');
    });
    const api = createHttpApi('', { fetchImpl });
    await expect(api.verifyMagicLink('abc')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    await expect(api.verifyMagicLink('')).rejects.toMatchObject({ problem: { status: 422, code: 'validation_error', errors: [{ field: 'token', code: 'too_small' }] } });
  });

  it('a network failure rejects with network_error', async () => {
    const api = createHttpApi('', { fetchImpl: () => Promise.reject(new TypeError('Failed to fetch')) });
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

  it('POST /v1/admin/login sends {email,password,totp}; the session comes back without a token (2 h cookie)', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : json({ session: { token: 'jwt-admin', tokenType: 'Bearer', expiresAt: '2026-10-01T02:00:00Z' } })));
    const r = await createHttpApi('', { fetchImpl }).adminLogin({ email: 'a@x.test', password: 'pw', totp: '123456' });
    expect(r).toEqual({ tokenType: 'Bearer', expiresAt: '2026-10-01T02:00:00Z' });
    expect(calls[0]?.url).toBe('/v1/admin/login');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ email: 'a@x.test', password: 'pw', totp: '123456' });
  });

  it.each([['invalid_credentials', 401], ['totp_required', 401], ['rate_limited', 429]])('admin login %s keeps its code', async (code, status) => {
    const { fetchImpl } = fakeFetch(() => problem(status, code));
    await expect(createHttpApi('', { fetchImpl }).adminLogin({ email: 'a@x.test', password: 'pw', totp: '123456' })).rejects.toMatchObject({ problem: { status, code } });
  });

  it('a 422 validation_error on the admin login keeps errors[] (field totp)', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'x', title: 'x', status: 422, code: 'validation_error', errors: [{ field: 'totp', code: 'invalid_string' }] }, 422, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).adminLogin({ email: 'a@x.test', password: 'pw', totp: 'abc' })).rejects.toMatchObject({ problem: { code: 'validation_error', errors: [{ field: 'totp' }] } });
  });

  it('logout: works for an admin too (POST /v1/auth/logout → 204) and carries the CSRF header of the cookie session', async () => {
    const { fetchImpl, calls } = fakeFetch(() => new Response(null, { status: 204 }));
    await createHttpApi('', { fetchImpl }).logout();
    expect(calls[0]?.url).toBe('/v1/auth/logout');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.credentials).toBe('include');
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(calls[0])['Authorization']).toBeUndefined();
  });

  it('logout: 401 (the session was already dead) is not an error – the goal is reached', async () => {
    const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : problem(401, 'invalid_token')));
    await expect(createHttpApi('', { fetchImpl }).logout()).resolves.toBeUndefined();
  });

  it('logout: a 403 forbidden is NOT swallowed', async () => {
    const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : problem(403, 'forbidden')));
    await expect(createHttpApi('', { fetchImpl }).logout()).rejects.toMatchObject({ problem: { status: 403 } });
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

  it('logout: a real failure (500) is re-thrown', async () => {
    const { fetchImpl } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : problem(500, 'internal_error')));
    await expect(createHttpApi('', { fetchImpl }).logout()).rejects.toMatchObject({ problem: { status: 500 } });
  });

  it('GET /v1/admin/accounts: unrefundedPayments + paidWhileAdminSuspended (boolean) are mapped; the status filter is the server\'s, the adapter only sends it', async () => {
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
    await api.listAdminCustomers({ status: 'refund' });
    // PR-20: the filter ("refund" included) runs on the server, over all the clients, not in the browser over the first 200 rows
    expect(calls.map((c) => c.url)).toEqual(['/v1/admin/accounts?status=all&limit=200&offset=0', '/v1/admin/accounts?status=refund&limit=200&offset=0']);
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

describe('HTTP adapter – APK build window (admin) and read-only window (customer)', () => {
  const W = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };

  it('GET /v1/admin/aaps/build-window returns the body as is, including next_window_start', async () => {
    const body = { ...W, next_window_start: '2026-10-03T02:00:00+02:00' };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getAapsBuildWindow()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/admin/aaps/build-window');
    expect(calls[0]?.init.method).toBe('GET');
  });

  it('PUT /v1/admin/aaps/build-window sends the JSON body with the CSRF header', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ ...W, next_window_start: null }));
    const out = await createHttpApi('', { fetchImpl }).updateAapsBuildWindow(W);
    expect(out.next_window_start).toBeNull();
    expect(calls[0]?.url).toBe('/v1/admin/aaps/build-window');
    expect(calls[0]?.init.method).toBe('PUT');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(W);
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(calls[0])['Content-Type']).toBe('application/json');
  });

  it.each([
    [422, 'aaps_window_invalid', 'https://glucohost.example/problems/aaps-window-invalid'],
    [403, 'aaps_window_forbidden', 'https://glucohost.example/problems/aaps-window-forbidden'],
  ])('%s problem+json → ApiError with code %s (field errors kept)', async (status, code, type) => {
    const { fetchImpl } = fakeFetch(() => json({ type, title: 't', status, code, errors: [{ field: 'start', code: 'format' }] }, status, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).updateAapsBuildWindow(W)).rejects.toMatchObject({ problem: { status, code, errors: [{ field: 'start', code: 'format' }] } });
  });

  it('the code is also taken from the type URI when `code` is missing', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucohost.example/problems/aaps-window-invalid', title: 't', status: 422 }, 422, 'application/problem+json'));
    await expect(createHttpApi('', { fetchImpl }).updateAapsBuildWindow(W)).rejects.toMatchObject({ problem: { code: 'aaps_window_invalid' } });
  });

  it('GET /v1/me/aaps/builder → { window, next_window_start }', async () => {
    const body = { window: W, next_window_start: '2026-10-03T02:00:00+02:00' };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getAapsBuilder()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/me/aaps/builder');
  });

  it('GET /v1/me/aaps/builder keeps builderEnabled / available / inWindow / queue as sent', async () => {
    const body = { window: W, next_window_start: '2026-10-03T02:00:00+02:00', builderEnabled: true, available: false, inWindow: false, queue: { running: 1, waiting: 4 } };
    const { fetchImpl } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getAapsBuilder()).toEqual(body);
  });
});

describe('HTTP adapter – AAPS contract (openapi): problem fields, refresh, downloads, backup, Idempotency-Key', () => {
  const P = (status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ type: `https://glucohost.example/problems/${code.replace(/_/g, '-')}`, title: 't', status, code, ...extra }), { status, headers: { 'content-type': 'application/problem+json', ...headers } });

  it('problem+json: limit, current, resetsAt and cause are kept (cause only for aaps_key_invalid)', async () => {
    const { fetchImpl } = fakeFetch(() => P(409, 'aaps_limit_reached', { limit: 3, current: 3, resetsAt: '2026-10-03T00:00:00+02:00' }));
    await expect(createHttpApi('', { fetchImpl }).cancelAapsBuild('b1', 's1')).rejects.toMatchObject({ problem: { status: 409, code: 'aaps_limit_reached', limit: 3, current: 3, resetsAt: '2026-10-03T00:00:00+02:00' } });
    const k = fakeFetch(() => P(422, 'aaps_key_invalid', { cause: 'bad_password' }));
    await expect(createHttpApi('', { fetchImpl: k.fetchImpl }).createAapsKey({ subscriptionId: 's', name: 'n', password: 'longenough' })).rejects.toMatchObject({ problem: { code: 'aaps_key_invalid', cause: 'bad_password' } });
  });

  it('a field of the wrong type is dropped, not trusted', async () => {
    const { fetchImpl } = fakeFetch(() => P(409, 'aaps_limit_reached', { limit: '3', resetsAt: 5 }));
    const e = await createHttpApi('', { fetchImpl }).cancelAapsBuild('b1', 's1').catch((x: { problem: Record<string, unknown> }) => x);
    expect((e as { problem: Record<string, unknown> }).problem['limit']).toBeUndefined();
    expect((e as { problem: Record<string, unknown> }).problem['resetsAt']).toBeUndefined();
  });

  it('POST /v1/me/aaps/versions/refresh (no body, CSRF) returns the list', async () => {
    const body = { fetchedAt: '2026-10-02T10:00:00Z', versions: [{ version: '3.4.2.6', channel: 'stable', note: 'n' }] };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).refreshAapsVersions()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/me/aaps/versions/refresh');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
  });

  it('429 refresh_throttled: the Retry-After header becomes retryAfterSeconds', async () => {
    const { fetchImpl } = fakeFetch(() => P(429, 'refresh_throttled', {}, { 'Retry-After': '187' }));
    await expect(createHttpApi('', { fetchImpl }).refreshAapsVersions()).rejects.toMatchObject({ problem: { status: 429, code: 'refresh_throttled', retryAfterSeconds: 187 } });
  });

  it('a body value of retryAfterSeconds wins over the header; a non-numeric header is ignored', async () => {
    const a = fakeFetch(() => P(429, 'refresh_throttled', { retryAfterSeconds: 30 }, { 'Retry-After': '187' }));
    await expect(createHttpApi('', { fetchImpl: a.fetchImpl }).refreshAapsVersions()).rejects.toMatchObject({ problem: { retryAfterSeconds: 30 } });
    const b = fakeFetch(() => P(429, 'refresh_throttled', {}, { 'Retry-After': 'Fri, 02 Oct 2026 10:05:00 GMT' }));
    const e = await createHttpApi('', { fetchImpl: b.fetchImpl }).refreshAapsVersions().catch((x: { problem: { retryAfterSeconds?: number } }) => x);
    expect((e as { problem: { retryAfterSeconds?: number } }).problem.retryAfterSeconds).toBeUndefined();
  });

  it('POST /v1/me/aaps/builds sends the Idempotency-Key header and the JSON body', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ id: 'b1' }, 201));
    const req = { subscriptionId: 's', version: '3.4.2.6', variant: 'full' as const, android: '12+' as const, keyId: 'k', consents: { version: '2026-10', accepted: [true, true, true] as [true, true, true] }, notify: true };
    await createHttpApi('', { fetchImpl }).createAapsBuild(req, 'idem-key-0001');
    expect(calls[0]?.url).toBe('/v1/me/aaps/builds');
    expect(hdr(calls[0])['Idempotency-Key']).toBe('idem-key-0001');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual(req);
  });

  it('POST /v1/me/aaps/builds/{id}/download → { url, expiresAt, qrPng: null }; DELETE /v1/me/aaps/builds/{id} cancels', async () => {
    const dl = { url: '/v1/aaps/downloads/' + 'a'.repeat(64), expiresAt: '2026-10-02T10:10:00Z', qrPng: null };
    const { fetchImpl, calls } = fakeFetch((c) => (c.init.method === 'DELETE' ? new Response(null, { status: 204 }) : json(dl)));
    const api = createHttpApi('', { fetchImpl });
    expect(await api.aapsDownload('b1', 's1')).toEqual(dl);
    await api.cancelAapsBuild('b1', 's1');
    expect(calls[0]?.url).toBe('/v1/me/aaps/builds/b1/download?subscriptionId=s1');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[1]?.url).toBe('/v1/me/aaps/builds/b1?subscriptionId=s1');
    expect(calls[1]?.init.method).toBe('DELETE');
  });

  it('every route by id carries ?subscriptionId= (the person); the id stays in the path, the value is encoded', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.init.method === 'DELETE' ? new Response(null, { status: 204 }) : json({})));
    const api = createHttpApi('', { fetchImpl });
    const sub = '2f6c1c1e-7b1a-4c58-9a62-0d9b5d3f7e11';
    await api.getAapsBuild('b1', sub);
    await api.cancelAapsBuild('b1', sub);
    await api.aapsDownload('b1', sub);
    await api.aapsKeyBackup('k1', sub);
    await api.deleteAapsKey('k1', sub);
    await api.deleteAapsFile('b1', sub);
    await api.deleteAllAapsFiles(sub);
    expect(calls.map((c) => `${c.init.method ?? 'GET'} ${c.url}`)).toEqual([
      `GET /v1/me/aaps/builds/b1?subscriptionId=${sub}`,
      `DELETE /v1/me/aaps/builds/b1?subscriptionId=${sub}`,
      `POST /v1/me/aaps/builds/b1/download?subscriptionId=${sub}`,
      `POST /v1/me/aaps/keys/k1/backup?subscriptionId=${sub}`,
      `DELETE /v1/me/aaps/keys/k1?subscriptionId=${sub}`,
      `DELETE /v1/me/aaps/files/b1?subscriptionId=${sub}`,
      `DELETE /v1/me/aaps/files?subscriptionId=${sub}`,
    ]);
  });

  it('404 download_expired is kept as the problem code', async () => {
    const { fetchImpl } = fakeFetch(() => P(404, 'download_expired'));
    await expect(createHttpApi('', { fetchImpl }).aapsDownload('b1', 's1')).rejects.toMatchObject({ problem: { status: 404, code: 'download_expired' } });
  });

  it('POST /keys/{id}/backup has no body; with a password it sends only { password }', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ url: '/v1/aaps/downloads/' + 'b'.repeat(64), expiresAt: '2026-10-02T10:10:00Z', qrPng: null }));
    const api = createHttpApi('', { fetchImpl });
    await api.aapsKeyBackup('k1', 's1');
    await api.aapsKeyBackup('k1', 's1', 'secret-pw-1');
    expect(calls[0]?.url).toBe('/v1/me/aaps/keys/k1/backup?subscriptionId=s1');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({ password: 'secret-pw-1' });
  });

  it('422 validation_error with the field `password` / `variant` keeps the field errors', async () => {
    for (const field of ['password', 'variant']) {
      const { fetchImpl } = fakeFetch(() => P(422, 'validation_error', { errors: [{ field, code: 'invalid' }] }));
      await expect(createHttpApi('', { fetchImpl }).aapsKeyBackup('k1', 's1')).rejects.toMatchObject({ problem: { status: 422, code: 'validation_error', errors: [{ field, code: 'invalid' }] } });
    }
  });

  it.each([
    [400, 'version_not_allowed'],
    [409, 'aaps_key_limit_reached'],
    [503, 'versions_unavailable'],
    [503, 'aaps_builder_busy'],
  ])('%i %s is kept as the problem code', async (status, code) => {
    const { fetchImpl } = fakeFetch(() => P(status, code));
    await expect(createHttpApi('', { fetchImpl }).refreshAapsVersions()).rejects.toMatchObject({ problem: { status, code } });
  });
});

describe('HTTP adapter – admin console', () => {
  const servers = { nodes: [], cpu24h: [], storage: [] };
  it('calls the admin console routes and keeps subscriptionId and metrics from /instances', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => {
      if (c.url.endsWith('/v1/admin/instances?limit=200')) {
        return json({ capacity: { total: 5, used: 1, free: 4, taken: 1, waitlist: 2 }, items: [{ id: 'i', accountId: 'a', subscriptionId: 's', subdomain: 'anna', status: 'running', hostId: 'node-1', memLimitMb: 192, lastHealthAt: null, healthy: true, provisionStep: null, metrics: null }] });
      }
      if (c.url.includes('/grants') && c.init.method === 'DELETE') return new Response(null, { status: 204 });
      if (c.url.includes('/note')) return new Response(null, { status: 204 });
      if (c.url.endsWith('/v1/admin/servers')) return json(servers);
      if (c.url.endsWith('/v1/admin/grants') && c.init.method === 'POST') return json({ id: 'g', email: 'a@b.c' });
      if (c.url.includes('/extend')) return json({ id: 'g' });
      if (c.url.endsWith('/v1/admin/settings/seats')) return json({ seats: { total: 4, taken: 1, waitlist: 0 } });
      return json([]);
    });
    const api = createHttpApi('', { fetchImpl });
    expect((await api.listAdminInstances()).items[0]).toMatchObject({ subscriptionId: 's', metrics: null });
    expect((await api.listAdminInstances()).capacity).toEqual({ total: 5, taken: 1, waitlist: 2 });
    await api.getAdminServers();
    await api.getAdminActivity();
    await api.listAdminGrants();
    await api.createAdminGrant({ subscriptionId: 's', plan: 'plus', instanceIds: null, months: 3, reason: 'tester', notify: true });
    await api.extendAdminGrant('g 1', 3);
    await api.revokeAdminGrant('g 1');
    await api.getAdminRevenue();
    await api.listAdminPayments();
    await api.getAdminBuilds();
    await api.listAdminLogs('admin');
    await api.getAdminSettings();
    await api.updateAdminSeats(4);
    await api.updateAdminLimits({ version: 1, buildsPerDay: 4 });
    await api.previewAdminLimits({ accounts: 10 });
    await api.getAdminClient('sub 1');
    await api.setAdminNote('sub 1', 'hi');
    const urls = real(calls).map((c) => `${c.init.method} ${c.url}`);
    expect(urls).toEqual([
      'GET /v1/admin/instances?limit=200',
      'GET /v1/admin/instances?limit=200',
      'GET /v1/admin/servers',
      'GET /v1/admin/activity',
      'GET /v1/admin/grants',
      'POST /v1/admin/grants',
      'POST /v1/admin/grants/g%201/extend',
      'DELETE /v1/admin/grants/g%201',
      'GET /v1/admin/revenue',
      'GET /v1/admin/payments',
      'GET /v1/admin/aaps/builds',
      'GET /v1/admin/logs?who=admin',
      'GET /v1/admin/settings',
      'PUT /v1/admin/settings/seats',
      'PUT /v1/admin/settings/limits',
      'POST /v1/admin/settings/limits/preview',
      'GET /v1/admin/clients/sub%201',
      'PUT /v1/admin/clients/sub%201/note',
    ]);
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/v1/admin/grants') && c.init.method === 'POST')?.init.body))).toMatchObject({ plan: 'plus', notify: true });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/seats'))?.init.body))).toEqual({ total: 4 });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/limits'))?.init.body))).toEqual({ version: 1, buildsPerDay: 4 });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/preview'))?.init.body))).toEqual({ accounts: 10 });
    expect(JSON.parse(String(calls.find((c) => c.url.endsWith('/note'))?.init.body))).toEqual({ note: 'hi' });
  });
});

describe('HTTP adapter – cases that wait for a human (PR-19: AUD-020, AUD-061, AUD-175)', () => {
  const ev = (id: number, status: string) => ({ id, provider: 'stripe', eventId: `evt_${id}`, type: 'invoice.paid', status, receivedAt: '2026-10-01T10:00:00Z', processedAt: null, attempts: 3, lastError: null, resolution: null });

  it('the events of one status are asked for by status, with a page and the total (not cut out of the latest 50)', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ items: [ev(5, 'manual_review')], total: 61 }));
    const api = createHttpApi('', { fetchImpl });
    expect(await api.listAdminWebhooksByStatus({ status: 'manual_review' })).toEqual({ items: [ev(5, 'manual_review')], total: 61 });
    await api.listAdminWebhooksByStatus({ status: 'failed', limit: 20, offset: 40 });
    expect(real(calls).map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'GET /v1/admin/webhooks?status=manual_review&limit=50&offset=0',
      'GET /v1/admin/webhooks?status=failed&limit=20&offset=40',
    ]);
    // the preview stays the 50 latest of any status
    await api.listAdminWebhooks();
    expect(real(calls).at(-1)?.url).toBe('/v1/admin/webhooks?limit=50');
  });

  it('a server that does not send `total` yet: the total is what the page holds', async () => {
    const { fetchImpl } = fakeFetch(() => json({ items: [ev(1, 'failed'), ev(2, 'failed')] }));
    expect(await createHttpApi('', { fetchImpl }).listAdminWebhooksByStatus({ status: 'failed' })).toEqual({ items: [ev(1, 'failed'), ev(2, 'failed')], total: 2 });
  });

  it('POST /v1/admin/webhooks/{id}/retry – no body, CSRF header, returns the status after the run; 409 not_failed and 502 webhook_retry_failed keep their codes', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ id: 7, status: 'processed' }));
    expect(await createHttpApi('', { fetchImpl }).retryAdminWebhook(7)).toEqual({ id: 7, status: 'processed' });
    expect(calls[0]?.url).toBe('/v1/admin/webhooks/7/retry');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
    for (const [status, code] of [[409, 'not_failed'], [502, 'webhook_retry_failed'], [403, 'forbidden']] as const) {
      const r = fakeFetch(() => json({ title: 'x', status, code }, status, 'application/problem+json'));
      await expect(createHttpApi('', { fetchImpl: r.fetchImpl }).retryAdminWebhook(7)).rejects.toMatchObject({ problem: { status, code } });
    }
  });

  it('POST /v1/admin/subscriptions/{id}/retry-provisioning – the method the console lacked (AUD-175), no body, CSRF header', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ id: 'sub 1', status: 'pending' }));
    await expect(createHttpApi('', { fetchImpl }).retryAdminProvisioning('sub 1')).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe('/v1/admin/subscriptions/sub%201/retry-provisioning');
    expect(calls[0]?.init.method).toBe('POST');
    expect(calls[0]?.init.body).toBeUndefined();
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
  });

  it('GET /v1/admin/attention returns the counts as they are', async () => {
    const body = { total: 3, sources: [{ key: 'manualReview', count: 2 }, { key: 'failedCancellations', count: 1 }] };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect(await createHttpApi('', { fetchImpl }).getAdminAttention()).toEqual(body);
    expect(calls[0]?.url).toBe('/v1/admin/attention');
  });

  it('GET /v1/admin/accounts: a subscription in the internal state `failed` is marked as a failed set-up (its client status is only "pending")', async () => {
    const account = (id: string, status: string, clientStatus: string) => ({
      id: `acc_${id}`, email: `${id}@x.test`, subdomain: id,
      subscription: { id: `sub_${id}`, status, clientStatus, billingMode: 'recurring', planId: 'standard-month-eur', suspendedByAdmin: false },
    });
    const { fetchImpl } = fakeFetch(() => json({ items: [account('bad', 'failed', 'pending'), account('slow', 'provisioning', 'pending'), account('ok', 'active', 'active')] }));
    const rows = await createHttpApi('', { fetchImpl }).listAdminCustomers({ status: 'all' });
    expect(rows.map((r) => [r.subdomain, r.accountStatus, r.provisioningFailed])).toEqual([['bad', 'pending', true], ['slow', 'pending', false], ['ok', 'active', false]]);
  });
});

describe('HTTP adapter – phones with the app (openapi: /me/devices, /me/devices/{id}/test, /me/devices/{id})', () => {
  it('GET the list with the server time, POST a test without a body, DELETE a phone; the id is encoded, the writes carry CSRF', async () => {
    const phone = {
      id: 'd 1', label: 'moto g86 5G', platform: 'android', role: 'owner', appVersion: '0.2.2', osVersion: '15', createdAt: '2026-10-08T10:00:00.000Z',
      lastSeenAt: '2026-10-10T19:00:00.000Z', liveView: true, alarms: true, push: true, lastPushAt: null, lastFetchAt: null, lastPushReceivedAt: null,
      notifications: null, batteryUnrestricted: null, pauseWhenUnused: null, widgets: null, test: { requestedAt: '2026-10-10T19:01:00.000Z', sentAt: null },
    };
    const list = { serverTime: '2026-10-10T19:01:00.000Z', items: [phone] };
    const { fetchImpl, calls } = fakeFetch((c) => (c.init.method === 'DELETE' ? new Response(null, { status: 204 }) : c.url.endsWith('/test') ? json(phone, 202) : json(list)));
    const api = createHttpApi('', { fetchImpl });
    expect(await api.listAppDevices()).toEqual(list);
    expect(await api.testAppDevice('d 1')).toEqual(phone);
    await expect(api.revokeAppDevice('d 1')).resolves.toBeUndefined();
    const sent = real(calls);
    expect(sent.map((c) => [c.init.method, c.url])).toEqual([['GET', '/v1/me/devices'], ['POST', '/v1/me/devices/d%201/test'], ['DELETE', '/v1/me/devices/d%201']]);
    expect(sent[1]?.init.body).toBeUndefined();
    expect(hdr(sent[1])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(sent[2])['X-CSRF-Token']).toBe('csrf-test');
  });

  it('a throttled test keeps `retryAfterSeconds` for the panel; an unknown phone is device_not_found', async () => {
    const { fetchImpl } = fakeFetch((c) => (c.url.endsWith('/test')
      ? json({ type: 'about:blank', title: 'Too Many Requests', status: 429, code: 'test_throttled', retryAfterSeconds: 21 }, 429, 'application/problem+json')
      : json({ type: 'about:blank', title: 'Not Found', status: 404, code: 'device_not_found' }, 404, 'application/problem+json')));
    const api = createHttpApi('', { fetchImpl });
    await expect(api.testAppDevice('d1')).rejects.toMatchObject({ problem: { status: 429, code: 'test_throttled', retryAfterSeconds: 21 } });
    await expect(api.revokeAppDevice('d1')).rejects.toMatchObject({ problem: { status: 404, code: 'device_not_found' } });
  });
});
