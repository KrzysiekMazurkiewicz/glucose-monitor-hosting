-- 074_app_pairing_codes.sql
-- Telefony opiekunów (plan-mobile.md B8; polecenie właściciela 11.10.2026: „telefony opiekunów – drugi rodzic, babcia z własnym telefonem”).
-- Właściciel konta daje odbiorcy alarmów (alert_recipients, nie właścicielowi) jednorazowy kod; opiekun wpisuje go w aplikacji („Mam kod od rodziny”)
-- i jego telefon staje się urządzeniem tego odbiorcy (app_devices: role = 'caregiver', recipient_id, auth_method = 'pairing' – kolumny z 069).
--  - code_hash: SHA-256 kodu (10 znaków Crockford base32); samego kodu baza nie zna;
--  - jeden niewykorzystany kod na odbiorcę (nowy zastępuje poprzedni), ważny 1 h, działa raz (used_at, device_id);
--  - zużyte i przeterminowane kody znikają po dobie (retencja), z kontem i z odbiorcą – kaskadowo.
-- Tabela nowa, bez backfillu i bez danych osobowych.
CREATE TABLE IF NOT EXISTS app_pairing_codes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES alert_recipients(id) ON DELETE CASCADE,
  code_hash    text NOT NULL,
  created_at   timestamptz NOT NULL,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  device_id    uuid REFERENCES app_devices(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS app_pairing_codes_hash_idx ON app_pairing_codes (code_hash);
CREATE UNIQUE INDEX IF NOT EXISTS app_pairing_codes_open_idx ON app_pairing_codes (recipient_id) WHERE used_at IS NULL;
-- telefony opiekuna jednego odbiorcy (cele alarmów push tego odbiorcy, limit telefonów na odbiorcę)
CREATE INDEX IF NOT EXISTS app_devices_recipient_live_idx ON app_devices (recipient_id) WHERE recipient_id IS NOT NULL AND revoked_at IS NULL;

-- down:
-- DROP INDEX IF EXISTS app_devices_recipient_live_idx;
-- DROP TABLE IF EXISTS app_pairing_codes;
