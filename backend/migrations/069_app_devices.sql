-- 069_app_devices.sql
-- Aplikacja mobilna (plan-mobile.md, B3a): telefon z aplikacją = jedno urządzenie z własną sesją, niezależną od sesji przeglądarki.
-- Logowanie z telefonu wydaje krótki token dostępu (JWT, osobny klucz) i token odświeżania; w bazie tylko skróty SHA-256 tokenu odświeżania:
-- bieżącego i poprzedniego (prev_refresh_hash, ważny do prev_valid_until – zgubiona odpowiedź na odświeżenie nie odłącza telefonu).
-- Rola `caregiver` (telefon opiekuna sparowany kodem) przyjdzie z parowaniem (B8); dziś tylko `owner`, recipient_id NULL.
-- push_token i alarms_enabled czekają na nadawców FCM (B5–B6). Odłączenie = revoked_at (wiersz zostaje do retencji, B9).
-- Bez danych osobowych poza nazwą telefonu nadaną przez aplikację (label) i bez backfillu: tabela jest nowa.
CREATE TABLE IF NOT EXISTS app_devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  role               text NOT NULL CHECK (role IN ('owner', 'caregiver')),
  recipient_id       uuid REFERENCES alert_recipients(id) ON DELETE CASCADE,
  install_id         uuid NOT NULL,
  platform           text NOT NULL CHECK (platform IN ('android', 'ios')),
  app_id             text NOT NULL,
  label              text,
  app_version        text,
  os_version         text,
  locale             text,
  push_token         text,
  alarms_enabled     boolean NOT NULL DEFAULT false,
  auth_method        text NOT NULL CHECK (auth_method IN ('pwd', 'email', 'pairing')),
  authenticated_at   timestamptz NOT NULL,
  refresh_hash       text NOT NULL,
  prev_refresh_hash  text,
  prev_valid_until   timestamptz,
  refresh_expires_at timestamptz NOT NULL,
  created_at         timestamptz NOT NULL,
  last_seen_at       timestamptz NOT NULL,
  revoked_at         timestamptz,
  revoked_reason     text,
  CONSTRAINT app_devices_role_recipient_chk CHECK ((role = 'owner') = (recipient_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS app_devices_install_live_idx ON app_devices (install_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS app_devices_refresh_idx ON app_devices (refresh_hash);
CREATE INDEX IF NOT EXISTS app_devices_account_live_idx ON app_devices (account_id) WHERE revoked_at IS NULL;

-- down:
-- DROP TABLE IF EXISTS app_devices;
