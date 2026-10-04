import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from '../../src/db.js';
import { TRIAL_PERIOD_DAYS } from '../../src/domain/trial.js';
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

  it('migracja 025 ustawia 14 dni i nie skraca ani nie wydłuża istniejącej subskrypcji', async () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, '025_trial_period_14.sql'), 'utf8');
    const legacy = readFileSync(join(MIGRATIONS_DIR, '018_plan_catalog.sql'), 'utf8');
    const appConst = readFileSync(new URL('../../../app/src/domain/trialPeriod.ts', import.meta.url), 'utf8');
    expect(sql).toContain(`'${TRIAL_PERIOD_DAYS}'::jsonb`);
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
    await h.ctx.db.query(`UPDATE subscriptions SET locked_interval_count=30, current_period_end=$2 WHERE id=$1`, [id, keptEnd]);
    await h.ctx.db.query(`UPDATE admin_settings SET value='30'::jsonb WHERE key='trial_days'`);
    const before = (await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j as string;

    await h.ctx.db.query(sql);
    const after = (await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j as string;
    expect(after).toBe(before);
    expect((await subRow(h, id)).locked_interval_count).toBe(30);
    expect(new Date((await subRow(h, id)).current_period_end).toISOString()).toBe(keptEnd.toISOString());
    expect((await h.ctx.db.query(`SELECT value FROM admin_settings WHERE key='trial_days'`)).rows[0].value).toBe(TRIAL_PERIOD_DAYS);

    await h.ctx.db.query(sql);
    expect((await h.ctx.db.query(`SELECT row_to_json(s)::text AS j FROM subscriptions s WHERE id=$1`, [id])).rows[0].j).toBe(before);

    const u2 = await h.signup();
    const fresh = await checkout(u2.token, { planId: 'trial', subdomain: 'trialnew', apiSecret: 'free-secret-1234567', method: 'card', settings: { units: 'mmol' } });
    expect(fresh.status).toBe(202);
    const created = await subRow(h, fresh.json.subscriptionId);
    expect(created.locked_interval_count).toBe(TRIAL_PERIOD_DAYS);
    expect(new Date(created.current_period_end).toISOString()).toBe(new Date(start.getTime() + TRIAL_PERIOD_DAYS * DAY).toISOString());
    expect((await subRow(h, id)).locked_interval_count).toBe(30);
  });
});
