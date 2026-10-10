-- 071_app_device_status.sql
-- Telefony z aplikacją w panelu WWW (polecenie właściciela 10.10.2026: wszystko, co działa na Androidzie, ma być widać na koncie WWW):
--  - live_fetched_at: kiedy telefon ostatnio pobrał cukier na blokadę (GET /v1/app/live); pobranie zaraz po pushu = push dotarł;
--  - phone_state: stan telefonu zgłaszany przy tym pobraniu (zgoda na powiadomienia, praca bez oszczędzania baterii), bez danych osobowych;
--  - push_received_at: kiedy push z Firebase ostatnio dotarł na telefon (telefon zgłasza przy pobraniu, ile sekund temu; zapis w czasie serwera);
--  - test_requested_at / test_sent_at: test z panelu – API zapisuje prośbę, pętla `live` orchestratora (ma klucz Firebase) wysyła push.
-- Wszystkie kolumny NULL, bez backfillu.
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS live_fetched_at timestamptz;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS phone_state jsonb;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS push_received_at timestamptz;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS test_requested_at timestamptz;
ALTER TABLE app_devices ADD COLUMN IF NOT EXISTS test_sent_at timestamptz;

-- down:
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS test_sent_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS test_requested_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS push_received_at;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS phone_state;
-- ALTER TABLE app_devices DROP COLUMN IF EXISTS live_fetched_at;
