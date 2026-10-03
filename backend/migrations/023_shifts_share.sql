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
