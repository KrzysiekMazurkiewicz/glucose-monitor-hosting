-- Decyzja właściciela 2026-10-04: okres próbny trwa 14 dni (TRIAL_PERIOD_DAYS).
-- Nowe zamówienia czytają admin_settings.trial_days. Istniejące subskrypcje próbne
-- mają już własny current_period_end i locked_interval_count — ten skrypt ich NIE zmienia.

INSERT INTO admin_settings (key, value)
VALUES ('trial_days', '14'::jsonb)
ON CONFLICT (key) DO UPDATE
  SET value = EXCLUDED.value,
      updated_at = now()
  WHERE admin_settings.value IS DISTINCT FROM EXCLUDED.value;
