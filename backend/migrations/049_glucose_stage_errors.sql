-- 049_glucose_stage_errors.sql
-- AUD-015: migawka 24 h zapisuje się zaraz po pobraniu okna i devicestatus; statystyki 14 dni z wiekiem sprzętu, profil, archiwum
-- i backfill 90 dni idą potem, każdy osobno. Błąd takiego etapu nie ustawia error/error_at migawki, tylko własny znacznik – według
-- niego orchestrator odkłada następną próbę etapu (bez powtarzania ciężkiego żądania co tick). Sukces etapu zeruje znacznik.
-- Tylko dodaje kolumny; istniejące wiersze bez zmian (NULL = brak błędu).
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS stats_error_at timestamptz;
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS profile_error_at timestamptz;
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS archive_error_at timestamptz;
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS backfill_error_at timestamptz;

-- down:
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS backfill_error_at;
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS archive_error_at;
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS profile_error_at;
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS stats_error_at;
