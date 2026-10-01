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
