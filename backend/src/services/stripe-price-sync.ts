/**
 * Synchronizacja płatnych komórek cennika (`plan_prices`, price_minor > 0) z Produktami i Cenami Stripe w trybie testowym.
 * Idempotentna: cena jest szukana po `lookup_key` (= `<plan>-<interval>-<waluta>`, np. `standard-month-eur`, tak jak stare id planów),
 * a tworzona tylko wtedy, gdy żadna istniejąca nie pasuje kwotą, walutą i okresem (w produkcie istniejącej ceny planu, inaczej `glucohost-<plan>`).
 * Wynik trafia do `plan_prices.stripe_price_id`.
 * Ceny Stripe są niezmienne: zmiana kwoty w panelu = nowa cena, na którą przechodzi `lookup_key` (stara zostaje dla trwających subskrypcji).
 * Okres próbny NIE jest właściwością Ceny. Ten skrypt nie ustawia `trial_period_days` i nie archiwizuje cen z jego powodu
 * (`TRIAL_PERIOD_DAYS` idzie w Checkout: `subscription_data.trial_period_days`, tylko nowe zamówienie Plusa).
 */
import type { Queryable } from '../db.js';

export interface SyncPrice {
  id: string; object?: string; active: boolean; livemode: boolean; currency: string; unit_amount: number | null; type: string;
  billing_scheme?: string; lookup_key: string | null; product: string | { id: string };
  recurring: { interval: string; interval_count: number; usage_type?: string } | null;
}
export interface SyncProduct { id: string; active: boolean; livemode: boolean; name: string }

/** Podzbiór klienta `stripe` używany przez synchronizację (prawdziwy klient SDK spełnia ten interfejs). */
export interface PriceSyncClient {
  products: {
    retrieve(id: string): Promise<SyncProduct>;
    create(params: { id: string; name: string; metadata: Record<string, string> }, opts?: { idempotencyKey?: string }): Promise<SyncProduct>;
    update(id: string, params: { active: boolean }): Promise<SyncProduct>;
  };
  prices: {
    retrieve(id: string): Promise<SyncPrice>;
    list(params: { lookup_keys: string[]; limit: number }): Promise<{ data: SyncPrice[] }>;
    create(params: {
      product: string; currency: string; unit_amount: number; recurring: { interval: 'month' | 'year'; interval_count: number };
      lookup_key: string; transfer_lookup_key: boolean; nickname: string; metadata: Record<string, string>;
    }, opts?: { idempotencyKey?: string }): Promise<SyncPrice>;
    update(id: string, params: { lookup_key: string; transfer_lookup_key: boolean }): Promise<SyncPrice>;
  };
}

export interface PriceCell { planId: string; planName: string; interval: 'month' | 'year'; currency: string; priceMinor: number; stripePriceId: string | null }

export type PriceSource = 'db' | 'adopted' | 'lookup_key' | 'created';
export interface CellResult {
  lookupKey: string; planId: string; interval: string; currency: string; priceMinor: number;
  /** cena użyta dla komórki (w trybie dry-run przy tworzeniu: null) */
  priceId: string | null;
  source: PriceSource;
  /** `lookup_key` przeniesiony na wybraną cenę (dotyczy cen z bazy albo `--adopt`) */
  lookupKeyMoved: boolean;
  db: 'unchanged' | 'updated' | 'changed_meanwhile';
  /** odrzucone ceny-kandydaci (z bazy albo `--adopt`) z powodem */
  rejected: Array<{ priceId: string; reason: string }>;
}

export class PriceSyncError extends Error {}

/** Odmowa dla kluczy trybu live; dozwolone wyłącznie `sk_test_…` / `rk_test_…`. Komunikat nie zawiera klucza. */
export function assertTestModeKey(key: string | undefined): void {
  const k = (key ?? '').trim();
  if (/^(sk|rk)_live_/.test(k)) throw new PriceSyncError('STRIPE_SECRET_KEY is a LIVE key (sk_live_/rk_live_): refusing, this script works only in Stripe test mode');
  if (!/^(sk|rk)_test_[A-Za-z0-9]+/.test(k)) throw new PriceSyncError('STRIPE_SECRET_KEY must be a Stripe test-mode secret or restricted key (sk_test_… / rk_test_…)');
}

export const lookupKeyOf = (c: Pick<PriceCell, 'planId' | 'interval' | 'currency'>) => `${c.planId}-${c.interval}-${c.currency.toLowerCase()}`;
export const productIdOf = (planId: string) => `glucohost-${planId}`;

function mismatch(p: SyncPrice, c: PriceCell): string | null {
  if (p.livemode) throw new PriceSyncError(`price ${p.id} is a LIVE-mode object: refusing`);
  if (!p.active) return 'inactive';
  if (p.type !== 'recurring' || !p.recurring) return 'not_recurring';
  if (p.currency !== c.currency.toLowerCase()) return `currency ${p.currency}`;
  if (p.unit_amount !== c.priceMinor) return `amount ${p.unit_amount}`;
  if (p.recurring.interval !== c.interval || p.recurring.interval_count !== 1) return `interval ${p.recurring.interval_count}x${p.recurring.interval}`;
  if ((p.recurring.usage_type ?? 'licensed') !== 'licensed' || (p.billing_scheme ?? 'per_unit') !== 'per_unit') return 'not_per_unit_licensed';
  return null;
}

const isMissing = (e: unknown) => (e as { code?: string; statusCode?: number })?.code === 'resource_missing' || (e as { statusCode?: number })?.statusCode === 404;

export async function loadPaidCells(db: Queryable): Promise<PriceCell[]> {
  const t = (await db.query(`SELECT to_regclass('public.plan_prices') IS NOT NULL AS ok`)).rows[0];
  if (!t?.ok) throw new PriceSyncError('table plan_prices does not exist: run the migrations (018_plan_catalog) first, e.g. restart the api container');
  const rows = (await db.query(
    `SELECT pp.plan_id, p.name, pp.interval, pp.currency, pp.price_minor, pp.stripe_price_id
       FROM plan_prices pp JOIN plans p ON p.id = pp.plan_id
      WHERE pp.price_minor > 0 AND p.tier <> 'trial'
      ORDER BY p.sort_order, pp.plan_id, pp.interval, pp.currency`,
  )).rows;
  return rows.map((r) => ({ planId: r.plan_id, planName: r.name, interval: r.interval, currency: r.currency, priceMinor: r.price_minor, stripePriceId: r.stripe_price_id ?? null }));
}

export async function syncStripePrices(
  db: Queryable, stripe: PriceSyncClient, o: { dryRun: boolean; adopt?: Record<string, string> },
): Promise<CellResult[]> {
  const cells = await loadPaidCells(db);
  const adopt = o.adopt ?? {};
  const known = new Set(cells.map(lookupKeyOf));
  for (const k of Object.keys(adopt)) if (!known.has(k)) throw new PriceSyncError(`--adopt ${k}: no paid price cell with this lookup key (known: ${[...known].join(', ') || 'none'})`);
  const products = new Map<string, string | null>();
  const results: CellResult[] = [];
  // ceny z lookup_key z góry, po planie (do 10 kluczy na zapytanie); produkt istniejącej ceny planu jest produktem nowych cen tego planu
  const byKey = new Map<string, SyncPrice>();
  const productOfPlan = new Map<string, string>();
  for (const planId of [...new Set(cells.map((c) => c.planId))]) {
    const keys = cells.filter((c) => c.planId === planId).map(lookupKeyOf);
    for (let i = 0; i < keys.length; i += 10) {
      for (const p of (await stripe.prices.list({ lookup_keys: keys.slice(i, i + 10), limit: 10 })).data) {
        if (p.livemode) throw new PriceSyncError(`price ${p.id} is a LIVE-mode object: refusing`);
        if (p.lookup_key) byKey.set(p.lookup_key, p);
        if (!productOfPlan.has(planId)) productOfPlan.set(planId, typeof p.product === 'string' ? p.product : p.product.id);
      }
    }
  }

  const ensureProduct = async (c: PriceCell): Promise<string | null> => {
    const id = productOfPlan.get(c.planId) ?? productIdOf(c.planId);
    if (products.has(id)) return products.get(id)!;
    let p: SyncProduct | null = null;
    try { p = await stripe.products.retrieve(id); } catch (e) { if (!isMissing(e)) throw e; }
    if (p?.livemode) throw new PriceSyncError(`product ${id} is a LIVE-mode object: refusing`);
    if (!o.dryRun) {
      if (!p) p = await stripe.products.create({ id, name: `GlucoHost ${c.planName}`, metadata: { gh_plan_id: c.planId, gh_managed: 'true' } }, { idempotencyKey: `gh-product:${id}` });
      else if (!p.active) p = await stripe.products.update(id, { active: true });
    }
    const out = p ? p.id : null;
    products.set(id, out);
    return out;
  };

  for (const c of cells) {
    const key = lookupKeyOf(c);
    const rejected: CellResult['rejected'] = [];
    let chosen: SyncPrice | null = null;
    let source: PriceSource = 'db';
    const candidates: Array<[string, PriceSource]> = [];
    if (adopt[key]) candidates.push([adopt[key]!, 'adopted']);
    if (c.stripePriceId && c.stripePriceId !== adopt[key]) candidates.push([c.stripePriceId, 'db']);
    for (const [id, src] of candidates) {
      let p: SyncPrice | null = null;
      try { p = await stripe.prices.retrieve(id); } catch (e) { if (!isMissing(e)) throw e; rejected.push({ priceId: id, reason: 'not_found_in_this_stripe_account' }); continue; }
      const why = mismatch(p, c);
      if (why) { rejected.push({ priceId: id, reason: why }); continue; }
      chosen = p; source = src;
      break;
    }
    if (!chosen) {
      const found = byKey.get(key);
      if (found && !mismatch(found, c)) { chosen = found; source = 'lookup_key'; }
    }
    let lookupKeyMoved = false;
    if (chosen && chosen.lookup_key !== key) {
      lookupKeyMoved = true;
      if (!o.dryRun) chosen = await stripe.prices.update(chosen.id, { lookup_key: key, transfer_lookup_key: true });
    }
    if (!chosen) {
      source = 'created';
      const product = await ensureProduct(c);
      if (!o.dryRun) {
        chosen = await stripe.prices.create({
          product: product!, currency: c.currency.toLowerCase(), unit_amount: c.priceMinor, recurring: { interval: c.interval, interval_count: 1 },
          lookup_key: key, transfer_lookup_key: true, nickname: key,
          metadata: { gh_plan_id: c.planId, gh_interval: c.interval, gh_currency: c.currency, gh_managed: 'true' },
        }, { idempotencyKey: `gh-price:${key}:${c.priceMinor}` });
        if (chosen.livemode) throw new PriceSyncError(`created price ${chosen.id} is LIVE-mode: refusing`);
      }
    }
    const priceId = chosen?.id ?? null;
    let dbState: CellResult['db'] = 'unchanged';
    if (priceId !== c.stripePriceId) {
      dbState = 'updated';
      if (!o.dryRun) {
        const u = await db.query(
          `UPDATE plan_prices SET stripe_price_id=$4 WHERE plan_id=$1 AND interval=$2 AND currency=$3 AND price_minor=$5`,
          [c.planId, c.interval, c.currency, priceId, c.priceMinor],
        );
        if (!u.rowCount) dbState = 'changed_meanwhile';
      }
    }
    results.push({ lookupKey: key, planId: c.planId, interval: c.interval, currency: c.currency, priceMinor: c.priceMinor, priceId, source, lookupKeyMoved, db: dbState, rejected });
  }
  return results;
}

export function formatSyncReport(results: CellResult[], dryRun: boolean): string {
  const lines = [dryRun ? 'DRY RUN: nothing was changed in Stripe or in the database' : 'Stripe test-mode prices synced'];
  if (!results.length) lines.push('no paid price cells (plan_prices.price_minor > 0)');
  for (const r of results) {
    const what = r.source === 'created' ? (dryRun ? 'would CREATE price' : 'CREATED price') : `reuse (${r.source})`;
    const dbNote = r.db === 'unchanged' ? 'db unchanged' : r.db === 'changed_meanwhile' ? 'db NOT written: price changed meanwhile, run again' : dryRun ? 'would write plan_prices.stripe_price_id' : 'plan_prices.stripe_price_id written';
    lines.push(`${r.lookupKey.padEnd(22)} ${String(r.priceMinor).padStart(7)} ${r.currency}  ${what} ${r.priceId ?? '-'}${r.lookupKeyMoved ? (dryRun ? ', would move lookup_key here' : ', lookup_key moved here') : ''}; ${dbNote}`);
    for (const x of r.rejected) lines.push(`${''.padEnd(22)}   rejected candidate ${x.priceId}: ${x.reason}`);
  }
  return lines.join('\n');
}
