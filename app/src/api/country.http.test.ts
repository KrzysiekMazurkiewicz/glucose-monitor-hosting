import { describe, expect, it } from 'vitest';
import { createHttpApi as createRaw, type HttpOptions } from './http';
import { toProblem } from './problem';

/* The HTTP adapter and the country (backend/openapi.yaml: GET /v1/country/hint, `country` on signup, waitlist, /v1/me and the admin DTOs). */

const createHttpApi = (o: HttpOptions = {}) => createRaw('', { readCookie: (n) => (n === 'gh_csrf' ? 'csrf-test' : undefined), storage: { removeItem: () => undefined }, ...o });

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (c: Call) => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const c = { url: String(input), init: init ?? {} };
    calls.push(c);
    return respond(c);
  };
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
const hdr = (c: Call | undefined) => (c?.init.headers ?? {}) as Record<string, string>;
const bodyOf = (c: Call | undefined) => JSON.parse(String(c?.init.body)) as Record<string, unknown>;

describe('GET /v1/country/hint', () => {
  it('is a plain GET without a session, a CSRF token or an idempotency key, and returns {country, source} as it is', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ country: 'PL', source: 'ip' }));
    expect(await createHttpApi({ fetchImpl }).getCountryHint()).toEqual({ country: 'PL', source: 'ip' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/country/hint');
    expect(calls[0]?.init.method).toBe('GET');
    expect(hdr(calls[0])['X-CSRF-Token']).toBeUndefined();
    expect(hdr(calls[0])['Idempotency-Key']).toBeUndefined();
  });

  it('no hint is {country: null, source: null}', async () => {
    const { fetchImpl } = fakeFetch(() => json({ country: null, source: null }));
    expect(await createHttpApi({ fetchImpl }).getCountryHint()).toEqual({ country: null, source: null });
  });
});

describe('the country on the wire', () => {
  it('POST /v1/signup and POST /v1/waitlist carry `country` (both are public: no CSRF fetch)', async () => {
    const { fetchImpl, calls } = fakeFetch((c) => (c.url === '/v1/auth/csrf' ? json({ csrfToken: 'c' }) : c.url === '/v1/waitlist' ? json({ position: 3 }, 202) : json({ accountId: 'a', session: { tokenType: 'cookie', expiresAt: '2026-10-05T00:00:00Z' } }, 201)));
    const api = createHttpApi({ fetchImpl });
    await api.signup({ email: 'a@x.test', locale: 'en', timezone: 'UTC', country: 'PL', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } });
    await api.joinWaitlist({ email: 'a@x.test', locale: 'en', consent: true, country: 'US' });
    const sent = calls.filter((c) => !c.url.endsWith('/v1/auth/csrf'));
    expect(sent.map((c) => c.url)).toEqual(['/v1/signup', '/v1/waitlist']);
    expect(bodyOf(sent[0]).country).toBe('PL');
    expect(bodyOf(sent[1]).country).toBe('US');
  });

  it('POST /v1/checkout carries `country` and the Idempotency-Key', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ subscriptionId: 's', instanceId: 'i', status: 'pending', payment: {}, instanceUrl: 'u' }, 201));
    await createHttpApi({ fetchImpl }).checkout({ planId: 'trial', subdomain: 'abc', apiSecret: 'a-very-long-secret', country: 'CZ' }, 'key-0001-key');
    expect(bodyOf(calls[0]).country).toBe('CZ');
    expect(hdr(calls[0])['Idempotency-Key']).toBe('key-0001-key');
  });
});

describe('PUT /v1/me/country', () => {
  it('sends {country} with the CSRF token (it is a mutation of the signed-in account) and returns {country}', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json({ country: 'DE' }));
    expect(await createHttpApi({ fetchImpl }).setCountry('de')).toEqual({ country: 'DE' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/me/country');
    expect(calls[0]?.init.method).toBe('PUT');
    expect(bodyOf(calls[0])).toEqual({ country: 'de' }); // the server normalizes
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(calls[0])['Idempotency-Key']).toBeUndefined();
  });

  it('409 country_locked and 409 region_not_open come back as problems the form can read', async () => {
    const locked = fakeFetch(() => json({ type: 'https://glucarehub.com/problems/country-locked', title: 'Conflict', status: 409, code: 'country_locked' }, 409, 'application/problem+json'));
    expect(toProblem(await createHttpApi({ fetchImpl: locked.fetchImpl }).setCountry('DE').catch((e: unknown) => e))).toMatchObject({ status: 409, code: 'country_locked' });
    const closed = fakeFetch(() => json({ type: 'https://glucarehub.com/problems/region-not-open', title: 'Conflict', status: 409, code: 'region_not_open', country: 'US', region: 'us-east' }, 409, 'application/problem+json'));
    expect(toProblem(await createHttpApi({ fetchImpl: closed.fetchImpl }).setCountry('US').catch((e: unknown) => e))).toMatchObject({ code: 'region_not_open', country: 'US', region: 'us-east' });
  });
});

describe('GET /v1/me and the session view', () => {
  const me = (country: unknown, role = 'customer') => json({ id: 'a', email: 'x@y.test', role, country, subscription: null, instance: null });

  it('getSession returns the country of the account (a code or null) next to the role', async () => {
    expect(await createHttpApi({ fetchImpl: fakeFetch(() => me('PL')).fetchImpl }).getSession()).toEqual({ authenticated: true, email: 'x@y.test', role: 'customer', country: 'PL' });
    expect(await createHttpApi({ fetchImpl: fakeFetch(() => me(null)).fetchImpl }).getSession()).toEqual({ authenticated: true, email: 'x@y.test', role: 'customer', country: null });
  });

  it('an older backend that does not send the field gives a session without it (the wizard then asks for the country)', async () => {
    const { fetchImpl } = fakeFetch(() => json({ id: 'a', email: 'x@y.test', role: 'customer', subscription: null, instance: null }));
    expect(await createHttpApi({ fetchImpl }).getSession()).toEqual({ authenticated: true, email: 'x@y.test', role: 'customer' });
  });
});

describe('409 region_not_open', () => {
  it('keeps the country and the region of the problem', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucarehub.com/problems/region-not-open', title: 'Conflict', status: 409, code: 'region_not_open', country: 'US', region: 'us-east' }, 409, 'application/problem+json'));
    const err = await createHttpApi({ fetchImpl }).signup({ email: 'a@x.test', locale: 'en', timezone: 'UTC', country: 'US', consents: { terms: true, privacy: true, healthData: true, termsVersion: 'v' } }).catch((e: unknown) => e);
    expect(toProblem(err)).toMatchObject({ code: 'region_not_open', status: 409, country: 'US', region: 'us-east' });
  });

  it('country and region that are not text are dropped', async () => {
    const { fetchImpl } = fakeFetch(() => json({ type: 'https://glucarehub.com/problems/region-not-open', title: 'Conflict', status: 409, code: 'region_not_open', country: 7, region: null }, 409, 'application/problem+json'));
    const err = await createHttpApi({ fetchImpl }).checkout({ planId: 'trial', subdomain: 'abc', apiSecret: 'a-very-long-secret' }, 'key-0002-key').catch((e: unknown) => e);
    const problem = toProblem(err);
    expect(problem.code).toBe('region_not_open');
    expect(problem).not.toHaveProperty('country');
    expect(problem).not.toHaveProperty('region');
  });
});

describe('the admin sees the country', () => {
  it('GET /v1/admin/accounts: `country` is no longer a column of the mock only; an account without one is null', async () => {
    const account = (id: string, country: string | null | undefined) => ({
      id: `acc_${id}`,
      email: `${id}@x.test`,
      subdomain: id,
      ...(country === undefined ? {} : { country }),
      subscription: { id: `sub_${id}`, clientStatus: 'active', billingMode: 'recurring', planId: 'standard-month-eur', suspendedByAdmin: false, unrefundedPayments: [], paidWhileAdminSuspended: false },
    });
    const { fetchImpl } = fakeFetch(() => json({ items: [account('anna', 'DE'), account('piotr', null), account('old', undefined)] }));
    const rows = await createHttpApi({ fetchImpl }).listAdminCustomers({});
    expect(rows.map((r) => [r.subdomain, r.country])).toEqual([['anna', 'DE'], ['piotr', null], ['old', null]]);
  });

  it('GET /v1/admin/clients/{id} returns the country of the account for the drawer', async () => {
    const body = { subscriptionId: 's1', createdAt: '2026-09-01T00:00:00Z', country: 'CZ', people: [], payments: [], note: '' };
    const { fetchImpl, calls } = fakeFetch(() => json(body));
    expect((await createHttpApi({ fetchImpl }).getAdminClient('s1')).country).toBe('CZ');
    expect(calls[0]?.url).toBe('/v1/admin/clients/s1');
  });
});
