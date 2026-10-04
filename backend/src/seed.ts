import type { Queryable } from './db.js';
import { TRIAL_PERIOD_DAYS } from './domain/trial.js';

/**
 * Katalog startowy. Nic, co już jest w bazie, nie jest ruszane: istniejący wiersz planu,
 * komórka ceny i powiązanie funkcji zostają (także po edycji w panelu i po migracji).
 */
export const DEFAULT_PRICE_CELLS = [
  { plan_id: 'standard', interval: 'month', currency: 'EUR', price_minor: 349, legacy_id: 'standard-month-eur' },
  { plan_id: 'standard', interval: 'year', currency: 'EUR', price_minor: 3490, legacy_id: 'standard-year-eur' },
  { plan_id: 'standard', interval: 'month', currency: 'PLN', price_minor: 1499, legacy_id: 'standard-month-pln' },
] as const;

const DEFAULT_FEATURES: Record<string, string[]> = {
  trial: ['backups', 'export', 'support'],
  standard: ['backups', 'export', 'support'],
  plus: ['backups', 'export', 'support', 'aaps_build'],
};

export async function seedPlans(q: Queryable): Promise<void> {
  const created = (await q.query(
    `INSERT INTO plans (id, name, description, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
     VALUES
       ('trial', 'Trial', '', 1, true, true, 0, 'trial', false, '{}', 1),
       ('standard', 'Standard', '', 1, true, true, 10, 'standard', false, ARRAY['month','year'], 1),
       ('plus', 'Plus', '', 1, false, false, 20, 'plus', false, ARRAY['year'], 1)
     ON CONFLICT (id) DO NOTHING
     RETURNING id`,
  )).rows.map((r) => r.id as string);
  for (const c of DEFAULT_PRICE_CELLS) {
    await q.query(
      `INSERT INTO plan_prices (plan_id, interval, currency, price_minor, legacy_id)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (plan_id, interval, currency) DO NOTHING`,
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
  for (const id of created) {
    for (const feature of DEFAULT_FEATURES[id] ?? []) {
      await q.query(
        `INSERT INTO plan_features (plan_id, feature_key) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [id, feature],
      );
    }
  }
  await q.query(
    `INSERT INTO admin_settings (key, value) VALUES ('trial_days', jsonb_build_object('version', 0, 'days', $1::int)) ON CONFLICT (key) DO NOTHING`,
    [TRIAL_PERIOD_DAYS],
  );
}
