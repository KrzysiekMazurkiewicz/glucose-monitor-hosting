import { describe, expect, it, vi } from 'vitest';
import { makeProblem, problemFromResponse, toProblem, validationFailedText, ApiError, isSuspendedByAdmin } from './problem';
import { ACCOUNT_TRANSITIONS, canTransition, type AccountStatus, type ProblemCode } from './types';
import { MockApi } from './mock/mockApi';
import { REGULAR_PAYMENT_ID, UNKNOWN_PAYMENT_ID, emptyDb, seedAdmin, seedCustomer } from './mock/seed';

describe('account state machine', () => {
  it('allows only pending→active→past_due→suspended→deleted (+ recoveries)', () => {
    expect(canTransition('pending', 'active')).toBe(true);
    expect(canTransition('active', 'past_due')).toBe(true);
    expect(canTransition('past_due', 'active')).toBe(true);
    expect(canTransition('past_due', 'suspended')).toBe(true);
    expect(canTransition('suspended', 'active')).toBe(true);
    expect(canTransition('suspended', 'deleted')).toBe(true);
    expect(canTransition('active', 'suspended')).toBe(true); // admin / abuse suspension
    expect(canTransition('pending', 'suspended')).toBe(false);
    expect(canTransition('suspended', 'past_due')).toBe(false);
    expect(canTransition('deleted', 'active')).toBe(false);
    expect(ACCOUNT_TRANSITIONS.deleted).toEqual([]);
    const all: AccountStatus[] = ['pending', 'active', 'past_due', 'suspended', 'deleted'];
    for (const s of all) expect(ACCOUNT_TRANSITIONS[s]).toBeDefined();
  });
});

describe('RFC 7807 mapping', () => {
  it('keeps type/title/status and extension members (code, errors[]) of a problem+json body', () => {
    const p = problemFromResponse(422, {
      type: 'https://glucohost.example/problems/subdomain_taken',
      title: 'Nope',
      status: 422,
      code: 'subdomain_taken',
      errors: [{ field: 'instance.subdomain', code: 'taken', message: 'taken' }],
    });
    expect(p.code).toBe('subdomain_taken');
    expect(p.status).toBe(422);
    expect(p.errors?.[0]).toEqual({ field: 'instance.subdomain', code: 'taken', message: 'taken' });
  });

  it('passes `reason` through (422 subdomain_invalid) and drops a non-string one', () => {
    const body = { type: 'https://glucohost.example/problems/subdomain-invalid', title: 'x', status: 422, code: 'subdomain_invalid', detail: 'Subdomain is not allowed: invalid_chars' };
    expect(problemFromResponse(422, { ...body, reason: 'invalid_chars' }).reason).toBe('invalid_chars');
    expect(problemFromResponse(422, { ...body, reason: 5 }).reason).toBeUndefined();
    expect(problemFromResponse(422, body).reason).toBeUndefined();
  });

  it('accepts the webhook codes invalid_signature, webhook_event_not_found and not_in_review as they are', () => {
    const cases: [number, ProblemCode][] = [[400, 'invalid_signature'], [404, 'webhook_event_not_found'], [409, 'not_in_review']];
    for (const [status, code] of cases) {
      const p = problemFromResponse(status, { type: `https://glucohost.example/problems/${code.replace(/_/g, '-')}`, title: 'x', status, code });
      expect(p.code).toBe(code);
      expect(p.status).toBe(status);
    }
  });

  it('derives the code from the problem type URI or the HTTP status when the extension is missing', () => {
    expect(problemFromResponse(409, { title: 'x', type: 'https://glucohost.example/problems/capacity_full' }).code).toBe('capacity_full');
    expect(problemFromResponse(429, { title: 'x' }).code).toBe('rate_limited');
    expect(problemFromResponse(401, { title: 'x' }).code).toBe('unauthorized');
  });

  it('maps non-problem bodies (HTML from a proxy, nothing) and fetch failures without throwing', () => {
    const p = problemFromResponse(502, '<html>Bad gateway</html>');
    expect(p.status).toBe(502);
    expect(p.code).toBe('server_error');
    expect(problemFromResponse(404, null).code).toBe('not_found');
    expect(toProblem(new TypeError('Failed to fetch')).code).toBe('network_error');
    expect(toProblem(new ApiError(makeProblem('forbidden', 403, 'x'))).code).toBe('forbidden');
  });
});

describe('RFC 7807 – backend specifics', () => {
  it('suspended_by_admin: hyphen in the type URI ↔ underscore in `code`, and suspensionReason is kept', () => {
    const p = problemFromResponse(409, { type: 'https://glucohost.example/problems/suspended-by-admin', title: 'x', status: 409, code: 'suspended_by_admin', suspensionReason: 'admin' });
    expect(p.code).toBe('suspended_by_admin');
    expect(p.suspensionReason).toBe('admin');
    expect(isSuspendedByAdmin(p)).toBe(true);
    expect(isSuspendedByAdmin(makeProblem('transition_not_allowed', 409, 'x'))).toBe(false);
  });

  it('an untyped 409 is the backend state-machine error transition_not_allowed', () => {
    expect(problemFromResponse(409, { title: 'x' }).code).toBe('transition_not_allowed');
  });
});

describe('mock backend – same shapes as openapi.yaml', () => {
  const settings = { units: 'mg/dl' as const, timezone: 'UTC', language: 'en' as const };
  const consents = { terms: true as const, privacy: true as const, healthData: true as const, termsVersion: 'v' };
  const fresh = () => new MockApi(emptyDb({ latencyMs: 0, stepMs: 5, confirmMs: 5 }), () => undefined);
  const base = { subdomain: 'idem-one', apiSecret: 'a-very-long-secret', settings, method: 'card' as const, planId: 'standard-month-eur' };

  it('GET /plans is one module per tier, with suggestedCurrency and nested prices', async () => {
    const plans = await fresh().getPlans();
    expect(plans.suggestedCurrency).toBe('EUR');
    expect(plans.items.map((p) => p.id)).toEqual(['trial', 'standard', 'plus']);
    expect(plans.items.find((p) => p.id === 'standard')?.prices.month?.EUR?.priceMinor).toBe(349);
    expect(plans.items.find((p) => p.id === 'standard')?.prices.month?.USD).toBeUndefined();
    expect(plans.items.find((p) => p.id === 'plus')?.prices.month).toBeUndefined();
  });

  it('checkout of a paid plan returns 201-shaped pending subscription with ONE Stripe redirect and requires an Idempotency-Key', async () => {
    const api = fresh();
    await api.signup({ email: 'idem@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    await expect(api.checkout(base, '')).rejects.toMatchObject({ problem: { code: 'idempotency_key_required', status: 400 } });
    const r = await api.checkout(base, 'key-00000');
    expect(r.status).toBe('pending');
    expect(r.payment.checkoutUrl).toMatch(/^\/mock\/checkout\//);
    expect(r.payment).toMatchObject({ method: 'card', billingMode: 'recurring', blikMode: null, amountMinor: 349, currency: 'EUR' });
  });

  it('same key + same body returns the same checkout without creating another; other body → 422 idempotency_key_reuse', async () => {
    const db = emptyDb({ latencyMs: 0 });
    const api = new MockApi(db, () => undefined);
    await api.signup({ email: 'idem@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const a = await api.checkout({ ...base }, 'key-11111');
    const b = await api.checkout({ ...base }, 'key-11111');
    expect(b.subscriptionId).toBe(a.subscriptionId);
    expect(db.counters.checkouts).toBe(1);
    await expect(api.checkout({ ...base, planId: 'standard-year-eur' }, 'key-11111')).rejects.toMatchObject({ problem: { code: 'idempotency_key_reuse', status: 422 } });
  });

  it('a free plan is activated without a provider: checkoutUrl is null', async () => {
    const api = fresh();
    await api.signup({ email: 'free@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    const r = await api.checkout({ ...base, planId: 'trial-14d', method: undefined }, 'key-free-1');
    expect(r.payment.checkoutUrl).toBeNull();
    expect(r.payment.amountMinor).toBe(0);
  });

  it('BLIK modes are recurring | manual_renewal (never automatic | manual_reminder)', async () => {
    for (const recurring of [false, true]) {
      const api = new MockApi(emptyDb({ latencyMs: 0, blikRecurring: recurring }), () => undefined);
      await api.signup({ email: `b${recurring}@example.com`, locale: 'pl', timezone: 'UTC', consents });
      api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
      const r = await api.checkout({ ...base, planId: 'standard-month-pln', method: 'blik' }, `k-blik-${recurring}`);
      expect(r.payment.billingMode).toBe(recurring ? 'recurring' : 'manual_renewal');
      expect(r.payment.blikMode).toBe(recurring ? 'recurring' : 'manual_renewal');
    }
    const caps = await fresh().getPaymentCapabilities();
    expect(caps.methods).toContain('blik');
    expect(caps.blikMode).toBe('manual_renewal');
    expect(caps.reminderDays).toEqual([7, 3, 1]);
  });

  it('PayPal is in the capabilities only when the scenario enables it', async () => {
    expect((await fresh().getPaymentCapabilities()).methods).toEqual(['card', 'blik', 'p24', 'sepa_debit']);
    const api = new MockApi(emptyDb({ latencyMs: 0, paypal: true }), () => undefined);
    expect((await api.getPaymentCapabilities()).methods).toContain('paypal');
  });

  it('subscription.suspensionReason is ALWAYS present and null outside suspended; dataRetainedUntil only when suspended', async () => {
    for (const [status, reason] of [
      ['active', null],
      ['past_due', null],
      ['suspended', 'payment'],
      ['suspended', 'admin'],
    ] as const) {
      const db = emptyDb({ latencyMs: 0 });
      seedCustomer(db, { status, ...(reason ? { suspensionReason: reason } : {}) });
      const sub = await new MockApi(db, () => undefined).getSubscription();
      expect(sub).toHaveProperty('suspensionReason');
      expect(sub.suspensionReason).toBe(reason);
      expect(sub.dataRetainedUntil !== null).toBe(status === 'suspended');
    }
  });

  it('admin suspension: renew and checkout answer 409 suspended_by_admin', async () => {
    const db = emptyDb({ latencyMs: 0 });
    seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' });
    const api = new MockApi(db, () => undefined);
    await expect(api.renew({ method: 'blik' }, 'k-renew-1')).rejects.toMatchObject({ problem: { status: 409, code: 'suspended_by_admin' } });
    await expect(api.checkout({ ...base, subdomain: 'other-one' }, 'k-check-1')).rejects.toMatchObject({ problem: { status: 409, code: 'suspended_by_admin' } });
  });

  it('payment suspension with manual_renewal: renew returns a Stripe session; the subscription turns active only after the (delayed) webhook', async () => {
    const db = emptyDb({ latencyMs: 0, confirmMs: 40 });
    seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' });
    const api = new MockApi(db, () => undefined);
    const r = await api.renew({ method: 'blik' }, 'k-renew-2');
    const id = r.payment.checkoutUrl?.split('/').pop() ?? '';
    const back = api.completeCheckout(id, 'approve');
    expect(back).toMatch(/^\/payment\/return/);
    // paid, but not confirmed yet → still suspended (this is what the "Confirming payment" screen waits for)
    expect((await api.getSubscription()).status).toBe('suspended');
    await vi.waitFor(async () => expect((await api.getSubscription()).status).toBe('active'), { timeout: 2000, interval: 10 });
    expect((await api.getSubscription()).suspensionReason).toBeNull();
    expect((await api.getSubscription()).dataRetainedUntil).toBeNull();
  });

  it('confirmHold: the payment is never confirmed (timeout scenario)', async () => {
    const db = emptyDb({ latencyMs: 0, confirmMs: 1, confirmHold: true });
    seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' });
    const api = new MockApi(db, () => undefined);
    const r = await api.renew({}, 'k-hold-xx');
    api.completeCheckout(r.payment.checkoutUrl?.split('/').pop() ?? '', 'approve');
    await new Promise((res) => setTimeout(res, 30));
    expect((await api.getSubscription()).status).toBe('suspended');
  });
});

describe('MockApi.verifyMagicLink', () => {
  const api = () => new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);

  it('success: returns a session token and signs the customer in', async () => {
    const a = api();
    const r = await a.verifyMagicLink('abcdef123456');
    expect(r.tokenType).toBe('cookie'); // SESSION_BEARER_ENABLED=false: no token in the body
    expect(r).not.toHaveProperty('token');
    expect(await a.getSession()).toMatchObject({ authenticated: true, role: 'customer' });
  });

  it('"expired" → 401 token_expired, "used" → 401 token_used, "invalid" / malformed → 401 invalid_token', async () => {
    const a = api();
    await expect(a.verifyMagicLink('expired')).rejects.toMatchObject({ problem: { status: 401, code: 'token_expired' } });
    await expect(a.verifyMagicLink('used')).rejects.toMatchObject({ problem: { status: 401, code: 'token_used' } });
    await expect(a.verifyMagicLink('invalid')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    await expect(a.verifyMagicLink('abc')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    await expect(a.verifyMagicLink('short')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
    expect(await a.getSession()).toEqual({ authenticated: false });
  });

  it('an EMPTY token → 422 validation_error on field "token" (like the backend); a short one ("abc") stays 401 invalid_token', async () => {
    const a = api();
    await expect(a.verifyMagicLink('')).rejects.toMatchObject({ problem: { status: 422, code: 'validation_error', errors: [{ field: 'token', code: 'too_small' }] } });
    await expect(a.verifyMagicLink('abc')).rejects.toMatchObject({ problem: { status: 401, code: 'invalid_token' } });
  });

  it('a real token is one-time: second redemption → token_used; the db keeps no plain token', async () => {
    const a = api();
    await a.verifyMagicLink('one-time-abc');
    await expect(a.verifyMagicLink('one-time-abc')).rejects.toMatchObject({ problem: { code: 'token_used' } });
    expect(JSON.stringify(a.getDb())).not.toContain('one-time-abc');
  });

  it('offline → network_error', async () => {
    const a = new MockApi(emptyDb({ latencyMs: 0, offline: true }), () => undefined);
    await expect(a.verifyMagicLink('abcdef123456')).rejects.toMatchObject({ problem: { code: 'network_error' } });
  });
});

const settings = { units: 'mg/dl' as const, timezone: 'UTC', language: 'en' as const };
const consents = { terms: true as const, privacy: true as const, healthData: true as const, termsVersion: 'v' };
const fresh = () => new MockApi(emptyDb({ latencyMs: 0, stepMs: 5, confirmMs: 5 }), () => undefined);
const base = { subdomain: 'idem-one', apiSecret: 'a-very-long-secret', settings, method: 'card' as const, planId: 'standard-month-eur' };

describe('mock adapter mirrors the backend – admin, refunds, capabilities, instanceSettings', () => {
  const signedUp = async (flags: Parameters<typeof emptyDb>[0] = {}) => {
    const api = new MockApi(emptyDb({ latencyMs: 0, ...flags }), () => undefined);
    await api.signup({ email: 'x@example.com', locale: 'en', timezone: 'UTC', consents });
    api.confirmEmail(); // the link from the confirmation e-mail (AUD-001): only then the order
    return api;
  };
  const code = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => toProblem(e));

  it('capabilities: {methods, blikMode, reminderDays}; PayPal only with the flag', async () => {
    const caps = await fresh().getPaymentCapabilities();
    expect(caps).toEqual({ methods: ['card', 'blik', 'p24', 'sepa_debit'], currencies: { card: ['EUR', 'PLN'], blik: ['PLN'], p24: ['PLN'], sepa_debit: ['EUR'] }, blikMode: 'manual_renewal', reminderDays: [7, 3, 1] });
    const r = await new MockApi(emptyDb({ latencyMs: 0, blikRecurring: true, paypal: true }), () => undefined).getPaymentCapabilities();
    expect(r.methods).toEqual(['card', 'blik', 'paypal', 'p24', 'sepa_debit']);
    expect(r.currencies).toEqual({ card: ['EUR', 'PLN'], blik: ['PLN'], paypal: ['EUR', 'PLN'], p24: ['PLN'], sepa_debit: ['EUR'] });
    expect(r.blikMode).toBe('recurring');
  });

  it('checkout with method paypal while PayPal is off → 422 method_not_available (before the instanceSettings check); on → accepted, recurring (CONTRACT-DIFF §6.6)', async () => {
    const off = await signedUp();
    const bad = await code(off.checkout({ ...base, planId: 'standard-month-eur', method: 'paypal', instanceSettings: { units: 'mmol', bgHigh: 40 } }, 'key-paypal-off'));
    expect(bad).toMatchObject({ status: 422, code: 'method_not_available' });
    const on = await signedUp({ paypal: true });
    const r = await on.checkout({ ...base, planId: 'standard-month-eur', method: 'paypal' }, 'key-paypal-on');
    expect(r.payment.billingMode).toBe('recurring');
  });

  it('checkout/renew: BLIK for a plan in EUR → 422 currency_not_supported_for_method with method, currency, allowedCurrencies; PLN, card and the free plan pass', async () => {
    const api = await signedUp();
    const eur = await code(api.checkout({ ...base, planId: 'standard-month-eur', method: 'blik' }, 'key-cur-1'));
    expect(eur).toMatchObject({ status: 422, code: 'currency_not_supported_for_method', method: 'blik', currency: 'EUR', allowedCurrencies: ['PLN'] });
    expect(api.getDb().counters.checkouts).toBe(0); // nothing was created
    expect(api.getDb().counters.currencyRejections).toBe(1);
    // method availability still comes first (422 method_not_available), then the currency
    expect(await code(api.checkout({ ...base, planId: 'standard-month-eur', method: 'paypal' }, 'key-cur-2'))).toMatchObject({ code: 'method_not_available' });
    // the free plan is never checked, like the backend
    expect(await api.checkout({ ...base, planId: 'trial-14d', method: 'blik' }, 'key-cur-3')).toMatchObject({ status: 'pending' });
    const pln = await (await signedUp()).checkout({ ...base, subdomain: 'cur-pln', planId: 'standard-month-pln', method: 'blik' }, 'key-cur-4');
    expect(pln.payment.currency).toBe('PLN');
    // renewal: an EUR plan paid with BLIK
    const sub = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedCustomer(sub.getDb(), { status: 'suspended', suspensionReason: 'payment', planId: 'standard-month-eur', method: 'blik', billingMode: 'manual_renewal' });
    expect(await code(sub.renew({ method: 'blik' }, 'key-cur-5'))).toMatchObject({ status: 422, code: 'currency_not_supported_for_method', currency: 'EUR', allowedCurrencies: ['PLN'] });
    expect((await sub.renew({ method: 'card' }, 'key-cur-6')).payment.method).toBe('card');
  });

  it('POST /auth/logout: customer and admin (also without 2FA); a second logout → 401 invalid_token (cookie session); the session is gone', async () => {
    const adm = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedAdmin(adm.getDb());
    await adm.logout();
    expect(adm.getDb().counters.logouts).toBe(1);
    expect(await adm.getSession()).toEqual({ authenticated: false });
    expect(await code(adm.logout())).toMatchObject({ status: 401, code: 'invalid_token' });
    const no2fa = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedAdmin(no2fa.getDb(), { otp: false });
    await no2fa.logout();
    expect(no2fa.getDb().session).toBeNull();
  });

  it('GET /me: every key is present (status, subscription, instance may be null) for a customer without a subscription and for an admin', async () => {
    const keys = ['id', 'email', 'emailVerified', 'passwordSet', 'role', 'locale', 'timezone', 'country', 'createdAt', 'status', 'subscription', 'instance', 'instances', 'suspendedAt', 'dataDeletionAt'];
    const admin = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedAdmin(admin.getDb());
    const a = await admin.getMe();
    expect(Object.keys(a).sort()).toEqual([...keys].sort());
    expect(a).toMatchObject({ role: 'admin', status: null, subscription: null, instance: null });
    const c = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    await c.signup({ email: 'nosub@example.com', locale: 'en', timezone: 'UTC', consents });
    const m = await c.getMe();
    expect(Object.keys(m).sort()).toEqual([...keys].sort());
    expect(m).toMatchObject({ role: 'customer', status: null, subscription: null, instance: null, instances: [] });
  });

  it('checkout instanceSettings: every semantic error is a 422 invalid_instance_settings with errors[{field, code}]; structural ones are validation_error', async () => {
    const api = await signedUp();
    const go = (is: NonNullable<Parameters<typeof api.checkout>[0]['instanceSettings']>, n: string) => code(api.checkout({ ...base, planId: 'standard-month-eur', method: 'card', instanceSettings: is }, n));
    const cases: [Parameters<typeof go>[0], string, string][] = [
      [{ units: 'mmol', bgHigh: 40 }, 'instanceSettings.bgHigh', 'out_of_range'],
      [{ units: 'mmol', bgTargetTop: 180 }, 'instanceSettings.bgTargetTop', 'wrong_units'],
      [{ units: 'mg/dl', bgHigh: 10 }, 'instanceSettings.bgHigh', 'wrong_units'],
      [{ bgLow: 90, bgTargetBottom: 80 }, 'instanceSettings.bgLow', 'threshold_order'],
      [{ alarmTimeagoWarn: 60 }, 'instanceSettings.alarmTimeagoWarn', 'timeago_order'],
    ];
    for (const [i, [is, field, c]] of cases.entries()) {
      const p = await go(is, `key-is-${i}`);
      expect(p, c).toMatchObject({ status: 422, code: 'invalid_instance_settings' });
      expect(p?.errors?.[0]).toMatchObject({ field, code: c });
    }
    // a threshold left out takes the Nightscout default: bgTargetTop 16.6 mmol/L (299 mg/dL) without bgHigh collides with the default 260 mg/dL
    const missing = await go({ units: 'mmol', bgTargetTop: 16.6 }, 'key-is-default');
    expect(missing).toMatchObject({ status: 422, code: 'invalid_instance_settings' });
    expect(missing?.errors?.[0]).toMatchObject({ field: 'instanceSettings.bgLow', code: 'threshold_order' });
    expect(await go({ alarmTimeagoWarn: 4 }, 'key-is-x1')).toMatchObject({ status: 422, code: 'validation_error' });
    expect(await go({ bogus: 1 } as never, 'key-is-x2')).toMatchObject({ status: 422, code: 'validation_error' });
    expect(api.getDb().counters.alarmAudits).toBe(0);
  });

  it('thresholds are read in instanceSettings.units ?? settings.units (no silent conversion)', async () => {
    const api = await signedUp();
    // settings.units = mg/dl, the thresholds are mmol values without `units` → wrong_units, not a quiet conversion
    const p = await code(api.checkout({ ...base, planId: 'standard-month-eur', method: 'card', instanceSettings: { bgHigh: 10 } }, 'key-units-1'));
    expect(p?.errors?.[0]).toMatchObject({ code: 'wrong_units' });
    const ok = await code(api.checkout({ ...base, settings: { units: 'mmol' }, planId: 'standard-month-eur', method: 'card', instanceSettings: { bgHigh: 10, bgTargetTop: 8 } }, 'key-units-2'));
    expect(ok).toBeNull();
  });

  it('disabling a low alarm writes the audit instance_settings.alarms_disabled once', async () => {
    const api = await signedUp();
    await api.checkout({ ...base, planId: 'standard-month-eur', method: 'card', instanceSettings: { alarmLow: false } }, 'key-alarm-1');
    expect(api.getDb().counters.alarmAudits).toBe(1);
  });

  describe('admin', () => {
    const adminApi = () => new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    const login = (api: MockApi, totp = '123456', extra: Partial<{ email: string; password: string }> = {}) => api.adminLogin({ email: 'admin@glucohost.example', password: 'pw', totp, ...extra });

    it('POST /auth/login never signs an admin in (401 invalid_credentials)', async () => {
      const api = adminApi();
      expect(await code(api.login({ email: 'admin@glucohost.example', password: 'pw' }))).toMatchObject({ status: 401, code: 'invalid_credentials' });
    });

    it('admin login: wrong password / non-admin → 401 invalid_credentials; 000000 and a replayed code → 401 totp_required; bad format → 422 on totp', async () => {
      const api = adminApi();
      expect(await code(login(api, '123456', { password: 'wrong' }))).toMatchObject({ status: 401, code: 'invalid_credentials' });
      expect(await code(login(api, '123456', { email: 'someone@example.com' }))).toMatchObject({ status: 401, code: 'invalid_credentials' });
      expect(await code(login(api, '000000'))).toMatchObject({ status: 401, code: 'totp_required' });
      const bad = await code(login(api, '12ab'));
      expect(bad).toMatchObject({ status: 422, code: 'validation_error' });
      expect(bad?.errors?.[0]?.field).toBe('totp');
      expect((await login(api, '111111')).tokenType).toBe('cookie');
      expect((await api.getSession()).role).toBe('admin');
      // anti-replay: the same code is spent
      const again = adminApi();
      await login(again, '222222');
      await again.logout().catch(() => undefined);
      expect(await code(login(again, '222222'))).toMatchObject({ code: 'totp_required' });
    });

    it('session lasts 2 h; /me of an admin has role=admin and subscription = instance = null; the other /me* → 403 forbidden', async () => {
      const api = adminApi();
      const s = await login(api, '333333');
      const left = new Date(s.expiresAt).getTime() - Date.now();
      expect(left).toBeGreaterThan(119 * 60_000);
      expect(left).toBeLessThanOrEqual(120 * 60_000);
      const me = await api.getMe();
      expect(me).toMatchObject({ role: 'admin', subscription: null, instance: null });
      expect(await code(api.getSubscription())).toMatchObject({ status: 403, code: 'forbidden' });
      expect(await code(api.getBackups())).toMatchObject({ status: 403, code: 'forbidden' });
    });

    it('a customer on /admin/* → 403; an admin session without 2FA → 403 admin_2fa_required everywhere', async () => {
      const api = await signedUp();
      expect(await code(api.listAdminCustomers({}))).toMatchObject({ status: 403 });
      const noOtp = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
      seedAdmin(noOtp.getDb(), { otp: false });
      expect(await code(noOtp.listAdminCustomers({}))).toMatchObject({ status: 403, code: 'admin_2fa_required' });
      expect(await code(noOtp.getMe())).toMatchObject({ status: 403, code: 'admin_2fa_required' });
      expect(await code(noOtp.markPaymentRefunded(UNKNOWN_PAYMENT_ID))).toMatchObject({ status: 403, code: 'admin_2fa_required' });
    });

    it('unrefunded payments: listed with amount/currency/date, filter "refund", idempotent mark-refunded with ONE audit entry', async () => {
      const api = adminApi();
      await login(api, '444444');
      const all = await api.listAdminCustomers({ status: 'all' });
      const flagged = all.filter((c) => c.paidWhileAdminSuspended);
      expect(flagged.map((c) => c.subdomain).sort()).toEqual(['lena-s', 'marek-w'].sort());
      const lena = flagged.find((c) => c.id === 'sub_lena')!;
      expect(lena.unrefundedPayments).toHaveLength(2);
      expect(lena.unrefundedPayments[0]).toEqual({ id: expect.any(String), amountMinor: 349, currency: 'EUR', receivedAt: expect.any(String) });
      expect((await api.listAdminCustomers({ status: 'refund' })).every((c) => c.paidWhileAdminSuspended)).toBe(true);

      const id = lena.unrefundedPayments[0]!.id;
      const first = await api.markPaymentRefunded(id);
      expect(first).toMatchObject({ id, alreadyMarked: false });
      const second = await api.markPaymentRefunded(id);
      expect(second).toEqual({ ...first, alreadyMarked: true });
      expect(api.getDb().counters.refundAudits).toBe(1);
      const after = (await api.listAdminCustomers({ status: 'refund' })).find((c) => c.id === 'sub_lena')!;
      expect(after.unrefundedPayments.map((p) => p.id)).not.toContain(id);
      expect(after.paidWhileAdminSuspended).toBe(true); // the second payment is still open
      await api.markPaymentRefunded(after.unrefundedPayments[0]!.id);
      expect((await api.listAdminCustomers({ status: 'refund' })).some((c) => c.id === 'sub_lena')).toBe(false);
    });

    it('mark-refunded: unknown id → 404 payment_not_found; a payment not received on an admin-suspended account → 409', async () => {
      const api = adminApi();
      await login(api, '555555');
      expect(await code(api.markPaymentRefunded(UNKNOWN_PAYMENT_ID))).toMatchObject({ status: 404, code: 'payment_not_found' });
      expect(await code(api.markPaymentRefunded(REGULAR_PAYMENT_ID))).toMatchObject({ status: 409, code: 'payment_not_received_on_admin_suspended' });
    });
  });

  it('Stripe return URLs: success carries session_id, cancel carries canceled=1 (ctx order|renewal)', async () => {
    const api = await signedUp();
    const co = await api.checkout({ ...base, planId: 'standard-month-eur', method: 'card' }, 'key-return-1');
    const id = co.payment.checkoutUrl!.split('/').pop()!;
    expect(api.completeCheckout(id, 'cancel')).toBe('/payment/return?ctx=order&canceled=1');
    const co2 = await api.checkout({ ...base, planId: 'standard-month-eur', method: 'card' }, 'key-return-2');
    expect(api.completeCheckout(co2.payment.checkoutUrl!.split('/').pop()!, 'approve')).toMatch(/^\/payment\/return\?ctx=order&session_id=cs_/);
  });
});

describe('subdomainInvalidMessage (422 subdomain_invalid → text per reason)', () => {
  it('has a distinct message for every backend reason in PL, EN and DE and falls back to the generic one', async () => {
    const { createInstance } = await import('i18next');
    const { SUBDOMAIN_INVALID_REASONS, subdomainInvalidMessage } = await import('@/lib/i18nHelpers');
    const [en, pl, de] = await Promise.all([import('@/i18n/locales/en.json'), import('@/i18n/locales/pl.json'), import('@/i18n/locales/de.json')]);
    for (const [lng, res] of [['en', en.default], ['pl', pl.default], ['de', de.default]] as const) {
      const i = createInstance();
      await i.init({ lng, resources: { [lng]: { translation: res } }, interpolation: { escapeValue: false } });
      const seen = new Set<string>();
      for (const r of SUBDOMAIN_INVALID_REASONS) {
        const m = subdomainInvalidMessage(i.t, r);
        expect(m, `${lng}:${r}`).not.toBe(res.problem_subdomain_invalid);
        expect(m).not.toMatch(/^problem_/);
        seen.add(m);
      }
      expect(seen.size).toBe(SUBDOMAIN_INVALID_REASONS.length);
      expect(subdomainInvalidMessage(i.t, undefined)).toBe(res.problem_subdomain_invalid);
      expect(subdomainInvalidMessage(i.t, 'something_new')).toBe(res.problem_subdomain_invalid);
    }
  });
});

describe('admin seats – 422 validation_failed', () => {
  it('parses min and max from errors[] and ignores any other code', () => {
    const max = makeProblem('validation_failed', 422, 'Seat limit is out of range', { errors: [{ field: 'total', code: 'max', message: 'Must be at most 10' }] });
    const min = makeProblem('validation_failed', 422, 'Seat limit is out of range', { errors: [{ field: 'total', code: 'min', message: 'Must be at least 8' }] });
    expect(validationFailedText(max)).toEqual({ key: 'problem_validation_failed_total_max', values: { max: 10 } });
    expect(validationFailedText(min)).toEqual({ key: 'problem_validation_failed_total_min', values: { taken: 8 } });
    expect(validationFailedText(makeProblem('validation_failed', 422, 'x'))).toEqual({ key: 'problem_validation_failed' });
    expect(validationFailedText(makeProblem('validation_error', 422, 'x', { errors: [{ field: 'total', code: 'max', message: 'Must be at most 10' }] }))).toBeNull();
    expect(problemFromResponse(422, { type: 'about:blank', title: 'Seat limit is out of range', status: 422, code: 'validation_failed', errors: [{ field: 'total', code: 'max', message: 'Must be at most 10' }] }).code).toBe('validation_failed');
  });

  it('the mock returns optional seats.max (the technical bound), 422 validation_failed with errors[] above it, and allows a total below the taken seats', async () => {
    const api = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedAdmin(api.getDb());
    api.getDb().capacity = { total: 8, taken: 3, waitlist: 0 };
    api.getDb().seatMax = 10;
    expect((await api.getAdminSettings()).seats).toMatchObject({ total: 8, taken: 3, max: 10 });
    await expect(api.updateAdminSeats(20)).rejects.toMatchObject({ problem: { status: 422, code: 'validation_failed', errors: [{ field: 'total', code: 'max', message: 'Must be at most 10' }] } });
    // CONTRACT CHANGE: a total below the taken seats (3) used to be 422 min; it is now allowed, as a ceiling for new sign-ups only
    expect((await api.updateAdminSeats(1)).seats).toMatchObject({ total: 1, taken: 3 });
    await expect(api.updateAdminSeats(-1)).rejects.toMatchObject({ problem: { status: 422, code: 'validation_failed', errors: [{ field: 'total', code: 'min', message: 'Must be at least 0' }] } });
    expect((await api.updateAdminSeats(10)).seats).toMatchObject({ total: 10, max: 10 });

    const hidden = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
    seedAdmin(hidden.getDb());
    hidden.getDb().seatMax = null;
    expect((await hidden.getAdminSettings()).seats.max).toBeUndefined();
    await expect(hidden.updateAdminSeats(1001)).rejects.toMatchObject({ problem: { status: 422, code: 'validation_failed', errors: [{ field: 'total', code: 'max', message: 'Must be at most 1000' }] } });
  });
});

describe('500 internal_error (openapi Problem.code)', () => {
  it('is a ProblemCode; the code from the body wins, the type URI and a bare 500 also map to it', () => {
    const c: ProblemCode = 'internal_error';
    expect(c).toBe('internal_error');
    expect(problemFromResponse(500, { type: 'https://glucohost.example/problems/internal-error', title: 'Internal Server Error', status: 500, code: 'internal_error' }).code).toBe('internal_error');
    expect(problemFromResponse(500, { type: 'https://glucohost.example/problems/internal-error', title: 'x', status: 500 }).code).toBe('internal_error');
  });

  it('keeps the X-Request-Id of a 5xx (sanitised, max 64 chars) and ignores it for 4xx', () => {
    const body = { type: 'about:blank', title: 'x', status: 500, code: 'internal_error' };
    expect(problemFromResponse(500, body, 'req-123').requestId).toBe('req-123');
    expect(problemFromResponse(500, body, '<b>r1</b>' + 'x'.repeat(100)).requestId).toMatch(/^br1bxxx/);
    expect(problemFromResponse(500, body, 'a'.repeat(200)).requestId).toHaveLength(64);
    expect(problemFromResponse(502, '<html>', 'req-9').requestId).toBe('req-9');
    expect(problemFromResponse(422, { ...body, status: 422, code: 'validation_error' }, 'req-1').requestId).toBeUndefined();
  });
});

describe('mock: several Nightscout instances per account (backend: one subscription each)', () => {
  const order = (api: MockApi, subdomain: string, planId = 'trial-14d') =>
    api.checkout({ planId, subdomain, apiSecret: 'free-secret-1234567', method: 'card' }, `multi-${subdomain}-0001`);
  /** another person of the account: one free trial per account (AUD-058), so a paid plan, paid at once (the "webhook" settles it on the next read) */
  const orderPaid = async (api: MockApi, subdomain: string) => {
    const r = await order(api, subdomain, 'standard-month-eur');
    api.completeCheckout(r.payment.checkoutUrl?.split('/').pop() ?? '', 'approve');
    await api.getMe();
    return r;
  };

  it('a second checkout adds an instance; GET /me lists both, subscriptionId selects one; the limit is 5', async () => {
    const db = emptyDb({ latencyMs: 0, confirmMs: 0 });
    seedCustomer(db);
    const api = new MockApi(db, () => undefined);
    const first = (await api.getMe()).subscription!.id;
    const r = await order(api, 'second-one');
    expect(r.subscriptionId).not.toBe(first);
    const me = await api.getMe();
    expect(me.instances!.map((x) => x.subscription.id)).toEqual([first, r.subscriptionId]);
    expect((await api.getSubscription({ subscriptionId: first })).id).toBe(first);
    expect((await api.cancelSubscription(first)).cancelAtPeriodEnd).toBe(true);
    expect((await api.getSubscription({ subscriptionId: r.subscriptionId })).cancelAtPeriodEnd).toBe(false);
    await expect(api.getSubscription({ subscriptionId: 'sub_nope' })).rejects.toMatchObject({ problem: { status: 404 } });
    for (const sd of ['third-one', 'fourth-one', 'fifth-one']) await orderPaid(api, sd);
    await expect(order(api, 'sixth-one')).rejects.toMatchObject({ problem: { status: 409, code: 'instance_limit_reached', limit: 5 } });
  });

  it('an unpaid instance blocks another order (409 outstanding_payment)', async () => {
    const db = emptyDb({ latencyMs: 0 });
    seedCustomer(db, { status: 'past_due' });
    const api = new MockApi(db, () => undefined);
    await expect(order(api, 'second-two')).rejects.toMatchObject({ problem: { status: 409, code: 'outstanding_payment' } });
  });
});
