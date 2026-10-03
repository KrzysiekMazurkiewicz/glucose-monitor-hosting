-- Prywatność i retencja (RODO art. 5 ust. 1 lit. e).
-- 1) Retencja danych technicznych (services/retention.ts, zadanie schedulera `retention`): stare maile z outboxu,
--    przetworzone webhooki, historia alarmów i audyt są kasowane partiami. Indeksy po czasie, żeby pusty przebieg
--    nie skanował całych tabel.
CREATE INDEX IF NOT EXISTS email_outbox_created_idx ON email_outbox (created_at);
CREATE INDEX IF NOT EXISTS alert_log_at_idx ON alert_log (at);
CREATE INDEX IF NOT EXISTS audit_log_at_idx ON audit_log (at);
