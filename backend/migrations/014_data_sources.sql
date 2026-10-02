-- Źródła danych osoby (instancji Nightscout): skąd Nightscout dostaje odczyty.
-- uploader  = telefon sam wysyła (xDrip+, AAPS, Loop, Juggluco) – Nightscout nic nie pobiera,
-- linkup    = Nightscout pobiera z LibreLinkUp (wtyczka `connect`, CONNECT_SOURCE=linkup),
-- dexcomshare = Nightscout pobiera z Dexcom Share (CONNECT_SOURCE=dexcomshare).
-- Hasło do chmury producenta jest szyfrowane (SecretBox, kontekst `instance_data_sources.password:<instance_id>`)
-- i trafia wyłącznie do ENV kontenera Nightscout; nigdy do API, logów ani audytu.
CREATE TABLE IF NOT EXISTS instance_data_sources (
  instance_id   uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('uploader', 'linkup', 'dexcomshare')),
  region        text,                                  -- linkup: EU, DE, US…; dexcomshare: ous | us
  username      text,                                  -- e-mail / login konta w chmurze producenta (nie jest sekretem dla właściciela konta)
  password_enc  text,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ok', 'error')),
  error_code    text,                                  -- bad_credentials | terms | privacy_policy | verify_email | wrong_region | no_connection | locked | unreachable
  error_region  text,                                  -- wrong_region: region, który wskazał producent
  checked_at    timestamptz,                           -- ostatnie sprawdzenie logowania u producenta
  changed_at    timestamptz NOT NULL DEFAULT now(),    -- ostatnia zmiana źródła przez klienta
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS instance_data_sources_pull_idx ON instance_data_sources (kind) WHERE kind <> 'uploader';
