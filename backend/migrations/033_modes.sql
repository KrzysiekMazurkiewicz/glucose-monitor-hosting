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
