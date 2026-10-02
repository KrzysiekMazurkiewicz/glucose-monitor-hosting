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
