-- 061_instance_reconcile_failures.sql
-- AUD-010 (PR-17): licznik nieudanych uzgodnień kontenera z subskrypcją. Bez danych osobowych.
-- reconcile_failures: kolejne zadania instance.reconcile, które wyczerpały wszystkie próby kolejki; udany reconcile zeruje licznik.
--   Przy 3. porażce z rzędu powstaje wpis audytu instance.reconcile_failed („Wymaga uwagi” w panelu admina).
-- reconcile_failed_at: czas ostatniej takiej porażki; po 3 porażkach sweepLostJobs ponawia z odstępem, a nie co minutę.
ALTER TABLE instances ADD COLUMN IF NOT EXISTS reconcile_failures integer NOT NULL DEFAULT 0;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS reconcile_failed_at timestamptz;

-- down:
-- ALTER TABLE instances DROP COLUMN IF EXISTS reconcile_failed_at;
-- ALTER TABLE instances DROP COLUMN IF EXISTS reconcile_failures;
