import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { inject } from 'vitest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { seedPlans } from '../../src/seed.js';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { runProviderCancellations } from '../../src/services/provider-cancellations.js';
import { StripeFixtures, createHarness, payRecurring, placeOrder, stripeEvent, subRow, type Harness } from '../helpers/harness.js';
import { IN_WINDOW, createKey, makeAdmin, runToEnd } from '../helpers/aaps.js';

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { if (h) await h.close(); });

let idemN = 0;
const idem = () => ({ 'idempotency-key': `ent-${++idemN}-${randomUUID().slice(0, 8)}` });
const keysOf = async (subId: string) =>
  (await h.ctx.db.query(`SELECT feature_key, source FROM subscription_entitlements WHERE subscription_id=$1 ORDER BY feature_key`, [subId])).rows as { feature_key: string; source: string }[];

async function enablePlus(price = 12000) {
  await h.ctx.db.query(`UPDATE plans SET is_active=true, active=true, edited_at=now() WHERE id='plus'`);
  await h.ctx.db.query(`UPDATE plan_prices SET price_minor=$1, edited_at=now() WHERE plan_id='plus' AND interval='year' AND currency='EUR'`, [price]);
}

describe('migracja katalogu planów', () => {
  it('drugie uruchomienie 018 nie zmienia cen, nie gubi subskrypcji i nie cofa edycji Plusa', async () => {
    const adminUrl = inject('pgAdminUrl');
    const dbName = `m_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${dbName}`);
    await admin.end();
    const url = adminUrl.replace(/\/[^/]*$/, `/${dbName}`);
    const pool = new pg.Pool({ connectionString: url, max: 2 });
    const sqlOf = (name: string) => readFileSync(join(MIGRATIONS_DIR, name), 'utf8');
    try {
      const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql') && f < '018').sort();
      for (const f of files) await pool.query(sqlOf(f));
      await pool.query(
        `INSERT INTO plans (id, name, price_minor, currency, interval, interval_count, active, sort_order) VALUES
           ('trial-14d','Trial',0,'EUR','day',14,true,0),
           ('standard-month-eur','Standard',349,'EUR','month',1,true,10),
           ('standard-year-eur','Standard year',3490,'EUR','year',1,true,11),
           ('standard-month-pln','Standard PLN',1499,'PLN','month',1,true,12)`,
      );
      const acc = (await pool.query(`INSERT INTO accounts(email) VALUES ('mig@example.test') RETURNING id`)).rows[0].id as string;
      const trial = (await pool.query(
        `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1,'trial-14d','active','manual_renewal') RETURNING id`,
        [acc],
      )).rows[0].id as string;
      const paid = (await pool.query(
        `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode, locked_price_minor) VALUES ($1,'standard-month-eur','active','recurring',349) RETURNING id`,
        [acc],
      )).rows[0].id as string;
      await pool.query(
        `INSERT INTO admin_grants(subscription_id, plan, reason, granted_by, granted_at) VALUES ($1,'plus','family',$2,now())`,
        [trial, acc],
      );

      const file = sqlOf('018_plan_catalog.sql');
      await pool.query(file);

      const price = async (legacy: string) =>
        (await pool.query(`SELECT price_minor::int AS n FROM plan_prices WHERE legacy_id=$1`, [legacy])).rows[0].n as number;
      expect(await price('standard-month-eur')).toBe(349);
      expect(await price('standard-year-eur')).toBe(3490);
      expect(await price('standard-month-pln')).toBe(1499);
      expect((await pool.query(`SELECT id FROM plans WHERE id IN ('trial-14d','standard-month-eur')`)).rowCount).toBe(0);
      const subs = (await pool.query(`SELECT id, plan_id, legacy_plan_id, locked_price_minor FROM subscriptions ORDER BY legacy_plan_id`)).rows;
      expect(subs).toHaveLength(2);
      expect(subs.find((s) => s.id === trial)).toMatchObject({ plan_id: 'trial', legacy_plan_id: 'trial-14d', locked_price_minor: 0 });
      expect(subs.find((s) => s.id === paid)).toMatchObject({ plan_id: 'standard', legacy_plan_id: 'standard-month-eur', locked_price_minor: 349 });
      const ent = async (id: string) =>
        (await pool.query(`SELECT feature_key, source FROM subscription_entitlements WHERE subscription_id=$1 ORDER BY feature_key, source`, [id])).rows;
      expect(await ent(paid)).toEqual([
        { feature_key: 'backups', source: 'plan' },
        { feature_key: 'export', source: 'plan' },
        { feature_key: 'support', source: 'plan' },
      ]);
      expect((await ent(trial)).find((r) => r.feature_key === 'aaps_build')).toEqual({ feature_key: 'aaps_build', source: 'grant' });
      expect((await ent(trial)).filter((r) => r.source === 'plan').map((r) => r.feature_key)).toEqual(['backups', 'export', 'support']);
      expect((await pool.query(`SELECT is_active FROM plans WHERE id='plus'`)).rows[0].is_active).toBe(false);

      await pool.query(`UPDATE plans SET is_active=true, active=true, edited_at=now(), plan_version=2 WHERE id='plus'`);
      await pool.query(`UPDATE plan_prices SET price_minor=9900, edited_at=now() WHERE plan_id='plus' AND interval='year' AND currency='EUR'`);
      await pool.query(`UPDATE plan_prices SET price_minor=399, edited_at=now() WHERE legacy_id='standard-month-eur'`);
      await pool.query(`DELETE FROM plan_features WHERE plan_id='standard' AND feature_key='export'`);
      await pool.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='export'`, [paid]);
      const before = {
        subs: (await pool.query(`SELECT id, plan_id, legacy_plan_id, locked_price_minor, status FROM subscriptions ORDER BY id`)).rows,
        ents: (await pool.query(`SELECT subscription_id, feature_key, source FROM subscription_entitlements ORDER BY subscription_id, feature_key`)).rows,
        feats: (await pool.query(`SELECT plan_id, feature_key FROM plan_features ORDER BY 1, 2`)).rows,
        prices: (await pool.query(`SELECT plan_id, interval, currency, price_minor::int AS price_minor FROM plan_prices ORDER BY 1, 2, 3`)).rows,
      };

      await pool.query(file);

      expect((await pool.query(`SELECT id, plan_id, legacy_plan_id, locked_price_minor, status FROM subscriptions ORDER BY id`)).rows).toEqual(before.subs);
      expect((await pool.query(`SELECT subscription_id, feature_key, source FROM subscription_entitlements ORDER BY subscription_id, feature_key`)).rows).toEqual(before.ents);
      expect((await pool.query(`SELECT plan_id, feature_key FROM plan_features ORDER BY 1, 2`)).rows).toEqual(before.feats);
      expect((await pool.query(`SELECT plan_id, interval, currency, price_minor::int AS price_minor FROM plan_prices ORDER BY 1, 2, 3`)).rows).toEqual(before.prices);
      expect(await price('standard-month-eur')).toBe(399);
      expect(await price('standard-year-eur')).toBe(3490);
      expect((await pool.query(`SELECT is_active FROM plans WHERE id='plus'`)).rows[0].is_active).toBe(true);
      expect((await pool.query(`SELECT price_minor::int AS n FROM plan_prices WHERE plan_id='plus' AND interval='year' AND currency='EUR'`)).rows[0].n).toBe(9900);
      expect((await pool.query(`SELECT 1 FROM plan_prices WHERE plan_id='plus' AND interval='month'`)).rowCount).toBe(0);
    } finally {
      await pool.end();
      const drop = new pg.Client({ connectionString: adminUrl });
      await drop.connect();
      await drop.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await drop.end();
    }
  });
});

describe('seed nie cofa edycji panelu', () => {
  it('usunięta funkcja i cena 399 zostają po ponownym seedPlans', async () => {
    await h.ctx.db.query(`DELETE FROM plan_features WHERE plan_id='standard' AND feature_key='export'`);
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=399, edited_at=NULL WHERE legacy_id='standard-month-eur'`);
    await seedPlans(h.ctx.db);
    const feats = (await h.ctx.db.query(`SELECT feature_key FROM plan_features WHERE plan_id='standard' ORDER BY 1`)).rows.map((r) => r.feature_key as string);
    // moduły: usunięty export nie wraca; ekrany menu (screen_*, migracja 030) są domyślnie w planie i też zostają bez zmian
    expect(feats.filter((k) => !k.startsWith('screen_'))).toEqual(['backups', 'support']);
    expect(feats.filter((k) => k.startsWith('screen_'))).toHaveLength(15);
    expect((await h.ctx.db.query(`SELECT price_minor::int AS n FROM plan_prices WHERE legacy_id='standard-month-eur'`)).rows[0].n).toBe(399);
  });
});

describe('kupowalność komórki ceny', () => {
  it('gdy dostawca wymaga stripe_price_id, komórka bez niego ma purchasable=false i checkout zwraca 422 price_not_purchasable', async () => {
    h.ctx.payments.purchasablePrice = () => false;
    const listed = await h.api('GET', '/v1/plans');
    expect(listed.json.items.find((p: { id: string }) => p.id === 'standard').prices.month.EUR.purchasable).toBe(false);
    const u = await h.signup();
    const r = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: idem(),
      body: { planId: 'standard-month-eur', subdomain: 'noprice', apiSecret: 'my-very-secret-api-123', method: 'card' },
    });
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('price_not_purchasable');
  });
});

describe('GET /v1/plans – podpowiedź waluty', () => {
  const plans = (headers?: Record<string, string>, q = '') => h.api('GET', `/v1/plans${q}`, { headers });
  it('PL → PLN, DE → EUR, US → USD, brak nagłówka → EUR, Accept-Language, ?currency= wygrywa', async () => {
    expect((await plans({ 'cf-ipcountry': 'PL' })).json.suggestedCurrency).toBe('PLN');
    expect((await plans({ 'cf-ipcountry': 'DE' })).json.suggestedCurrency).toBe('EUR');
    expect((await plans({ 'cf-ipcountry': 'US' })).json.suggestedCurrency).toBe('USD');
    expect((await plans()).json.suggestedCurrency).toBe('EUR');
    expect((await plans({ 'accept-language': 'pl-PL,pl;q=0.9' })).json.suggestedCurrency).toBe('PLN');
    expect((await plans({ 'cf-ipcountry': 'US' }, '?currency=EUR')).json.suggestedCurrency).toBe('EUR');
    expect((await plans({ 'cf-ipcountry': 'XX', 'accept-language': 'pl-PL' })).json.suggestedCurrency).toBe('PLN');
    expect((await plans({ 'cf-ipcountry': 'T1', 'accept-language': 'pl-PL' })).json.suggestedCurrency).toBe('PLN');
    expect((await plans({ 'cf-ipcountry': 'XX' })).json.suggestedCurrency).toBe('EUR');
    const body = (await plans({ 'cf-ipcountry': 'PL' })).json;
    expect(JSON.stringify(body)).not.toMatch(/cf-ipcountry|country/i);
    const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
    const item = body.items.find((p: { id: string }) => p.id === 'standard');
    expect(Object.keys(item).sort()).toEqual(Object.keys(spec.components.schemas.Plan.properties).sort());
    expect(Object.keys(item.features[0]).sort()).toEqual(Object.keys(spec.components.schemas.PlanFeature.properties).sort());
    expect(Object.keys(item.prices.month.EUR).sort()).toEqual(['priceMinor', 'purchasable']);
    expect(item.prices.month.EUR.purchasable).toBe(true);
    expect(spec.components.schemas.PlanPrice.required).toEqual(expect.arrayContaining(['priceMinor', 'purchasable']));
    expect(spec.components.schemas.Problem.properties.code.description).toContain('price_not_purchasable');
    expect(spec.paths['/v1/checkout'].post.description).toContain('price_not_purchasable');
    expect(readFileSync(new URL('../../CONTRACT-DIFF.md', import.meta.url), 'utf8')).toContain('price_not_purchasable');
    expect(item.prices.year.EUR.priceMinor).toBe(3490);
  });
});

describe('Plus tylko roczny i snapshot ceny', () => {
  it('miesiąc na Plusie: 422 przy zamówieniu, zmianie planu i odnowieniu; Standard → Plus roczny na tej samej subskrypcji', async () => {
    await enablePlus();
    const admin = await makeAdmin(h);
    const adminMonth = await h.api('PUT', '/v1/admin/plans/plus', { token: admin.token, body: { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 1000 }] } });
    expect(adminMonth.status).toBe(422);
    expect(adminMonth.json.code).toBe('plus_yearly_only');
    const u = await h.signup();
    const month = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: idem(),
      body: { planId: 'plus', interval: 'month', currency: 'EUR', subdomain: 'plusmo', apiSecret: 'my-very-secret-api-123', method: 'card' },
    });
    expect(month.status).toBe(422);
    expect(month.json.code).toBe('plus_yearly_only');

    const trial = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: idem(),
      body: { planId: 'trial-14d', subdomain: 'plustri', apiSecret: 'free-secret-1234567', method: 'card' },
    });
    expect(trial.status).toBe(202);
    await h.queue.drain();
    const upMonth = await h.api('POST', '/v1/me/upgrade', {
      token: u.token, headers: idem(),
      body: { planId: 'plus', interval: 'month', currency: 'EUR', method: 'card' },
    });
    expect(upMonth.status).toBe(422);
    expect(upMonth.json.code).toBe('plus_yearly_only');

    const paid = await placeOrder(h, { planId: 'standard-month-eur' });
    await payRecurring(h, paid, { providerSubId: 'sub_std_old', amount: 349 });
    await h.queue.drain();
    await h.ctx.db.query(
      `UPDATE subscriptions SET plan_id='plus', legacy_plan_id=NULL, billing_interval='month', price_currency='EUR', locked_price_minor=12000, billing_mode='manual_renewal', payment_method='blik' WHERE id=$1`,
      [paid.subscriptionId],
    );
    const ren = await h.api('POST', '/v1/me/renew', { token: paid.token, headers: idem(), body: { method: 'blik' } });
    expect(ren.status).toBe(422);
    expect(ren.json.code).toBe('plus_yearly_only');

    const again = await placeOrder(h, { planId: 'standard-month-eur' });
    await payRecurring(h, again, { providerSubId: 'sub_std_keep', amount: 349 });
    await h.queue.drain();
    const sw = await h.api('POST', '/v1/me/upgrade', {
      token: again.token, headers: idem(),
      body: { planId: 'plus', interval: 'year', currency: 'EUR', method: 'card' },
    });
    expect(sw.status).toBe(201);
    expect(sw.json.subscriptionId).toBe(again.subscriptionId);
    expect(sw.json.planId).toBe('plus');
    expect(sw.json.payment.amountMinor).toBe(12000);
    expect((await subRow(h, again.subscriptionId)).plan_id).toBe('standard');
    const nSubs = (await h.ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND status <> 'deleted'`, [again.accountId])).rows[0].n;
    expect(nSubs).toBe(1);

    const at = h.clock.now();
    const inv = stripeEvent('invoice.paid', {
      id: 'in_plus_switch', object: 'invoice', subscription: 'sub_plus_new', amount_paid: 12000, currency: 'eur', billing_reason: 'subscription_create',
      subscription_details: { metadata: { gh_subscription_id: again.subscriptionId, gh_kind: 'upgrade', gh_plan_id: 'plus', gh_method: 'card', gh_billing_mode: 'recurring' } },
      lines: { data: [{ period: { start: Math.floor(at.getTime() / 1000), end: Math.floor(at.getTime() / 1000) + 366 * 86400 } }] },
    }, { created: at });
    expect((await h.postWebhook(inv)).status).toBeLessThan(300);
    await h.queue.drain();
    const after = await subRow(h, again.subscriptionId);
    expect(after).toMatchObject({ plan_id: 'plus', billing_interval: 'year', price_currency: 'EUR', locked_price_minor: 12000, provider_sub_id: 'sub_plus_new' });
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1`, [again.accountId])).rows[0].n).toBe(1);
    expect(h.payments.cancelled).toContainEqual({ providerSubId: 'sub_std_keep', atPeriodEnd: false });
    expect((await keysOf(again.subscriptionId)).map((r) => r.feature_key)).toContain('aaps_build');
  });

  it('zmiana ceny i dni triala nie rusza trwającego zamówienia; podpowiedź roczna nie zapisuje ceny roku', async () => {
    const old = await placeOrder(h);
    const admin = await makeAdmin(h);
    const hintBefore = (await h.api('GET', '/v1/admin/plans', { token: admin.token })).json.items.find((p: any) => p.id === 'standard').yearlyHintMinor.EUR;
    expect(hintBefore).toBe(Math.round(349 * 12 * 0.8));
    const put = await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 499 }] } });
    expect(put.json.prices.year.EUR.priceMinor).toBe(3490);
    expect(put.json.prices.year.EUR.priceMinor).not.toBe(put.json.yearlyHintMinor.EUR);

    await payRecurring(h, old, { amount: 349 });
    await h.queue.drain();
    expect((await subRow(h, old.subscriptionId)).locked_price_minor).toBe(349);
    expect((await subRow(h, old.subscriptionId)).status).toBe('active');
    await payRecurring(h, old, { amount: 499, invoiceId: 'in_live_price' });
    await h.queue.drain();
    const ev = (await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.paid' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(ev.status).toBe('manual_review');
    expect((await subRow(h, old.subscriptionId)).locked_price_minor).toBe(349);

    const trialUser = await h.signup();
    const t1 = await h.api('POST', '/v1/checkout', {
      token: trialUser.token, headers: idem(),
      body: { planId: 'trial', subdomain: 'trydays', apiSecret: 'free-secret-1234567', method: 'card' },
    });
    expect((await subRow(h, t1.json.subscriptionId)).locked_interval_count).toBe(14);
    await h.api('PUT', '/v1/admin/plans/trial', { token: admin.token, body: { trialDays: 21 } });
    expect((await subRow(h, t1.json.subscriptionId)).locked_interval_count).toBe(14);
    const u2 = await h.signup();
    const t2 = await h.api('POST', '/v1/checkout', {
      token: u2.token, headers: idem(),
      body: { planId: 'trial', subdomain: 'trydays2', apiSecret: 'free-secret-1234567', method: 'card' },
    });
    expect((await subRow(h, t2.json.subscriptionId)).locked_interval_count).toBe(21);
  });
});

describe('uprawnienia planu', () => {
  it('podgląd liczy tych samych klientów co zapis; retained zostaje przy odnowieniu i do końca okresu po anulowaniu, znika przy braku płatności; nowy zakup jest bez zabranej funkcji', async () => {
    const admin = await makeAdmin(h);
    const live = await placeOrder(h);
    await payRecurring(h, live, { amount: 349 });
    await h.queue.drain();
    const pending = await placeOrder(h);
    expect((await subRow(h, pending.subscriptionId)).status).toBe('pending_payment');

    const preview = await h.api('POST', '/v1/admin/plans/standard/features/preview', {
      token: admin.token, body: { features: ['backups', 'support'], featureRemoval: 'retain' },
    });
    expect(preview.status).toBe(200);
    expect(preview.json.affectedCustomers).toBe(1);
    const put = await h.api('PUT', '/v1/admin/plans/standard', {
      token: admin.token, body: { features: ['backups', 'support'], featureRemoval: 'retain' },
    });
    expect(put.status).toBe(200);
    expect((await keysOf(live.subscriptionId)).find((r) => r.feature_key === 'export')).toEqual({ feature_key: 'export', source: 'retained' });
    expect((await keysOf(pending.subscriptionId)).some((r) => r.feature_key === 'export')).toBe(true);

    h.clock.advanceDays(31);
    await payRecurring(h, live, { amount: 349, invoiceId: 'in_renew_keep' });
    await h.queue.drain();
    expect((await keysOf(live.subscriptionId)).find((r) => r.feature_key === 'export')?.source).toBe('retained');

    const fresh = await placeOrder(h);
    expect((await keysOf(fresh.subscriptionId)).map((r) => r.feature_key)).not.toContain('export');

    // Anulowanie odnowienia nie zabiera niczego przed końcem opłaconego okresu: retained dostaje termin = koniec okresu
    // (wcześniej znikało od razu). Wznowienie zdejmuje termin, a po końcu okresu funkcji już nie ma (test w plan-screens.test.ts).
    const liveToken = await h.tokenFor(live.accountId);
    expect((await h.api('POST', '/v1/me/cancel', { token: liveToken })).status).toBe(200);
    const held = (await h.ctx.db.query(
      `SELECT e.source, e.valid_until, s.current_period_end FROM subscription_entitlements e JOIN subscriptions s ON s.id=e.subscription_id
        WHERE e.subscription_id=$1 AND e.feature_key='export'`,
      [live.subscriptionId],
    )).rows[0];
    expect(held.source).toBe('retained');
    expect(new Date(held.valid_until).toISOString()).toBe(new Date(held.current_period_end).toISOString());
    expect((await h.api('GET', '/v1/me/subscription', { token: liveToken })).json.entitlements.map((e: { key: string }) => e.key)).toContain('export');
    expect((await h.api('POST', '/v1/me/resume', { token: liveToken })).status).toBe(200);
    expect((await h.ctx.db.query(`SELECT valid_until FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='export'`, [live.subscriptionId])).rows[0].valid_until).toBeNull();
    expect((await h.api('POST', '/v1/me/cancel', { token: liveToken })).status).toBe(200);

    const overdue = await placeOrder(h);
    await payRecurring(h, overdue, { amount: 349, providerSubId: 'sub_overdue', invoiceId: 'in_overdue_ok' });
    await h.queue.drain();
    await h.ctx.db.query(
      `UPDATE subscription_entitlements SET source='retained' WHERE subscription_id=$1 AND feature_key='backups'`,
      [overdue.subscriptionId],
    );
    const fail = stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({
      invoiceId: 'in_overdue_fail', subscriptionId: overdue.subscriptionId, providerSubId: 'sub_overdue', amount: 349, currency: 'eur',
    }), { created: h.clock.now() });
    await h.postWebhook(fail);
    await h.queue.drain();
    expect((await keysOf(overdue.subscriptionId)).some((r) => r.source === 'retained')).toBe(false);

    const adminLater = await makeAdmin(h);
    const endPrev = await h.api('POST', '/v1/admin/plans/standard/features/preview', {
      token: adminLater.token, body: { features: ['support'], featureRemoval: 'end_of_period' },
    });
    expect(endPrev.json.affectedCustomers).toBeGreaterThan(0);
    await h.api('PUT', '/v1/admin/plans/standard', { token: adminLater.token, body: { features: ['support'], featureRemoval: 'end_of_period' } });
    const until = (await h.ctx.db.query(
      `SELECT valid_until, s.current_period_end FROM subscription_entitlements e JOIN subscriptions s ON s.id=e.subscription_id WHERE e.subscription_id=$1 AND e.feature_key='backups'`,
      [live.subscriptionId],
    )).rows[0];
    expect(new Date(until.valid_until).toISOString()).toBe(new Date(until.current_period_end).toISOString());
    h.clock.advanceDays(40);
    const me = (await h.api('GET', '/v1/me', { token: await h.tokenFor(live.accountId) })).json;
    expect(me.subscription.entitlements.map((e: { key: string }) => e.key)).not.toContain('backups');
    const adminEnd = await makeAdmin(h);
    const unknown = await h.api('PUT', '/v1/admin/plans/standard', { token: adminEnd.token, body: { features: ['nope'] } });
    expect(unknown.status).toBe(422);
    expect(unknown.json.errors[0].code).toBe('unknown_feature');

    const customer = await h.signup();
    for (const [method, url] of [['GET', '/v1/admin/plans'], ['PUT', '/v1/admin/plans/standard'], ['POST', '/v1/admin/plans/standard/features/preview']] as const) {
      const r = await h.api(method, url, { token: customer.token, body: method === 'GET' ? undefined : { features: ['support'] } });
      expect(r.status).toBe(403);
      expect(r.json.code).toBe('admin_2fa_required');
    }
  });

  it('ponowne dodanie funkcji zdejmuje termin końca; podgląd ma tę samą liczbę co zapis', async () => {
    const admin = await makeAdmin(h);
    const o = await placeOrder(h);
    await payRecurring(h, o, { amount: 349 });
    await h.queue.drain();
    const without = ['backups', 'support'];
    const previewOff = await h.api('POST', '/v1/admin/plans/standard/features/preview', {
      token: admin.token, body: { features: without, featureRemoval: 'end_of_period' },
    });
    expect(previewOff.json.affectedCustomers).toBe(1);
    await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: without, featureRemoval: 'end_of_period' } });
    expect((await h.ctx.db.query(`SELECT valid_until FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='export'`, [o.subscriptionId])).rows[0].valid_until).toBeTruthy();

    const back = ['backups', 'export', 'support'];
    const previewOn = await h.api('POST', '/v1/admin/plans/standard/features/preview', { token: admin.token, body: { features: back } });
    expect(previewOn.json.affectedCustomers).toBe(1);
    await h.api('PUT', '/v1/admin/plans/standard', { token: admin.token, body: { features: back } });
    expect((await h.ctx.db.query(`SELECT source, valid_until FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='export'`, [o.subscriptionId])).rows[0]).toMatchObject({ source: 'plan', valid_until: null });
    const previewDone = await h.api('POST', '/v1/admin/plans/standard/features/preview', { token: admin.token, body: { features: back } });
    expect(previewDone.json.affectedCustomers).toBe(0);
    const sub = (await h.api('GET', '/v1/me/subscription', { token: o.token })).json;
    expect(sub.entitlements.find((e: { key: string }) => e.key === 'export')).toEqual({ key: 'export', source: 'plan' });
  });

  it('grant plus daje aaps_build i nie pozwala zamówić Plusa miesięcznie', async () => {
    const admin = await makeAdmin(h);
    const o = await placeOrder(h);
    await payRecurring(h, o, { amount: 349 });
    await h.queue.drain();
    // grant tylko bez automatycznych płatności kartą (AUD-024, 409 grant_recurring_not_supported): ta osoba płaci ręcznie
    await h.ctx.db.query(`UPDATE subscriptions SET billing_mode='manual_renewal', provider_sub_id=NULL WHERE id=$1`, [o.subscriptionId]);
    const g = await h.api('POST', '/v1/admin/grants', {
      token: admin.token,
      body: { subscriptionId: o.subscriptionId, plan: 'plus', instanceIds: null, months: null, reason: 'family', notify: false },
    });
    expect(g.status).toBe(200);
    expect((await keysOf(o.subscriptionId)).find((r) => r.feature_key === 'aaps_build')).toEqual({ feature_key: 'aaps_build', source: 'grant' });
    await enablePlus();
    const month = await h.api('POST', '/v1/checkout', {
      token: o.token, headers: idem(),
      body: { planId: 'plus', interval: 'month', currency: 'EUR', subdomain: 'grantmo', apiSecret: 'my-very-secret-api-123', method: 'card' },
    });
    expect(month.json.code).toBe('plus_yearly_only');
  });

  it('AAPS: budowa tylko na subskrypcji z aaps_build; utrata funkcji blokuje nowe zlecenie, przyjęte się kończy', async () => {
    await h.close();
    h = await createHarness({ env: { AAPS_BUILDER_ENABLED: 'true' }, start: IN_WINDOW });
    await enablePlus();
    const u = await h.signup();
    const plus = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: idem(),
      body: { planId: 'plus', interval: 'year', currency: 'EUR', subdomain: 'aapsplus', apiSecret: 'my-very-secret-api-123', method: 'card' },
    });
    expect(plus.status).toBe(201);
    const plusOrder = { subscriptionId: plus.json.subscriptionId, instanceId: plus.json.instanceId, token: u.token, accountId: u.accountId, subdomain: 'aapsplus', email: u.email };
    await payRecurring(h, plusOrder, { amount: 12000, providerSubId: 'sub_aaps_plus' });
    await h.queue.drain();
    const std = await h.api('POST', '/v1/checkout', {
      token: u.token, headers: idem(),
      body: { planId: 'standard-month-eur', subdomain: 'aapsstd', apiSecret: 'my-very-secret-api-123', method: 'card' },
    });
    const stdOrder = { subscriptionId: std.json.subscriptionId, instanceId: std.json.instanceId, token: u.token, accountId: u.accountId, subdomain: 'aapsstd', email: u.email };
    await payRecurring(h, stdOrder, { amount: 349, providerSubId: 'sub_aaps_std' });
    await h.queue.drain();

    const plusKey = await createKey(h, u.token, plusOrder.subscriptionId);
    const stdKey = await createKey(h, u.token, stdOrder.subscriptionId);
    const body = (subscriptionId: string, keyId: string) => ({
      subscriptionId, version: '3.4.2.0', variant: 'full', android: '12+', keyId,
      consents: { version: '2026-10', accepted: [true, true, true] }, notify: false,
    });
    const denied = await h.api('POST', '/v1/me/aaps/builds', { token: u.token, headers: idem(), body: body(stdOrder.subscriptionId, stdKey.id) });
    expect(denied.status).toBe(403);
    expect(denied.json.code).toBe('aaps_build_not_entitled');
    const ok = await h.api('POST', '/v1/me/aaps/builds', { token: u.token, headers: idem(), body: body(plusOrder.subscriptionId, plusKey.id) });
    expect(ok.status).toBe(201);
    await h.ctx.db.query(`DELETE FROM subscription_entitlements WHERE subscription_id=$1 AND feature_key='aaps_build'`, [plusOrder.subscriptionId]);
    await runToEnd(h);
    expect((await h.ctx.db.query(`SELECT status FROM aaps_builds WHERE id=$1`, [ok.json.id])).rows[0].status).toBe('done');
    const state = await h.api('GET', `/v1/me/aaps?subscriptionId=${plusOrder.subscriptionId}`, { token: u.token });
    expect(state.json.keys.map((k: { id: string }) => k.id)).toContain(plusKey.id);
    const again = await h.api('POST', '/v1/me/aaps/builds', { token: u.token, headers: idem(), body: body(plusOrder.subscriptionId, plusKey.id) });
    expect(again.status).toBe(403);
    expect(again.json.code).toBe('aaps_build_not_entitled');
  });
});

describe('Standard kartą → Plus płatnością jednorazową (BLIK/P24): stara subskrypcja u dostawcy (AUD-003, AUD-035)', () => {
  /** Standard PLN miesięczny kartą (subskrypcja u dostawcy `sub_std_card`), potem przejście na Plus roczny PLN wybraną metodą jednorazową */
  async function switchToPlusOnce(method: 'blik' | 'p24' = 'blik') {
    await h.ctx.db.query(`UPDATE plans SET is_active=true, active=true, edited_at=now() WHERE id='plus'`);
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=49900, edited_at=now() WHERE plan_id='plus' AND interval='year' AND currency='PLN'`);
    const o = await placeOrder(h, { planId: 'standard-month-pln' });
    await payRecurring(h, o, { providerSubId: 'sub_std_card', amount: 1499, currency: 'pln' });
    await h.queue.drain();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', provider_sub_id: 'sub_std_card', billing_mode: 'recurring' });
    const sw = await h.api('POST', '/v1/me/upgrade', { token: o.token, headers: idem(), body: { planId: 'plus', interval: 'year', currency: 'PLN', method } });
    expect(sw.status).toBe(201);
    expect(sw.json.payment).toMatchObject({ billingMode: 'manual_renewal', amountMinor: 49900, currency: 'PLN' });
    const pi = StripeFixtures.paymentIntentSucceeded({ piId: `pi_plus_${method}`, subscriptionId: o.subscriptionId, amount: 49900, currency: 'pln', method });
    const ev = stripeEvent('payment_intent.succeeded', { ...pi, metadata: { ...pi.metadata, gh_kind: 'upgrade', gh_plan_id: 'plus' } }, { created: h.clock.now() });
    expect((await h.postWebhook(ev)).status).toBeLessThan(300);
    await h.queue.drain();
    return o;
  }
  const lastEvent = async (type: string) => (await h.ctx.db.query(`SELECT status, last_error FROM webhook_events WHERE type=$1 ORDER BY id DESC LIMIT 1`, [type])).rows[0];
  const later = (days: number) => new Date(h.clock.now().getTime() + days * 86_400_000);

  it('po payment_intent.succeeded: stara subskrypcja anulowana u dostawcy, provider_sub_id odpięty, Plus w trybie manual_renewal', async () => {
    const o = await switchToPlusOnce('blik');
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', plan_id: 'plus', billing_interval: 'year', billing_mode: 'manual_renewal', provider_sub_id: null });
    expect(h.payments.cancelled).toContainEqual({ providerSubId: 'sub_std_card', atPeriodEnd: false });
    const a = (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='subscription.provider_replaced' AND entity_id=$1`, [o.subscriptionId])).rows;
    expect(a.map((r) => r.meta)).toEqual([{ old: 'sub_std_card', new: null, reason: 'plus_switch_manual' }]);
  });

  it('P24 tak samo; Plus płacony jednorazowo nie ma już przypiętej subskrypcji karty', async () => {
    const o = await switchToPlusOnce('p24');
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ plan_id: 'plus', billing_mode: 'manual_renewal', provider_sub_id: null });
    expect(h.payments.cancelled).toContainEqual({ providerSubId: 'sub_std_card', atPeriodEnd: false });
  });

  it('późniejsze zdarzenia starej subskrypcji nie zmieniają opłaconego Plusa: deleted i updated – ignored, payment_failed – ignored, invoice.paid – manual_review', async () => {
    const o = await switchToPlusOnce();
    const before = await subRow(h, o.subscriptionId);
    h.clock.advance(60_000);
    await h.postWebhook(stripeEvent('customer.subscription.updated', StripeFixtures.subscriptionUpdated({ providerSubId: 'sub_std_card', subscriptionId: o.subscriptionId, status: 'past_due' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect(await lastEvent('customer.subscription.updated')).toMatchObject({ status: 'ignored' });
    await h.postWebhook(stripeEvent('invoice.payment_failed', StripeFixtures.invoiceFailed({ invoiceId: 'in_std_fail', subscriptionId: o.subscriptionId, providerSubId: 'sub_std_card', amount: 1499, currency: 'pln' }), { created: h.clock.now() }));
    await h.queue.drain();
    expect(await lastEvent('invoice.payment_failed')).toMatchObject({ status: 'ignored' });
    await payRecurring(h, o, { providerSubId: 'sub_std_card', amount: 1499, currency: 'pln', invoiceId: 'in_std_after', periodEnd: later(31) });
    await h.queue.drain();
    expect(await lastEvent('invoice.paid')).toMatchObject({ status: 'manual_review' });
    expect((await h.ctx.db.query(`SELECT status FROM payments WHERE provider_payment_id='in_std_after'`)).rows).toEqual([{ status: 'manual_review' }]);
    await h.postWebhook(stripeEvent('customer.subscription.deleted', StripeFixtures.subscriptionDeleted({ providerSubId: 'sub_std_card', subscriptionId: o.subscriptionId }), { created: h.clock.now() }));
    await h.queue.drain();
    expect(await lastEvent('customer.subscription.deleted')).toMatchObject({ status: 'ignored' });
    const after = await subRow(h, o.subscriptionId);
    expect(after).toMatchObject({ status: 'active', plan_id: 'plus', provider_sub_id: null, cancel_at_period_end: false });
    expect(after.current_period_end).toEqual(before.current_period_end);
  });

  it('błąd anulowania u dostawcy: ponawiane z kolejki, po 5 próbach audyt provider_cancel_failed, Plus zostaje opłacony i aktywny', async () => {
    h.payments.cancelSubscription = async () => { throw new Error('stripe down'); };
    const o = await switchToPlusOnce();
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', plan_id: 'plus', provider_sub_id: null });
    const failed = async () => (await h.ctx.db.query(`SELECT meta FROM audit_log WHERE action='subscription.provider_cancel_failed' AND entity_id=$1`, [o.subscriptionId])).rows.map((r) => r.meta);
    expect(await failed()).toEqual([]); // trwała kolejka (PR-14): kolejne próby z backoffem 1, 2, 4, 8 min
    for (const min of [1, 2, 4, 8]) { h.clock.advance(min * 60_000); await runProviderCancellations(h.ctx); }
    expect(await failed()).toEqual([{ providerSubId: 'sub_std_card', action: 'cancel', reason: 'plus_switch_manual', attempts: 5 }]);
    expect(await subRow(h, o.subscriptionId)).toMatchObject({ status: 'active', plan_id: 'plus' });
  });

  it('anulowane odnowienie Standardu, potem Plus kartą albo BLIK: Plus nie jest oznaczony jako anulowany (cancel_at_period_end=false)', async () => {
    await enablePlus();
    const card = await placeOrder(h, { planId: 'standard-month-eur' });
    await payRecurring(h, card, { providerSubId: 'sub_std_eur', amount: 349 });
    await h.queue.drain();
    expect((await h.api('POST', '/v1/me/cancel', { token: card.token })).status).toBe(200);
    expect((await subRow(h, card.subscriptionId)).cancel_at_period_end).toBe(true);
    expect((await h.api('POST', '/v1/me/upgrade', { token: card.token, headers: idem(), body: { planId: 'plus', interval: 'year', currency: 'EUR', method: 'card' } })).status).toBe(201);
    const at = h.clock.now();
    await h.postWebhook(stripeEvent('invoice.paid', {
      id: 'in_plus_after_cancel', object: 'invoice', subscription: 'sub_plus_eur', amount_paid: 12000, currency: 'eur', billing_reason: 'subscription_create',
      subscription_details: { metadata: { gh_subscription_id: card.subscriptionId, gh_kind: 'upgrade', gh_plan_id: 'plus', gh_method: 'card', gh_billing_mode: 'recurring' } },
      lines: { data: [{ period: { start: Math.floor(at.getTime() / 1000), end: Math.floor(at.getTime() / 1000) + 366 * 86400 } }] },
    }, { created: at }));
    await h.queue.drain();
    expect(await subRow(h, card.subscriptionId)).toMatchObject({ plan_id: 'plus', provider_sub_id: 'sub_plus_eur', cancel_at_period_end: false });

    const once = await placeOrder(h, { planId: 'standard-month-pln' });
    await payRecurring(h, once, { providerSubId: 'sub_std_pln', amount: 1499, currency: 'pln' });
    await h.queue.drain();
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=49900, edited_at=now() WHERE plan_id='plus' AND interval='year' AND currency='PLN'`);
    expect((await h.api('POST', '/v1/me/cancel', { token: once.token })).status).toBe(200);
    expect((await h.api('POST', '/v1/me/upgrade', { token: once.token, headers: idem(), body: { planId: 'plus', interval: 'year', currency: 'PLN', method: 'blik' } })).status).toBe(201);
    const pi = StripeFixtures.paymentIntentSucceeded({ piId: 'pi_plus_after_cancel', subscriptionId: once.subscriptionId, amount: 49900, currency: 'pln' });
    await h.postWebhook(stripeEvent('payment_intent.succeeded', { ...pi, metadata: { ...pi.metadata, gh_kind: 'upgrade', gh_plan_id: 'plus' } }, { created: h.clock.now() }));
    await h.queue.drain();
    expect(await subRow(h, once.subscriptionId)).toMatchObject({ plan_id: 'plus', billing_mode: 'manual_renewal', cancel_at_period_end: false });
  });
});
