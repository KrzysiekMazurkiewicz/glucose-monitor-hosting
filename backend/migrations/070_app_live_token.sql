-- 070_app_live_token.sql
-- Aplikacja mobilna (plan-mobile.md, A9 na Androidzie): cukier na blokadzie i widżet. Po każdym nowym odczycie orchestrator wysyła telefonowi push
-- z Firebase („są nowe dane”, bez wartości cukru), a telefon pyta GET /v1/app/live; bez pushy pyta sam, rzadziej. Dzieje się to też przy zamkniętej
-- aplikacji, więc telefon nie może korzystać z rotowanego tokenu odświeżania sesji (dwie kopie tego tokenu odłączyłyby go przy ponownym użyciu).
-- Dostaje osobny token podglądu `ghl1.`: tylko do odczytu, tylko na tej jednej trasie, przypięty do telefonu i ważny, dopóki telefon ma żywą sesję.
-- W bazie tylko SHA-256; nowy token zastępuje poprzedni, wyłączenie podglądu go usuwa.
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_token_hash text;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_token_at timestamptz;
-- push „są nowe dane” przez Firebase (orchestrator, co 15 s): kiedy ostatnio wysłany i o którym odczycie (nowszy odczyt = następny push, co 15 min puls)
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_pushed_at timestamptz;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_push_reading_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS app_devices_live_token_idx ON app_devices (live_token_hash) WHERE live_token_hash IS NOT NULL;

-- down:
-- DROP INDEX IF EXISTS app_devices_live_token_idx;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_push_reading_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_pushed_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_token_hash;
