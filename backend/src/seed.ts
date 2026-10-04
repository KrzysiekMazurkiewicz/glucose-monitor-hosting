import type { Queryable } from './db.js';

/**
 * Katalog startowy. Nic, co już jest w bazie, nie jest ruszane: istniejący wiersz planu,
 * komórka ceny i powiązanie funkcji zostają (także po edycji w panelu i po migracji).
 */
export const DEFAULT_PRICE_CELLS = [
  { plan_id: 'standard', interval: 'month', currency: 'EUR', price_minor: 349, legacy_id: 'standard-month-eur' },
  { plan_id: 'standard', interval: 'year', currency: 'EUR', price_minor: 3490, legacy_id: 'standard-year-eur' },
  { plan_id: 'standard', interval: 'month', currency: 'PLN', price_minor: 1499, legacy_id: 'standard-month-pln' },
] as const;

/** Ekrany menu konta jako funkcje planu (migracja 030): domyślnie wszystkie w każdym planie, panel odbiera je wybranym planom. */
export const SCREEN_FEATURES = [
  { key: 'screen_today', labelPl: 'Dziś', labelEn: 'Today' },
  { key: 'screen_journal', labelPl: 'Dziennik', labelEn: 'Logbook' },
  { key: 'screen_reports', labelPl: 'Raporty', labelEn: 'Reports' },
  { key: 'screen_meals', labelPl: 'Karty posiłków', labelEn: 'Meal cards' },
  { key: 'screen_alerts', labelPl: 'Powiadomienia', labelEn: 'Notifications' },
  { key: 'screen_shifts', labelPl: 'Dyżury', labelEn: 'On-call' },
  { key: 'screen_share', labelPl: 'Udostępnianie', labelEn: 'Sharing' },
  { key: 'screen_school', labelPl: 'Pakiet szkolny', labelEn: 'School pack' },
  { key: 'screen_ice', labelPl: 'Karta ICE', labelEn: 'ICE card' },
  { key: 'screen_therapy', labelPl: 'Terapia', labelEn: 'Therapy' },
  { key: 'screen_meds', labelPl: 'Leki i pomiary', labelEn: 'Medication & readings' },
  { key: 'screen_modes', labelPl: 'Tryby', labelEn: 'Modes' },
  { key: 'screen_sources', labelPl: 'Źródła danych', labelEn: 'Data sources' },
  { key: 'screen_gear', labelPl: 'Sprzęt i zapasy', labelEn: 'Devices & supplies' },
  { key: 'screen_integrations', labelPl: 'Integracje', labelEn: 'Integrations' },
] as const;
const SCREEN_KEYS = SCREEN_FEATURES.map((f) => f.key);

const DEFAULT_FEATURES: Record<string, string[]> = {
  trial: ['backups', 'export', 'support', ...SCREEN_KEYS],
  standard: ['backups', 'export', 'support', ...SCREEN_KEYS],
  plus: ['backups', 'export', 'support', 'aaps_build', ...SCREEN_KEYS],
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
  for (const f of SCREEN_FEATURES) {
    await q.query(
      `INSERT INTO features (key, label_pl, label_en) VALUES ($1,$2,$3) ON CONFLICT (key) DO NOTHING`,
      [f.key, f.labelPl, f.labelEn],
    );
  }
  for (const id of created) {
    for (const feature of DEFAULT_FEATURES[id] ?? []) {
      await q.query(
        `INSERT INTO plan_features (plan_id, feature_key) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [id, feature],
      );
    }
  }
  await q.query(`INSERT INTO admin_settings (key, value) VALUES ('trial_days', '14'::jsonb) ON CONFLICT (key) DO NOTHING`);
}
