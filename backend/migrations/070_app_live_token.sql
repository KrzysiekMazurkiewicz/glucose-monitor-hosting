-- 070_app_live_token.sql
-- Aplikacja mobilna (plan-mobile.md, A9 na Androidzie bez FCM): cukier na blokadzie i widżet odświeża usługa telefonu, która co ok. minutę pyta
-- GET /v1/app/live. Działa też przy zamkniętej aplikacji, więc nie może korzystać z rotowanego tokenu odświeżania sesji (dwie kopie tego tokenu
-- w telefonie odłączyłyby go przy ponownym użyciu). Dostaje osobny token podglądu `ghl1.`: tylko do odczytu, tylko na tej jednej trasie, przypięty
-- do telefonu i ważny, dopóki telefon nie jest odłączony. W bazie tylko SHA-256; nowy token zastępuje poprzedni, wyłączenie podglądu go usuwa.
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_token_hash text;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_token_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS app_devices_live_token_idx ON app_devices (live_token_hash) WHERE live_token_hash IS NOT NULL;

-- down:
-- DROP INDEX IF EXISTS app_devices_live_token_idx;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_hash;
