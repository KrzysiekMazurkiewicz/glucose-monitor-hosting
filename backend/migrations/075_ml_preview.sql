-- 075_ml_preview.sql
-- Podgląd prognozy AI (eksperyment; polecenie właściciela 11.10.2026: „chciałbym sprawdzić na aplikacji Android te przewidywania”).
-- Dla instancji z instances.settings.mlPreview = true (tylko konta z listy admin_settings.ml_preview_accounts) orchestrator co 5 min wysyła ostatnie dokumenty Nightscouta do serwisu modelu
-- (osobny kontener, ML_PREVIEW_URL) i zapisuje tu jego wynik: prognoza cukru za 30 i 60 min (P10/P50/P90 w mg/dL), próg, wersja modelu.
-- Osobne kolumny, żeby zapis skrótu glukozy (data) ich nie nadpisywał. Bez dokumentów Nightscouta. Znikają z wierszem skrótu
-- (kaskadowo z instancją). Tylko do podglądu właściciela konta – z tego nie powstają alarmy ani powiadomienia.
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS ml_preview jsonb;
ALTER TABLE glucose_snapshots ADD COLUMN IF NOT EXISTS ml_preview_at timestamptz;

-- down:
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS ml_preview_at;
-- ALTER TABLE glucose_snapshots DROP COLUMN IF EXISTS ml_preview;
