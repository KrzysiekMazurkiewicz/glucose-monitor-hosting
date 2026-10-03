-- Prywatność i retencja (RODO art. 5 ust. 1 lit. e).
-- 1) Retencja danych technicznych (services/retention.ts, zadanie schedulera `retention`): stare maile z outboxu,
--    przetworzone webhooki, historia alarmów i audyt są kasowane partiami. Indeksy po czasie, żeby pusty przebieg
--    nie skanował całych tabel.
CREATE INDEX IF NOT EXISTS email_outbox_created_idx ON email_outbox (created_at);
CREATE INDEX IF NOT EXISTS alert_log_at_idx ON alert_log (at);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at);

-- 2) Outbox (services/outbox.ts): wiersz najpierw zajmowany krótką instrukcją (`sending` + claimed_at), mail wysyłany
--    poza transakcją; porzucony `sending` (crash procesu) wraca do kolejki po 10 min z tym samym kluczem `outbox-<id>`.
--    Ponowienia z backoffem przez send_after.
ALTER TABLE email_outbox ADD COLUMN IF NOT EXISTS claimed_at timestamptz;
ALTER TABLE email_outbox DROP CONSTRAINT IF EXISTS email_outbox_status_check;
ALTER TABLE email_outbox ADD CONSTRAINT email_outbox_status_check CHECK (status IN ('pending', 'sending', 'sent', 'failed'));
