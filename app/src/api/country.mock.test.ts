import { describe, expect, it } from 'vitest';
import { seedAdmin, seedCustomer } from '@/api/mock/seed';
import type { SignupRequest } from '@/api/types';
import { makeApi } from '@/test/render';

/* The mock API answers like the backend (backend/test/integration/account-country.test.ts): the same rules, codes and shapes for the country of the account. */

const CONSENTS = { terms: true, privacy: true, healthData: true, termsVersion: 'test' } as const;
const signupBody = (extra: Partial<SignupRequest> = {}, email = 'new.user@example.com'): SignupRequest => ({ email, password: 'correct-horse-battery', locale: 'en', timezone: 'UTC', consents: CONSENTS, ...extra });
const order = (extra: Record<string, unknown> = {}) => ({ planId: 'trial-14d', subdomain: `person-${Math.random().toString(36).slice(2, 8)}`, apiSecret: 'free-secret-1234567', method: 'card' as const, ...extra });
const caught = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { problem: { code: string; status: number; country?: string; region?: string; errors?: { field: string }[] } });

describe('mock API: GET /v1/country/hint', () => {
  it('suggests Poland for the demo visitor, and says it came from the language', async () => {
    expect(await makeApi().getCountryHint()).toEqual({ country: 'PL', source: 'language' });
  });

  it('answers what a scenario says: another country, or no hint', async () => {
    expect(await makeApi((db) => void (db.flags.countryHint = 'DE')).getCountryHint()).toEqual({ country: 'DE', source: 'language' });
    expect(await makeApi((db) => void (db.flags.countryHint = null)).getCountryHint()).toEqual({ country: null, source: null });
  });
});

describe('mock API: sign-up with a country', () => {
  it('stores the declared country, normalized, and GET /v1/me and the session return it', async () => {
    const api = makeApi();
    await api.signup(signupBody({ country: ' uk ' }));
    expect((await api.getMe()).country).toBe('GB');
    expect(await api.getSession()).toMatchObject({ authenticated: true, role: 'customer', country: 'GB' });
  });

  it('without a country the account has none (null), as before', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    expect((await api.getMe()).country).toBeNull();
    expect((await api.getSession()).country).toBeNull();
  });

  it('a value that is not a country is 422 validation_error on the field `country`, and no account is created', async () => {
    const api = makeApi();
    for (const country of ['ZZ', 'XX', 'T1', 'EU', 'Poland', '', 'ß', 'ﬁ']) {
      const e = await caught(api.signup(signupBody({ country })));
      expect(e, country).toMatchObject({ problem: { code: 'validation_error', status: 422 } });
      expect(e?.problem.errors?.[0]?.field).toBe('country');
    }
    expect(api.getDb().account).toBeNull();
    expect(api.getDb().counters.signups).toBe(0);
  });

  it.each([['US', 'US'], ['CA', 'CA'], ['us', 'US']])('refuses %s with 409 region_not_open: nothing is created, no session', async (sent, country) => {
    const api = makeApi();
    const e = await caught(api.signup(signupBody({ country: sent })));
    expect(e).toMatchObject({ problem: { code: 'region_not_open', status: 409, country, region: 'us-east' } });
    expect(api.getDb().account).toBeNull();
    expect(api.getDb().session).toBeNull();
    expect(api.getDb().counters.signups).toBe(0);
  });

  it('the closed countries are data of the scenario: a country the server adds is refused, and the UI list is not the authority', async () => {
    const api = makeApi((db) => void (db.flags.closedCountries = { BR: 'sa-east' }));
    expect(await caught(api.signup(signupBody({ country: 'BR' })))).toMatchObject({ problem: { code: 'region_not_open', country: 'BR', region: 'sa-east' } });
    await api.signup(signupBody({ country: 'US' }, 'us.user@example.com')); // not closed in this scenario
    expect((await api.getMe()).country).toBe('US');
  });
});

describe('mock API: checkout and the country of the account', () => {
  it('an account without a country gets the one in the order', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    await api.checkout(order({ country: 'cz' }), 'country-key-0001');
    expect((await api.getMe()).country).toBe('CZ');
  });

  it('an account that has a country ignores the one in the order', async () => {
    const api = makeApi();
    await api.signup(signupBody({ country: 'PL' }));
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    await api.checkout(order({ country: 'DE' }), 'country-key-0002');
    expect((await api.getMe()).country).toBe('PL');
  });

  it('an order without a country leaves the account without one', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    await api.checkout(order(), 'country-key-0003');
    expect((await api.getMe()).country).toBeNull();
  });

  it('US and CA in the order: 409 region_not_open before anything is created, and the country is not saved', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const e = await caught(api.checkout(order({ country: 'US' }), 'country-key-0004'));
    expect(e).toMatchObject({ problem: { code: 'region_not_open', status: 409, country: 'US' } });
    expect(api.getDb().subscription).toBeNull();
    expect(api.getDb().instance).toBeNull();
    expect((await api.getMe()).country).toBeNull();
  });

  it('an account whose own country is a closed region (entered by support) cannot order', async () => {
    const api = makeApi((db) => {
      seedCustomer(db);
      db.account!.country = 'CA';
    });
    expect(await caught(api.checkout(order(), 'country-key-0005'))).toMatchObject({ problem: { code: 'region_not_open', country: 'CA' } });
  });

  it('a country in the order that is not a country is 422', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const e = await caught(api.checkout(order({ country: 'ZZ' }), 'country-key-0006'));
    expect(e).toMatchObject({ problem: { code: 'validation_error', status: 422 } });
    expect(e?.problem.errors?.[0]?.field).toBe('country');
  });
});

describe('mock API: checkout judges the country where the backend does, and saves it only when the order goes through', () => {
  it('a closed country is refused before the subdomain is looked at: region_not_open, not subdomain_taken', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const e = await caught(api.checkout(order({ country: 'US', subdomain: 'kasia-cgm' }), 'country-key-0010')); // kasia-cgm is taken in the demo data
    expect(e).toMatchObject({ problem: { code: 'region_not_open', country: 'US', region: 'us-east' } });
    expect(await caught(api.checkout(order({ subdomain: 'kasia-cgm' }), 'country-key-0011'))).toMatchObject({ problem: { code: 'subdomain_taken' } });
  });

  it('an order that fails later (subdomain taken) saves no country on the account', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    expect(await caught(api.checkout(order({ country: 'DE', subdomain: 'kasia-cgm' }), 'country-key-0012'))).toMatchObject({ problem: { code: 'subdomain_taken' } });
    expect((await api.getMe()).country).toBeNull();
  });

  it('an order refused for an unpaid person (outstanding_payment) saves no country on the account', async () => {
    const api = makeApi((db) => {
      seedCustomer(db, { status: 'suspended' });
      db.account!.country = null;
    });
    expect(await caught(api.checkout(order({ country: 'DE' }), 'country-key-0013'))).toMatchObject({ problem: { code: 'outstanding_payment' } });
    expect((await api.getMe()).country).toBeNull();
  });

  it('the region in region_not_open is the one the data says, not a fixed one', async () => {
    const api = makeApi((db) => void (db.flags.closedCountries = { PL: 'eu-test' }));
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    expect(await caught(api.checkout(order({ country: 'PL' }), 'country-key-0014'))).toMatchObject({ problem: { code: 'region_not_open', country: 'PL', region: 'eu-test' } });
  });
});

describe('mock API: PUT /v1/me/country', () => {
  it('sets the country of an account that has none; the same value again is not a change', async () => {
    const api = makeApi();
    await api.signup(signupBody());
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    expect(await api.setCountry(' cz ')).toEqual({ country: 'CZ' });
    expect((await api.getMe()).country).toBe('CZ');
    expect(await api.setCountry('CZ')).toEqual({ country: 'CZ' });
  });

  it('corrects the country before the first person exists', async () => {
    const api = makeApi();
    await api.signup(signupBody({ country: 'SK' }));
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    expect(await api.setCountry('uk')).toEqual({ country: 'GB' });
    expect((await api.getSession()).country).toBe('GB');
  });

  it('is locked once a person exists: 409 country_locked, and the country stays', async () => {
    const api = makeApi();
    await api.signup(signupBody({ country: 'PL' }));
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    await api.checkout(order(), 'country-key-0020'); // a pending order is a person already
    expect(await caught(api.setCountry('DE'))).toMatchObject({ problem: { code: 'country_locked', status: 409 } });
    expect((await api.getMe()).country).toBe('PL');
    expect(await api.setCountry('PL')).toEqual({ country: 'PL' }); // the value it has is not a change
  });

  it('an account without a country (from before the field) can set it even with people', async () => {
    const api = makeApi((db) => {
      seedCustomer(db);
      db.account!.country = null;
    });
    expect(await api.setCountry('DE')).toEqual({ country: 'DE' });
    expect(await caught(api.setCountry('PL'))).toMatchObject({ problem: { code: 'country_locked' } });
  });

  it('refuses a country whose region is not open, with the region from the data, and a value that is not a country', async () => {
    const api = makeApi((db) => void (db.flags.closedCountries = { CA: 'ca-central' }));
    await api.signup(signupBody({ country: 'PL' }));
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    expect(await caught(api.setCountry('ca'))).toMatchObject({ problem: { code: 'region_not_open', country: 'CA', region: 'ca-central' } });
    const bad = await caught(api.setCountry('ß'));
    expect(bad).toMatchObject({ problem: { code: 'validation_error', status: 422 } });
    expect(bad?.problem.errors?.[0]?.field).toBe('country');
    expect((await api.getMe()).country).toBe('PL');
  });

  it('needs a customer session: 401 without one, 403 for an administrator', async () => {
    expect(await caught(makeApi().setCountry('PL'))).toMatchObject({ problem: { status: 401 } });
    expect(await caught(makeApi((db) => seedAdmin(db)).setCountry('PL'))).toMatchObject({ problem: { status: 403, code: 'forbidden' } });
  });
});

describe('mock API: waiting list with a country', () => {
  const join = (api: ReturnType<typeof makeApi>, extra: Record<string, unknown> = {}, email = 'wait@example.com') => api.joinWaitlist({ email, locale: 'en', consent: true, ...extra });

  it('records the country, normalized; the entry keeps the first one', async () => {
    const api = makeApi();
    await join(api, { country: 'us' });
    await join(api, { country: 'CA' });
    expect(api.getDb().waitlistCountry).toEqual({ 'wait@example.com': 'US' });
  });

  it('works without a country, and a value that is not a country is 422', async () => {
    const api = makeApi();
    expect((await join(api)).position).toBeGreaterThan(0);
    expect(api.getDb().waitlistCountry).toEqual({});
    const e = await caught(join(api, { country: 'ZZ' }, 'other@example.com'));
    expect(e).toMatchObject({ problem: { code: 'validation_error', status: 422 } });
    expect(e?.problem.errors?.[0]?.field).toBe('country');
  });
});

describe('mock API: the admin sees the country of an account', () => {
  it('the customer list and the client drawer carry it (AdminAccount.country, AdminClient.country)', async () => {
    const api = makeApi((db) => seedAdmin(db));
    const rows = await api.listAdminCustomers({});
    const anna = rows.find((r) => r.id === 'sub_anna');
    expect(anna?.country).toBe('DE');
    expect((await api.getAdminClient('sub_anna')).country).toBe('DE');
  });
});
