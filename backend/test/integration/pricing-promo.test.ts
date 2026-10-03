import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/crypto/password.js';
import { generateTotpSecret, totpCode } from '../../src/crypto/totp.js';
import { seedPlans } from '../../src/seed.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { await h.close(); });

async function makeAdmin() {
  const secret = generateTotpSecret();
  const email = `admin-${randomUUID().slice(0, 6)}@example.test`;
  const id = (await h.ctx.db.query(`INSERT INTO accounts(email, password_hash, role, totp_enabled) VALUES ($1,$2,'admin',true) RETURNING id`, [email, await hashPassword('admin-password-123')])).rows[0].id as string;
  await h.ctx.db.query('UPDATE accounts SET totp_secret_enc=$2 WHERE id=$1', [id, h.ctx.secretBox.encrypt(secret, `accounts.totp:${id}`)]);
  const login = async () => {
    const res = await h.api('POST', '/v1/admin/login', { body: { email, password: 'admin-password-123', totp: totpCode(secret, h.clock.now()) } });
    if (res.status !== 200) throw new Error(`admin login failed ${JSON.stringify(res.json)}`);
    return res.json.session.token as string;
  };
  return { id, token: await login(), login };
}
const payments = async (subId: string) => (await h.ctx.db.query('SELECT amount_minor, status FROM payments WHERE subscription_id=$1 ORDER BY id', [subId])).rows;

describe('Cennik (panel admina)', () => {
  it('tylko admin; zmiana ceny i okresu próbnego, walidacja, seed nie nadpisuje; stara subskrypcja odnawia się po starej cenie', async () => {
    const u = await h.signup();
    expect((await h.api('GET', '/v1/admin/plans', { token: u.token })).json.code).toBe('admin_2fa_required');
    expect((await h.api('GET', '/v1/admin/promo-codes', { token: u.token })).json.code).toBe('admin_2fa_required');

    // klient kupił przed zmianą cennika (3,49 €)
    const old = await placeOrder(h);
    await payRecurring(h, old, { amount: 349 });
    await h.queue.drain();
    expect((await subRow(h, old.subscriptionId)).locked_price_minor).toBe(349);

    const a = await makeAdmin();
    const list = await h.api('GET', '/v1/admin/plans', { token: a.token });
    const standard = list.json.items.find((p: any) => p.id === 'standard');
    expect(standard).toMatchObject({ active: true, tier: 'standard' });
    expect(standard.prices.month.EUR.priceMinor).toBe(349);
    expect(standard.prices.year.EUR.priceMinor).toBe(3490);
    expect(standard.prices.month.PLN.priceMinor).toBe(1499);
    expect(standard.yearlyHintMinor.EUR).toBe(Math.round(349 * 12 * 0.8));
    expect(list.json.items.find((p: any) => p.id === 'trial')).toMatchObject({ tier: 'trial', trialDays: 14 });

    const up = await h.api('PUT', '/v1/admin/plans/standard', { token: a.token, body: { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 399 }] } });
    expect(up.status).toBe(200);
    expect(up.json.prices.month.EUR.priceMinor).toBe(399);
    expect(up.json.prices.year.EUR.priceMinor).toBe(3490);
    expect(up.json.yearlyHintMinor.EUR).toBe(Math.round(399 * 12 * 0.8));
    expect(up.json.editedAt).toEqual(expect.any(String));
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: a.token, body: { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 30 }] } })).json.errors[0].code).toBe('too_small');
    expect((await h.api('PUT', '/v1/admin/plans/trial', { token: a.token, body: { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 100 }] } })).json.errors[0].code).toBe('trial_plan');
    expect((await h.api('PUT', '/v1/admin/plans/standard', { token: a.token, body: { trialDays: 7 } })).json.errors[0].code).toBe('not_trial');
    expect((await h.api('PUT', '/v1/admin/plans/trial', { token: a.token, body: { trialDays: 21 } })).json.trialDays).toBe(21);
    expect((await h.api('PUT', '/v1/admin/plans/nope', { token: a.token, body: { active: false } })).status).toBe(404);

    await seedPlans(h.ctx.db);
    const plans = (await h.api('GET', '/v1/plans')).json;
    const items = Array.isArray(plans) ? plans : plans.items;
    expect(items.find((p: any) => p.id === 'standard').prices.month.EUR.priceMinor).toBe(399);
    expect(items.find((p: any) => p.id === 'standard').prices.year.EUR.priceMinor).toBe(3490);
    expect(items.find((p: any) => p.id === 'trial').trialDays).toBe(21);

    // odnowienie cykliczne starej subskrypcji po 3,49 € – przyjęte (nie ręczna weryfikacja)
    h.clock.advanceDays(31);
    await payRecurring(h, old, { amount: 349 });
    await h.queue.drain();
    expect((await payments(old.subscriptionId)).map((p) => p.status)).toEqual(['succeeded', 'succeeded']);
    // nowy klient płaci już nową cenę
    const fresh = await placeOrder(h);
    expect(h.payments.checkouts.at(-1)?.plan.priceMinor).toBe(399);
    await payRecurring(h, fresh, { amount: 399 });
    await h.queue.drain();
    expect((await payments(fresh.subscriptionId))[0].status).toBe('succeeded');
    expect((await h.ctx.db.query(`SELECT 1 FROM audit_log WHERE action='admin.plan.updated'`)).rowCount).toBeGreaterThan(0);
  });
});

describe('Kody promocyjne', () => {
  it('admin tworzy kod; klient sprawdza i płaci z rabatem (tylko pierwsza płatność); limit użyć, plan, waluta, wyłączenie', async () => {
    const a = await makeAdmin();
    const created = await h.api('POST', '/v1/admin/promo-codes', { token: a.token, body: { code: 'start20', percentOff: 20, planIds: ['standard-month-eur'], maxRedemptions: 1, note: 'Grupa FB' } });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ code: 'START20', percentOff: 20, redemptions: 0, active: true });
    expect((await h.api('POST', '/v1/admin/promo-codes', { token: a.token, body: { code: 'START20', percentOff: 10 } })).status).toBe(409);
    expect((await h.api('POST', '/v1/admin/promo-codes', { token: a.token, body: { code: 'MINUS5', amountOffMinor: 500 } })).status).toBe(422);
    expect((await h.api('POST', '/v1/admin/promo-codes', { token: a.token, body: { code: 'BADPLAN', percentOff: 10, planIds: ['trial-14d'] } })).json.errors[0].code).toBe('unknown_plan');
    await h.api('POST', '/v1/admin/promo-codes', { token: a.token, body: { code: 'PLN5', amountOffMinor: 500, currency: 'PLN' } });

    const u = await h.signup();
    const chk = await h.api('POST', '/v1/promo/check', { body: { code: 'start20', planId: 'standard-month-eur' } });
    expect(chk.status).toBe(200);
    expect(chk.json).toMatchObject({ code: 'START20', percentOff: 20, priceMinor: 349, discountMinor: 70, amountMinor: 279, currency: 'EUR' });
    const reason = async (code: string, planId: string) => (await h.api('POST', '/v1/promo/check', { body: { code, planId } })).json.errors?.[0]?.code;
    expect(await reason('NOPE', 'standard-month-eur')).toBe('not_found');
    expect(await reason('START20', 'standard-month-pln')).toBe('plan');
    expect(await reason('PLN5', 'standard-month-eur')).toBe('currency');
    expect(await reason('PLN5', 'standard-month-pln')).toBeUndefined(); // 14,99 zł − 5 zł = 9,99 zł

    const co = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'standard-month-eur', subdomain: `promo${Math.random().toString(36).slice(2, 7)}`, apiSecret: 'my-very-secret-api-123', method: 'card', promoCode: 'START20' },
    });
    expect(co.status).toBe(201);
    expect(co.json.payment).toMatchObject({ amountMinor: 279, promo: { code: 'START20', priceMinor: 349, discountMinor: 70 } });
    expect(h.payments.checkouts.at(-1)).toMatchObject({ discount: { code: 'START20', amountOffMinor: 70 }, plan: expect.objectContaining({ priceMinor: 349 }) });
    const order = { subscriptionId: co.json.subscriptionId, instanceId: co.json.instanceId, token: u.token, accountId: u.accountId, subdomain: '', email: u.email };
    await payRecurring(h, order, { amount: 279 });
    await h.queue.drain();
    expect((await payments(order.subscriptionId))[0]).toMatchObject({ amount_minor: 279, status: 'succeeded' });
    expect((await subRow(h, order.subscriptionId)).status).not.toBe('pending_payment');
    // kolejne odnowienie: pełna cena
    h.clock.advanceDays(31);
    await payRecurring(h, order, { amount: 349 });
    await h.queue.drain();
    expect((await payments(order.subscriptionId)).map((p) => p.status)).toEqual(['succeeded', 'succeeded']);

    a.token = await a.login(); // sesja admina trwa 2 h
    const listed = (await h.api('GET', '/v1/admin/promo-codes', { token: a.token })).json.items.find((p: any) => p.code === 'START20');
    expect(listed.redemptions).toBe(1);
    const other = await h.signup();
    expect(await reason('START20', 'standard-month-eur')).toBe('used_up');

    // wyłączony kod przestaje działać
    expect((await h.api('PATCH', '/v1/admin/promo-codes/pln5', { token: a.token, body: { active: false } })).json.active).toBe(false);
    expect(await reason('PLN5', 'standard-month-pln')).toBe('not_found');
    // zły kod przy checkoutcie: 422 i nic nie powstaje
    const bad = await h.api('POST', '/v1/checkout', {
      token: other.token, headers: { 'idempotency-key': randomUUID() },
      body: { planId: 'standard-month-eur', subdomain: `promo${Math.random().toString(36).slice(2, 7)}`, apiSecret: 'my-very-secret-api-123', method: 'card', promoCode: 'START20' },
    });
    expect(bad.status).toBe(422);
    expect(bad.json.code).toBe('promo_invalid');
  });
});
