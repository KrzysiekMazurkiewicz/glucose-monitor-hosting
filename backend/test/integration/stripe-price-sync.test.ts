import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PriceSyncError, assertTestModeKey, formatSyncReport, syncStripePrices, type PriceSyncClient, type SyncPrice, type SyncProduct,
} from '../../src/services/stripe-price-sync.js';
import { createHarness, placeOrder, type Harness } from '../helpers/harness.js';
import { SANDBOX_PRICES } from '../helpers/stripe-dahlia.js';

/** Stripe w pamięci z regułami, na których opiera się idempotencja: unikalny lookup_key (transfer_lookup_key), klucze idempotencji, 404. */
class MemoryStripe implements PriceSyncClient {
  productsById = new Map<string, SyncProduct>();
  pricesById = new Map<string, SyncPrice>();
  writes: string[] = [];
  private idem = new Map<string, unknown>();
  private seq = 0;
  private missing(id: string) { return Object.assign(new Error(`No such object: '${id}'`), { code: 'resource_missing', statusCode: 404 }); }
  private once<T>(key: string | undefined, fn: () => T): T {
    if (key && this.idem.has(key)) return this.idem.get(key) as T;
    const v = fn();
    if (key) this.idem.set(key, v);
    return v;
  }
  private takeKey(key: string, transfer: boolean, forId: string) {
    const holder = [...this.pricesById.values()].find((p) => p.lookup_key === key && p.id !== forId);
    if (holder && !transfer) throw Object.assign(new Error('lookup_key already in use'), { statusCode: 400 });
    if (holder) holder.lookup_key = null;
  }
  products = {
    retrieve: async (id: string) => { const p = this.productsById.get(id); if (!p) throw this.missing(id); return { ...p }; },
    create: async (params: { id: string; name: string; metadata: Record<string, string> }, opts?: { idempotencyKey?: string }) => this.once(opts?.idempotencyKey, () => {
      if (this.productsById.has(params.id)) throw Object.assign(new Error('product exists'), { statusCode: 400 });
      this.writes.push(`product.create ${params.id}`);
      const p = { id: params.id, active: true, livemode: false, name: params.name };
      this.productsById.set(p.id, p);
      return { ...p };
    }),
    update: async (id: string, params: { active: boolean }) => { this.writes.push(`product.update ${id}`); const p = this.productsById.get(id)!; p.active = params.active; return { ...p }; },
  };
  prices = {
    retrieve: async (id: string) => { const p = this.pricesById.get(id); if (!p) throw this.missing(id); return structuredClone(p); },
    list: async (params: { lookup_keys: string[]; limit: number }) => ({ data: [...this.pricesById.values()].filter((p) => p.lookup_key && params.lookup_keys.includes(p.lookup_key)).slice(0, params.limit).map((p) => structuredClone(p)) }),
    create: async (params: Parameters<PriceSyncClient['prices']['create']>[0], opts?: { idempotencyKey?: string }) => this.once(opts?.idempotencyKey, () => {
      if (!this.productsById.has(params.product)) throw this.missing(params.product);
      this.writes.push(`price.create ${params.lookup_key} ${params.unit_amount}`);
      const id = `price_mem_${++this.seq}`;
      this.takeKey(params.lookup_key, params.transfer_lookup_key, id);
      const p: SyncPrice = { id, active: true, livemode: false, currency: params.currency, unit_amount: params.unit_amount, type: 'recurring', billing_scheme: 'per_unit', lookup_key: params.lookup_key, product: params.product, recurring: { ...params.recurring, usage_type: 'licensed' } };
      this.pricesById.set(id, p);
      return structuredClone(p);
    }),
    update: async (id: string, params: { lookup_key: string; transfer_lookup_key: boolean }) => {
      this.writes.push(`price.update ${id} ${params.lookup_key}`);
      this.takeKey(params.lookup_key, params.transfer_lookup_key, id);
      const p = this.pricesById.get(id)!;
      p.lookup_key = params.lookup_key;
      return structuredClone(p);
    },
  };
  /** cena utworzona „ręcznie w Dashboardzie” (bez lookup_key) */
  dashboardPrice(o: Partial<SyncPrice> & Pick<SyncPrice, 'currency' | 'unit_amount'>): string {
    const id = `price_dash_${++this.seq}`;
    this.pricesById.set(id, { id, active: true, livemode: false, type: 'recurring', billing_scheme: 'per_unit', lookup_key: null, product: 'prod_dashboard', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' }, ...o });
    return id;
  }
}

let h: Harness;
let stripe: MemoryStripe;
beforeEach(async () => { h = await createHarness(); stripe = new MemoryStripe(); });
afterEach(async () => { await h.close(); });

const dbPrices = async () => Object.fromEntries((await h.ctx.db.query(`SELECT plan_id||'-'||interval||'-'||lower(currency) AS k, stripe_price_id FROM plan_prices WHERE price_minor > 0 ORDER BY 1`)).rows.map((r) => [r.k, r.stripe_price_id]));
const PAID = ['standard-month-eur', 'standard-month-pln', 'standard-year-eur'];

describe('stripe-sync-prices: płatne komórki plan_prices → Ceny Stripe (tryb testowy)', () => {
  it('pierwszy przebieg tworzy produkt i ceny z lookup_key, zapisuje stripe_price_id; drugi niczego nie zmienia', async () => {
    const r1 = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(r1.map((r) => [r.lookupKey, r.source, r.db])).toEqual(PAID.map((k) => [k, 'created', 'updated']));
    expect(stripe.writes.filter((w) => w.startsWith('product.create'))).toEqual(['product.create glucohost-standard']);
    const ids = await dbPrices();
    expect(Object.keys(ids)).toEqual(PAID);
    for (const k of PAID) expect(stripe.pricesById.get(ids[k]!)).toMatchObject({ lookup_key: k, product: 'glucohost-standard', recurring: { interval_count: 1 } });
    expect(stripe.pricesById.get(ids['standard-month-pln']!)).toMatchObject({ currency: 'pln', unit_amount: 1499, recurring: { interval: 'month' } });
    expect(stripe.pricesById.get(ids['standard-year-eur']!)).toMatchObject({ currency: 'eur', unit_amount: 3490, recurring: { interval: 'year' } });

    stripe.writes = [];
    const r2 = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(stripe.writes).toEqual([]);
    expect(r2.map((r) => [r.source, r.db, r.priceId])).toEqual(PAID.map((k) => ['db', 'unchanged', ids[k]]));
    expect(stripe.pricesById.size).toBe(3);
  });

  it('baza bez stripe_price_id (np. inna kopia bazy) odnajduje ceny po lookup_key zamiast tworzyć duplikaty', async () => {
    await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    const before = await dbPrices();
    await h.ctx.db.query(`UPDATE plan_prices SET stripe_price_id=NULL`);
    stripe.writes = [];
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(stripe.writes).toEqual([]);
    expect(r.every((x) => x.source === 'lookup_key' && x.db === 'updated')).toBe(true);
    expect(await dbPrices()).toEqual(before);
  });

  it('--dry-run: odczyty tak, zapisy nie (ani w Stripe, ani w bazie); raport mówi, co by zrobił', async () => {
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: true });
    expect(stripe.writes).toEqual([]);
    expect(Object.values(await dbPrices()).every((v) => v === null)).toBe(true);
    expect(r.every((x) => x.source === 'created' && x.priceId === null)).toBe(true);
    const text = formatSyncReport(r, true);
    expect(text).toContain('DRY RUN');
    expect(text).toContain('would CREATE price');
  });

  it('zmiana ceny w panelu admina: nowa cena, lookup_key przechodzi na nią, stara zostaje w Stripe', async () => {
    await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    const old = (await dbPrices())['standard-month-eur']!;
    const admin = await h.signup();
    await h.ctx.db.query(`UPDATE accounts SET role='admin' WHERE id=$1`, [admin.accountId]);
    const { adminUpdatePlan } = await import('../../src/services/plans.js');
    await adminUpdatePlan(h.ctx, admin.accountId, 'standard', { prices: [{ interval: 'month', currency: 'EUR', priceMinor: 399 }] });
    expect((await dbPrices())['standard-month-eur']).toBeNull();
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    const fresh = (await dbPrices())['standard-month-eur']!;
    expect(fresh).not.toBe(old);
    expect(r.find((x) => x.lookupKey === 'standard-month-eur')).toMatchObject({ source: 'created', db: 'updated', priceMinor: 399 });
    expect(stripe.pricesById.get(fresh)).toMatchObject({ unit_amount: 399, lookup_key: 'standard-month-eur' });
    expect(stripe.pricesById.get(old)).toMatchObject({ unit_amount: 349, lookup_key: null, active: true });
  });

  it('--adopt: istniejąca cena z Dashboardu zostaje użyta (lookup_key przeniesiony); niepasująca jest odrzucona z powodem', async () => {
    const good = stripe.dashboardPrice({ currency: 'eur', unit_amount: 349 });
    const wrong = stripe.dashboardPrice({ currency: 'pln', unit_amount: 1500 });
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false, adopt: { 'standard-month-eur': good, 'standard-month-pln': wrong } });
    expect(r.find((x) => x.lookupKey === 'standard-month-eur')).toMatchObject({ source: 'adopted', priceId: good, lookupKeyMoved: true, db: 'updated' });
    expect(stripe.pricesById.get(good)!.lookup_key).toBe('standard-month-eur');
    const pln = r.find((x) => x.lookupKey === 'standard-month-pln')!;
    expect(pln).toMatchObject({ source: 'created', rejected: [{ priceId: wrong, reason: 'amount 1500' }] });
    await expect(syncStripePrices(h.ctx.db, stripe, { dryRun: false, adopt: { 'plus-month-eur': good } })).rejects.toThrow(/no paid price cell/);
  });

  it('stripe_price_id z innego konta / nieaktywny / zły okres: odrzucony, komórka dostaje poprawną cenę', async () => {
    const inactive = stripe.dashboardPrice({ currency: 'eur', unit_amount: 3490, active: false, recurring: { interval: 'year', interval_count: 1 } });
    const monthly = stripe.dashboardPrice({ currency: 'eur', unit_amount: 3490 });
    await h.ctx.db.query(`UPDATE plan_prices SET stripe_price_id='price_other_account' WHERE legacy_id='standard-month-eur'`);
    await h.ctx.db.query(`UPDATE plan_prices SET stripe_price_id=$1 WHERE legacy_id='standard-year-eur'`, [inactive]);
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(r.find((x) => x.lookupKey === 'standard-month-eur')!.rejected).toEqual([{ priceId: 'price_other_account', reason: 'not_found_in_this_stripe_account' }]);
    expect(r.find((x) => x.lookupKey === 'standard-year-eur')!.rejected).toEqual([{ priceId: inactive, reason: 'inactive' }]);
    const r2 = await syncStripePrices(h.ctx.db, stripe, { dryRun: false, adopt: { 'standard-year-eur': monthly } });
    expect(r2.find((x) => x.lookupKey === 'standard-year-eur')).toMatchObject({ source: 'db', rejected: [{ priceId: monthly, reason: 'interval 1xmonth' }] });
  });

  it('obiekt trybu live przerywa synchronizację', async () => {
    const live = stripe.dashboardPrice({ currency: 'eur', unit_amount: 349, livemode: true });
    await expect(syncStripePrices(h.ctx.db, stripe, { dryRun: true, adopt: { 'standard-month-eur': live } })).rejects.toThrow(/LIVE-mode/);
  });

  it('bez tabeli plan_prices (migracja 018 nie wykonana): czytelny błąd', async () => {
    const db = { query: async () => ({ rows: [{ ok: false }] }) } as any;
    await expect(syncStripePrices(db, stripe, { dryRun: true })).rejects.toThrow(/018_plan_catalog/);
  });

  it('checkout karty po synchronizacji idzie z ceną Stripe (price), BLIK nadal z price_data', async () => {
    await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    const ids = await dbPrices();
    await placeOrder(h);
    expect(h.payments.checkouts.at(-1)!.plan.providerPriceId).toBe(ids['standard-month-eur']);
    await placeOrder(h, { method: 'blik', planId: 'standard-month-pln' });
    expect(h.payments.checkouts.at(-1)).toMatchObject({ billingMode: 'manual_renewal' });
  });
});

describe('stripe-sync-prices: konto testowe z cenami na prod_VMtxCzSD3eggGm (lookup_key = stare id planów)', () => {
  beforeEach(() => {
    stripe.productsById.set('prod_VMtxCzSD3eggGm', { id: 'prod_VMtxCzSD3eggGm', active: true, livemode: false, name: 'GlucoHost Standard' });
    for (const p of SANDBOX_PRICES) stripe.pricesById.set(p.id, structuredClone(p));
  });

  it('przejmuje istniejące 3 ceny bez tworzenia czegokolwiek; drugi przebieg bez zmian', async () => {
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(stripe.writes).toEqual([]);
    expect(r.map((x) => [x.lookupKey, x.source, x.priceId, x.db])).toEqual([
      ['standard-month-eur', 'lookup_key', 'price_1UMA9QA0n6RjMTvvzfgNf1iJ', 'updated'],
      ['standard-month-pln', 'lookup_key', 'price_1UMA9RA0n6RjMTvvrZNCxevO', 'updated'],
      ['standard-year-eur', 'lookup_key', 'price_1UMA9QA0n6RjMTvvbsRCFM6Y', 'updated'],
    ]);
    expect(await dbPrices()).toEqual({ 'standard-month-eur': 'price_1UMA9QA0n6RjMTvvzfgNf1iJ', 'standard-month-pln': 'price_1UMA9RA0n6RjMTvvrZNCxevO', 'standard-year-eur': 'price_1UMA9QA0n6RjMTvvbsRCFM6Y' });
    const again = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(stripe.writes).toEqual([]);
    expect(again.every((x) => x.source === 'db' && x.db === 'unchanged')).toBe(true);
  });

  it('nowa cena Standard (zmiana w panelu) trafia do istniejącego produktu planu; Plus dostaje własny produkt', async () => {
    await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=399, stripe_price_id=NULL WHERE legacy_id='standard-month-eur'`);
    await h.ctx.db.query(`UPDATE plan_prices SET price_minor=4990 WHERE plan_id='plus' AND currency='EUR'`);
    stripe.writes = [];
    const r = await syncStripePrices(h.ctx.db, stripe, { dryRun: false });
    expect(stripe.writes).toEqual(['price.create standard-month-eur 399', 'product.create glucohost-plus', 'price.create plus-year-eur 4990']);
    const fresh = r.find((x) => x.lookupKey === 'standard-month-eur')!.priceId!;
    expect(stripe.pricesById.get(fresh)).toMatchObject({ product: 'prod_VMtxCzSD3eggGm', unit_amount: 399, lookup_key: 'standard-month-eur' });
    expect(stripe.pricesById.get('price_1UMA9QA0n6RjMTvvzfgNf1iJ')).toMatchObject({ lookup_key: null, active: true });
  });
});

describe('stripe-sync-prices: tylko klucze testowe', () => {
  it.each(['sk_live_abc123', 'rk_live_abc123', '', 'pk_test_abc', 'whsec_abc', undefined])('odrzuca %s', (k) => {
    expect(() => assertTestModeKey(k)).toThrow(PriceSyncError);
  });
  it.each(['sk_test_abc123', 'rk_test_abc123'])('przyjmuje %s', (k) => expect(() => assertTestModeKey(k)).not.toThrow());

  it('skrypt z kluczem live kończy się kodem 2 przed połączeniem z czymkolwiek i nie wypisuje klucza', () => {
    // Fikcyjny klucz live składany z fragmentów: skaner paczki stagingu łapie ciągły prefiks sk_live_, rk_live_, sk_test_ albo rk_test_ i zaraz po nim ≥24 znaki [0-9A-Za-z]. W teście wartość jest ta sama.
    const key = 'sk_live_' + '51ThisIsNotARealKeyButLooksLikeOne';
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/stripe-sync-prices.ts', '--dry-run'], {
      cwd: new URL('../..', import.meta.url).pathname, encoding: 'utf8', env: { ...process.env, STRIPE_SECRET_KEY: key, DATABASE_URL: 'postgres://u:secretpw@127.0.0.1:1/x' },
    });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('LIVE key');
    expect(r.stdout + r.stderr).not.toContain('ThisIsNotARealKey');
    expect(r.stdout + r.stderr).not.toContain('secretpw');
  });
});
