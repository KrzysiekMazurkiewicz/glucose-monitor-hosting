-- GlucoHost – pełny schemat (generowany: npm run schema:dump z migrations/*.sql). Nie edytuj ręcznie.

-- ===== 001_init.sql =====
-- GlucoHost backend schema (PostgreSQL 14+)
-- Zasady: czasy biznesowe (current_period_end, grace_until, ...) ustawia aplikacja z wstrzykiwanego Clock,
-- nie now() z bazy. created_at/updated_at to tylko metadane techniczne.
-- audit_log i email_outbox NIE zawierają danych zdrowotnych.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------- accounts
CREATE TABLE accounts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email                text NOT NULL,
  password_hash        text,                                   -- argon2id; NULL = tylko magic-link
  role                 text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
  locale               text NOT NULL DEFAULT 'en',
  timezone             text NOT NULL DEFAULT 'UTC',            -- IANA; tylko do formatowania dat w mailach
  consents             jsonb NOT NULL DEFAULT '{}'::jsonb,     -- {termsVersion, acceptedAt, healthData:true, ...}
  token_version        integer NOT NULL DEFAULT 0,             -- podbicie = unieważnienie wszystkich JWT
  totp_secret_enc      text,                                   -- AES-256-GCM (admin)
  totp_enabled         boolean NOT NULL DEFAULT false,
  totp_last_step       bigint NOT NULL DEFAULT 0,              -- ochrona przed replay kodu TOTP
  provider_customer_id text,                                   -- Stripe customer id
  created_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz
);
CREATE UNIQUE INDEX accounts_email_uq ON accounts (lower(email));

CREATE TABLE magic_links (
  token_hash  text PRIMARY KEY,                                -- sha256(token)
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- ---------------------------------------------------------------- plans
CREATE TABLE plans (
  id              text PRIMARY KEY,                            -- np. standard-month-eur
  name            text NOT NULL,
  price_minor     integer NOT NULL CHECK (price_minor >= 0),   -- 0 to zwykła wartość (trial/free)
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  interval        text NOT NULL CHECK (interval IN ('day','week','month','year')),
  interval_count  integer NOT NULL DEFAULT 1 CHECK (interval_count > 0),
  max_instances   integer NOT NULL DEFAULT 1 CHECK (max_instances > 0),
  stripe_price_id text,                                        -- tylko dla billing_mode=recurring
  active          boolean NOT NULL DEFAULT true,
  sort_order      integer NOT NULL DEFAULT 0
);

-- ---------------------------------------------------------------- subscriptions
CREATE TABLE subscriptions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES accounts(id),
  plan_id             text NOT NULL REFERENCES plans(id),
  status              text NOT NULL CHECK (status IN
                        ('pending_payment','provisioning','active','past_due','suspended',
                         'scheduled_deletion','deleted','failed')),
  provider            text NOT NULL DEFAULT 'stripe',
  provider_sub_id     text,                                    -- NULL przy manual_renewal
  billing_mode        text NOT NULL CHECK (billing_mode IN ('recurring','manual_renewal')),
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  anchor_day          smallint CHECK (anchor_day BETWEEN 1 AND 31),  -- dzień miesiąca początku okresu (31 sty -> 28 lut -> 31 mar)
  payment_method      text,                                    -- card | blik | none
  current_period_end  timestamptz,
  next_billing_at     timestamptz,
  grace_until         timestamptz,
  suspended_at        timestamptz,
  delete_after        timestamptz,                             -- twarda granica: nie kasujemy przed tą datą
  deletion_reason     text CHECK (deletion_reason IN ('retention','gdpr')),
  warn_deletion_at    timestamptz,                             -- suspended_at + retencja: wtedy mail ostrzegawczy i scheduled_deletion
  deletion_warned_at  timestamptz,
  checkout_session_id text,                                    -- ostatnia sesja Checkout (dostawca)
  last_event_at       timestamptz,                             -- czas ostatniego zastosowanego zdarzenia dostawcy
  version             integer NOT NULL DEFAULT 1,              -- +1 przy każdej zmianie stanu/okresu
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'scheduled_deletion' OR delete_after IS NOT NULL)
);
-- v1: jedna żywa subskrypcja na konto
CREATE UNIQUE INDEX subscriptions_one_live_per_account ON subscriptions (account_id) WHERE status <> 'deleted';
CREATE UNIQUE INDEX subscriptions_provider_sub_uq ON subscriptions (provider, provider_sub_id) WHERE provider_sub_id IS NOT NULL;
CREATE INDEX subscriptions_status_idx ON subscriptions (status);

-- ---------------------------------------------------------------- instances
CREATE TABLE instances (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id         uuid NOT NULL REFERENCES accounts(id),
  subscription_id    uuid NOT NULL REFERENCES subscriptions(id),
  subdomain          text NOT NULL,
  status             text NOT NULL DEFAULT 'requested' CHECK (status IN
                       ('requested','waitlisted','provisioning','running','stopped','failed','deleted')),
  container_id       text,
  container_name     text,
  mongo_db           text,
  mongo_user         text,
  mongo_password_enc text,                                     -- AES-256-GCM
  api_secret_enc     text,                                     -- AES-256-GCM, nigdy nie zwracany przez API
  settings           jsonb NOT NULL DEFAULT '{}'::jsonb,       -- jednostki, strefa, ... (bez sekretów)
  mem_limit_mb       integer NOT NULL,
  host_id            text NOT NULL,
  provision_step     text,                                     -- capacity|mongo|container|probe|rolling_back|done
  provision_error    text,
  last_health_at     timestamptz,
  health_ok          boolean,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT instances_subdomain_uq UNIQUE (subdomain),        -- subdomena nigdy nie jest ponownie używana
  CONSTRAINT instances_subdomain_fmt CHECK (subdomain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?$' AND length(subdomain) <= 63)
);
CREATE INDEX instances_account_idx ON instances (account_id);
CREATE INDEX instances_sub_idx ON instances (subscription_id);
CREATE INDEX instances_host_status_idx ON instances (host_id, status);

-- ---------------------------------------------------------------- payments
CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES accounts(id),
  subscription_id     uuid REFERENCES subscriptions(id),
  provider            text NOT NULL,
  provider_payment_id text NOT NULL,                           -- invoice id (recurring) lub payment_intent id (manual)
  kind                text NOT NULL CHECK (kind IN ('initial','renewal','manual_renewal')),
  method              text,
  amount_minor        integer NOT NULL CHECK (amount_minor >= 0),
  currency            text NOT NULL,
  status              text NOT NULL CHECK (status IN ('succeeded','failed','manual_review','refunded')),
  period_start        timestamptz,
  period_end          timestamptz,
  webhook_event_id    bigint,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_provider_payment_uq UNIQUE (provider, provider_payment_id)
);
CREATE INDEX payments_account_idx ON payments (account_id);
CREATE INDEX payments_sub_idx ON payments (subscription_id);

-- ---------------------------------------------------------------- webhook_events
CREATE TABLE webhook_events (
  id            bigserial PRIMARY KEY,
  provider      text NOT NULL,
  event_id      text NOT NULL,
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL,
  processed_at  timestamptz,
  status        text NOT NULL DEFAULT 'received' CHECK (status IN
                  ('received','processed','ignored','skipped_stale','manual_review','failed','rejected')),
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  sub_version_after integer,                                   -- wersja subskrypcji po zastosowaniu zdarzenia
  review_resolution text CHECK (review_resolution IN ('approved','rejected')),
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  review_reason text,
  CONSTRAINT webhook_events_provider_event_uq UNIQUE (provider, event_id)
);
CREATE INDEX webhook_events_status_idx ON webhook_events (status, received_at);

-- ---------------------------------------------------------------- audit_log (BEZ danych zdrowotnych)
CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL,
  actor_type  text NOT NULL CHECK (actor_type IN ('system','customer','admin','provider')),
  actor_id    text,
  action      text NOT NULL,
  entity_type text,
  entity_id   text,
  meta        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id);

-- ---------------------------------------------------------------- waitlist
CREATE TABLE waitlist (
  id          bigserial PRIMARY KEY,
  email       text NOT NULL,
  plan_id     text,
  locale      text NOT NULL DEFAULT 'en',
  source      text NOT NULL DEFAULT 'web',                     -- web | provisioning
  consent_at  timestamptz NOT NULL,
  instance_id uuid REFERENCES instances(id),
  created_at  timestamptz NOT NULL,
  invited_at  timestamptz
);
CREATE UNIQUE INDEX waitlist_email_uq ON waitlist (lower(email));

-- ---------------------------------------------------------------- email_outbox
CREATE TABLE email_outbox (
  id          bigserial PRIMARY KEY,
  dedupe_key  text UNIQUE,                                     -- np. renewal:<sub>:<period_end>:7
  to_email    text NOT NULL,
  template    text NOT NULL,
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,              -- tylko dane niezbędne do szablonu, bez zdrowotnych
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  created_at  timestamptz NOT NULL,
  send_after  timestamptz NOT NULL,
  sent_at     timestamptz
);
CREATE INDEX email_outbox_pending_idx ON email_outbox (status, send_after);

-- ---------------------------------------------------------------- idempotency_keys (nagłówek Idempotency-Key)
CREATE TABLE idempotency_keys (
  account_id      uuid NOT NULL,
  key             text NOT NULL,
  endpoint        text NOT NULL,
  request_hash    text NOT NULL,
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL,
  PRIMARY KEY (account_id, endpoint, key)
);

-- ---------------------------------------------------------------- backups (metadane; pliki w S3)
CREATE TABLE backups (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id  uuid NOT NULL REFERENCES instances(id),
  account_id   uuid NOT NULL REFERENCES accounts(id),
  object_key   text NOT NULL UNIQUE,
  size_bytes   bigint NOT NULL,
  sha256       text NOT NULL,                                  -- skrót jawnego dumpu (weryfikacja restore)
  created_at   timestamptz NOT NULL,
  restore_tested_at timestamptz
);
CREATE INDEX backups_instance_idx ON backups (instance_id, created_at DESC);


-- ===== 002_suspended_by_admin.sql =====
-- Ręczne zawieszenie przez admina (ADMIN_SUSPEND) odporne na płatności.
-- true => PAYMENT_SUCCEEDED zapisuje płatność i przedłuża okres, ale nie zmienia statusu ani nie wznawia kontenera;
-- scheduler nie przenosi konta do scheduled_deletion przed delete_after. Czyszczone przez ADMIN_RESUME (unsuspend).
ALTER TABLE subscriptions ADD COLUMN suspended_by_admin boolean NOT NULL DEFAULT false;


-- ===== 003_payment_refund_handled.sql =====
-- Znacznik „zwrot obsłużony” dla wpłat odebranych na koncie zawieszonym przez admina (audit payment.received_on_admin_suspended).
-- NULL = jeszcze niezwrócona (flaga paidWhileAdminSuspended w adminie świeci); ustawiany wyłącznie przez POST /v1/admin/payments/:id/mark-refunded.
ALTER TABLE payments ADD COLUMN refund_handled_at timestamptz NULL;


-- ===== 004_audit_admin_suspended_payment_idx.sql =====
-- Flaga paidWhileAdminSuspended / unrefundedPayments (GET /v1/admin/accounts) dopasowuje wpisy audytu do płatności po meta->>'paymentId'.
-- Częściowy indeks tylko dla tej jednej akcji (mały, bez narzutu na resztę audit_log).
CREATE INDEX audit_log_admin_suspended_payment_idx ON audit_log ((meta->>'paymentId')) WHERE action = 'payment.received_on_admin_suspended';


-- ===== 005_idempotency_keys_created_at_idx.sql =====
-- Sprzątanie kluczy Idempotency-Key po TTL (scheduler: purgeExpiredIdempotencyKeys).
CREATE INDEX idempotency_keys_created_at_idx ON idempotency_keys (created_at);


-- ===== 006_multiple_instances_per_account.sql =====
-- Wiele instancji Nightscout na konto: każda instancja = osobna subskrypcja. Limit na konto egzekwuje aplikacja (MAX_INSTANCES_PER_ACCOUNT).
DROP INDEX IF EXISTS subscriptions_one_live_per_account;
CREATE INDEX IF NOT EXISTS subscriptions_account_live_idx ON subscriptions (account_id, created_at) WHERE status <> 'deleted';


-- ===== 007_glucose_snapshots.sql =====
-- Skrót danych glukozy każdej instancji Nightscout dla panelu klienta („Dziś”, „Start”).
-- Pobiera go orchestrator – jedyny proces w sieci instancji (API celowo nie ma tam trasy); API tylko czyta.
-- Minimum danych: ostatnie 24 h odczytów i wpisów, stan pętli/sprzętu oraz statystyki 14 dni – jeden wiersz na instancję.
-- Kasowany razem z danymi instancji (purge) i kaskadowo z wierszem instancji.
CREATE TABLE IF NOT EXISTS glucose_snapshots (
  instance_id  uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  fetched_at   timestamptz,          -- ostatnie udane pobranie odczytów (24 h)
  stats_at     timestamptz,          -- ostatnie przeliczenie statystyk 14 dni
  error        text,                 -- ostatni błąd pobrania (NULL = OK); nie trafia do API klienta
  error_at     timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);


-- ===== 008_journal_reports.sql =====
-- Dziennik i raporty w panelu klienta.
-- 1) Archiwum odczytów i wpisów z Nightscouta (90 dni): orchestrator dopisuje nowe odczyty co tick i raz na dobę
--    uzupełnia luki z 90 dni wstecz. Na tym API liczy raporty (AGP, profile dzienne, porównanie okresów)
--    i reakcję cukru na posiłki / ruch z dziennika. Starsze niż 92 dni są kasowane; purge kasuje wszystko instancji.
CREATE TABLE IF NOT EXISTS glucose_readings (
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL,
  mgdl         smallint NOT NULL CHECK (mgdl BETWEEN 20 AND 600),
  PRIMARY KEY (instance_id, at)
);
CREATE INDEX IF NOT EXISTS glucose_readings_at_idx ON glucose_readings (at);

CREATE TABLE IF NOT EXISTS ns_treatments (
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  at           timestamptz NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('meal', 'insulin', 'activity', 'note')),
  carbs        numeric(6,1),
  insulin      numeric(6,2),
  minutes      integer,
  text         text,
  PRIMARY KEY (instance_id, at, kind)
);
CREATE INDEX IF NOT EXISTS ns_treatments_at_idx ON ns_treatments (at);

-- ostatnie pełne uzupełnienie archiwum (90 dni) – raz na dobę
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS backfilled_at timestamptz;

-- 2) Dziennik: wpisy klienta (notatki – nie trafiają do pompy ani pętli) i wyniki HbA1c z laboratorium.
CREATE TABLE IF NOT EXISTS journal_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  at               timestamptz NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('meal', 'insulin', 'activity', 'note', 'hba1c')),
  title            text CHECK (char_length(title) <= 80),
  carbs            numeric(6,1) CHECK (carbs BETWEEN 0 AND 500),
  insulin          numeric(6,2) CHECK (insulin BETWEEN 0 AND 100),
  minutes          integer CHECK (minutes BETWEEN 0 AND 1440),
  intensity        text CHECK (intensity IN ('light', 'moderate', 'hard')),
  value            numeric(4,1) CHECK (value BETWEEN 3 AND 20),
  tags             text[] NOT NULL DEFAULT '{}',
  note             text CHECK (char_length(note) <= 500),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS journal_entries_sub_at_idx ON journal_entries (subscription_id, at DESC);

-- 3) Pytania do lekarza (przygotowanie do wizyty w raportach).
CREATE TABLE IF NOT EXISTS visit_questions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  text             text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 200),
  done_at          timestamptz,
  created_at       timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS visit_questions_sub_idx ON visit_questions (subscription_id, created_at);


-- ===== 009_nightscout_sync_therapy.sql =====
-- Dziennik w Nightscoucie i terapia z Nightscouta / pętli.
-- 1) Ustawienia osoby (instancji): zapis dziennika do Nightscouta (domyślnie tak – jako tekst), zapis węglowodanów
--    i insuliny jako wartości (domyślnie nie; wymaga potwierdzenia i jest blokowany, gdy instancja ma pętlę)
--    oraz pobieranie terapii (profil: bazy, przeliczniki, wrażliwość, cele; bazy tymczasowe pętli) – tylko odczyt.
CREATE TABLE IF NOT EXISTS instance_prefs (
  instance_id             uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  journal_to_ns           boolean NOT NULL DEFAULT true,
  ns_values               boolean NOT NULL DEFAULT false,
  ns_values_confirmed_at  timestamptz,
  read_therapy            boolean NOT NULL DEFAULT true,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- 2) Stan zapisu wpisu dziennika w Nightscoucie (orchestrator: zadanie `journalSync`).
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ns_id text;
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ns_state text NOT NULL DEFAULT 'none' CHECK (ns_state IN ('none', 'pending', 'synced'));
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ns_synced_at timestamptz;
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ns_error text;
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS ns_attempts integer NOT NULL DEFAULT 0;
-- posiłek z pętli (AAPS), który ten wpis opisuje (nazwa, tagi, notatka) – zamiast drugiego posiłku z tymi samymi węglowodanami
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS attached_to timestamptz;
CREATE INDEX IF NOT EXISTS journal_entries_ns_pending_idx ON journal_entries (ns_state) WHERE ns_state = 'pending';

-- wpisy do usunięcia z Nightscouta (usunięte w panelu po zapisaniu)
CREATE TABLE IF NOT EXISTS ns_deletions (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  ns_id        text NOT NULL,
  attempts     integer NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL
);

-- 3) Bazy tymczasowe pętli (archiwum 90 dni, jak odczyty) i profil terapii z Nightscouta.
CREATE TABLE IF NOT EXISTS ns_temp_basals (
  instance_id   uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  at            timestamptz NOT NULL,
  rate          numeric(6,3) NOT NULL CHECK (rate >= 0),
  duration_min  numeric(7,2) NOT NULL CHECK (duration_min >= 0),
  PRIMARY KEY (instance_id, at)
);
CREATE INDEX IF NOT EXISTS ns_temp_basals_at_idx ON ns_temp_basals (at);

ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS profile jsonb;
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS profile_at timestamptz;
-- ostatnio widziana aktywność pętli (devicestatus z openaps / loop) – blokuje zapis wartości do Nightscouta
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS loop_seen_at timestamptz;


-- ===== 010_therapy_profile_edit.sql =====
-- Edycja profilu terapii w panelu (bazy, przeliczniki, wrażliwość, cele, DIA) – zapis do Nightscouta przez orchestrator
-- (zadanie `journalSync` → `syncProfiles`). Jeden oczekujący / ostatni zapis na instancję; wartości w mg/dL
-- (przy instancji w mmol/L orchestrator przelicza). Niedostępne, gdy instancja ma pętlę (profil należy do AAPS / Loop).
CREATE TABLE IF NOT EXISTS ns_profile_writes (
  instance_id   uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  profile       jsonb NOT NULL,
  state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'synced')),
  attempts      integer NOT NULL DEFAULT 0,
  error         text,
  ns_id         text,
  requested_by  uuid,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  synced_at     timestamptz
);
CREATE INDEX IF NOT EXISTS ns_profile_writes_pending_idx ON ns_profile_writes (requested_at) WHERE state = 'pending';


-- ===== 011_aaps_builder.sql =====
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


-- ===== 012_aaps_legacy_android.sql =====
-- Starsze telefony budują przypiętą wersję AAPS (release notes: 11 → 3.3.2.1, 9–10 → 3.2.0.4, 8 → 2.8.2.1, 7 → 2.6.2).
-- '10-11' zostaje w CHECK, żeby istniejące wiersze nie wypadły; nowe zlecenia go nie przyjmują.
ALTER TABLE aaps_builds DROP CONSTRAINT aaps_builds_android_check;
ALTER TABLE aaps_builds ADD CONSTRAINT aaps_builds_android_check
  CHECK (android IN ('12+', '11', '9-10', '8', '7', '10-11', 'unknown'));


-- ===== 012_account_erase_on_last_purge.sql =====
-- DELETE /v1/me (RODO całego konta) ustawia tę flagę. Purge ostatniej subskrypcji
-- z deletion_reason=gdpr anonimizuje konto (e-mail, sesje) tylko wtedy.
-- Usunięcie jednej osoby (POST /v1/me/instance/remove) używa tego samego
-- scheduled_deletion, ale flagi nie ustawia: login zostaje, także przy ostatniej osobie.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS erase_on_last_purge boolean NOT NULL DEFAULT false;

-- Żądania RODO sprzed tej migracji dotyczyły całego konta (nie było usuwania jednej osoby).
UPDATE accounts a SET erase_on_last_purge = true
WHERE EXISTS (
  SELECT 1 FROM subscriptions s
  WHERE s.account_id = a.id AND s.deletion_reason = 'gdpr' AND s.status <> 'deleted'
);


-- ===== 013_admin_console.sql =====
-- Konsola admina: notatka przy subskrypcji, przyznany dostęp (jeden aktywny grant na subskrypcję),
-- limit miejsc w becie (nadpisuje budżet pamięci w dół) i próbki CPU hosta do wykresu 24 h.
-- audit_log / activity NIE zapisują danych zdrowotnych ani sekretów (treść notatki też nie trafia do audytu).

ALTER TABLE subscriptions ADD COLUMN admin_note text NOT NULL DEFAULT '';
ALTER TABLE subscriptions ADD CONSTRAINT subscriptions_admin_note_len CHECK (char_length(admin_note) <= 2000);

CREATE TABLE admin_grants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  plan            text NOT NULL CHECK (plan IN ('hosting', 'plus')),
  instance_ids    uuid[],                                          -- NULL = całe konto (wszystkie instancje subskrypcji)
  reason          text NOT NULL CHECK (reason IN ('tester', 'foundation', 'family', 'compensation', 'other')),
  note            text CHECK (note IS NULL OR char_length(note) <= 2000),
  notify          boolean NOT NULL DEFAULT false,
  granted_by      uuid NOT NULL REFERENCES accounts(id),
  granted_at      timestamptz NOT NULL,
  until           timestamptz,                                     -- NULL = bez daty końca
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_grants_one_per_sub ON admin_grants (subscription_id);

CREATE TABLE admin_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

CREATE TABLE host_metric_samples (
  host_id text NOT NULL,
  at      timestamptz NOT NULL,
  cpu_pct real NOT NULL CHECK (cpu_pct >= 0 AND cpu_pct <= 100),
  PRIMARY KEY (host_id, at)
);
CREATE INDEX host_metric_samples_at_idx ON host_metric_samples (at);


-- ===== 014_data_sources.sql =====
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


-- ===== 015_supplies.sql =====
-- Sprzęt i zapasy osoby (instancji Nightscout): ile sensorów, wkłuć i zbiorników jest w domu i na ile wystarczą.
-- Stan zmniejsza się sam, gdy Nightscout zapisze wymianę (Sensor Start / Site Change / Insulin Change – skrót
-- glucose_snapshots.data.device); dostawy i korekty dopisuje klient. Przed końcem zapasu – przypomnienie e-mailem.
CREATE TABLE IF NOT EXISTS instance_supplies (
  instance_id   uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  item          text NOT NULL CHECK (item IN ('sensor', 'site', 'reservoir')),
  count         integer CHECK (count >= 0),             -- NULL = nie liczymy (klient nie podał stanu)
  life_days     integer NOT NULL CHECK (life_days BETWEEN 1 AND 365),
  model         text,                                    -- np. „Dexcom G7” (tylko do wyświetlenia)
  last_used_at  timestamptz,                             -- ostatnia wymiana już odjęta od stanu (lub moment ustawienia stanu)
  reminded_at   timestamptz,                             -- przypomnienie o końcu zapasu wysłane (czyszczone przy dostawie / korekcie)
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, item)
);

CREATE TABLE IF NOT EXISTS instance_supply_settings (
  instance_id    uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  reminder_on    boolean NOT NULL DEFAULT true,
  reminder_days  integer NOT NULL DEFAULT 10 CHECK (reminder_days BETWEEN 1 AND 60),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- historia zmian stanu (dostawa, zużycie z Nightscouta, korekta) – ostatnie wpisy widać w panelu
CREATE TABLE IF NOT EXISTS supply_log (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  item         text NOT NULL CHECK (item IN ('sensor', 'site', 'reservoir')),
  delta        integer NOT NULL,
  count_after  integer NOT NULL,
  reason       text NOT NULL CHECK (reason IN ('delivery', 'used', 'set')),
  at           timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS supply_log_instance_idx ON supply_log (instance_id, at DESC);


-- ===== 016_alerts.sql =====
-- Powiadomienia (Opieka › Powiadomienia): reguły alarmów osoby, odbiorcy (czaty Telegrama konta), stan epizodów
-- i historia wysłanych. Alarmy liczy orchestrator ze skrótu glukozy (glucose_snapshots) co tick; wysyła też on
-- (Telegram Bot API, e-mail przez outbox). API tylko zapisuje ustawienia i kolejkuje test.
-- To dodatkowy podgląd – nie zastępuje alarmów aplikacji CGM.

-- reguła osoby; brak wiersza = ustawienia domyślne (services/alerts.ts)
CREATE TABLE IF NOT EXISTS alert_rules (
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule         text NOT NULL CHECK (rule IN ('no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery')),
  enabled      boolean NOT NULL,
  threshold    integer,                          -- mg/dL, mg/dL/min ×10, minuty albo % – zależnie od reguły
  telegram     boolean NOT NULL DEFAULT true,
  email        boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, rule)
);

CREATE TABLE IF NOT EXISTS alert_settings (
  instance_id  uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  quiet_on     boolean NOT NULL DEFAULT true,
  quiet_start  smallint NOT NULL DEFAULT 1320 CHECK (quiet_start BETWEEN 0 AND 1439),   -- minuty od północy (czas osoby)
  quiet_end    smallint NOT NULL DEFAULT 420 CHECK (quiet_end BETWEEN 0 AND 1439),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- odbiorcy na Telegramie: każdy, kto otworzył link z panelu (rodzic, babcia…), dostaje alarmy wszystkich osób konta
CREATE TABLE IF NOT EXISTS alert_recipients (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_id     text NOT NULL,
  name        text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, chat_id)
);

-- jednorazowe kody linku t.me/<bot>?start=<code> (ważne 1 h)
CREATE TABLE IF NOT EXISTS telegram_link_codes (
  code        text PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- trwający epizod reguły (warunek spełniony): kiedy się zaczął, kiedy ostatnio wysłano, drzemka / „zajmuję się”
CREATE TABLE IF NOT EXISTS alert_state (
  instance_id   uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule          text NOT NULL,
  since         timestamptz NOT NULL,
  last_sent_at  timestamptz,
  snooze_until  timestamptz,
  acked_by      text,
  key           text,                             -- np. czas startu sensora – ten sam sensor nie alarmuje drugi raz
  PRIMARY KEY (instance_id, rule)
);

-- kolejka i historia: wiersz `queued` wysyła orchestrator (alarm albo test z panelu)
CREATE TABLE IF NOT EXISTS alert_log (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule         text NOT NULL,                     -- reguła albo 'test'
  at           timestamptz NOT NULL,
  value        integer,                           -- mg/dL / minuty / % – co pokazać w historii
  telegram     boolean NOT NULL,
  email        boolean NOT NULL,
  status       text NOT NULL CHECK (status IN ('queued', 'sent', 'partial', 'failed', 'skipped')),
  delivered    text,                              -- „Kamil, Ola · Telegram; e-mail”
  acked_at     timestamptz,
  acked_by     text,
  sent_at      timestamptz
);
CREATE INDEX IF NOT EXISTS alert_log_instance_idx ON alert_log (instance_id, at DESC);
CREATE INDEX IF NOT EXISTS alert_log_queued_idx ON alert_log (id) WHERE status = 'queued';


-- ===== 017_pricing_promo.sql =====
-- Cennik z panelu admina i kody promocyjne.
-- plans.edited_at: cenę zmienił admin – seed (npm run seed) już jej nie nadpisuje.
ALTER TABLE plans ADD COLUMN IF NOT EXISTS edited_at timestamptz;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS edited_by uuid;

-- kwoty, które przyjmujemy dla subskrypcji (poza aktualną ceną planu): cena z chwili zakupu (odnowienia cykliczne
-- po zmianie cennika) i kwota otwartej płatności (rabat, cena sprzed zmiany) – inaczej wpłata trafia do ręcznej weryfikacji
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_price_minor integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS expected_amount_minor integer;

CREATE TABLE IF NOT EXISTS promo_codes (
  code              text PRIMARY KEY CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  percent_off       integer CHECK (percent_off BETWEEN 1 AND 90),
  amount_off_minor  integer CHECK (amount_off_minor > 0),
  currency          text CHECK (currency ~ '^[A-Z]{3}$'),
  plan_ids          text[],                          -- NULL = każdy płatny plan
  max_redemptions   integer CHECK (max_redemptions > 0),
  redemptions       integer NOT NULL DEFAULT 0,      -- opłacone użycia
  valid_until       timestamptz,
  active            boolean NOT NULL DEFAULT true,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  CHECK ((percent_off IS NULL) <> (amount_off_minor IS NULL)),
  CHECK (amount_off_minor IS NULL OR currency IS NOT NULL)
);

-- użycie kodu przez konto (raz na konto): `pending` przy otwarciu płatności, `used` po wpłacie
CREATE TABLE IF NOT EXISTS promo_redemptions (
  id               bigserial PRIMARY KEY,
  code             text NOT NULL REFERENCES promo_codes(code),
  account_id       uuid NOT NULL REFERENCES accounts(id),
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id),
  discount_minor   integer NOT NULL,
  currency         text NOT NULL,
  status           text NOT NULL CHECK (status IN ('pending', 'used')),
  created_at       timestamptz NOT NULL,
  used_at          timestamptz,
  UNIQUE (code, account_id)
);


-- ===== 018_alert_resolved.sql =====
-- Powiadomienia: wiadomość „koniec alarmu” (rule = 'resolved') pamięta, którego alarmu dotyczy.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS of_rule text;


-- ===== 018_plan_catalog.sql =====
-- Katalog planów: jeden wiersz na moduł (trial / standard / plus), ceny w plan_prices.
-- Stare identyfikatory (trial-14d, standard-month-eur, …) zostają w plan_prices.legacy_id
-- i w subscriptions.legacy_plan_id. Skrypt jest idempotentny: drugie uruchomienie nie zmienia cen,
-- nie dubluje uprawnień i nie cofa edycji z panelu.

CREATE TABLE IF NOT EXISTS features (
  key text PRIMARY KEY,
  label_pl text NOT NULL,
  label_en text NOT NULL
);

INSERT INTO features (key, label_pl, label_en) VALUES
  ('aaps_build', 'Budowanie AAPS', 'AAPS build'),
  ('backups', 'Kopie zapasowe', 'Backups'),
  ('export', 'Eksport danych', 'Data export'),
  ('support', 'Wsparcie', 'Support')
ON CONFLICT (key) DO NOTHING;

INSERT INTO admin_settings (key, value)
VALUES ('trial_days', '14'::jsonb)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE plans ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS tier text;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS recommended boolean NOT NULL DEFAULT false;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS intervals text[] NOT NULL DEFAULT '{}';
ALTER TABLE plans ADD COLUMN IF NOT EXISTS plan_version integer NOT NULL DEFAULT 1;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS is_active boolean;

UPDATE plans SET is_active = active WHERE is_active IS NULL AND active IS NOT NULL;

CREATE TABLE IF NOT EXISTS plan_prices (
  plan_id text NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  interval text NOT NULL CHECK (interval IN ('month', 'year')),
  currency text NOT NULL CHECK (currency IN ('EUR', 'PLN', 'USD')),
  price_minor integer NOT NULL CHECK (price_minor >= 0),
  stripe_price_id text,
  edited_at timestamptz,
  edited_by uuid,
  legacy_id text,
  PRIMARY KEY (plan_id, interval, currency)
);
CREATE UNIQUE INDEX IF NOT EXISTS plan_prices_legacy_uq ON plan_prices (legacy_id) WHERE legacy_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS plan_features (
  plan_id text NOT NULL REFERENCES plans (id) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES features (key),
  edited_at timestamptz,
  edited_by uuid,
  PRIMARY KEY (plan_id, feature_key)
);

ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS legacy_plan_id text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_interval text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS price_currency text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS plan_version integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_interval_count integer;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS locked_feature_keys text[];
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS pending_offer jsonb;

CREATE TABLE IF NOT EXISTS subscription_entitlements (
  subscription_id uuid NOT NULL REFERENCES subscriptions (id) ON DELETE CASCADE,
  feature_key text NOT NULL REFERENCES features (key),
  source text NOT NULL CHECK (source IN ('plan', 'grant', 'retained')),
  valid_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (subscription_id, feature_key)
);

-- Plus nigdy nie ma ceny miesięcznej.
CREATE OR REPLACE FUNCTION plan_prices_reject_plus_month() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.plan_id = 'plus' AND NEW.interval = 'month' THEN
    RAISE EXCEPTION 'plus is yearly only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS plan_prices_plus_month ON plan_prices;
CREATE TRIGGER plan_prices_plus_month
  BEFORE INSERT OR UPDATE OF plan_id, interval ON plan_prices
  FOR EACH ROW EXECUTE FUNCTION plan_prices_reject_plus_month();

-- Stary plan_id w INSERT/UPDATE (testy i zgodność wsteczna) → wiersz katalogu + snapshot ceny.
CREATE OR REPLACE FUNCTION subscriptions_map_legacy_plan() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  leg plan_prices%ROWTYPE;
  days integer;
BEGIN
  IF NEW.plan_id = 'trial-14d' THEN
    SELECT COALESCE((value #>> '{}')::integer, 14) INTO days FROM admin_settings WHERE key = 'trial_days';
    IF days IS NULL OR days < 1 THEN days := 14; END IF;
    NEW.legacy_plan_id := COALESCE(NEW.legacy_plan_id, 'trial-14d');
    NEW.billing_interval := COALESCE(NEW.billing_interval, 'day');
    NEW.price_currency := COALESCE(NEW.price_currency, 'EUR');
    NEW.locked_price_minor := COALESCE(NEW.locked_price_minor, 0);
    NEW.locked_interval_count := COALESCE(NEW.locked_interval_count, days);
    NEW.plan_version := COALESCE(NEW.plan_version, (SELECT plan_version FROM plans WHERE id = 'trial'));
    IF NEW.locked_feature_keys IS NULL THEN
      SELECT COALESCE(array_agg(feature_key ORDER BY feature_key), '{}') INTO NEW.locked_feature_keys
        FROM plan_features WHERE plan_id = 'trial';
    END IF;
    NEW.plan_id := 'trial';
  ELSIF NEW.plan_id LIKE 'standard-%' OR NEW.plan_id LIKE 'plus-%' THEN
    SELECT * INTO leg FROM plan_prices WHERE legacy_id = NEW.plan_id;
    IF FOUND THEN
      NEW.legacy_plan_id := COALESCE(NEW.legacy_plan_id, leg.legacy_id);
      NEW.billing_interval := COALESCE(NEW.billing_interval, leg.interval);
      NEW.price_currency := COALESCE(NEW.price_currency, leg.currency);
      NEW.locked_price_minor := COALESCE(NEW.locked_price_minor, leg.price_minor);
      NEW.locked_interval_count := COALESCE(NEW.locked_interval_count, 1);
      NEW.plan_version := COALESCE(NEW.plan_version, (SELECT plan_version FROM plans WHERE id = leg.plan_id));
      IF NEW.locked_feature_keys IS NULL THEN
        SELECT COALESCE(array_agg(feature_key ORDER BY feature_key), '{}') INTO NEW.locked_feature_keys
          FROM plan_features WHERE plan_id = leg.plan_id;
      END IF;
      NEW.plan_id := leg.plan_id;
    END IF;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS subscriptions_map_legacy_plan_trg ON subscriptions;
CREATE TRIGGER subscriptions_map_legacy_plan_trg
  BEFORE INSERT OR UPDATE OF plan_id ON subscriptions
  FOR EACH ROW EXECUTE FUNCTION subscriptions_map_legacy_plan();

-- Przeniesienie starych wierszy albo założenie katalogu na pustej bazie. Ceny już zapisane nie są ruszane.
DO $$
DECLARE
  has_price boolean;
  has_legacy boolean;
  created boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'plans' AND column_name = 'price_minor'
  ) INTO has_price;
  SELECT EXISTS (SELECT 1 FROM plans WHERE id = 'trial-14d') INTO has_legacy;

  IF has_legacy AND has_price THEN
    created := true;
    INSERT INTO plans (id, name, description, price_minor, currency, interval, interval_count, max_instances, stripe_price_id, active, is_active, sort_order, tier, recommended, intervals, plan_version)
    VALUES
      ('trial', 'Trial', '', 0, 'EUR', 'day', 14, 1, NULL, true, true, 0, 'trial', false, '{}', 1),
      ('standard', 'Standard', '', 0, 'EUR', 'month', 1, 1, NULL, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
      ('plus', 'Plus', '', 0, 'EUR', 'year', 1, 1, NULL, false, false, 20, 'plus', false, ARRAY['year'], 1)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO plan_prices (plan_id, interval, currency, price_minor, stripe_price_id, legacy_id)
    SELECT 'standard', p.interval, p.currency, p.price_minor, p.stripe_price_id, p.id
      FROM plans p
     WHERE p.id IN ('standard-month-eur', 'standard-year-eur', 'standard-month-pln')
       AND p.interval IN ('month', 'year')
       AND p.currency IN ('EUR', 'PLN', 'USD')
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    UPDATE subscriptions s SET
      legacy_plan_id = s.plan_id,
      billing_interval = p.interval,
      price_currency = p.currency,
      locked_price_minor = COALESCE(s.locked_price_minor, p.price_minor),
      locked_interval_count = p.interval_count,
      plan_version = 1,
      plan_id = CASE
        WHEN s.plan_id = 'trial-14d' THEN 'trial'
        WHEN s.plan_id LIKE 'plus-%' THEN 'plus'
        ELSE 'standard'
      END
    FROM plans p
    WHERE p.id = s.plan_id
      AND s.plan_id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');

    UPDATE waitlist SET plan_id = CASE
      WHEN plan_id = 'trial-14d' THEN 'trial'
      WHEN plan_id LIKE 'plus-%' THEN 'plus'
      ELSE 'standard'
    END
    WHERE plan_id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');

    DELETE FROM plans WHERE id IN ('trial-14d', 'standard-month-eur', 'standard-year-eur', 'standard-month-pln');
  ELSIF NOT EXISTS (SELECT 1 FROM plans WHERE id = 'trial') THEN
    created := true;
    IF has_price THEN
      INSERT INTO plans (id, name, description, price_minor, currency, interval, interval_count, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
      VALUES
        ('trial', 'Trial', '', 0, 'EUR', 'day', 14, 1, true, true, 0, 'trial', false, '{}', 1),
        ('standard', 'Standard', '', 0, 'EUR', 'month', 1, 1, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
        ('plus', 'Plus', '', 0, 'EUR', 'year', 1, 1, false, false, 20, 'plus', false, ARRAY['year'], 1);
    ELSE
      INSERT INTO plans (id, name, description, max_instances, active, is_active, sort_order, tier, recommended, intervals, plan_version)
      VALUES
        ('trial', 'Trial', '', 1, true, true, 0, 'trial', false, '{}', 1),
        ('standard', 'Standard', '', 1, true, true, 10, 'standard', false, ARRAY['month', 'year'], 1),
        ('plus', 'Plus', '', 1, false, false, 20, 'plus', false, ARRAY['year'], 1);
    END IF;
  END IF;

  UPDATE plans SET
    tier = COALESCE(tier, CASE id WHEN 'trial' THEN 'trial' WHEN 'plus' THEN 'plus' ELSE 'standard' END),
    is_active = COALESCE(is_active, active, true),
    intervals = CASE
      WHEN id = 'trial' THEN '{}'::text[]
      WHEN id = 'plus' THEN ARRAY['year']::text[]
      WHEN id = 'standard' AND (intervals IS NULL OR intervals = '{}') THEN ARRAY['month', 'year']::text[]
      ELSE intervals
    END
  WHERE id IN ('trial', 'standard', 'plus');

  -- Domyślne ceny, funkcje i uprawnienia tylko przy pierwszym założeniu katalogu.
  -- Drugie uruchomienie nie wstawia z powrotem tego, co panel usunął albo zmienił.
  IF created THEN
    INSERT INTO plan_prices (plan_id, interval, currency, price_minor, legacy_id) VALUES
      ('standard', 'month', 'EUR', 349, 'standard-month-eur'),
      ('standard', 'year', 'EUR', 3490, 'standard-year-eur'),
      ('standard', 'month', 'PLN', 1499, 'standard-month-pln')
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    INSERT INTO plan_prices (plan_id, interval, currency, price_minor) VALUES
      ('plus', 'year', 'EUR', 0),
      ('plus', 'year', 'PLN', 0),
      ('plus', 'year', 'USD', 0)
    ON CONFLICT (plan_id, interval, currency) DO NOTHING;

    INSERT INTO plan_features (plan_id, feature_key)
    SELECT p, f FROM (VALUES
      ('trial', 'backups'), ('trial', 'export'), ('trial', 'support'),
      ('standard', 'backups'), ('standard', 'export'), ('standard', 'support'),
      ('plus', 'backups'), ('plus', 'export'), ('plus', 'support'), ('plus', 'aaps_build')
    ) AS t(p, f)
    ON CONFLICT DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT s.id, f.feature_key, 'plan', now()
      FROM subscriptions s
      JOIN plan_features f ON f.plan_id = s.plan_id
     WHERE s.status <> 'deleted'
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT g.subscription_id, f.feature_key, 'grant', now()
      FROM admin_grants g
      JOIN plan_features f ON f.plan_id = 'plus'
     WHERE g.plan = 'plus'
       AND (g.until IS NULL OR g.until > now())
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;
  END IF;
END $$;

UPDATE plans SET is_active = false, active = false WHERE id = 'plus' AND NOT EXISTS (
  SELECT 1 FROM plan_prices WHERE plan_id = 'plus' AND price_minor > 0 AND edited_at IS NOT NULL
) AND plan_version = 1 AND edited_at IS NULL;

-- Kolumny ceny na plans znikają dopiero po przeniesieniu danych.
ALTER TABLE plans DROP COLUMN IF EXISTS price_minor;
ALTER TABLE plans DROP COLUMN IF EXISTS currency;
ALTER TABLE plans DROP COLUMN IF EXISTS interval;
ALTER TABLE plans DROP COLUMN IF EXISTS interval_count;
ALTER TABLE plans DROP COLUMN IF EXISTS stripe_price_id;

UPDATE plans SET tier = COALESCE(tier, 'standard') WHERE tier IS NULL;
UPDATE plans SET is_active = COALESCE(is_active, active, false);
ALTER TABLE plans ALTER COLUMN is_active SET NOT NULL;
ALTER TABLE plans ALTER COLUMN tier SET NOT NULL;

ALTER TABLE plans DROP CONSTRAINT IF EXISTS plans_tier_check;
ALTER TABLE plans ADD CONSTRAINT plans_tier_check CHECK (tier IN ('trial', 'standard', 'plus'));

-- Subskrypcje bez snapshotu (wstawione starym id zanim powstały ceny) dostają go z legacy_id.
UPDATE subscriptions s SET
  billing_interval = COALESCE(s.billing_interval, pp.interval),
  price_currency = COALESCE(s.price_currency, pp.currency),
  locked_price_minor = COALESCE(s.locked_price_minor, pp.price_minor),
  locked_interval_count = COALESCE(s.locked_interval_count, 1),
  legacy_plan_id = COALESCE(s.legacy_plan_id, pp.legacy_id)
FROM plan_prices pp
WHERE s.legacy_plan_id = pp.legacy_id
  AND (s.billing_interval IS NULL OR s.price_currency IS NULL OR s.locked_price_minor IS NULL);

UPDATE subscriptions s SET
  billing_interval = COALESCE(s.billing_interval, 'day'),
  price_currency = COALESCE(s.price_currency, 'EUR'),
  locked_price_minor = COALESCE(s.locked_price_minor, 0),
  locked_interval_count = COALESCE(s.locked_interval_count, COALESCE((SELECT (value #>> '{}')::integer FROM admin_settings WHERE key = 'trial_days'), 14)),
  legacy_plan_id = COALESCE(s.legacy_plan_id, 'trial-14d')
WHERE s.plan_id = 'trial' AND s.billing_interval IS NULL;

UPDATE subscriptions s SET locked_feature_keys = src.keys
FROM (
  SELECT plan_id, array_agg(feature_key ORDER BY feature_key) AS keys FROM plan_features GROUP BY plan_id
) src
WHERE s.plan_id = src.plan_id AND s.locked_feature_keys IS NULL AND s.status <> 'deleted';

-- Uprawnienia dopisywane są tylko w bloku pierwszego założenia katalogu (wyżej).


-- ===== 019_school.sql =====
-- Pakiet szkolny (Opieka › Pakiet szkolny): karta dziecka wypełniona przez rodzica i link dla nauczycielki bez logowania.
-- Link pokazuje tylko stan „w porządku / niski / wysoki / brak danych”, aktualną wartość i instrukcję rodzica – bez wykresów.
-- Token: 24 losowe bajty (base64url); nowy link unieważnia stary, wyłączenie = token NULL.
CREATE TABLE IF NOT EXISTS school_cards (
  instance_id     uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  child_name      text NOT NULL DEFAULT '',
  class_name      text NOT NULL DEFAULT '',
  condition       text NOT NULL DEFAULT '',             -- np. „cukrzyca typu 1 · pompa insulinowa”
  low_text        text NOT NULL DEFAULT '',             -- co zrobić przy niskim cukrze (słowa rodzica)
  high_text       text NOT NULL DEFAULT '',             -- co zrobić przy wysokim
  glucagon        text NOT NULL DEFAULT '',             -- gdzie jest glukagon
  contacts        jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{ name, phone }]
  low_threshold   smallint NOT NULL DEFAULT 70 CHECK (low_threshold BETWEEN 55 AND 100),
  high_threshold  smallint NOT NULL DEFAULT 250 CHECK (high_threshold BETWEEN 140 AND 400),
  token           text UNIQUE,
  token_at        timestamptz,
  viewed_at       timestamptz,                          -- ostatnie otwarcie linku (rodzic widzi, że działa)
  updated_at      timestamptz NOT NULL DEFAULT now()
);


-- ===== 020_alert_delivery.sql =====
-- Powiadomienia: niezawodna wysyłka. Wiersz `queued` zajmuje (dzierżawa claimed_until) jeden orchestrator naraz;
-- chwilowy błąd Telegrama = ponowienie z rosnącą przerwą (next_attempt_at), status końcowy dopiero po ostatniej próbie.
-- delivery: wynik per odbiorca {"tg":{"<alert_recipients.id>":"ok"|"blocked"|"failed"},"names":["Kamil"],"email":"ok"} –
-- ponowienie wysyła tylko tym, którzy jeszcze nie dostali.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS attempts smallint NOT NULL DEFAULT 0;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS claimed_until timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS delivery jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS last_error text;

-- epizod: last_queued_at = ostatnie zakolejkowanie (rytm ponowień alarmu), last_sent_at = ostatnie DOSTARCZENIE
-- (tylko wtedy rodzina dostaje „koniec alarmu”). Dotąd last_sent_at ustawiało kolejkowanie – trwające epizody przejmują tę wartość.
ALTER TABLE alert_state ADD COLUMN IF NOT EXISTS last_queued_at timestamptz;
UPDATE alert_state SET last_queued_at = last_sent_at WHERE last_queued_at IS NULL AND last_sent_at IS NOT NULL;

-- e-mail alarmu: email_outbox bez danych zdrowotnych – tylko id alarmu, treść (osoba, wartość) składana przy wysyłce
-- z alert_log i skrótu glukozy. Dotychczasowe wiersze (także wysłane) tracą tytuł i szczegóły.
UPDATE email_outbox
   SET payload = (payload - 'title' - 'detail')
              || CASE WHEN dedupe_key LIKE 'alert:%' THEN jsonb_build_object('alertId', substring(dedupe_key FROM 7)) ELSE '{}'::jsonb END
 WHERE template = 'glucose_alert' AND (payload ? 'title' OR payload ? 'detail');

-- pętle orchestratora (maintenance, care, telegram): ostatni skończony przebieg – publiczny status (/v1/status) i diagnostyka.
-- Jeden wiersz na (węzeł, pętla); kilka kopii orchestratora na węźle nadpisuje ten sam wiersz (liczy się, że pętla w ogóle chodzi).
-- failed_tasks = nazwy zadań, które rzuciły błąd (bez treści błędu).
CREATE TABLE IF NOT EXISTS orchestrator_heartbeats (
  host_id text NOT NULL,
  loop text NOT NULL CHECK (loop IN ('maintenance', 'care', 'telegram')),
  interval_ms integer NOT NULL,
  stale_after_ms integer NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  duration_ms integer,
  failed_tasks text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (host_id, loop)
);


-- ===== 021_privacy_retention.sql =====
-- Prywatność i retencja (RODO art. 5 ust. 1 lit. e).
-- 1) Retencja danych technicznych (services/retention.ts, zadanie schedulera `retention`): stare maile z outboxu,
--    przetworzone webhooki, historia alarmów i audyt są kasowane partiami. Indeksy po czasie, żeby pusty przebieg
--    nie skanował całych tabel.
CREATE INDEX IF NOT EXISTS email_outbox_created_idx ON email_outbox (created_at);
CREATE INDEX IF NOT EXISTS alert_log_at_idx ON alert_log (at);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at);

-- 2) Outbox (services/outbox.ts): wiersz najpierw zajmowany krótką instrukcją (`sending` + claimed_at), mail wysyłany
--    poza transakcją; porzucony `sending` (crash procesu) wraca do kolejki po 10 min z tym samym kluczem `outbox-<id>`.
--    Ponowienia z backoffem przez send_after.
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_status_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_status_check CHECK (status IN ('pending', 'sending', 'sent', 'failed'));

-- 3) Link dla nauczycielki (Pakiet szkolny): do wyszukiwania tylko SHA-256 tokenu (hex), sam token zaszyfrowany
--    SecretBox (kontekst `school_cards.token:<instance_id>`), żeby rodzic mógł go dalej skopiować; ważność token_expires_at
--    (SCHOOL_LINK_TTL_DAYS, domyślnie 180 dni). Istniejące linki: skrót liczy ta migracja (wbudowane sha256(), PG 11+),
--    ważność = token_at + 180 dni. Jawny token szyfruje i kasuje zadanie `retention` w pierwszym ticku po wdrożeniu
--    (SQL nie zna klucza SecretBox); do tego czasu widok nauczycielki szuka już tylko po skrócie.
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_hash text;
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_enc text;
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_expires_at timestamptz;
UPDATE school_cards SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex'),
       token_expires_at = COALESCE(token_at, updated_at) + interval '180 days'
 WHERE token IS NOT NULL AND token_hash IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS school_cards_token_hash_uq ON school_cards (token_hash) WHERE token_hash IS NOT NULL;


-- ===== 022_quiet_low_school_value.sql =====
-- Powiadomienia: zwykły „niski cukier” przebija godziny ciszy jak bardzo niski cukier i brak danych, chyba że rodzic
-- wyciszy go w nocy (quiet_mute_low). Dotąd godziny ciszy wyciszały niski zawsze; nikt nie miał jeszcze tej opcji,
-- więc wszystkie istniejące osoby dostają „nie wyciszaj” – niski cukier w nocy znowu dochodzi (zmiana zachowania).
ALTER TABLE alert_settings ADD COLUMN IF NOT EXISTS quiet_mute_low boolean NOT NULL DEFAULT false;

-- Pakiet szkolny: rodzic wybiera, czy nauczycielka widzi liczbę (wartość i zmianę w 5 min), czy tylko stan ze strzałką
-- trendu. Przy show_value = false widok nauczycielki (GET /v1/school/:token) w ogóle nie wysyła wartości. Domyślnie jak dotąd.
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS show_value boolean NOT NULL DEFAULT true;


-- ===== 023_shifts_share.sql =====
-- Opieka › Dyżury i Opieka › Udostępnianie.

-- 1) Dyżury: tygodniowy grafik odbiorców Telegrama konta (dzień / noc), zamiany na konkretny dzień, eskalacja alarmu
--    i raport z nocy. Wyłączone (enabled = false) = alarmy jak dotąd do wszystkich odbiorców.
--    Godziny w strefie konta (accounts.timezone, gdy UTC – Europe/Warsaw). Dyżur nocny należy do dnia, w którym się zaczyna.
CREATE TABLE IF NOT EXISTS shift_settings (
  account_id        uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  enabled           boolean NOT NULL DEFAULT false,
  day_start         smallint NOT NULL DEFAULT 420 CHECK (day_start BETWEEN 0 AND 1439),     -- minuty od północy
  night_start       smallint NOT NULL DEFAULT 1320 CHECK (night_start BETWEEN 0 AND 1439),
  escalate_min      smallint NOT NULL DEFAULT 10 CHECK (escalate_min BETWEEN 3 AND 60),
  urgent_all        boolean NOT NULL DEFAULT true,   -- bardzo niski cukier i brak danych od razu do wszystkich
  night_report      boolean NOT NULL DEFAULT false,
  last_report_day   date,                            -- dzień (czas konta) ostatniego raportu – raz na dobę
  last_report       jsonb,                           -- {at, items:[{subdomain, ...}]} do podglądu w panelu
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (day_start < night_start)
);

CREATE TABLE IF NOT EXISTS shift_slots (
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  weekday       smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),                 -- 0 = poniedziałek
  slot          text NOT NULL CHECK (slot IN ('day', 'night')),
  recipient_id  uuid REFERENCES alert_recipients(id) ON DELETE SET NULL,          -- NULL = wszyscy
  PRIMARY KEY (account_id, weekday, slot)
);

CREATE TABLE IF NOT EXISTS shift_overrides (
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  day           date NOT NULL,
  slot          text NOT NULL CHECK (slot IN ('day', 'night')),
  recipient_id  uuid NOT NULL REFERENCES alert_recipients(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, day, slot)
);

-- alarm najpierw tylko do osoby na dyżurze (alert_log.only_recipient); bez reakcji po escalate_min – do wszystkich.
-- alert_state.routed_to = do kogo szedł epizod, escalated_at = kiedy przeszedł do wszystkich („koniec alarmu” idzie tam, gdzie alarm).
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS only_recipient uuid REFERENCES alert_recipients(id) ON DELETE SET NULL;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS escalated boolean NOT NULL DEFAULT false;
ALTER TABLE alert_state ADD COLUMN IF NOT EXISTS routed_to uuid;
ALTER TABLE alert_state ADD COLUMN IF NOT EXISTS escalated_at timestamptz;

-- 2) Udostępnianie: link tylko do odczytu dla jednej osoby (aktualny cukier albo raport 14 dni), bez logowania.
--    Jak link szkolny: do wyszukiwania SHA-256 tokenu, sam token zaszyfrowany SecretBox (rodzic może go skopiować).
--    PIN (4 cyfry) opcjonalny: tylko skrót; 5 błędnych prób = blokada 15 min.
CREATE TABLE IF NOT EXISTS share_links (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  instance_id   uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  label         text NOT NULL,
  scope         text NOT NULL CHECK (scope IN ('now', 'report')),
  token_hash    text NOT NULL UNIQUE,
  token_enc     text NOT NULL,
  pin_hash      text,
  created_at    timestamptz NOT NULL,
  expires_at    timestamptz,
  viewed_at     timestamptz,
  views         integer NOT NULL DEFAULT 0,
  pin_fails     smallint NOT NULL DEFAULT 0,
  locked_until  timestamptz
);
CREATE INDEX IF NOT EXISTS share_links_account_idx ON share_links (account_id);


-- ===== 024_aaps_admin_diag.sql =====
-- Buildy APK: diagnostyka błędu tylko dla admina (konsola › Buildy APK › szczegóły błędu).
-- detail = techniczny powód z dispatchera (np. „host exit 1”, „build timeout”), host_tail = do 60 ostatnich linii build.log
-- hosta (te same maskowania co w dzienniku klienta: hasła klucza i ścieżki hosta). Klient widzi dalej tylko swój dziennik.
ALTER TABLE aaps_builds ADD COLUMN IF NOT EXISTS admin_diag jsonb;


-- ===== 025_admin_panel_role.sql =====
-- Rola w panelu admina. NULL = właściciel (pełny administrator), jak dotychczas.
-- support i finance logują się jak admin (role=admin, 2FA), ale nie zapisują limitów ani podglądu pojemności.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS panel_role text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_panel_role_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_panel_role_chk CHECK (panel_role IS NULL OR panel_role IN ('owner', 'support', 'finance'));


-- ===== 026_alert_undo.sql =====
-- Cofnięcie „Zajmuję się”: ślad zostaje, bieżące potwierdzenie znika z historii.
-- undone_at / undone_by – kto i kiedy cofnął (acked_at / acked_by wracają do NULL).
-- snooze_until – drzemka alarmu testowego. Prawdziwy epizod dalej trzyma drzemkę w alert_state;
-- test nie dostaje wiersza alert_state, więc nie rusza eskalacji ani ponowień prawdziwych reguł.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS undone_at timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS undone_by text;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS snooze_until timestamptz;

-- down:
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS snooze_until;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_by;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_at;


-- ===== 027_alert_events.sql =====
-- Oś zdarzeń alarmu. alert_log trzyma tylko ostatni stan (acked_by / undone_by),
-- więc Zajmuję się → Cofnij → Zajmuję się gubi wcześniejsze kroki.
-- Imię aktora jak w alert_log.acked_by (tekst z Telegrama), nie user_id konta:
-- przycisk klika odbiorca czatu, który nie musi mieć konta.
-- `delivered`: kto dostał alarm i którym kanałem (telegram | email). channel jest
-- wtedy wymagany; przy ack / undo / snooze zostaje NULL.
CREATE TABLE IF NOT EXISTS alert_events (
  id          bigserial PRIMARY KEY,
  alert_id    bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('ack', 'undo', 'snooze', 'delivered')),
  actor_name  text NOT NULL,
  channel     text,
  at          timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (action = 'delivered' AND channel IN ('telegram', 'email'))
    OR (action <> 'delivered' AND channel IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS alert_events_alert_at_idx ON alert_events (alert_id, at);

-- down:
-- DROP TABLE IF EXISTS alert_events;


-- ===== 028_instance_hosts.sql =====
-- Adres kanoniczny instancji i stary host na czas przejścia domeny.
-- canonical_host: host pokazywany w API (https + ten host). NULL = złóż z BASE_DOMAIN (jak przed tą migracją).
-- legacy_host + legacy_until: poprzedni host serwowany RÓWNOLEGLE (ten sam kontener, nie przekierowanie) do tej chwili.
-- domain_notice_sent_at: mail o nowym adresie poszedł raz; puste = jeszcze nie kolejkowany.
ALTER TABLE instances ADD COLUMN IF NOT EXISTS canonical_host text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS legacy_host text;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS legacy_until timestamptz;
ALTER TABLE instances ADD COLUMN IF NOT EXISTS domain_notice_sent_at timestamptz;

ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_canonical_host_fmt;
ALTER TABLE instances ADD CONSTRAINT instances_canonical_host_fmt
  CHECK (canonical_host IS NULL OR canonical_host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$');
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_host_fmt;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_host_fmt
  CHECK (legacy_host IS NULL OR legacy_host ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$');
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_pair;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_pair
  CHECK ((legacy_host IS NULL) = (legacy_until IS NULL));
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_differs;
ALTER TABLE instances ADD CONSTRAINT instances_legacy_differs
  CHECK (legacy_host IS NULL OR canonical_host IS NULL OR legacy_host <> canonical_host);

-- down:
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_differs;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_pair;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_legacy_host_fmt;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_canonical_host_fmt;
-- ALTER TABLE instances DROP COLUMN IF EXISTS domain_notice_sent_at;
-- ALTER TABLE instances DROP COLUMN IF EXISTS legacy_until;
-- ALTER TABLE instances DROP COLUMN IF EXISTS legacy_host;
-- ALTER TABLE instances DROP COLUMN IF EXISTS canonical_host;


-- ===== 029_instance_host_unique.sql =====
-- Unikalność adresów instancji. NULL zostaje wielokrotny (pusta kolumna = brak adresu).
-- Idempotentne: powtórne odpalenie nie wywraca się, gdy indeks już jest.
CREATE UNIQUE INDEX IF NOT EXISTS instances_canonical_host_uq
  ON instances (canonical_host) WHERE canonical_host IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS instances_legacy_host_uq
  ON instances (legacy_host) WHERE legacy_host IS NOT NULL;

-- down:
-- DROP INDEX IF EXISTS instances_legacy_host_uq;
-- DROP INDEX IF EXISTS instances_canonical_host_uq;


-- ===== 030_screen_features.sql =====
-- Ekrany menu konta jako funkcje planu (`screen_<ekran>`): panel admina ustawia, które ekrany wchodzą do którego planu,
-- a menu aplikacji i cennik czytają to z katalogu (GET /v1/plans, uprawnienia subskrypcji). AAPS zostaje pod `aaps_build`;
-- Start, Osoby i Plan i faktury są zawsze (bez klucza).
--
-- Wprowadzenie jest NEUTRALNE dla klientów: każdy plan dostaje wszystkie ekrany, a każda istniejąca subskrypcja wszystkie te
-- uprawnienia (source 'plan'), więc nikomu nic nie znika. Dopiero późniejsza edycja w panelu coś odbiera, z ochroną kupionych
-- planów (retained albo koniec opłaconego okresu).
-- Idempotentne: blok wykonuje się tylko przy pierwszym wprowadzeniu. Drugie uruchomienie nie przywraca tego, co panel usunął.

DO $$
DECLARE
  first_time boolean := NOT EXISTS (SELECT 1 FROM features WHERE key = 'screen_today');
BEGIN
  INSERT INTO features (key, label_pl, label_en) VALUES
    ('screen_today', 'Dziś', 'Today'),
    ('screen_journal', 'Dziennik', 'Logbook'),
    ('screen_reports', 'Raporty', 'Reports'),
    ('screen_meals', 'Karty posiłków', 'Meal cards'),
    ('screen_alerts', 'Powiadomienia', 'Notifications'),
    ('screen_shifts', 'Dyżury', 'On-call'),
    ('screen_share', 'Udostępnianie', 'Sharing'),
    ('screen_school', 'Pakiet szkolny', 'School pack'),
    ('screen_ice', 'Karta ICE', 'ICE card'),
    ('screen_therapy', 'Terapia', 'Therapy'),
    ('screen_meds', 'Leki i pomiary', 'Medication & readings'),
    ('screen_modes', 'Tryby', 'Modes'),
    ('screen_sources', 'Źródła danych', 'Data sources'),
    ('screen_gear', 'Sprzęt i zapasy', 'Devices & supplies'),
    ('screen_integrations', 'Integracje', 'Integrations')
  ON CONFLICT (key) DO NOTHING;

  IF first_time THEN
    INSERT INTO plan_features (plan_id, feature_key)
    SELECT p.id, f.key FROM plans p CROSS JOIN features f
     WHERE f.key LIKE 'screen\_%' ESCAPE '\'
    ON CONFLICT DO NOTHING;

    INSERT INTO subscription_entitlements (subscription_id, feature_key, source, created_at)
    SELECT s.id, pf.feature_key, 'plan', now()
      FROM subscriptions s
      JOIN plan_features pf ON pf.plan_id = s.plan_id
     WHERE pf.feature_key LIKE 'screen\_%' ESCAPE '\'
       AND s.status <> 'deleted'
    ON CONFLICT (subscription_id, feature_key) DO NOTHING;

    -- Snapshot zestawu funkcji z chwili zakupu: ekrany były wtedy dostępne dla wszystkich, więc dochodzą do snapshotu.
    UPDATE subscriptions s SET locked_feature_keys = (
      SELECT array_agg(DISTINCT k ORDER BY k)
        FROM unnest(s.locked_feature_keys || ARRAY(SELECT key FROM features WHERE key LIKE 'screen\_%' ESCAPE '\')) AS k
    )
    WHERE s.locked_feature_keys IS NOT NULL AND s.status <> 'deleted';
  END IF;
END $$;


-- ===== 031_ice_card.sql =====
-- Karta ICE (Opieka › Karta ICE): karta na wypadek, gdy osoba nie może sama powiedzieć, co jej pomaga, plus link awaryjny tylko do odczytu.
-- Jedna karta na osobę (instancję), kasowana razem z instancją. Pola zdrowotne to dane z art. 9 RODO: kasuje je purge osoby (orchestrator/purge.ts).
-- Link: token 24 losowe bajty (base64url), w bazie SHA-256 (wyszukiwanie) i szyfrogram SecretBox (właściciel może go znów pokazać i wydrukować kod QR),
-- nigdy jawny token. Nowy link unieważnia stary, wyłączenie zeruje kolumny tokenu. Link NIE wygasa sam: karta ma działać także po latach na wydruku;
-- wyłącza go właściciel albo usunięcie danych osoby. Bez adresów IP i user-agentów: tylko licznik i czas ostatniego otwarcia.
-- Widok publiczny pokazuje wyłącznie grupy pól oznaczone w `public_fields` (domyślnie: imię, typ cukrzycy, co pomaga, sprzęt, alergie, leki, kontakty;
-- domyślnie ukryte: data urodzenia, lekarz, uwagi).
-- Idempotentne: IF NOT EXISTS, nic nie zmienia w istniejących wierszach.
CREATE TABLE IF NOT EXISTS ice_cards (
  instance_id      uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  full_name        text NOT NULL DEFAULT '' CHECK (char_length(full_name) <= 80),
  birth_date       date,
  diabetes_type    text NOT NULL DEFAULT 'unspecified' CHECK (diabetes_type IN ('type1', 'type2', 'other', 'unspecified')),
  helps_text       text NOT NULL DEFAULT '' CHECK (char_length(helps_text) <= 1000),   -- co pomaga (np. przy niskim cukrze, gdzie jest glukagon)
  equipment        text NOT NULL DEFAULT '' CHECK (char_length(equipment) <= 300),     -- pompa, CGM
  allergies        text NOT NULL DEFAULT '' CHECK (char_length(allergies) <= 300),
  medications      text NOT NULL DEFAULT '' CHECK (char_length(medications) <= 500),   -- ważne leki, zwykły tekst
  doctor_name      text NOT NULL DEFAULT '' CHECK (char_length(doctor_name) <= 80),
  doctor_phone     text NOT NULL DEFAULT '' CHECK (char_length(doctor_phone) <= 20),   -- znormalizowany (cyfry, opcjonalny +)
  contacts         jsonb NOT NULL DEFAULT '[]'::jsonb
                   CHECK (jsonb_typeof(contacts) = 'array' AND jsonb_array_length(contacts) <= 5), -- [{ name, relation, phone }]
  notes            text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  lang             text NOT NULL DEFAULT 'pl' CHECK (lang IN ('pl', 'en')),            -- język karty w widoku publicznym
  public_fields    jsonb NOT NULL DEFAULT '{"name": true, "birthDate": false, "diabetesType": true, "helps": true, "equipment": true, "allergies": true, "medications": true, "doctor": false, "contacts": true, "notes": false}'::jsonb
                   CHECK (jsonb_typeof(public_fields) = 'object'),
  token_hash       text UNIQUE,
  token_enc        text,
  link_created_at  timestamptz,
  last_viewed_at   timestamptz,
  view_count       integer NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ice_cards_token_pair CHECK ((token_hash IS NULL) = (token_enc IS NULL))
);

-- down:
-- DROP TABLE IF EXISTS ice_cards;


-- ===== 032_meds_readings.sql =====
-- Zdrowie › Leki i pomiary (funkcja planu screen_meds, migracja 030). Dane per osoba (subskrypcja), jak journal_entries.
--
-- 1) medications: lista leków osoby (nazwa, rodzaj, jednostka, domyślna dawka; archiwizacja zamiast kasowania, gdy lek ma historię).
-- 2) med_intakes: dziennik przyjęć leków (czas, dawka, notatka).
-- 3) measurements: pomiary dodatkowe obok cukru: glukoza z palca, masa ciała, ciśnienie, ketony, temperatura.
--    HbA1c zostaje w dzienniku (journal_entries.kind='hba1c'), bo korzystają z niego Raporty: jedno źródło prawdy.
--
-- Nic z tych tabel nie trafia do Nightscouta ani do pętli. Kasowanie: purge subskrypcji (orchestrator/purge.ts) usuwa wiersze po
-- subscription_id (wiersz subskrypcji zostaje ze statusem deleted, więc samo ON DELETE CASCADE by nie zadziałało).
-- Zakresy wartości per typ egzekwuje serwis (services/meds.ts); CHECK-i poniżej to ostatnia linia obrony przed śmieciami.
-- Idempotentna: powtórne odpalenie niczego nie zmienia.

CREATE TABLE IF NOT EXISTS medications (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  kind             text NOT NULL CHECK (kind IN ('insulin_rapid', 'insulin_long', 'oral', 'other')),
  unit             text NOT NULL CHECK (unit IN ('u', 'mg', 'ml', 'tab')),
  default_dose     numeric(8,2) CHECK (default_dose > 0 AND default_dose <= 10000),
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS medications_sub_idx ON medications (subscription_id, archived_at);

CREATE TABLE IF NOT EXISTS med_intakes (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  medication_id    uuid NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  at               timestamptz NOT NULL,
  dose             numeric(8,2) NOT NULL CHECK (dose > 0 AND dose <= 10000),
  note             text CHECK (char_length(note) <= 200),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS med_intakes_sub_at_idx ON med_intakes (subscription_id, at DESC);
CREATE INDEX IF NOT EXISTS med_intakes_med_idx ON med_intakes (medication_id, at DESC);
-- ten sam lek, ta sama chwila i ta sama dawka dwa razy to podwójne kliknięcie, nie dwa przyjęcia (409 intake_duplicate)
CREATE UNIQUE INDEX IF NOT EXISTS med_intakes_dedupe_uq ON med_intakes (medication_id, at, dose);

CREATE TABLE IF NOT EXISTS measurements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  at               timestamptz NOT NULL,
  type             text NOT NULL CHECK (type IN ('glucose', 'weight', 'blood_pressure', 'ketones', 'temperature')),
  value            numeric(7,2) NOT NULL CHECK (value >= 0 AND value <= 1000),   -- ciśnienie: skurczowe
  value2           numeric(7,2) CHECK (value2 > 0 AND value2 <= 1000),            -- ciśnienie: rozkurczowe (tylko dla blood_pressure)
  unit             text NOT NULL CHECK (unit IN ('mg/dl', 'mmol', 'kg', 'mmhg', 'mmol/l', 'c')),
  note             text CHECK (char_length(note) <= 200),
  created_at       timestamptz NOT NULL,
  updated_at       timestamptz NOT NULL,
  CHECK ((type = 'blood_pressure') = (value2 IS NOT NULL)),
  CHECK (
    (type = 'glucose' AND unit IN ('mg/dl', 'mmol'))
    OR (type = 'weight' AND unit = 'kg')
    OR (type = 'blood_pressure' AND unit = 'mmhg')
    OR (type = 'ketones' AND unit = 'mmol/l')
    OR (type = 'temperature' AND unit = 'c')
  )
);
CREATE INDEX IF NOT EXISTS measurements_sub_at_idx ON measurements (subscription_id, at DESC);
-- ten sam typ, ta sama chwila i ta sama wartość dwa razy to podwójne kliknięcie (409 measurement_duplicate)
CREATE UNIQUE INDEX IF NOT EXISTS measurements_dedupe_uq ON measurements (subscription_id, type, at, value, COALESCE(value2, 0));

-- down:
-- DROP TABLE IF EXISTS measurements;
-- DROP TABLE IF EXISTS med_intakes;
-- DROP TABLE IF EXISTS medications;


-- ===== 033_modes.sql =====
-- Tryby (Opieka › Tryby): zestawy progów alarmów cukru osoby na czas sportu, choroby albo nocy.
-- Tryb zmienia WYŁĄCZNIE: próg „niski cukier” (low), próg „wysoki cukier” (high) i długość drzemki tych dwóch alarmów.
-- NIGDY nie dotyka „bardzo niski cukier” (urgent_low), „brak danych” ani pozostałych reguł i niczego nie wyłącza.
-- Granice (low 60–120 mg/dL, high 140–350 mg/dL, drzemka 5–30 min) są w services/mode-rules.ts (jedno miejsce) i powtórzone
-- tu w CHECK jako druga warstwa; silnik alarmów dodatkowo przycina wartości trzecim razem. Efektywny próg niski to
-- max(ustawienie osoby, tryb): tryb może go tylko podnieść. Silnik czyta wyłącznie aktywacje (alert_mode_activations):
-- niezakończoną, w oknie czasu i dla subskrypcji z funkcją screen_modes. Migracja jest addytywna: nic nie zmienia w istniejących wierszach.

-- zdefiniowane tryby osoby (szablony: Sport, Choroba, Noc są w kodzie, tu są tylko tryby zapisane przez klienta)
CREATE TABLE IF NOT EXISTS alert_modes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id     uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  kind            text NOT NULL CHECK (kind IN ('day', 'illness', 'activity')),
  low_threshold   smallint CHECK (low_threshold BETWEEN 60 AND 120),     -- mg/dL; NULL = bez zmiany
  high_threshold  smallint CHECK (high_threshold BETWEEN 140 AND 350),   -- mg/dL; NULL = bez zmiany
  snooze_min      smallint CHECK (snooze_min BETWEEN 5 AND 30),          -- minuty drzemki low i high; NULL = bez zmiany (15)
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS alert_modes_name_uq ON alert_modes (instance_id, lower(name));

-- aktywacje: wartości i nazwa są MIGAWKĄ z chwili włączenia (edycja albo usunięcie trybu nie zmienia trwającej aktywacji
-- ani historii). `ends_at` jest zawsze ustawione: bez jawnego końca serwer daje maksymalnie 7 dni (`open_ended`).
CREATE TABLE IF NOT EXISTS alert_mode_activations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  instance_id     uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  mode_id         uuid REFERENCES alert_modes(id) ON DELETE SET NULL,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 40),
  kind            text NOT NULL CHECK (kind IN ('day', 'illness', 'activity')),
  low_threshold   smallint CHECK (low_threshold BETWEEN 60 AND 120),
  high_threshold  smallint CHECK (high_threshold BETWEEN 140 AND 350),
  snooze_min      smallint CHECK (snooze_min BETWEEN 5 AND 30),
  started_at      timestamptz NOT NULL,
  ends_at         timestamptz NOT NULL,
  open_ended      boolean NOT NULL DEFAULT false,
  started_by      text NOT NULL DEFAULT 'panel',
  ended_at        timestamptz,
  ended_reason    text CHECK (ended_reason IN ('manual', 'expired', 'replaced', 'deleted', 'entitlement')),
  CHECK (ends_at > started_at),
  CHECK ((ended_at IS NULL) = (ended_reason IS NULL))
);
-- jeden trwający tryb na osobę (druga warstwa za blokadą wiersza instancji przy aktywacji)
CREATE UNIQUE INDEX IF NOT EXISTS alert_mode_activations_one_open_uq ON alert_mode_activations (instance_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS alert_mode_activations_history_idx ON alert_mode_activations (instance_id, started_at DESC);

-- migawka trybu w chwili zakolejkowania alarmu: nazwa i koniec do treści Telegrama i e-maila, długość drzemki do przycisku
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS mode_name text;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS mode_until timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS mode_snooze_min smallint;

-- down:
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS mode_snooze_min, DROP COLUMN IF EXISTS mode_until, DROP COLUMN IF EXISTS mode_name;
-- DROP TABLE IF EXISTS alert_mode_activations;
-- DROP TABLE IF EXISTS alert_modes;


-- ===== 035_payment_invoice_links.sql =====
-- Linki do faktury Stripe przy płatności (historia płatności klienta, kolumna „Faktura”).
-- invoice_url: strona faktury hostowana przez Stripe (hosted_invoice_url ze zdarzenia invoice.paid). invoice_pdf_url: bezpośredni PDF tej faktury.
-- Tylko https i rozsądna długość. NULL = brak faktury (płatności jednorazowe BLIK i Przelewy24, płatności sprzed tej migracji).
-- Migracja addytywna: nie zmienia istniejących wierszy.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_url text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_pdf_url text;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_url_https;
ALTER TABLE payments ADD CONSTRAINT payments_invoice_url_https
  CHECK (invoice_url IS NULL OR (invoice_url ~ '^https://' AND char_length(invoice_url) <= 2048));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_pdf_url_https;
ALTER TABLE payments ADD CONSTRAINT payments_invoice_pdf_url_https
  CHECK (invoice_pdf_url IS NULL OR (invoice_pdf_url ~ '^https://' AND char_length(invoice_pdf_url) <= 2048));

-- down:
-- ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_pdf_url_https;
-- ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_url_https;
-- ALTER TABLE payments DROP COLUMN IF EXISTS invoice_pdf_url;
-- ALTER TABLE payments DROP COLUMN IF EXISTS invoice_url;


-- ===== 036_onboarding.sql =====
-- Pierwsze kroki (lista startowa konta): ukrycie listy, chwila ukończenia, pominięte kroki opcjonalne i zgłoszenie
-- instalacji aplikacji (przeglądarka otworzyła GlucareHub w trybie standalone).
-- Sam postęp kroków NIE jest tu zapisywany: serwer wylicza go z prawdziwych danych (osoby, odczyty, reguły alarmów,
-- odbiorcy Telegrama), więc jest taki sam na każdym urządzeniu i nie da się go „odhaczyć” ręcznie.
-- Jeden wiersz na konto, tworzony dopiero przy pierwszej zmianie. Brak wiersza = lista widoczna, nic nie pominięto.
-- dismissed_at: właściciel ukrył listę (NULL = widoczna). Przywrócenie czyści też completed_at, żeby licznik 3 dni ruszył od nowa.
-- completed_at: pierwszy odczyt stanu „wszystko gotowe”; 3 dni później pigułka znika z menu i nie wraca.
-- done_seen_at: właściciel potwierdził jednorazowy komunikat „wszystko gotowe” (potem się już nie pokazuje; przywrócenie listy czyści).
-- skipped: klucze pominiętych kroków opcjonalnych (second_caregiver, app), tablica JSON.
CREATE TABLE IF NOT EXISTS onboarding_state (
  account_id        uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  dismissed_at      timestamptz,
  completed_at      timestamptz,
  done_seen_at      timestamptz,
  skipped           jsonb NOT NULL DEFAULT '[]'::jsonb,
  app_installed_at  timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_skipped_is_array CHECK (jsonb_typeof(skipped) = 'array')
);

-- down:
-- DROP TABLE IF EXISTS onboarding_state;


-- ===== 037_regions.sql =====
-- 037_regions.sql
-- Data regions, "lite" scope (owner decision, 5 Oct 2026): the model only.
-- No multi-node placement, no node agent, no consent journal (migration 038 is reserved),
-- no node telemetry (migration 039 is reserved).
-- Nothing is moved or deleted: every existing instance gets region 'eu-central' and keeps its host.

-- 1. Regions. A region is a row, not an enum: adding one later is data, not a schema change.
CREATE TABLE IF NOT EXISTS regions (
  key        text PRIMARY KEY CHECK (key ~ '^[a-z][a-z0-9-]{1,30}[a-z0-9]$'),
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'preparing' CHECK (status IN ('active','preparing')),
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS regions_one_default ON regions ((true)) WHERE is_default;

INSERT INTO regions (key, name, status, is_default) VALUES
  ('eu-central', 'EU Central', 'active',    true),
  ('us-east',    'US East',    'preparing', false)
ON CONFLICT (key) DO NOTHING;

-- 2. Country -> home region. A country that is not listed maps to the default region.
CREATE TABLE IF NOT EXISTS region_countries (
  country    text PRIMARY KEY CHECK (country ~ '^[A-Z]{2}$'),
  region_key text NOT NULL REFERENCES regions(key)
);
INSERT INTO region_countries (country, region_key) VALUES ('US', 'us-east'), ('CA', 'us-east')
ON CONFLICT (country) DO NOTHING;

-- 3. Server registry (data plane hosts). id is the HOST_ID already written to instances.host_id.
--    max_instances NULL = only the global beta-seat limit applies (today's behaviour).
CREATE TABLE IF NOT EXISTS servers (
  id            text PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 128),
  data_region   text NOT NULL REFERENCES regions(key),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','retired')),
  label         text,
  location      text,
  max_instances integer CHECK (max_instances IS NULL OR max_instances >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT servers_id_region_uq UNIQUE (id, data_region)  -- target of the composite FK below
);

-- Seed: one row per host already referenced by instances (a host with only deleted instances is retired).
INSERT INTO servers (id, data_region, status)
SELECT host_id, 'eu-central', CASE WHEN bool_or(status <> 'deleted') THEN 'active' ELSE 'retired' END
FROM instances GROUP BY host_id
ON CONFLICT (id) DO NOTHING;

-- 4. Instance data region + composite FK: the database rejects an instance on a server of another region.
ALTER TABLE instances ADD COLUMN IF NOT EXISTS data_region text NOT NULL DEFAULT 'eu-central';
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_data_region_fk;
ALTER TABLE instances ADD CONSTRAINT instances_data_region_fk FOREIGN KEY (data_region) REFERENCES regions(key);
ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_host_region_fk;
ALTER TABLE instances ADD CONSTRAINT instances_host_region_fk
  FOREIGN KEY (host_id, data_region) REFERENCES servers(id, data_region);
CREATE INDEX IF NOT EXISTS instances_region_status_idx ON instances (data_region, status);

-- 5. Account country: declared by the user, ISO 3166-1 alpha-2, upper case. NULL = not declared yet (all existing accounts).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_country_fmt;
ALTER TABLE accounts ADD CONSTRAINT accounts_country_fmt CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');

-- 6. Waitlist country: demand per country before a region opens. NULL for existing rows.
ALTER TABLE waitlist ADD COLUMN IF NOT EXISTS country text;
ALTER TABLE waitlist DROP CONSTRAINT IF EXISTS waitlist_country_fmt;
ALTER TABLE waitlist ADD CONSTRAINT waitlist_country_fmt CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');

-- down:
-- ALTER TABLE waitlist DROP CONSTRAINT IF EXISTS waitlist_country_fmt;
-- ALTER TABLE waitlist DROP COLUMN IF EXISTS country;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_country_fmt;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS country;   -- user declaration: export before dropping
-- DROP INDEX IF EXISTS instances_region_status_idx;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_host_region_fk;
-- ALTER TABLE instances DROP CONSTRAINT IF EXISTS instances_data_region_fk;
-- ALTER TABLE instances DROP COLUMN IF EXISTS data_region;
-- DROP TABLE IF EXISTS servers;
-- DROP TABLE IF EXISTS region_countries;
-- DROP TABLE IF EXISTS regions;


-- ===== 041_locale_model.sql =====
-- 041_locale_model.sql
-- Locale model (internationalization, IB2): the language and the formats a person reads their messages in, on the account and on whoever
-- receives them (a recipient of alarms), plus the language of the pages a link opens.
-- Same ADD only: every column is NULL or has a default that keeps today's behaviour, nothing is moved, rewritten or dropped.
-- A locale is a tag `language` or `language-REGION` (`pl`, `en-US`) and, next to it, the overrides a person chose: 12/24 h, the decimal sign and the
-- first day of the week, as jsonb with only the keys that were chosen ({"hourCycle":"h12","decimal":"comma","weekStart":7}).
-- NULL on a recipient means "the locale of the account" (language and overrides together; the overrides of the account do not leak into a recipient
-- that has a locale of its own). The migration can run before or after 043_alert_channels: both add alert_recipients.locale with the same definition.

-- 1. Accounts. accounts.locale is there since 001 (en, pl or de, a copy of the language of the browser at sign-up): it stays, and every row keeps
--    source 'default' until somebody chooses on the settings screen ('user'). The form of the tag is checked; the three languages written so far pass.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locale_format jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS locale_source text NOT NULL DEFAULT 'default';
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_fmt;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_fmt CHECK (locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_format_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_format_chk CHECK (
  jsonb_typeof(locale_format) = 'object'
  AND locale_format - 'hourCycle' - 'decimal' - 'weekStart' = '{}'::jsonb
  AND (locale_format->'hourCycle' IS NULL OR locale_format->'hourCycle' IN ('"h12"'::jsonb, '"h23"'::jsonb))
  AND (locale_format->'decimal' IS NULL OR locale_format->'decimal' IN ('"point"'::jsonb, '"comma"'::jsonb))
  AND (locale_format->'weekStart' IS NULL OR locale_format->'weekStart' IN ('1'::jsonb, '6'::jsonb, '7'::jsonb))
);
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_source_chk;
ALTER TABLE accounts ADD CONSTRAINT accounts_locale_source_chk CHECK (locale_source IN ('default', 'user'));

-- 2. Recipients of alarms. locale NULL = the locale of the account; locale_format only next to a locale; time_zone NULL = the zone of the person.
--    time_zone is checked by the application against the zones Intl knows (the database only bounds the length).
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale_format jsonb;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS time_zone text;
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_fmt;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_format_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_locale_format_chk CHECK (
  locale_format IS NULL OR (
    locale IS NOT NULL
    AND jsonb_typeof(locale_format) = 'object'
    AND locale_format - 'hourCycle' - 'decimal' - 'weekStart' = '{}'::jsonb
    AND (locale_format->'hourCycle' IS NULL OR locale_format->'hourCycle' IN ('"h12"'::jsonb, '"h23"'::jsonb))
    AND (locale_format->'decimal' IS NULL OR locale_format->'decimal' IN ('"point"'::jsonb, '"comma"'::jsonb))
    AND (locale_format->'weekStart' IS NULL OR locale_format->'weekStart' IN ('1'::jsonb, '6'::jsonb, '7'::jsonb))
  )
);
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_time_zone_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_time_zone_chk CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64);

-- 3. The language of the page a link opens. NULL = the language of the account. A Telegram invitation carries the language of the person it is for.
ALTER TABLE telegram_link_codes ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE telegram_link_codes DROP CONSTRAINT IF EXISTS telegram_link_codes_locale_fmt;
ALTER TABLE telegram_link_codes ADD CONSTRAINT telegram_link_codes_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_locale_fmt;
ALTER TABLE share_links ADD CONSTRAINT share_links_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS locale text;
ALTER TABLE school_cards DROP CONSTRAINT IF EXISTS school_cards_locale_fmt;
ALTER TABLE school_cards ADD CONSTRAINT school_cards_locale_fmt CHECK (locale IS NULL OR locale ~ '^[a-z]{2,3}(-[A-Z]{2})?$');

-- 4. The language of an ICE card: from 'pl' | 'en' to any language code (the form is checked; which ones the application offers is its business).
ALTER TABLE ice_cards DROP CONSTRAINT IF EXISTS ice_cards_lang_check;
ALTER TABLE ice_cards ADD CONSTRAINT ice_cards_lang_check CHECK (lang ~ '^[a-z]{2,3}$');

-- down:
-- ALTER TABLE ice_cards DROP CONSTRAINT IF EXISTS ice_cards_lang_check;
-- UPDATE ice_cards SET lang = 'en' WHERE lang NOT IN ('pl', 'en');   -- the old CHECK allows nothing else: set the card to English first
-- ALTER TABLE ice_cards ADD CONSTRAINT ice_cards_lang_check CHECK (lang IN ('pl', 'en'));
-- ALTER TABLE school_cards DROP CONSTRAINT IF EXISTS school_cards_locale_fmt;
-- ALTER TABLE school_cards DROP COLUMN IF EXISTS locale;
-- ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_locale_fmt;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS locale;
-- ALTER TABLE telegram_link_codes DROP CONSTRAINT IF EXISTS telegram_link_codes_locale_fmt;
-- ALTER TABLE telegram_link_codes DROP COLUMN IF EXISTS locale;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_time_zone_chk;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_format_chk;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_locale_fmt;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS time_zone;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale_format;
-- DO $$ BEGIN IF to_regclass('alert_channels') IS NULL THEN ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale; END IF; END $$;   -- conditional: 043_alert_channels adds the same column and its code uses it, so it stays while 043 is applied
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_source_chk;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_format_chk;
-- ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_locale_fmt;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS locale_source;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS locale_format;


-- ===== 042_push_subscriptions.sql =====
-- Powiadomienia push w przeglądarce (Web Push): subskrypcje urządzeń konta. Pierwsze kroki › „Zainstaluj aplikację” jest gotowe,
-- gdy konto ma choć jedną subskrypcję (P3). Wysyłka alarmów tym kanałem to osobne zadanie (klucze VAPID: PUSH_VAPID_PUBLIC_KEY,
-- PUSH_VAPID_PRIVATE_KEY, PUSH_VAPID_SUBJECT); tu zapisujemy tylko to, co odda przeglądarka (endpoint i klucze szyfrowania).
-- endpoint jest unikalny globalnie (jedna przeglądarka = jedna subskrypcja); ponowna rejestracja z innego konta przepisuje właściciela.
-- Bez danych zdrowotnych ani osobowych poza account_id i etykietą urządzenia podaną przez klienta (user_agent, do 80 znaków). Znika razem z kontem.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_account_idx ON push_subscriptions (account_id);

-- down:
-- DROP TABLE IF EXISTS push_subscriptions;


-- ===== 043_alert_channels.sql =====
-- Kanały alarmów (P15): odbiorca = osoba z listą kanałów (Telegram, SMS, push, e-mail) i priorytetem; Telegram przestaje być
-- jedynym kanałem. Dyżury, „Zajmuję się” i „Drzemka” działają na każdym kanale; doręczenia są liczone per wysyłka.
--
-- 1) alert_recipients: dotąd = czat Telegrama konta. Teraz osoba (imię, locale, jednostka). chat_id zostaje dla zgodności
--    (stare zapytania), ale może być NULL (odbiorca bez Telegrama). Kanały są w alert_channels.
ALTER TABLE alert_recipients ALTER COLUMN chat_id DROP NOT NULL;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale text;                  -- NULL = locale konta
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS units text;                   -- NULL = jednostka osoby (instancji)
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS is_owner boolean NOT NULL DEFAULT false; -- właściciel konta (push z panelu)
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_units_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_units_chk CHECK (units IS NULL OR units IN ('mg/dl', 'mmol'));
-- jeden właściciel na konto (dwa urządzenia zapisane w tej samej chwili nie zrobią dwóch odbiorców-właścicieli, a z nimi podwójnego push-a)
CREATE UNIQUE INDEX IF NOT EXISTS alert_recipients_one_owner_idx ON alert_recipients (account_id) WHERE is_owner;

-- 2) kanał odbiorcy. address: chat_id (telegram), numer E.164 (sms), adres (email); push: stały znacznik 'devices' – kanał push
--    właściciela konta to JEGO URZĄDZENIA, a te (endpoint i klucze szyfrowania) leżą wyłącznie w push_subscriptions (migracja 042);
--    wiersz kanału tylko je włącza / wyłącza i niesie kolejność, błąd trwały i doręczenia (alert_deliveries.channel_id).
--    priority: mniejsza liczba = wcześniej (kolejność wysyłki i opisu w historii).
--    failed_at: ostatnie urządzenie push wygasło (404/410), SMS odrzucony przez operatora – kanał pomijany do czasu odnowienia.
CREATE TABLE IF NOT EXISTS alert_channels (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid NOT NULL REFERENCES alert_recipients(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('telegram', 'sms', 'push', 'email')),
  address       text NOT NULL,
  label         text,
  priority      smallint NOT NULL DEFAULT 10,
  enabled       boolean NOT NULL DEFAULT true,
  verified_at   timestamptz,
  failed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_id, kind, address)
);
CREATE INDEX IF NOT EXISTS alert_channels_kind_address_idx ON alert_channels (kind, address);
-- istniejące czaty Telegrama stają się kanałami tych odbiorców
INSERT INTO alert_channels (recipient_id, kind, address, priority, verified_at, created_at)
  SELECT id, 'telegram', chat_id, 10, created_at, created_at FROM alert_recipients WHERE chat_id IS NOT NULL
  ON CONFLICT DO NOTHING;

-- 3) reguła: które kanały dostają ten alarm. NULL = domyślne z definicji reguły (services/alerts.ts RULE_DEFS), jak dotąd telegram.
ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS sms boolean;
ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS push boolean;
-- reguły, które klient zostawił bez żadnego kanału (Telegram i e-mail wyłączone), zostają bez kanału: domyślne push / SMS nowych kolumn nie ożywiają ich
-- (inaczej każdy taki epizod zapisywałby w historii alarm „skipped”). Idempotentne: po pierwszym uruchomieniu sms / push nie są już NULL.
UPDATE alert_rules SET sms = false, push = false WHERE sms IS NULL AND push IS NULL AND NOT telegram AND NOT email;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS sms boolean NOT NULL DEFAULT false;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS push boolean NOT NULL DEFAULT false;

-- 4) oś zdarzeń: dostarczenie na każdym kanale; via = kanał, z którego przyszło kliknięcie (telegram, sms, push, email, panel)
DO $$
DECLARE c record;
BEGIN
  -- CHECK z migracji 027 był bez nazwy (Postgres nadał alert_events_check); zdejmujemy każdy CHECK tej tabeli wspominający 'delivered'
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'alert_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%delivered%' LOOP
    EXECUTE format('ALTER TABLE alert_events DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE alert_events ADD CONSTRAINT alert_events_channel_chk CHECK (
  (action = 'delivered' AND channel IN ('telegram', 'email', 'sms', 'push'))
  OR (action <> 'delivered' AND channel IS NULL)
);
ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS via text CHECK (via IS NULL OR via IN ('telegram', 'sms', 'push', 'email', 'panel'));

-- 5) doręczenia: jeden wiersz na (alarm, kanał odbiorcy). status: sent = przekazane dostawcy, delivered = dostawca potwierdził
--    doręczenie (Telegram od razu; SMS po statusie z Twilio), confirmed = odbiorca odpowiedział tym kanałem („Zajmuję się”),
--    failed = błąd końcowy, skipped = pominięte (limit SMS planu). cost_micros = cena SMS × 1 000 000 (z Twilio), cost_currency np. USD.
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id              bigserial PRIMARY KEY,
  alert_id        bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id    uuid REFERENCES alert_recipients(id) ON DELETE SET NULL,
  channel_id      uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('telegram', 'sms', 'push', 'email')),
  recipient_name  text NOT NULL,
  status          text NOT NULL CHECK (status IN ('sent', 'delivered', 'confirmed', 'failed', 'skipped')),
  error           text,
  provider_ref    text,
  cost_micros     bigint,
  cost_currency   text,
  at              timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_deliveries_alert_idx ON alert_deliveries (alert_id);
CREATE INDEX IF NOT EXISTS alert_deliveries_account_kind_at_idx ON alert_deliveries (account_id, kind, at DESC);
CREATE INDEX IF NOT EXISTS alert_deliveries_provider_idx ON alert_deliveries (provider_ref) WHERE provider_ref IS NOT NULL;

-- 6) link do bota może być przypisany do istniejącego odbiorcy (dodanie Telegrama osobie, która ma już SMS / e-mail)
ALTER TABLE telegram_link_codes ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES alert_recipients(id) ON DELETE CASCADE;

-- 7) odpowiedzi SMS („1” / „2”) i webhooki statusu Twilio: raz na MessageSid (ponowienia Twilio nie dublują)
CREATE TABLE IF NOT EXISTS sms_inbound (
  provider_ref  text PRIMARY KEY,
  from_number   text NOT NULL,
  body          text NOT NULL,
  handled       text NOT NULL,
  at            timestamptz NOT NULL
);

-- 8) następstwa „Zajmuję się” / „Drzemka” / „Cofnij” przyjętych przez API (odpowiedź SMS, przycisk push, link w e-mailu): API nie ma bota,
--    Twilio ani klucza VAPID (tylko orchestrator), więc edycje kopii alarmu w Telegramie i notki „X zajmuje się” dla reszty rodziny
--    wysyła orchestrator z tej kolejki (alerts.ts flushFollowups, w ticku opieki). Sam zapis akcji i zatrzymanie ponowień dzieją się w API od razu.
CREATE TABLE IF NOT EXISTS alert_followups (
  id                bigserial PRIMARY KEY,
  alert_id          bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  action            text NOT NULL CHECK (action IN ('ack', 'snooze', 'undo')),
  actor_name        text NOT NULL,
  actor_channel_id  uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  notify            boolean NOT NULL DEFAULT false,
  at                timestamptz NOT NULL,
  claimed_until     timestamptz,
  done_at           timestamptz
);
CREATE INDEX IF NOT EXISTS alert_followups_pending_idx ON alert_followups (id) WHERE done_at IS NULL;

-- down:
-- DROP TABLE IF EXISTS alert_followups;
-- DROP TABLE IF EXISTS sms_inbound;
-- ALTER TABLE telegram_link_codes DROP COLUMN IF EXISTS recipient_id;
-- DROP TABLE IF EXISTS alert_deliveries;
-- ALTER TABLE alert_events DROP COLUMN IF EXISTS via;
-- ALTER TABLE alert_events DROP CONSTRAINT IF EXISTS alert_events_channel_chk;
-- ALTER TABLE alert_events ADD CONSTRAINT alert_events_check CHECK ((action = 'delivered' AND channel IN ('telegram', 'email')) OR (action <> 'delivered' AND channel IS NULL));
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS push;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS sms;
-- ALTER TABLE alert_rules DROP COLUMN IF EXISTS push;
-- ALTER TABLE alert_rules DROP COLUMN IF EXISTS sms;
-- DROP TABLE IF EXISTS alert_channels;
-- DROP INDEX IF EXISTS alert_recipients_one_owner_idx;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_units_chk;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS is_owner;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS units;
-- DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_recipients'::regclass AND attname = 'locale_format' AND NOT attisdropped) THEN ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale; END IF; END $$;   -- conditional: 041_locale_model adds the same column (and locale_format) and its code uses it, so it stays while 041 is applied
-- (chat_id NOT NULL wraca dopiero po usunięciu odbiorców bez Telegrama: UPDATE/DELETE ręcznie, potem ALTER TABLE alert_recipients ALTER COLUMN chat_id SET NOT NULL)


-- ===== 044_glucose_stream.sql =====
-- 044_glucose_stream.sql
-- MongoDB change streams for glucose (GLUCOSE_SOURCE=changestream, N3): one row per orchestrator node (HOST_ID), because every node watches
-- its own Mongo. ADD only: a new table, nothing existing changes. With GLUCOSE_SOURCE=poll (the default) no row is ever written.
--
-- resume_token: `_id` of the last change event that was applied to glucose_snapshots / glucose_readings (or the cursor's post-batch token while
--   nothing relevant happens, so the position does not fall out of the oplog). The stream resumes after it, so a restart loses nothing; an event
--   applied twice is harmless (merge by time, ON CONFLICT DO NOTHING). NULL = no position: the stream starts at "now" and every instance gets a
--   full 24 h fetch first. A token the server rejects (oplog rolled over) is cleared the same way.
-- mode: what feeds the snapshots right now: `stream` (change events, polling only as the hourly check), `poll` (stream not running: no replica set,
--   connection lost) or `idle` (stream open, but no event from any running instance for 10 minutes: polling until events come back;
--   at 5 minutes only a warning, so one CGM uploading a few seconds late does not flip the mode).
-- idle_count / lost_count: how often the heartbeat switched to polling and how often the stream was lost (metric for the alarm-engine heartbeat).
-- No health data: the token holds a database name and a document id, never a reading.
CREATE TABLE IF NOT EXISTS glucose_stream_state (
  host_id        text PRIMARY KEY,
  resume_token   jsonb,
  token_at       timestamptz,
  last_event_at  timestamptz,
  mode           text NOT NULL DEFAULT 'poll' CHECK (mode IN ('stream', 'poll', 'idle')),
  mode_reason    text,
  mode_since     timestamptz,
  idle_count     integer NOT NULL DEFAULT 0,
  lost_count     integer NOT NULL DEFAULT 0,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- down:
-- DROP TABLE IF EXISTS glucose_stream_state;


-- ===== 045_alert_state_routed_fk.sql =====
-- 045_alert_state_routed_fk.sql
-- AUD-005: alert_state.routed_to (023) wskazuje osobę na dyżurze, do której szedł epizod, ale nie miał klucza obcego. Po usunięciu tej osoby
-- (panel albo /stop w bocie) zostawał identyfikator, którego nie ma, a ponowienie albo „koniec alarmu” wstawiało go do alert_log.only_recipient
-- (klucz obcy z 023) – wyjątek zatrzymywał ocenę i wysyłkę alarmów wszystkich kont w każdym ticku.
-- Teraz: wiszące wskazania wyzerowane (epizod idzie do wszystkich), a usunięcie odbiorcy zeruje routed_to tak jak alert_log.only_recipient.
-- Tylko dodaje ograniczenie; dane alarmów bez zmian poza wyzerowaniem wskazań na nieistniejących odbiorców.
UPDATE alert_state s SET routed_to = NULL
 WHERE s.routed_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM alert_recipients r WHERE r.id = s.routed_to);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'alert_state_routed_to_fkey' AND conrelid = 'alert_state'::regclass) THEN
    ALTER TABLE alert_state ADD CONSTRAINT alert_state_routed_to_fkey FOREIGN KEY (routed_to) REFERENCES alert_recipients(id) ON DELETE SET NULL;
  END IF;
END $$;

-- down:
-- ALTER TABLE alert_state DROP CONSTRAINT IF EXISTS alert_state_routed_to_fkey;


-- ===== 046_previous_provider_sub.sql =====
-- 046_previous_provider_sub.sql
-- AUD-003: przejście Standard (karta, subskrypcja u dostawcy) → Plus płacony jednorazowo (BLIK/P24) odpina subskrypcję u dostawcy
-- (provider_sub_id = NULL) i anuluje ją po commicie. Późniejsze zdarzenia tej starej subskrypcji (odnowienie, nieudana płatność, koniec)
-- muszą być rozpoznane jako dotyczące zastąpionej subskrypcji, inaczej zawieszałyby opłacony Plus. Audyt nie wystarcza (retencja
-- audit_log), więc identyfikator zostaje w kolumnie. Tylko dodaje kolumnę; istniejące wiersze bez zmian (NULL).
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS previous_provider_sub_id text;

-- down:
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS previous_provider_sub_id;


-- ===== 047_payment_in_flight.sql =====
-- 047_payment_in_flight.sql
-- AUD-004, AUD-037: zamówienie (pending_payment), za które wpłata jest w drodze, nie może wygasnąć po CHECKOUT_TTL_HOURS, a TTL liczy się od ostatniej sesji.
-- payment_pending_at: sesja Checkout zakończona przed obciążeniem (payment_status=unpaid, np. SEPA rozliczane dniami) – zamówienie czeka na wpłatę
--   najwyżej PENDING_PAYMENT_MAX_DAYS; NULL = wpłaty w drodze nie ma (albo pierwsza faktura się nie udała).
-- pending_provider_sub_id: subskrypcja u dostawcy utworzona przez taką sesję. NIE jest przypięciem (provider_sub_id przypina dopiero wpłata) –
--   tylko po to, żeby anulować ją, gdy zamówienie wygaśnie bez wpłaty.
-- checkout_session_at: kiedy powstała ostatnia sesja Checkout zamówienia (checkout_session_id); od niej liczy się TTL ponowionego zamówienia.
-- Tylko dodaje kolumny (NULL); istniejące zamówienia liczą TTL od created_at jak dotąd.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_pending_at timestamptz;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS pending_provider_sub_id text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS checkout_session_at timestamptz;

-- down:
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS checkout_session_at;
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS pending_provider_sub_id;
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS payment_pending_at;


-- ===== 048_email_verification.sql =====
-- 048_email_verification.sql
-- AUD-001: potwierdzenie adresu e-mail konta. Do potwierdzenia konto nie przechodzi do płatności, nie loguje się hasłem i nie dostaje e-maili z danymi;
-- pierwsze potwierdzenie (link z maila po rejestracji albo magic link) kasuje hasło ustawione przed nim i unieważnia stare sesje.
-- email_verified_at: kiedy adres potwierdzono; NULL = niepotwierdzony. Konta sprzed tej migracji są potwierdzone z datą założenia (decyzja właściciela D1:
--   obecni klienci nie tracą alarmów e-mailem ani logowania). Kolumna i to oznaczenie powstają RAZEM (blok DO), więc ponowne wykonanie SQL
--   nie potwierdza kont założonych później.
-- email_verifications: jednorazowe tokeny z maila „potwierdź adres” (jak magic_links: w bazie tylko SHA-256, ważny 48 h); bez danych osobowych.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'accounts'::regclass AND attname = 'email_verified_at' AND NOT attisdropped) THEN
    ALTER TABLE accounts ADD COLUMN email_verified_at timestamptz;
    UPDATE accounts SET email_verified_at = created_at;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS email_verifications (
  token_hash  text PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS email_verifications_account_idx ON email_verifications (account_id, created_at);

-- down:
-- DROP TABLE IF EXISTS email_verifications;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS email_verified_at;


-- ===== 049_glucose_stage_errors.sql =====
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


-- ===== 050_alert_ack_expiry.sql =====
-- 050_alert_ack_expiry.sql
-- AUD-007: „Zajmuję się” ma termin ważności (RULE_DEFS.ackMin: bardzo niski i brak danych 30 min, reszta 60 min – decyzja właściciela D2).
-- alert_state.acked_at: kiedy potwierdzono bieżący epizod; po ackMin, gdy warunek trwa, ponowienia i eskalacja dyżuru wracają, a acked_by
-- zostaje w historii. Potwierdzenia trwające w chwili migracji dostają acked_at = teraz (pełna ważność od wdrożenia, bez fali ponowień
-- tuż po nim); kolumna i to oznaczenie powstają RAZEM (blok DO), więc ponowne wykonanie SQL nie przesuwa późniejszych potwierdzeń.
-- Kod traktuje acked_by bez acked_at jako potwierdzenie wygasłe.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_state'::regclass AND attname = 'acked_at' AND NOT attisdropped) THEN
    ALTER TABLE alert_state ADD COLUMN acked_at timestamptz;
    UPDATE alert_state SET acked_at = now() WHERE acked_by IS NOT NULL;
  END IF;
END $$;

-- down:
-- ALTER TABLE alert_state DROP COLUMN IF EXISTS acked_at;


-- ===== 052_alert_followups_resolved.sql =====
-- 052_alert_followups_resolved.sql
-- AUD-065: po „koniec alarmu” kopie alarmów epizodu w Telegramie tracą „Zajmuję się” i „Drzemkę” (zostaje „Otwórz wykres”) i dostają godzinę końca.
-- Edytuje je orchestrator w kroku następstw (`flushFollowups`), po wysyłce alarmów – wolny Telegram nie opóźnia oceny ani wysyłki. Ocena przy końcu
-- epizodu wstawia po jednym wierszu `resolved` na każdy alarm epizodu (alert_id = alarm, at = koniec epizodu, actor_name pusty). Tylko rozszerzenie
-- listy akcji: stare wiersze bez zmian, stary kod wierszy `resolved` nie wstawia (wykonany na nich nic nie edytuje i nikogo nie powiadamia).
ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo', 'resolved'));

-- down:
-- DELETE FROM alert_followups WHERE action = 'resolved';
-- ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
-- ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo'));


-- ===== 055_sms_limit_notices.sql =====
-- 055_sms_limit_notices.sql
-- PR-12 (AUD-073, decyzja właściciela 8.10.2026): po wyczerpaniu miesięcznego limitu SMS planu właściciel konta dostaje JEDNO powiadomienie
-- bezpłatnym kanałem (Telegram, push albo e-mail). Wiersz (konto, miesiąc limitu = pierwszy dzień miesiąca UTC, jak smsUsage) zakłada tylko
-- pierwszy pominięty SMS w miesiącu (PRIMARY KEY + ON CONFLICT DO NOTHING), więc drugi proces ani następny pominięty SMS go nie powtórzą.
-- Bez danych osobowych: tylko id konta i miesiąc; znika z kontem.
CREATE TABLE IF NOT EXISTS sms_limit_notices (
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  period      date NOT NULL,
  at          timestamptz NOT NULL,
  PRIMARY KEY (account_id, period)
);

-- down:
-- DROP TABLE IF EXISTS sms_limit_notices;


-- ===== 056_alert_channel_verification.sql =====
-- 056_alert_channel_verification.sql
-- AUD-006: kanał e-mail i SMS odbiorcy dostaje alarmy dopiero po potwierdzeniu na tym adresie (e-mail: link z jednorazowym tokenem, ważny 7 dni;
-- SMS: 6-cyfrowy kod, 5 błędnych prób = blokada kodu). Telegram (potwierdza /start) i push (urządzenie właściciela) bez zmian.
-- alert_channels:
--   verify_grace: kanał e-mail / SMS sprzed tej migracji, niepotwierdzony (decyzja właściciela 8.10.2026): dostaje alarmy dalej, orchestrator wysyła mu JEDNĄ
--     prośbę o potwierdzenie, a po 14 dniach od niej bez potwierdzenia wyłącza go (enabled=false, audyt; rodzina widzi to w panelu). Kanał z adresem
--     potwierdzonego konta (AUD-001) jest potwierdzony od razu. Kolumna i oba oznaczenia powstają RAZEM (blok DO), więc ponowne wykonanie SQL nie daje
--     okresu przejściowego kanałom dodanym później.
--   verify_sent_at: ostatnia prośba o potwierdzenie (panel, odstęp ponownego wysłania); verify_deadline: koniec okresu przejściowego (14 dni od prośby).
--   unsubscribed_at: odbiorca wypisał się linkiem z maila alarmu (List-Unsubscribe): kanał wyłączony i znowu niepotwierdzony.
-- alert_channel_verifications: prośby o potwierdzenie. token_hash: e-mail – SHA-256 tokenu z linku; SMS – SHA-256 kodu z id kanału. Kod SMS losuje dopiero
--   wysyłający (Twilio ma tylko orchestrator), więc wiersz SMS bez skrótu czeka na wysyłkę. attempts = błędne kody. address_hash (SHA-256 rodzaju i adresu,
--   bez adresu jawnie) i account_id liczą dzienne limity także po usunięciu kanału (channel_id NULL). Bez danych osoby.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_channels'::regclass AND attname = 'verify_grace' AND NOT attisdropped) THEN
    ALTER TABLE alert_channels ADD COLUMN verify_grace boolean NOT NULL DEFAULT false;
    UPDATE alert_channels c SET verified_at = now() FROM alert_recipients r JOIN accounts a ON a.id = r.account_id
     WHERE r.id = c.recipient_id AND c.kind = 'email' AND c.verified_at IS NULL AND a.email_verified_at IS NOT NULL AND lower(a.email) = lower(c.address);
    UPDATE alert_channels SET verify_grace = true WHERE kind IN ('sms', 'email') AND verified_at IS NULL;
  END IF;
END $$;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS verify_sent_at timestamptz;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS verify_deadline timestamptz;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

CREATE TABLE IF NOT EXISTS alert_channel_verifications (
  id            bigserial PRIMARY KEY,
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel_id    uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  kind          text NOT NULL CHECK (kind IN ('sms', 'email')),
  address_hash  text NOT NULL,
  token_hash    text,
  attempts      smallint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL,
  sent_at       timestamptz,
  expires_at    timestamptz,
  used_at       timestamptz
);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_token_idx ON alert_channel_verifications (token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS alert_channel_verifications_channel_idx ON alert_channel_verifications (channel_id, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_address_idx ON alert_channel_verifications (address_hash, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_account_idx ON alert_channel_verifications (account_id, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_unsent_idx ON alert_channel_verifications (id) WHERE kind = 'sms' AND sent_at IS NULL AND used_at IS NULL;
-- dzienny limit maili alarmowych na adres (ALERT_EMAIL_DAILY_LIMIT) liczony z outboxu
CREATE INDEX IF NOT EXISTS email_outbox_alert_to_idx ON email_outbox (lower(to_email), created_at) WHERE template = 'glucose_alert';

-- down:
-- DROP INDEX IF EXISTS email_outbox_alert_to_idx;
-- DROP TABLE IF EXISTS alert_channel_verifications;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS unsubscribed_at;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_deadline;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_sent_at;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_grace;


-- ===== 057_email_verification_code.sql =====
-- 057_email_verification_code.sql
-- AUD-001 (dokończenie): w mailu „potwierdź adres” obok linku jest 6-cyfrowy kod do wpisania w kreatorze (ta sama sesja rejestracji – hasło zostaje).
-- code_hash: HMAC-SHA256 kodu z sekretem serwera (6 cyfr bez klucza dałoby się odgadnąć z samego skrótu); NULL = mail bez kodu (sprzed tej migracji).
-- code_failures: błędne kody wpisane przy tym mailu; suma po koncie ogranicza zgadywanie (po 5 tylko link). Bez danych osobowych.
ALTER TABLE email_verifications ADD COLUMN IF NOT EXISTS code_hash text;
ALTER TABLE email_verifications ADD COLUMN IF NOT EXISTS code_failures integer NOT NULL DEFAULT 0;

-- down:
-- ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_failures;
-- ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_hash;


-- ===== 058_provider_cancellations.sql =====
-- 058_provider_cancellations.sql
-- PR-14 (AUD-009, AUD-056): trwała kolejka zleceń do dostawcy płatności. Zakończenie usługi bez płatności zapisuje zlecenie w tej samej transakcji
-- co przejście subskrypcji (dawniej jedna próba po commicie, błąd tylko w logu): anulowanie (cancel) przy RODO, purge, wygaśnięciu zamówienia
-- i zastąpieniu subskrypcji u dostawcy; wstrzymanie pobierania (pause) po nieudanym zakładaniu po wpłacie i wznowienie (resume) po udanym.
-- Wykonuje je pętla maintenance orchestratora (services/provider-cancellations.ts): attempts rośnie przy zajęciu wiersza, next_attempt_at to
-- termin kolejnej próby (backoff) albo koniec dzierżawy przebiegu, który właśnie wywołuje dostawcę. status: pending (czeka albo ponawiane),
-- failed (po kilku próbach – audyt i panel admina, ponawiane dalej), done. reason: krótki kod przyczyny (np. gdpr_request, purge_retention),
-- last_error: komunikat dostawcy bez danych osobowych. Jedno anulowanie danej subskrypcji u dostawcy (Stripe nie wznawia anulowanej).
-- Tabela jest nowa i pusta; istniejące dane bez zmian.
CREATE TABLE IF NOT EXISTS provider_cancellations (
  id               bigserial PRIMARY KEY,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id),
  provider_sub_id  text NOT NULL,
  action           text NOT NULL CHECK (action IN ('cancel', 'pause', 'resume')),
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL,
  last_error       text,
  created_at       timestamptz NOT NULL,
  done_at          timestamptz
);
CREATE INDEX IF NOT EXISTS provider_cancellations_due_idx ON provider_cancellations (next_attempt_at, id) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS provider_cancellations_subscription_idx ON provider_cancellations (subscription_id);
CREATE INDEX IF NOT EXISTS provider_cancellations_provider_sub_idx ON provider_cancellations (provider_sub_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS provider_cancellations_one_cancel_idx ON provider_cancellations (provider_sub_id) WHERE action = 'cancel';

-- down:
-- DROP TABLE IF EXISTS provider_cancellations;


-- ===== 061_instance_reconcile_failures.sql =====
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


-- ===== 068_share_pin_escalation.sql =====
-- 068_share_pin_escalation.sql
-- AUD-078 (PR-24): PIN linku z Udostępniania odporny na zgadywanie.
-- Błędne PIN-y liczą się przez dobę (pin_fail_since = początek doby) i nie są zerowane ani blokadą, ani poprawnym PIN-em. Co piąty błąd w dobie to blokada
-- na 15 min (locked_until), a po trzeciej blokadzie od ostatniej decyzji właściciela link jest nieaktywny (pin_blocked_at) do odblokowania w panelu.
-- pin_len: długość PIN-u. NULL przy istniejącym pin_hash = 4 cyfry (linki sprzed tej migracji, działają dalej); nowe linki mają 6 cyfr.
-- Bez danych osobowych i bez backfillu: istniejące wiersze zostają bez zmian (0 blokad, doba bez błędów).
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_len smallint;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_fail_since timestamptz;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_locks smallint NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_blocked_at timestamptz;
ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_pin_len_chk;
ALTER TABLE share_links ADD CONSTRAINT share_links_pin_len_chk CHECK (pin_len IS NULL OR pin_len IN (4, 6));

-- down:
-- ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_pin_len_chk;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_blocked_at;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_locks;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_fail_since;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_len;


-- ===== 069_app_devices.sql =====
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


-- ===== 070_app_live_token.sql =====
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


-- ===== 071_app_device_status.sql =====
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


-- ===== 072_alert_mute_app_edit.sql =====
-- 072_alert_mute_app_edit.sql
-- Polecenie właściciela 10.10.2026:
--  - „Wycisz ten alarm”: drzemka do końca epizodu (alert_state.snooze_until = 9999-12-31, ta sama ścieżka co drzemka: bez ponowień i bez eskalacji
--    dyżuru; koniec epizodu kasuje wiersz stanu, więc kolejny spadek dzwoni od nowa). Nowa akcja `mute` w następstwach akcji z API (alert_followups).
--    alert_events.action nie ma CHECK-a od migracji 043 (zdjęła każdy CHECK tej tabeli z 'delivered'), więc `mute` zapisuje się tam bez zmian.
--  - accounts.app_alerts_edit: czy z aplikacji na telefonie wolno zmieniać reguły alarmów i godziny ciszy (przełącznik w panelu; np. aplikacja na
--    telefonie dziecka). Domyślnie tak.
ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'mute', 'undo', 'resolved'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS app_alerts_edit boolean NOT NULL DEFAULT true;

-- down:
-- DELETE FROM alert_followups WHERE action = 'mute';
-- ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
-- ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo', 'resolved'));
-- ALTER TABLE accounts DROP COLUMN IF EXISTS app_alerts_edit;


-- ===== 073_sms_fallback.sql =====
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


-- ===== 074_app_pairing_codes.sql =====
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


-- ===== 076_aaps_wait_reason.sql =====
-- 076_aaps_wait_reason.sql
-- Powód powrotu zlecenia do kolejki po kodzie 75 hosta (za mało RAM).
-- NULL = zwykła kolejka albo inne ponowienie (host nie podjął zlecenia).
-- Odpowiedź API pokazuje wtedy status waiting_resources; kolumna status zostaje queued,
-- żeby dyspozytor mógł zlecenie podjąć po backoffie.
ALTER TABLE aaps_builds ADD COLUMN IF NOT EXISTS wait_reason text;
ALTER TABLE aaps_builds DROP CONSTRAINT IF EXISTS aaps_builds_wait_reason_check;
ALTER TABLE aaps_builds ADD CONSTRAINT aaps_builds_wait_reason_check
  CHECK (wait_reason IS NULL OR wait_reason = 'insufficient_memory');

-- down:
-- ALTER TABLE aaps_builds DROP CONSTRAINT IF EXISTS aaps_builds_wait_reason_check;
-- ALTER TABLE aaps_builds DROP COLUMN IF EXISTS wait_reason;
