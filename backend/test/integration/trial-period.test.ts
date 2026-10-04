import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { TRIAL_PERIOD_DAYS } from '../../src/domain/trial.js';
import { TRIAL_DAYS_BOUNDS, TRIAL_PREVIEW_MESSAGE } from '../../src/services/admin-trial.js';
import { makeAdmin } from '../helpers/aaps.js';
import { DAY_MS } from '../../src/domain/time.js';
import { StripeFixtures, stripeEvent } from '../../src/fakes/fake-payments.js';
import { markOverdue } from '../../src/orchestrator/scheduler.js';
import { createHarness, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';

const T0 = '2026-01-15T10:00:00.000Z';
const DAY = DAY_MS;

let h: Harness;
beforeEach(async () => { h = await createHarness(); });
afterEach(async () => { if (h) await h.close(); });

const idem = () => ({ 'idempotency-key': randomUUID() });

function warsaw(d: Date): { date: string; hour: string } {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Warsaw', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit',
  }).formatToParts(d);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: get('hour') };
}

async function enablePlus(eur = 12000, pln = 0) {
  await h.ctx.db.query(`UPDATE plans SET is_active=true, active=true WHERE id='plus'`);
  await h.ctx.db.query(`UPDATE plan_prices SET price_minor=$1 WHERE plan_id='plus' AND interval='year' AND currency='EUR'`, [eur]);
  if (pln > 0) await h.ctx.db.query(`UPDATE plan_prices SET price_minor=$1 WHERE plan_id='plus' AND interval='year' AND currency='PLN'`, [pln]);
}

async function checkout(token: string, body: Record<string, unknown>) {
  return h.api('POST', '/v1/checkout', { token, headers: idem(), body });
}

describe('okres próbny 14 dni', () => {
  it('nowa subskrypcja próbna kończy się po 14 dniach; dzień 13 zostaje active, koniec i dzień 15 są past_due bez zmiany daty', async () => {
    const u = await h.signup();
    const start = new Date(T0);
    const end = new Date(start.getTime() + TRIAL_PERIOD_DAYS * DAY);
    const r = await checkout(u.token, { planId: 'trial', subdomain: 'trial14a', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(r.status).toBe(202);
    await h.queue.drain();
    const row = await subRow(h, r.json.subscriptionId);
    expect(row.status).toBe('active');
    expect(row.locked_interval_count).toBe(TRIAL_PERIOD_DAYS);
    expect(new Date(row.current_period_end).toISOString()).toBe(end.toISOString());

    h.clock.set(new Date(end.getTime() - DAY));
    expect(await markOverdue(h.ctx)).toBe(0);
    expect((await subRow(h, r.json.subscriptionId)).status).toBe('active');

    h.clock.set(new Date(end.getTime() - 1));
    expect(await markOverdue(h.ctx)).toBe(0);
    expect((await subRow(h, r.json.subscriptionId)).status).toBe('active');

    h.clock.set(end);
    expect(await markOverdue(h.ctx)).toBe(1);
    const due = await subRow(h, r.json.subscriptionId);
    expect(due.status).toBe('past_due');
    expect(new Date(due.current_period_end).toISOString()).toBe(end.toISOString());

    h.clock.advanceDays(1);
    expect(await markOverdue(h.ctx)).toBe(0);
    const later = await subRow(h, r.json.subscriptionId);
    expect(later.status).toBe('past_due');
    expect(new Date(later.current_period_end).toISOString()).toBe(end.toISOString());
  });

  it('14 dni przez zmianę czasu w Warszawie to ten sam instant UTC, a godzina ścienna cofa się o godzinę', async () => {
    const start = new Date('2026-10-24T10:00:00.000Z');
    h.clock.set(start);
    const u = await h.signup();
    const r = await checkout(u.token, { planId: 'trial', subdomain: 'trialdst', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(r.status).toBe(202);
    await h.queue.drain();
    const end = new Date((await subRow(h, r.json.subscriptionId)).current_period_end);
    expect(end.toISOString()).toBe('2026-11-07T10:00:00.000Z');
    expect(end.getTime() - start.getTime()).toBe(TRIAL_PERIOD_DAYS * DAY);
    expect(warsaw(start)).toEqual({ date: '2026-10-24', hour: '12' });
    expect(warsaw(end)).toEqual({ date: '2026-11-07', hour: '11' });
  });

  it('GET /v1/plans pokazuje 14 dla trial i plus, null dla standard', async () => {
    await enablePlus();
    const plans = await h.api('GET', '/v1/plans');
    const items = plans.json.items as { id: string; trialDays: number | null; features: { key: string }[] }[];
    const byId = Object.fromEntries(items.map((p) => [p.id, p]));
    expect(byId.trial.trialDays).toBe(TRIAL_PERIOD_DAYS);
    expect(byId.plus.trialDays).toBe(TRIAL_PERIOD_DAYS);
    expect(byId.standard.trialDays).toBeNull();
    expect(byId.plus.features.map((f) => f.key)).toContain('aaps_build');
  });

  it('nowy Plus na karcie dostaje trial_period_days 14 i fakturę 0 zł; BLIK i upgrade płacą rok od razu', async () => {
    await enablePlus(12000, 49900);
    const std = await placeOrder(h);
    expect(h.payments.checkouts.at(-1)?.trialPeriodDays).toBeUndefined();

    const u = await h.signup();
    const card = await checkout(u.token, {
      planId: 'plus', interval: 'year', currency: 'EUR', subdomain: 'plustrial', apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' },
    });
    expect(card.status).toBe(201);
    expect(h.payments.checkouts.at(-1)).toMatchObject({ trialPeriodDays: TRIAL_PERIOD_DAYS, kind: 'initial', billingMode: 'recurring' });
    const order = { subscriptionId: card.json.subscriptionId, instanceId: card.json.instanceId, token: u.token, accountId: u.accountId, subdomain: 'plustrial', email: u.email };
    expect((await subRow(h, order.subscriptionId)).expected_amount_minor).toBe(12000);

    const start = h.clock.now();
    const trialEnd = new Date(start.getTime() + TRIAL_PERIOD_DAYS * DAY);
    const zero = StripeFixtures.invoicePaid({
      invoiceId: 'in_plus_trial', subscriptionId: order.subscriptionId, providerSubId: 'sub_plus_trial',
      amount: 0, currency: 'eur', periodStart: start, periodEnd: new Date(start.getTime() + 365 * DAY), reason: 'subscription_create',
    });
    delete (zero as { lines?: unknown }).lines;
    expect((await h.postWebhook(stripeEvent('invoice.paid', zero, { created: start, id: 'evt_plus_trial' }))).status).toBeLessThan(300);
    await h.queue.drain();
    const opened = await subRow(h, order.subscriptionId);
    expect(opened.status).toBe('active');
    expect(new Date(opened.current_period_end).toISOString()).toBe(trialEnd.toISOString());
    expect(opened.expected_amount_minor).toBe(12000);
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_received' AND dedupe_key='paid:stripe:in_plus_trial'`)).rows[0].n).toBe(0);
    expect((await h.ctx.db.query(`SELECT status FROM webhook_events WHERE type='invoice.paid' AND payload->'data'->'object'->>'id'='in_plus_trial'`)).rows[0].status).toBe('processed');

    const yearEnd = new Date(start.getTime() + 365 * DAY);
    h.clock.set(trialEnd);
    await payRecurring(h, order, { amount: 12000, invoiceId: 'in_plus_year', providerSubId: 'sub_plus_trial', periodEnd: yearEnd, at: trialEnd });
    await h.queue.drain();
    const paid = await subRow(h, order.subscriptionId);
    expect(new Date(paid.current_period_end).toISOString()).toBe(yearEnd.toISOString());
    expect(paid.expected_amount_minor).toBeNull();
    expect((await h.ctx.db.query(`SELECT count(*)::int AS n FROM email_outbox WHERE template='payment_received' AND dedupe_key LIKE 'paid:stripe:in_plus_year%'`)).rows[0].n).toBe(1);

    const blikUser = await h.signup();
    const blik = await checkout(blikUser.token, {
      planId: 'plus', interval: 'year', currency: 'PLN', subdomain: 'plusblik', apiSecret: 'my-very-secret-api-123', method: 'blik', settings: { units: 'mmol' },
    });
    expect(blik.status).toBe(201);
    expect(blik.json.payment.amountMinor).toBe(49900);
    expect(h.payments.checkouts.at(-1)?.trialPeriodDays).toBeUndefined();
    expect(h.payments.checkouts.at(-1)?.billingMode).toBe('manual_renewal');

    const upUser = await h.signup();
    const trial = await checkout(upUser.token, { planId: 'trial', subdomain: 'plusup14', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(trial.status).toBe(202);
    await h.queue.drain();
    const up = await h.api('POST', '/v1/me/upgrade', {
      token: upUser.token, headers: idem(),
      body: { planId: 'plus', interval: 'year', currency: 'EUR', method: 'card' },
    });
    expect(up.status).toBe(201);
    expect(up.json.payment.amountMinor).toBe(12000);
    expect(h.payments.checkouts.at(-1)?.kind).toBe('upgrade');
    expect(h.payments.checkouts.at(-1)?.trialPeriodDays).toBeUndefined();
    expect(std.subscriptionId).toBeTruthy();
  });

  it('migracja 026 owija liczbę i nie rusza istniejącej subskrypcji', async () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '026_trial_period_days.sql'), 'utf8');
    const legacy = readFileSync(join(MIGRATIONS_DIR, '018_plan_catalog.sql'), 'utf8');
    const appConst = readFileSync(new URL('../../../app/src/domain/trialPeriod.ts', import.meta.url), 'utf8');
    expect(sql).toContain(`'days', ${TRIAL_PERIOD_DAYS}`);
    expect(sql).not.toMatch(/update\s+subscriptions/i);
    expect(legacy).toContain(`COALESCE((value #>> '{}')::integer, ${TRIAL_PERIOD_DAYS})`);
    expect(legacy).toContain(`days := ${TRIAL_PERIOD_DAYS}`);
    expect(appConst).toContain(`export const TRIAL_PERIOD_DAYS = ${TRIAL_PERIOD_DAYS}`);

    const u = await h.signup();
    const start = h.clock.now();
    const r = await checkout(u.token, { planId: 'trial', subdomain: 'trialold', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(r.status).toBe(202);
    const id = r.json.subscriptionId as string;
    const keptEnd = new Date(start.getTime() + 30 * DAY);
    await h.ctx.db.query(
      `UPDATE subscriptions SET locked_interval_count=30, current_period_end=$2, trial_days=30, trial_ends_at=$2 WHERE id=$1`,
      [id, keptEnd],
    );
    await h.ctx.db.query(`UPDATE admin_settings SET value='30'::jsonb WHERE key='trial_days'`);
    const before = (await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j as string;

    await h.ctx.db.query(sql);
    const after = (await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j as string;
    expect(after).toBe(before);
    const kept = await subRow(h, id);
    expect(kept.locked_interval_count).toBe(30);
    expect(kept.trial_days).toBe(30);
    expect(new Date(kept.current_period_end).toISOString()).toBe(keptEnd.toISOString());
    expect(new Date(kept.trial_ends_at).toISOString()).toBe(keptEnd.toISOString());
    expect((await h.ctx.db.query(`SELECT value FROM admin_settings WHERE key='trial_days'`)).rows[0].value).toEqual({ version: 0, days: 30 });

    await h.ctx.db.query(sql);
    expect((await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j).toBe(before);
    expect((await h.ctx.db.query(`SELECT value FROM admin_settings WHERE key='trial_days'`)).rows[0].value).toEqual({ version: 0, days: 30 });
  });
});

describe('ustawienie trial.days', () => {
  const put = (token: string, body: Record<string, unknown>) => h.api('PUT', '/v1/admin/settings/trial', { token, body });

  it('domyślnie 14; zmiana na 7 i 30 dotyczy tylko nowego zakupu; stary snapshot zostaje', async () => {
    const admin = await makeAdmin(h);
    const settings = await h.api('GET', '/v1/admin/settings', { token: admin.token });
    expect(settings.json.trial).toMatchObject({ days: TRIAL_PERIOD_DAYS, version: 0, bounds: TRIAL_DAYS_BOUNDS });
    expect(settings.json.trialDays).toBe(TRIAL_PERIOD_DAYS);

    const u = await h.signup();
    const start = h.clock.now();
    const first = await checkout(u.token, { planId: 'trial', subdomain: 'keep14', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(first.status).toBe(202);
    await h.queue.drain();
    const oldId = first.json.subscriptionId as string;
    const oldEnd = new Date(start.getTime() + 14 * DAY).toISOString();
    expect(new Date((await subRow(h, oldId)).current_period_end).toISOString()).toBe(oldEnd);
    expect((await subRow(h, oldId)).trial_days).toBe(14);

    const to7 = await put(admin.token, { days: 7, version: 0 });
    expect(to7.status).toBe(200);
    expect(to7.json).toEqual({ value: { days: 7 }, version: 1 });
    expect((await subRow(h, oldId)).trial_days).toBe(14);
    expect(new Date((await subRow(h, oldId)).current_period_end).toISOString()).toBe(oldEnd);
    expect((await h.api('GET', '/v1/plans')).json.items.find((p: { id: string }) => p.id === 'trial').trialDays).toBe(7);

    const u2 = await h.signup();
    const second = await checkout(u2.token, { planId: 'trial', subdomain: 'take7', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(second.status).toBe(202);
    const neu = await subRow(h, second.json.subscriptionId);
    expect(neu.trial_days).toBe(7);
    expect(neu.locked_interval_count).toBe(7);
    expect(new Date(neu.trial_ends_at).toISOString()).toBe(new Date(start.getTime() + 7 * DAY).toISOString());
    expect((await subRow(h, oldId)).trial_days).toBe(14);

    await enablePlus();
    const to30 = await put(admin.token, { days: 30, version: 1 });
    expect(to30.status).toBe(200);
    const plusUser = await h.signup();
    const card = await checkout(plusUser.token, {
      planId: 'plus', interval: 'year', currency: 'EUR', subdomain: 'plus30', apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' },
    });
    expect(card.status).toBe(201);
    expect(h.payments.checkouts.at(-1)?.trialPeriodDays).toBe(30);
    expect((await subRow(h, card.json.subscriptionId)).trial_days).toBe(30);
    expect((await subRow(h, oldId)).trial_days).toBe(14);
    expect((await h.api('GET', '/v1/plans')).json.items.find((p: { id: string }) => p.id === 'plus').trialDays).toBe(30);

    await put(admin.token, { days: 7, version: 2 });
    const paidAt = h.clock.now();
    const zero = StripeFixtures.invoicePaid({
      invoiceId: 'in_snap30', subscriptionId: card.json.subscriptionId, providerSubId: 'sub_snap30',
      amount: 0, currency: 'eur', periodStart: paidAt, periodEnd: new Date(paidAt.getTime() + 365 * DAY), reason: 'subscription_create',
    });
    delete (zero as { lines?: unknown }).lines;
    expect((await h.postWebhook(stripeEvent('invoice.paid', zero, { created: paidAt, id: 'evt_snap30' }))).status).toBeLessThan(300);
    await h.queue.drain();
    const opened = await subRow(h, card.json.subscriptionId);
    expect(opened.trial_days).toBe(30);
    expect(new Date(opened.trial_ends_at).toISOString()).toBe(new Date(paidAt.getTime() + 30 * DAY).toISOString());
    expect(new Date(opened.current_period_end).toISOString()).toBe(new Date(paidAt.getTime() + 30 * DAY).toISOString());
  });

  it('granice 0, 1 i 60 przechodzą; 61, -1, ułamek i tekst → 422 z polem days', async () => {
    const admin = await makeAdmin(h);
    for (const days of [61, -1, 1.5, '14']) {
      const bad = await put(admin.token, { days, version: 0 });
      expect(bad.status, String(days)).toBe(422);
      expect(bad.headers['content-type']).toContain('application/problem+json');
      expect(bad.json.code).toBe('validation_failed');
      expect(bad.json.errors[0].field).toBe('days');
      expect(bad.json.bounds.days).toEqual(TRIAL_DAYS_BOUNDS);
      const code = days === 61 ? 'max' : days === -1 ? 'min' : 'type';
      expect(bad.json.errors[0].code).toBe(code);
    }
    expect((await h.api('GET', '/v1/admin/settings', { token: admin.token })).json.trial.version).toBe(0);

    let version = 0;
    for (const days of [0, 1, 60]) {
      const ok = await put(admin.token, { days, version });
      expect(ok.status, String(days)).toBe(200);
      expect(ok.json.value.days).toBe(days);
      version = ok.json.version;
    }
    const same = await put(admin.token, { days: 60, version });
    expect(same.status).toBe(200);
    expect(same.json.version).toBe(version + 1);

    await enablePlus();
    await put(admin.token, { days: 0, version: same.json.version });
    const u = await h.signup();
    const card = await checkout(u.token, {
      planId: 'plus', interval: 'year', currency: 'EUR', subdomain: 'pluszero', apiSecret: 'my-very-secret-api-123', method: 'card', settings: { units: 'mmol' },
    });
    expect(card.status).toBe(201);
    expect(h.payments.checkouts.at(-1)?.trialPeriodDays).toBeUndefined();
    expect((await subRow(h, card.json.subscriptionId)).trial_days).toBe(0);

    const start = h.clock.now();
    const free = await h.signup();
    const trial = await checkout(free.token, { planId: 'trial', subdomain: 'zerotrial', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(trial.status).toBe(202);
    const row = await subRow(h, trial.json.subscriptionId);
    expect(row.trial_days).toBe(0);
    expect(row.locked_interval_count).toBe(0);
    expect(new Date(row.trial_ends_at).toISOString()).toBe(start.toISOString());
    expect(new Date(row.current_period_end).toISOString()).toBe(start.toISOString());
    expect((await h.api('GET', '/v1/plans')).json.items.find((p: { id: string }) => p.id === 'trial').trialDays).toBe(0);
  });

  it('dwa równoległe PUT z tą samą version: jeden 200, drugi 409 stale_version', async () => {
    const admin = await makeAdmin(h);
    const [x, y] = await Promise.all([
      put(admin.token, { days: 7, version: 0 }),
      put(admin.token, { days: 30, version: 0 }),
    ]);
    const ok = [x, y].find((r) => r.status === 200);
    const stale = [x, y].find((r) => r.status === 409);
    expect(ok?.json.version).toBe(1);
    expect(stale?.headers['content-type']).toContain('application/problem+json');
    expect(stale?.json.code).toBe('stale_version');
    expect(stale?.json.version).toBe(1);
    expect([7, 30]).toContain(ok?.json.value.days);
    expect((await h.api('GET', '/v1/admin/settings', { token: admin.token })).json.trial.days).toBe(ok?.json.value.days);
  });

  it('podgląd liczy trwające próby i mówi, że zmiana dotyczy tylko nowych zakupów', async () => {
    const admin = await makeAdmin(h);
    const u = await h.signup();
    const started = await checkout(u.token, { planId: 'trial', subdomain: 'preview14', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(started.status).toBe(202);
    await h.queue.drain();
    const id = started.json.subscriptionId as string;
    const end = new Date((await subRow(h, id)).current_period_end).toISOString();
    const preview = await h.api('POST', '/v1/admin/settings/limits/preview', { token: admin.token, body: { trialDays: 7 } });
    expect(preview.status).toBe(200);
    expect(preview.json.trial).toEqual({ days: 7, activeTrials: 1, message: TRIAL_PREVIEW_MESSAGE });
    expect(Object.keys(preview.json.impacted.byLimit).sort()).toEqual(['apkFiles', 'apkStorageMb', 'buildsPerDay', 'dataAfterSuspendDays', 'fileDays']);
    expect(new Date((await subRow(h, id)).current_period_end).toISOString()).toBe(end);
    expect((await subRow(h, id)).trial_days).toBe(14);
    const bad = await h.api('POST', '/v1/admin/settings/limits/preview', { token: admin.token, body: { trialDays: 61 } });
    expect(bad.status).toBe(422);
    expect(bad.json.errors[0]).toMatchObject({ field: 'trialDays', code: 'max' });
  });

  it('bez sesji 401, klient i rola support/finance nie zapisują', async () => {
    const anon = await h.api('GET', '/v1/admin/settings');
    expect(anon.status).toBe(401);
    expect((await h.api('PUT', '/v1/admin/settings/trial', { body: { days: 7, version: 0 } })).status).toBe(401);
    expect((await h.api('POST', '/v1/admin/settings/limits/preview', { body: { trialDays: 7 } })).status).toBe(401);
    expect((await h.api('GET', '/v1/plans')).status).toBe(200);

    const customer = await h.signup();
    const asCustomer = await put(customer.token, { days: 7, version: 0 });
    expect(asCustomer.status).toBe(403);
    expect(asCustomer.json.code).toBe('admin_2fa_required');
    expect((await h.api('GET', '/v1/admin/settings', { token: customer.token })).json.code).toBe('admin_2fa_required');

    const admin = await makeAdmin(h);
    await h.ctx.db.query(`UPDATE accounts SET panel_role='support' WHERE id=$1`, [admin.id]);
    const denied = await put(admin.token, { days: 7, version: 0 });
    expect(denied.status).toBe(403);
    expect(denied.json.code).toBe('forbidden');
    expect((await h.api('GET', '/v1/admin/settings', { token: admin.token })).json.trial.days).toBe(TRIAL_PERIOD_DAYS);
  });

  it('stary plan_id trial-14d czyta days z obiektu ustawienia, także 0', async () => {
    const admin = await makeAdmin(h);
    await put(admin.token, { days: 7, version: 0 });
    const u = await h.signup();
    const id = (await h.ctx.db.query(
      `INSERT INTO subscriptions(account_id, plan_id, status, billing_mode) VALUES ($1, 'trial-14d', 'pending_payment', 'manual_renewal') RETURNING id`,
      [u.accountId],
    )).rows[0].id as string;
    const row = await subRow(h, id);
    expect(row.plan_id).toBe('trial');
    expect(row.locked_interval_count).toBe(7);
  });
});
