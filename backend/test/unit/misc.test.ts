import { describe, expect, it } from 'vitest';
import { computeMaxInstances, freeSlots } from '../../src/domain/capacity.js';
import { validateSubdomain } from '../../src/domain/subdomain.js';
import { SecretBox, generateKeyB64 } from '../../src/crypto/secretbox.js';
import { hotp, totpCode, verifyTotp, base32Decode, base32Encode } from '../../src/crypto/totp.js';
import { hashPassword, verifyPassword } from '../../src/crypto/password.js';
import { toClientStatus } from '../../src/domain/client-status.js';
import { SUB_STATUSES } from '../../src/domain/state-machine.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';
import { loadConfig } from '../../src/config.js';
import { StripePaymentProvider } from '../../src/infra/stripe-provider.js';
import { WebhookSignatureError } from '../../src/ports.js';
import Stripe from 'stripe';

describe('capacity budget', () => {
  it('floor((node - reserve) / mem_limit)', () => {
    expect(computeMaxInstances({ nodeMemoryMb: 24576, nodeReserveMb: 12800, instanceMemLimitMb: 192 })).toBe(61);
    expect(computeMaxInstances({ nodeMemoryMb: 1000, nodeReserveMb: 2000, instanceMemLimitMb: 192 })).toBe(0);
    expect(computeMaxInstances({ nodeMemoryMb: 4000, nodeReserveMb: 3000, instanceMemLimitMb: 192 })).toBe(5);
    expect(() => computeMaxInstances({ nodeMemoryMb: 1, nodeReserveMb: 0, instanceMemLimitMb: 0 })).toThrow();
  });
  it('free slots never negative', () => {
    expect(freeSlots({ nodeMemoryMb: 4000, nodeReserveMb: 3000, instanceMemLimitMb: 192 }, 9)).toBe(0);
  });
});

describe('subdomain validation', () => {
  it.each([
    ['anna-cgm', true], ['abc', true], ['Anna', true], ['a'.repeat(40), true],
    ['ab', false], ['a'.repeat(41), false], ['-abc', false], ['abc-', false], ['a--b', false], ['a_b', false], ['a.b', false],
    ['zażółć', false], ['admin', false], ['API', false], ['status', false], ['xn--abc', false], ['a b', false], ['', false], ['abc/../x', false],
  ])('%s -> %s', (name, ok) => {
    expect(validateSubdomain(name).ok).toBe(ok);
  });
  it('normalises to lower case', () => {
    expect(validateSubdomain(' Anna-CGM ')).toEqual({ ok: true, name: 'anna-cgm' });
  });
  it('nazwy hostów GlucareHub są zarezerwowane', () => {
    const names = ['app', 'api', 'www', 'mail', 'send', 'support', 'hello', 'billing', 'privacy', 'security', 'status', 'admin', 'staging', 'docs', 'blog', 'cdn', 'static', 'assets', 'noreply', 'smtp', 'imap', 'ftp', 'ns1', 'ns2', 'autodiscover', 'webmail', 'email', 'mta-sts', 'panel'];
    for (const name of names) expect(validateSubdomain(name), name).toEqual({ ok: false, reason: 'reserved' });
    expect(validateSubdomain('glucarehub')).toEqual({ ok: false, reason: 'reserved' });
  });
});

describe('secretbox AES-256-GCM', () => {
  const box = new SecretBox(generateKeyB64());
  it('round trips and is non-deterministic', () => {
    const a = box.encrypt('top-secret', 'instances.api_secret:1');
    const b = box.encrypt('top-secret', 'instances.api_secret:1');
    expect(a).not.toBe(b);
    expect(a).not.toContain('top-secret');
    expect(box.decrypt(a, 'instances.api_secret:1')).toBe('top-secret');
  });
  it('AAD binds ciphertext to its row: moving it to another tenant fails', () => {
    const a = box.encrypt('x', 'instances.api_secret:A');
    expect(() => box.decrypt(a, 'instances.api_secret:B')).toThrow();
  });
  it('detects tampering and wrong key', () => {
    const a = box.encrypt('x', 'k');
    const parts = a.split(':');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => box.decrypt(parts.join(':'), 'k')).toThrow();
    expect(() => new SecretBox(generateKeyB64()).decrypt(a, 'k')).toThrow();
    expect(() => new SecretBox(Buffer.from('short').toString('base64'))).toThrow();
  });
});

describe('TOTP (RFC 6238)', () => {
  it('matches RFC 6238 SHA-1 test vector (T=59 -> 94287082)', () => {
    const secret = Buffer.from('12345678901234567890');
    expect(hotp(secret, Math.floor(59 / 30), 8)).toBe('94287082');
    expect(hotp(secret, Math.floor(1111111109 / 30), 8)).toBe('07081804');
  });
  it('base32 round trip, verify window ±1 step and rejection', () => {
    const s = base32Encode(Buffer.from('12345678901234567890'));
    expect(base32Decode(s).toString()).toBe('12345678901234567890');
    const t = new Date('2026-01-01T00:00:10Z');
    const code = totpCode(s, t);
    expect(verifyTotp(s, code, t)).not.toBeNull();
    expect(verifyTotp(s, code, new Date(t.getTime() + 30_000))).not.toBeNull();
    expect(verifyTotp(s, code, new Date(t.getTime() + 120_000))).toBeNull();
    expect(verifyTotp(s, '000000x', t)).toBeNull();
  });
});

describe('argon2id', () => {
  it('hashes and verifies', async () => {
    const h = await hashPassword('correct horse battery');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'correct horse battery')).toBe(true);
    expect(await verifyPassword(h, 'wrong')).toBe(false);
    expect(await verifyPassword('garbage', 'x')).toBe(false);
  });
});

describe('client status mapping (agreed with UI: pending|active|past_due|suspended|deleted)', () => {
  it('maps every internal status and produces only the five agreed values', () => {
    const out = new Set(SUB_STATUSES.map(toClientStatus));
    expect([...out].sort()).toEqual(['active', 'deleted', 'past_due', 'pending', 'suspended']);
    expect(toClientStatus('scheduled_deletion')).toBe('suspended');
    expect(toClientStatus('provisioning')).toBe('pending');
    expect(toClientStatus('failed')).toBe('pending');
  });
});

describe('container spec (what the orchestrator asks Docker for)', () => {
  const cfg = loadConfig({ DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test' });
  const spec = buildContainerSpec(cfg, { id: 'iid', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'ns_anna_cgm', mongoUser: 'u_anna_cgm', mongoPassword: 'p@ss/w:rd', apiSecret: 's3cretvalue123', settings: { units: 'mmol' } });
  it('has limits, restart policy, network, healthcheck and labels', () => {
    expect(spec.memLimitMb).toBe(192);
    expect(spec.restart).toBe('unless-stopped');
    expect(spec.network).toBe('ns-saas');
    expect(spec.image).toBe('nightscout/cgm-remote-monitor:latest');
    expect(spec.labels.saas).toBe('true');
    expect(spec.labels['traefik.http.routers.ns-anna-cgm.rule']).toBe('Host(`anna-cgm.ns.example.test`)');
    expect(spec.healthcheck.test.join(' ')).toContain('/api/v1/status');
    expect(spec.env.DISPLAY_UNITS).toBe('mmol');
    expect(spec.env.MONGODB_URI).toContain('p%40ss%2Fw%3Ard');
    expect(spec.env.MONGODB_URI).toContain('/ns_anna_cgm?authSource=ns_anna_cgm');
  });
});

describe('StripePaymentProvider.parseWebhook (real Stripe SDK signature check, no network)', () => {
  const secret = 'whsec_unit_test_secret';
  const p = new StripePaymentProvider('sk_test_dummy', secret);
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'invoice.paid', created: 1_760_000_000, data: { object: {} } });
  const s = new Stripe('sk_test_dummy');
  it('accepts a correctly signed payload', () => {
    const header = s.webhooks.generateTestHeaderString({ payload, secret });
    const ev = p.parseWebhook(Buffer.from(payload), header);
    expect(ev.id).toBe('evt_1');
    expect(ev.created.getTime()).toBe(1_760_000_000_000);
  });
  it('rejects wrong secret, tampered body and missing header', () => {
    const bad = s.webhooks.generateTestHeaderString({ payload, secret: 'whsec_other' });
    expect(() => p.parseWebhook(Buffer.from(payload), bad)).toThrow(WebhookSignatureError);
    const good = s.webhooks.generateTestHeaderString({ payload, secret });
    expect(() => p.parseWebhook(Buffer.from(payload + ' '), good)).toThrow(WebhookSignatureError);
    expect(() => p.parseWebhook(Buffer.from(payload), undefined)).toThrow(WebhookSignatureError);
  });
});

describe('StripePaymentProvider.createCheckout (Stripe client stubbed)', () => {
  const base = {
    subscriptionId: 's1', accountId: 'a1', customerId: 'cus_1', method: 'card' as const, kind: 'initial' as const,
    plan: { id: 'standard-month-eur', priceMinor: 349, currency: 'EUR', interval: 'month', intervalCount: 1, providerPriceId: null },
    successUrl: 'https://x/ok', cancelUrl: 'https://x/no', idempotencyKey: 'k1',
  };
  const stub = () => {
    const p = new StripePaymentProvider('sk_test_dummy', 'whsec');
    const sessions: any[] = [];
    const coupons: any[] = [];
    (p as any).stripe = {
      checkout: { sessions: { create: async (params: any) => { sessions.push(params); return { id: 'cs_1', url: 'https://checkout.stripe.test/cs_1' }; } } },
      coupons: { create: async (params: any) => { coupons.push(params); return { id: 'co_1' }; } },
    };
    return { p, sessions, coupons };
  };
  it('recurring without stripe_price_id: price given inline with the plan cycle; a promo = a one-time coupon', async () => {
    const { p, sessions, coupons } = stub();
    await p.createCheckout({ ...base, billingMode: 'recurring', discount: { code: 'START20', amountOffMinor: 70 } });
    expect(sessions[0].mode).toBe('subscription');
    expect(sessions[0].line_items[0].price_data).toMatchObject({ currency: 'eur', unit_amount: 349, recurring: { interval: 'month', interval_count: 1 } });
    expect(coupons[0]).toMatchObject({ amount_off: 70, currency: 'eur', duration: 'once', max_redemptions: 1 });
    expect(sessions[0].discounts).toEqual([{ coupon: 'co_1' }]);
    expect(sessions[0].metadata.gh_promo).toBe('START20');
  });
  it('one-time payment: the discount comes off the amount; a configured price id is used as is', async () => {
    const { p, sessions, coupons } = stub();
    await p.createCheckout({ ...base, billingMode: 'manual_renewal', method: 'blik', plan: { ...base.plan, currency: 'PLN', priceMinor: 1499 }, discount: { code: 'PLN5', amountOffMinor: 500 } });
    expect(sessions[0].line_items[0].price_data.unit_amount).toBe(999);
    expect(coupons).toHaveLength(0);
    await p.createCheckout({ ...base, billingMode: 'recurring', plan: { ...base.plan, providerPriceId: 'price_123' } });
    expect(sessions[1].line_items[0]).toEqual({ price: 'price_123', quantity: 1 });
    expect(sessions[1].discounts).toBeUndefined();
  });
  it('the method goes as allowed_payment_method_types (API 2026-09-30.endive rejects payment_method_types with 400)', async () => {
    const { p, sessions } = stub();
    await p.createCheckout({ ...base, billingMode: 'recurring', method: 'sepa_debit' });
    await p.createCheckout({ ...base, billingMode: 'recurring', method: 'paypal' });
    await p.createCheckout({ ...base, billingMode: 'recurring', method: 'blik', plan: { ...base.plan, currency: 'PLN' } });
    await p.createCheckout({ ...base, billingMode: 'manual_renewal', method: 'p24', plan: { ...base.plan, currency: 'PLN' } });
    expect(sessions.map((s) => s.allowed_payment_method_types)).toEqual([['sepa_debit'], ['paypal'], ['blik'], ['p24']]);
    for (const s of sessions) expect(s).not.toHaveProperty('payment_method_types');
    // niezgodna metoda nie trafia do Stripe (Stripe odrzuciłby całą sesję 400)
    await expect(p.createCheckout({ ...base, billingMode: 'recurring', method: 'p24' })).rejects.toThrow(/p24 cannot be used/);
    expect(sessions).toHaveLength(4);
  });
});
