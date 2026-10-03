-- Katalog planów: jeden wiersz na moduł (trial / standard / plus), ceny w plan_prices.
-- Stare identyfikatory (trial-14d, standard-month-eur, …) zostają w plan_prices.legacy_id
-- i w subscriptions.legacy_plan_id. Skrypt jest idempotentny: drugie uruchomienie nie zmienia cen,
-- nie dubluje uprawnień i nie cofa edycji z panelu.

CREATE TABLE IF NOT EXISTS features (
  key text PRIMARY KEY,
  label_pl text NOT NULL,
  label_en text NOT NULL
);

INSERT INTO features (key, label_pl, label_en) VALUES
  ('aaps_build', 'Budowanie AAPS', 'AAPS build'),
  ('backups', 'Kopie zapasowe', 'Backups'),
  ('export', 'Eksport danych', 'Data export'),
  ('support', 'Wsparcie', 'Support')
ON CONFLICT (key) DO NOTHING;

INSERT INTO admin_settings (key, value)
VALUES ('trial_days', '14'::jsonb)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE plans ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS tier text;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS recommended boolean NOT NULL DEFAULT false;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS intervals text[] NOT NULL DEFAULT '{}';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS plan_version integer NOT NULL DEFAULT 1;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS is_active boolean;

UPDATE plans SET is_active = active WHERE is_active IS NULL AND active IS NOT NULL;

CREATE TABLE IF NOT EXISTS plan_prices (
  plan_id text NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  interval text NOT NULL CHECK (interval IN ('month', 'year')),
  currency text NOT NULL CHECK (currency IN ('EUR', 'PLN', 'USD')),
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  stripe_price_id text,
  edited_at timestamptz,
  edited_by uuid,
  legacy_id text,
  PRIMARY KEY (plan_id, interval, currency)
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_prices_legacy_uq ON plan_prices (legacy_id) WHERE legacy_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS plan_features (
  plan_id text NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES features (key),
  edited_at timestamptz,
  edited_by uuid,
  PRIMARY KEY (plan_id, feature_key)
);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS legacy_plan_id text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_interval text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS price_currency text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan_version integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_interval_count integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_feature_keys text[];
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS pending_offer jsonb;

CREATE TABLE IF NOT EXISTS subscription_entitlements (
  subscription_id uuid NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES features (key),
  source text NOT NULL CHECK (source IN ('plan', 'grant', 'retained')),
  valid_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subscription_id, feature_key)
);

-- Plus nigdy nie ma ceny miesięcznej.
CREATE OR REPLACE FUNCTION plan_prices_reject_plus_month() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.plan_id = 'plus' AND NEW.interval = 'month' THEN
    RAISE EXCEPTION 'plus is yearly only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS plan_prices_plus_month ON plan_prices;
CREATE TRIGGER plan_prices_plus_month
  BEFORE INSERT OR UPDATE OF plan_id, interval ON plan_prices
  FOR EACH ROW EXECUTE FUNCTION plan_prices_reject_plus_month();

-- Stary plan_id w INSERT/UPDATE (testy i zgodność wsteczna) → wiersz katalogu + snapshot ceny.
CREATE OR REPLACE FUNCTION subscriptions_map_legacy_plan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  leg plan_prices%ROWTYPE;
  days integer;
BEGIN
  IF NEW.plan_id = 'trial-14d' THEN
    SELECT COALESCE((value #>> '{}')::integer, 14) INTO days FROM admin_settings WHERE key = 'trial_days';
    IF days IS NULL OR days < 1 THEN days := 14; END IF;
    NEW.legacy_plan_id := COALESCE(NEW.legacy_plan_id, 'trial-14d');
    NEW.billing_interval := COALESCE(NEW.billing_interval, 'day');
    NEW.price_currency := COALESCE(NEW.price_currency, 'EUR');
    NEW.locked_price_minor := COALESCE(NEW.locked_price_minor, 0);
    NEW.locked_interval_count := COALESCE(NEW.locked_interval_count, days);
    NEW.plan_version := COALESCE(NEW.plan_version, (SELECT plan_version FROM plans WHERE id = 'trial'));
    IF NEW.locked_feature_keys IS NULL THEN
      SELECT COALESCE(array_agg(feature_key ORDER BY feature_key), '{}') INTO NEW.locked_feature_keys
        FROM plan_features WHERE plan_id = 'trial';
    END IF;
    NEW.plan_id := 'trial';
  ELSIF NEW.plan_id LIKE 'standard-%' OR NEW.plan_id LIKE 'plus-%' THEN
    SELECT * INTO leg FROM plan_prices WHERE legacy_id = NEW.plan_id;
    IF FOUND THEN
      NEW.legacy_plan_id := COALESCE(NEW.legacy_plan_id, leg.legacy_id);
      NEW.billing_interval := COALESCE(NEW.billing_interval, leg.interval);
      NEW.price_currency := COALESCE(NEW.price_currency, leg.currency);
      NEW.locked_price_minor := COALESCE(NEW.locked_price_minor, leg.price_minor);
      NEW.locked_interval_count := COALESCE(NEW.locked_interval_count, 1);
      NEW.plan_version := COALESCE(NEW.plan_version, (SELECT plan_version FROM plans WHERE id = leg.plan_id));
      IF NEW.locked_feature_keys IS NULL THEN
        SELECT COALESCE(array_agg(feature_key ORDER BY feature_key), '{}') INTO NEW.locked_feature_keys
          FROM plan_features WHERE plan_id = leg.plan_id;
      END IF;
      NEW.plan_id := leg.plan_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS subscriptions_map_legacy_plan_trg ON subscriptions;
CREATE TRIGGER subscriptions_map_legacy_plan_trg
  BEFORE INSERT OR UPDATE OF plan_id ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION subscriptions_map_legacy_plan();

-- Przeniesienie starych wierszy albo założenie katalogu na pustej bazie. Ceny już zapisane nie są ruszane.
DO $$
DECLARE
  has_price boolean;
  has_legacy boolean;
  created boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'plans' AND column_name = 'price_minor'
  ) INTO has_price;
  SELECT EXISTS (SELECT 1 FROM plans WHERE id = 'trial-14d') INTO has_legacy;

  IF has_legacy AND has_price THEN
    created := true;
    INSERT INTO plans (id, name, description, price_minor, currency, interval, interval_count, max_instances, stripe_price_id, active, is_active, sort_order, tier, recommended, intervals, plan_version)
    VALUES
      ('trial', 'Trial', '', 0, 'EUR', 'day', 14, 1, NULL, true, true, 0, 'trial', false, '{}', 1),
      ('standard', 'Standard', '', 0, 'EUR', 'month', 1, 1, NULL, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
      ('plus', 'Plus', '', 0, 'EUR', 'year', 1, 1, NULL, false, false, 20, 'plus', false, ARRAY['year'], 1)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO plan_prices (plan_id, interval, currency, price_minor, stripe_price_id, legacy_id)
    SELECT 'standard', p.interval, p.currency, p.price_minor, p.stripe_price_id, p.id
      FROM plans p
     WHERE p.id IN ('standard-month-eur', 'standard-year-eur', 'standard-month-pln')
       AND p.interval IN ('month', 'year')
       AND p.currency IN ('EUR', 'PLN', 'USD')
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    UPDATE subscriptions s SET
      legacy_plan_id = s.plan_id,
      billing_interval = p.interval,
      price_currency = p.currency,
      locked_price_minor = COALESCE(s.locked_price_minor, p.price_minor),
      locked_interval_count = p.interval_count,
      plan_version = 1,
      plan_id = CASE
        WHEN s.plan_id = 'trial-14d' THEN 'trial'
        WHEN s.plan_id LIKE 'plus-%' THEN 'plus'
        ELSE 'standard'
      END
    FROM plans p
    WHERE p.id = s.plan_id
      AND s.plan_id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');

    UPDATE waitlist SET plan_id = CASE
      WHEN plan_id = 'trial-14d' THEN 'trial'
      WHEN plan_id LIKE 'plus-%' THEN 'plus'
      ELSE 'standard'
    END
    WHERE plan_id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');

    DELETE FROM plans WHERE id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');
  ELSIF NOT EXISTS (SELECT 1 FROM plans WHERE id = 'trial') THEN
    created := true;
    IF has_price THEN
      INSERT INTO plans (id, name, description, price_minor, currency, interval, interval_count, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
      VALUES
        ('trial', 'Trial', '', 0, 'EUR', 'day', 14, 1, true, true, 0, 'trial', false, '{}', 1),
        ('standard', 'Standard', '', 0, 'EUR', 'month', 1, 1, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
        ('plus', 'Plus', '', 0, 'EUR', 'year', 1, 1, false, false, 20, 'plus', false, ARRAY['year'], 1);
    ELSE
      INSERT INTO plans (id, name, description, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
      VALUES
        ('trial', 'Trial', '', 1, true, true, 0, 'trial', false, '{}', 1),
        ('standard', 'Standard', '', 1, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
        ('plus', 'Plus', '', 1, false, false, 20, 'plus', false, ARRAY['year'], 1);
    END IF;
  END IF;

  UPDATE plans SET
    tier = COALESCE(tier, CASE id WHEN 'trial' THEN 'trial' WHEN 'plus' THEN 'plus' ELSE 'standard' END),
    is_active = COALESCE(is_active, active, true),
    intervals = CASE
      WHEN id = 'trial' THEN '{}'::text[]
      WHEN id = 'plus' THEN ARRAY['year']::text[]
      WHEN id = 'standard' AND (intervals IS NULL OR intervals = '{}') THEN ARRAY['month', 'year']::text[]
      ELSE intervals
    END
  WHERE id IN ('trial', 'standard', 'plus');

  -- Domyślne ceny, funkcje i uprawnienia tylko przy pierwszym założeniu katalogu.
  -- Drugie uruchomienie nie wstawia z powrotem tego, co panel usunął albo zmienił.
  IF created THEN
    INSERT INTO plan_prices (plan_id, interval, currency, price_minor, legacy_id) VALUES
      ('standard', 'month', 'EUR', 349, 'standard-month-eur'),
      ('standard', 'year', 'EUR', 3490, 'standard-year-eur'),
      ('standard', 'month', 'PLN', 1499, 'standard-month-pln')
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    INSERT INTO plan_prices (plan_id, interval, currency, price_minor) VALUES
      ('plus', 'year', 'EUR', 0),
      ('plus', 'year', 'PLN', 0),
      ('plus', 'year', 'USD', 0)
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    INSERT INTO plan_features (plan_id, feature_key)
    SELECT p, f FROM (VALUES
      ('trial', 'backups'), ('trial', 'export'), ('trial', 'support'),
      ('standard', 'backups'), ('standard', 'export'), ('standard', 'support'),
      ('plus', 'backups'), ('plus', 'export'), ('plus', 'support'), ('plus', 'aaps_build')
    ) AS t(p, f)
    ON CONFLICT DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT s.id, f.feature_key, 'plan', now()
      FROM subscriptions s
      JOIN plan_features f ON f.plan_id = s.plan_id
     WHERE s.status <> 'deleted'
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT g.subscription_id, f.feature_key, 'grant', now()
      FROM admin_grants g
      JOIN plan_features f ON f.plan_id = 'plus'
     WHERE g.plan = 'plus'
       AND (g.until IS NULL OR g.until > now())
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;
  END IF;
END $$;

UPDATE plans SET is_active = false, active = false WHERE id = 'plus' AND NOT EXISTS (
  SELECT 1 FROM plan_prices WHERE plan_id = 'plus' AND price_minor > 0 AND edited_at IS NOT NULL
) AND plan_version = 1 AND edited_at IS NULL;

-- Kolumny ceny na plans znikają dopiero po przeniesieniu danych.
ALTER TABLE plans DROP COLUMN IF EXISTS price_minor;
ALTER TABLE plans DROP COLUMN IF EXISTS currency;
ALTER TABLE plans DROP COLUMN IF EXISTS interval;
ALTER TABLE plans DROP COLUMN IF EXISTS interval_count;
ALTER TABLE plans DROP COLUMN IF EXISTS stripe_price_id;

UPDATE plans SET tier = COALESCE(tier, 'standard') WHERE tier IS NULL;
UPDATE plans SET is_active = COALESCE(is_active, active, false);
ALTER TABLE plans ALTER COLUMN is_active SET NOT NULL;
ALTER TABLE plans ALTER COLUMN tier SET NOT NULL;

ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_tier_check;
ALTER TABLE plans ADD CONSTRAINT plans_tier_check CHECK (tier IN ('trial', 'standard', 'plus'));

-- Subskrypcje bez snapshotu (wstawione starym id zanim powstały ceny) dostają go z legacy_id.
UPDATE subscriptions s SET
  billing_interval = COALESCE(s.billing_interval, pp.interval),
  price_currency = COALESCE(s.price_currency, pp.currency),
  locked_price_minor = COALESCE(s.locked_price_minor, pp.price_minor),
  locked_interval_count = COALESCE(s.locked_interval_count, 1),
  legacy_plan_id = COALESCE(s.legacy_plan_id, pp.legacy_id)
FROM plan_prices pp
WHERE s.legacy_plan_id = pp.legacy_id
  AND (s.billing_interval IS NULL OR s.price_currency IS NULL OR s.locked_price_minor IS NULL);

UPDATE subscriptions s SET
  billing_interval = COALESCE(s.billing_interval, 'day'),
  price_currency = COALESCE(s.price_currency, 'EUR'),
  locked_price_minor = COALESCE(s.locked_price_minor, 0),
  locked_interval_count = COALESCE(s.locked_interval_count, COALESCE((SELECT (value #>> '{}')::integer FROM admin_settings WHERE key = 'trial_days'), 14)),
  legacy_plan_id = COALESCE(s.legacy_plan_id, 'trial-14d')
WHERE s.plan_id = 'trial' AND s.billing_interval IS NULL;

UPDATE subscriptions s SET locked_feature_keys = src.keys
FROM (
  SELECT plan_id, array_agg(feature_key ORDER BY feature_key) AS keys FROM plan_features GROUP BY plan_id
) src
WHERE s.plan_id = src.plan_id AND s.locked_feature_keys IS NULL AND s.status <> 'deleted';

-- Uprawnienia dopisywane są tylko w bloku pierwszego założenia katalogu (wyżej).
