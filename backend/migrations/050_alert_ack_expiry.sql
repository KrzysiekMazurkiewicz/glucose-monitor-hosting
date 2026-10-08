-- 050_alert_ack_expiry.sql
-- AUD-007: „Zajmuję się” ma termin ważności (RULE_DEFS.ackMin: bardzo niski i brak danych 30 min, reszta 60 min – decyzja właściciela D2).
-- alert_state.acked_at: kiedy potwierdzono bieżący epizod; po ackMin, gdy warunek trwa, ponowienia i eskalacja dyżuru wracają, a acked_by
-- zostaje w historii. Potwierdzenia trwające w chwili migracji dostają acked_at = teraz (pełna ważność od wdrożenia, bez fali ponowień
-- tuż po nim); kolumna i to oznaczenie powstają RAZEM (blok DO), więc ponowne wykonanie SQL nie przesuwa późniejszych potwierdzeń.
-- Kod traktuje acked_by bez acked_at jako potwierdzenie wygasłe.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_state'::regclass AND attname = 'acked_at' AND NOT attisdropped) THEN
    ALTER TABLE alert_state ADD COLUMN acked_at timestamptz;
    UPDATE alert_state SET acked_at = now() WHERE acked_by IS NOT NULL;
  END IF;
END $$;

-- down:
-- ALTER TABLE alert_state DROP COLUMN IF EXISTS acked_at;
