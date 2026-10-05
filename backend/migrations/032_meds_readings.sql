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
