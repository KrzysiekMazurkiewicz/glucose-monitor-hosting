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
