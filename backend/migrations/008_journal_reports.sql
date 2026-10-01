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
