-- Unikalność adresów instancji. NULL zostaje wielokrotny (pusta kolumna = brak adresu).
-- Idempotentne: powtórne odpalenie nie wywraca się, gdy indeks już jest.
CREATE UNIQUE INDEX IF NOT EXISTS instances_canonical_host_uq
  ON instances (canonical_host) WHERE canonical_host IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS instances_legacy_host_uq
  ON instances (legacy_host) WHERE legacy_host IS NOT NULL;

-- down:
-- DROP INDEX IF EXISTS instances_legacy_host_uq;
-- DROP INDEX IF EXISTS instances_canonical_host_uq;
