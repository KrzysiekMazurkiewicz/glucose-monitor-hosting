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
