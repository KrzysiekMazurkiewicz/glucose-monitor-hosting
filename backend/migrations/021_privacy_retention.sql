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

-- 3) Link dla nauczycielki (Pakiet szkolny): do wyszukiwania tylko SHA-256 tokenu (hex), sam token zaszyfrowany
--    SecretBox (kontekst `school_cards.token:<instance_id>`), żeby rodzic mógł go dalej skopiować; ważność token_expires_at
--    (SCHOOL_LINK_TTL_DAYS, domyślnie 180 dni). Istniejące linki: skrót liczy ta migracja (wbudowane sha256(), PG 11+),
--    ważność = token_at + 180 dni. Jawny token szyfruje i kasuje zadanie `retention` w pierwszym ticku po wdrożeniu
--    (SQL nie zna klucza SecretBox); do tego czasu widok nauczycielki szuka już tylko po skrócie.
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_hash text;
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_enc text;
ALTER TABLE school_cards ADD COLUMN IF NOT EXISTS token_expires_at timestamptz;
UPDATE school_cards SET token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex'),
       token_expires_at = COALESCE(token_at, updated_at) + interval '180 days'
 WHERE token IS NOT NULL AND token_hash IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS school_cards_token_hash_uq ON school_cards (token_hash) WHERE token_hash IS NOT NULL;
