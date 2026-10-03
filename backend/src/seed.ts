import type { Queryable } from './db.js';

/** Plany startowe (ceny testowe, jak w prototypie UI: Standard €3.49/mies., €34.90/rok; trial 14 dni za 0). Edytuj w bazie/seedzie. */
export const DEFAULT_PLANS = [
  { id: 'trial-14d', name: 'Trial 14 dni', price_minor: 0, currency: 'EUR', interval: 'day', interval_count: 14, max_instances: 1, sort_order: 0, stripe_price_id: null },
  { id: 'standard-month-eur', name: 'Standard', price_minor: 349, currency: 'EUR', interval: 'month', interval_count: 1, max_instances: 1, sort_order: 10, stripe_price_id: null },
  { id: 'standard-year-eur', name: 'Standard (rok)', price_minor: 3490, currency: 'EUR', interval: 'year', interval_count: 1, max_instances: 1, sort_order: 11, stripe_price_id: null },
  { id: 'standard-month-pln', name: 'Standard', price_minor: 1499, currency: 'PLN', interval: 'month', interval_count: 1, max_instances: 1, sort_order: 20, stripe_price_id: null },
] as const;

export async function seedPlans(q: Queryable, plans: ReadonlyArray<Record<string, any>> = DEFAULT_PLANS): Promise<void> {
  for (const p of plans)
    await q.query(
      `INSERT INTO plans(id, name, price_minor, currency, interval, interval_count, max_instances, sort_order, stripe_price_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO UPDATE SET
         -- cena / nazwa zmienione w panelu admina (edited_at) zostają
         name=CASE WHEN plans.edited_at IS NULL THEN EXCLUDED.name ELSE plans.name END,
         price_minor=CASE WHEN plans.edited_at IS NULL THEN EXCLUDED.price_minor ELSE plans.price_minor END,
         currency=EXCLUDED.currency, interval=EXCLUDED.interval,
         interval_count=CASE WHEN plans.edited_at IS NULL THEN EXCLUDED.interval_count ELSE plans.interval_count END, max_instances=EXCLUDED.max_instances,
         sort_order=EXCLUDED.sort_order,
         stripe_price_id=CASE WHEN plans.edited_at IS NULL THEN COALESCE(plans.stripe_price_id, EXCLUDED.stripe_price_id) ELSE plans.stripe_price_id END`,
      [p.id, p.name, p.price_minor, p.currency, p.interval, p.interval_count, p.max_instances, p.sort_order, p.stripe_price_id],
    );
}
