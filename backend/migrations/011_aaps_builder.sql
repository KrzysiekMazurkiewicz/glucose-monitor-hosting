-- Budowanie APK AAPS dla użytkowników („Aplikacja AAPS”): klucze podpisu (zaszyfrowane kopertowo), zlecenia budowy (kolejka FIFO,
-- jedno budowanie naraz), jednorazowe tokeny pobrania, ustawienia (okno budowania, cache wersji) i kolejka usuwania plików z vaultu.
-- Klucze i zlecenia należą do OSOBY (subskrypcja/instancja Nightscout); limity dzienne i miejsce są liczone na KONTO.

CREATE TABLE IF NOT EXISTS aaps_keys (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id    uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  origin             text NOT NULL CHECK (origin IN ('generated', 'uploaded')),
  alias              text NOT NULL,                         -- alias klucza w keystore (nie jest sekretem)
  fingerprint_sha256 text NOT NULL,                         -- SHA-256 certyfikatu, AA:BB:… (nie jest sekretem)
  enc_version        integer NOT NULL DEFAULT 1,            -- wersja klucza głównego, którym opakowano DEK (rotacja ENCRYPTION_KEY)
  wrapped_dek        text NOT NULL,                         -- DEK opakowany kluczem głównym (SecretBox)
  blob               bytea NOT NULL,                        -- iv|tag|szyfrogram: {p12, hasła, alias}; w jawnej postaci nigdy nie opuszcza procesu
  backup_exported_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS aaps_keys_sub_idx ON aaps_keys (subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aaps_keys_account_idx ON aaps_keys (account_id);

CREATE TABLE IF NOT EXISTS aaps_builds (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id        uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id   uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  key_id            uuid REFERENCES aaps_keys(id) ON DELETE SET NULL,
  key_name          text NOT NULL,                          -- migawka nazwy (klucz można usunąć, historia zostaje)
  version           text NOT NULL,                          -- tag w repozytorium AAPS
  variant           text NOT NULL CHECK (variant IN ('full', 'client')),
  android           text NOT NULL CHECK (android IN ('12+', '10-11', 'unknown')),
  status            text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'building', 'done', 'error', 'canceled')),
  stage             text NOT NULL DEFAULT 'queued' CHECK (stage IN ('queued', 'fetch', 'compile', 'sign', 'done')),
  queue_seq         bigserial NOT NULL,                     -- kolejność FIFO (opóźnione ponowienia zachowują swój numer)
  not_before        timestamptz NOT NULL DEFAULT now(),     -- backoff po kodzie 75 / braku podjęcia zlecenia
  attempts          integer NOT NULL DEFAULT 0,             -- ponowienia (kod 75, brak podjęcia) – limit AAPS_RETRY_MAX
  counts_to_limit   boolean NOT NULL DEFAULT true,          -- false: anulowane przed startem albo błąd po naszej stronie
  cancel_requested  boolean NOT NULL DEFAULT false,
  consent_version   text NOT NULL,
  consent_at        timestamptz NOT NULL,
  notify            boolean NOT NULL DEFAULT false,
  source_commit     text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  signing_at        timestamptz,
  file_name         text,
  file_size_bytes   bigint,
  file_sha256       text,
  file_expires_at   timestamptz,
  file_deleted_at   timestamptz,
  error_code        text,
  error_message     text,
  error_ref         text,
  logs              jsonb NOT NULL DEFAULT '[]'::jsonb      -- oczyszczone linie {at,text,level}, max ~300
);
CREATE INDEX IF NOT EXISTS aaps_builds_sub_idx ON aaps_builds (subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aaps_builds_account_idx ON aaps_builds (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS aaps_builds_queue_idx ON aaps_builds (queue_seq) WHERE status = 'queued';
-- jedno aktywne zlecenie na osobę (wyścigi równoległych POST /builds kończą się 23505 → 409 aaps_build_active)
CREATE UNIQUE INDEX IF NOT EXISTS aaps_builds_one_active_per_sub ON aaps_builds (subscription_id) WHERE status IN ('queued', 'building');
-- jedno budowanie naraz w całym systemie (twarda gwarancja bazy; dyspozytor dodatkowo bierze advisory lock)
CREATE UNIQUE INDEX IF NOT EXISTS aaps_builds_one_building ON aaps_builds ((true)) WHERE status = 'building';

CREATE TABLE IF NOT EXISTS aaps_download_tokens (
  token_hash  text PRIMARY KEY,                             -- sha256 tokenu (sam token nigdy nie jest zapisywany)
  kind        text NOT NULL CHECK (kind IN ('apk', 'key')),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  build_id    uuid REFERENCES aaps_builds(id) ON DELETE CASCADE,
  key_id      uuid REFERENCES aaps_keys(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS aaps_download_tokens_exp_idx ON aaps_download_tokens (expires_at);

-- ustawienia: build_window (okno budowania ustawiane przez admina), versions (cache tagów z GitHuba), versions_refresh, cleanup_last
CREATE TABLE IF NOT EXISTS aaps_settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);

-- pliki z vaultu do usunięcia po skasowaniu konta/osoby (kasowanie w transakcji usuwa wiersze, a pliki kasuje cykliczny sweep z ponowieniami)
CREATE TABLE IF NOT EXISTS aaps_file_cleanup (
  id          bigserial PRIMARY KEY,
  rel_path    text NOT NULL UNIQUE,                         -- względem katalogu vaultu, np. apk/<account>/<build>
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
