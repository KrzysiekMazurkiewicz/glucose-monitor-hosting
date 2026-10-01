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

