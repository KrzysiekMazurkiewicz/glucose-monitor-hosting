-- 073_sms_fallback.sql
-- SMS zapasowy (plan-mobile.md B11; decyzje właściciela 10.10 i 11.10.2026: aplikacja zastępuje SMS, czas ustawia rodzina w panelu i w aplikacji).
-- Odbiorca, którego telefon z aplikacją dostał alarm, nie dostaje SMS-a od razu: doręczenie SMS czeka (`waiting`, `due_at`) i wychodzi dopiero,
-- gdy telefon w tym czasie nie potwierdzi odbioru, a nikt nie kliknie „Zajmuję się” / „Drzemka” / „Wycisz” (alerts.ts › flushSmsFallbacks).
--  - accounts.sms_fallback_min: ile minut czekać (0 = SMS od razu, jak przed tą zmianą); domyślnie 3.
--  - alert_deliveries.due_at: kiedy SMS zapasowy ma wyjść (NULL = zwykłe doręczenie); status `waiting` = czeka.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sms_fallback_min integer NOT NULL DEFAULT 3;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_sms_fallback_min_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_sms_fallback_min_check CHECK (sms_fallback_min BETWEEN 0 AND 30);
ALTER TABLE alert_deliveries ADD COLUMN IF NOT EXISTS due_at timestamptz;
ALTER TABLE alert_deliveries DROP CONSTRAINT IF EXISTS alert_deliveries_status_check;
ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_status_check CHECK (status IN ('sent', 'delivered', 'confirmed', 'failed', 'skipped', 'waiting'));
CREATE INDEX IF NOT EXISTS alert_deliveries_waiting_idx ON alert_deliveries (due_at) WHERE status = 'waiting';

-- down:
-- UPDATE alert_deliveries SET status = 'skipped', error = 'fallback_rollback' WHERE status = 'waiting';
-- DROP INDEX IF EXISTS alert_deliveries_waiting_idx;
-- ALTER TABLE alert_deliveries DROP CONSTRAINT IF EXISTS alert_deliveries_status_check;
-- ALTER TABLE alert_deliveries ADD CONSTRAINT alert_deliveries_status_check CHECK (status IN ('sent', 'delivered', 'confirmed', 'failed', 'skipped'));
-- ALTER TABLE alert_deliveries DROP COLUMN IF EXISTS due_at;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_sms_fallback_min_check;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS sms_fallback_min;
