-- Długość okresu próbnego jest ustawieniem admina. Domyślnie 14 (TRIAL_PERIOD_DAYS).
-- 0 = brak okresu próbnego. Zapis: {"version": n, "days": n} w admin_settings.trial_days.
-- Liczba z migracji 018 zostaje owinięta (version 0), bez kasowania własnej wartości.
-- Nowe kolumny subskrypcji są puste. Ten skrypt NIE zmienia istniejących wierszy
-- (ani current_period_end, ani locked_interval_count, ani już zapisanych trial_days).

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_days integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

INSERT INTO admin_settings (key, value)
VALUES ('trial_days', jsonb_build_object('version', 0, 'days', 14))
ON CONFLICT (key) DO UPDATE
  SET value = jsonb_build_object('version', 0, 'days', (admin_settings.value #>> '{}')::int),
      updated_at = now()
  WHERE jsonb_typeof(admin_settings.value) = 'number';

-- Trigger z 018 czyta trial_days jako liczbę (`#>> '{}'`). Obiekt by wywalił rzutowanie
-- przy starym plan_id `trial-14d`. Ta funkcja czyta liczbę albo pole days i zostawia 0.
CREATE OR REPLACE FUNCTION subscriptions_map_legacy_plan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  leg plan_prices%ROWTYPE;
  days integer;
BEGIN
  IF NEW.plan_id = 'trial-14d' THEN
    SELECT CASE
      WHEN jsonb_typeof(value) = 'number' THEN (value #>> '{}')::integer
      WHEN jsonb_typeof(value) = 'object' THEN NULLIF(value->>'days', '')::integer
      ELSE NULL
    END INTO days FROM admin_settings WHERE key = 'trial_days';
    IF days IS NULL OR days < 0 OR days > 60 THEN days := 14; END IF;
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
