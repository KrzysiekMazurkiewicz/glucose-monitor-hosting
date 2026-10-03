import type { Queryable } from './db.js';

/**
 * Katalog startowy. Ceny i nazwy zmienione w panelu (edited_at) zostają.
 * Migracja 018 wstawia te same wiersze; seed tylko uzupełnia braki i nie nadpisuje edycji.
 */
export const DEFAULT_PRICE_CELLS = [
  { plan_id: 'standard', interval: 'month', currency: 'EUR', price_minor: 349, legacy_id: 'standard-month-eur' },
  { plan_id: 'standard', interval: 'year', currency: 'EUR', price_minor: 3490, legacy_id: 'standard-year-eur' },
  { plan_id: 'standard', interval: 'month', currency: 'PLN', price_minor: 1499, legacy_id: 'standard-month-pln' },
] as const;

export async function seedPlans(q: Queryable): Promise<void> {
  await q.query(
    `INSERT INTO plans (id, name, description, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
     VALUES
       ('trial', 'Trial', '', 1, true, true, 0, 'trial', false, '{}', 1),
       ('standard', 'Standard', '', 1, true, true, 10, 'standard', false, ARRAY['month','year'], 1),
       ('plus', 'Plus', '', 1, false, false, 20, 'plus', false, ARRAY['year'], 1)
     ON CONFLICT (id) DO UPDATE SET
       name = CASE WHEN plans.edited_at IS NULL THEN EXCLUDED.name ELSE plans.name END,
       sort_order = CASE WHEN plans.edited_at IS NULL THEN EXCLUDED.sort_order ELSE plans.sort_order END`,
  );
  for (const c of DEFAULT_PRICE_CELLS) {
    await q.query(
      `INSERT INTO plan_prices (plan_id, interval, currency, price_minor, legacy_id)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (plan_id, interval, currency) DO UPDATE SET
         price_minor = CASE WHEN plan_prices.edited_at IS NULL THEN EXCLUDED.price_minor ELSE plan_prices.price_minor END,
         legacy_id = COALESCE(plan_prices.legacy_id, EXCLUDED.legacy_id)`,
      [c.plan_id, c.interval, c.currency, c.price_minor, c.legacy_id],
    );
  }
  await q.query(
    `INSERT INTO plan_prices (plan_id, interval, currency, price_minor) VALUES
       ('plus','year','EUR',0), ('plus','year','PLN',0), ('plus','year','USD',0)
     ON CONFLICT (plan_id, interval, currency) DO NOTHING`,
  );
  await q.query(
    `INSERT INTO features (key, label_pl, label_en) VALUES
       ('aaps_build','Budowanie AAPS','AAPS build'),
       ('backups','Kopie zapasowe','Backups'),
       ('export','Eksport danych','Data export'),
       ('support','Wsparcie','Support')
     ON CONFLICT (key) DO NOTHING`,
  );
  await q.query(
    `INSERT INTO plan_features (plan_id, feature_key)
     SELECT p, f FROM (VALUES
       ('trial','backups'),('trial','export'),('trial','support'),
       ('standard','backups'),('standard','export'),('standard','support'),
       ('plus','backups'),('plus','export'),('plus','support'),('plus','aaps_build')
     ) AS t(p, f)
     ON CONFLICT DO NOTHING`,
  );
  await q.query(`INSERT INTO admin_settings (key, value) VALUES ('trial_days', '14'::jsonb) ON CONFLICT (key) DO NOTHING`);
}
