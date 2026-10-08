-- 056_alert_channel_verification.sql
-- AUD-006: kanał e-mail i SMS odbiorcy dostaje alarmy dopiero po potwierdzeniu na tym adresie (e-mail: link z jednorazowym tokenem, ważny 7 dni;
-- SMS: 6-cyfrowy kod, 5 błędnych prób = blokada kodu). Telegram (potwierdza /start) i push (urządzenie właściciela) bez zmian.
-- alert_channels:
--   verify_grace: kanał e-mail / SMS sprzed tej migracji, niepotwierdzony (decyzja właściciela 8.10.2026): dostaje alarmy dalej, orchestrator wysyła mu JEDNĄ
--     prośbę o potwierdzenie, a po 14 dniach od niej bez potwierdzenia wyłącza go (enabled=false, audyt; rodzina widzi to w panelu). Kanał z adresem
--     potwierdzonego konta (AUD-001) jest potwierdzony od razu. Kolumna i oba oznaczenia powstają RAZEM (blok DO), więc ponowne wykonanie SQL nie daje
--     okresu przejściowego kanałom dodanym później.
--   verify_sent_at: ostatnia prośba o potwierdzenie (panel, odstęp ponownego wysłania); verify_deadline: koniec okresu przejściowego (14 dni od prośby).
--   unsubscribed_at: odbiorca wypisał się linkiem z maila alarmu (List-Unsubscribe): kanał wyłączony i znowu niepotwierdzony.
-- alert_channel_verifications: prośby o potwierdzenie. token_hash: e-mail – SHA-256 tokenu z linku; SMS – SHA-256 kodu z id kanału. Kod SMS losuje dopiero
--   wysyłający (Twilio ma tylko orchestrator), więc wiersz SMS bez skrótu czeka na wysyłkę. attempts = błędne kody. address_hash (SHA-256 rodzaju i adresu,
--   bez adresu jawnie) i account_id liczą dzienne limity także po usunięciu kanału (channel_id NULL). Bez danych osoby.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_channels'::regclass AND attname = 'verify_grace' AND NOT attisdropped) THEN
    ALTER TABLE alert_channels ADD COLUMN verify_grace boolean NOT NULL DEFAULT false;
    UPDATE alert_channels c SET verified_at = now() FROM alert_recipients r JOIN accounts a ON a.id = r.account_id
     WHERE r.id = c.recipient_id AND c.kind = 'email' AND c.verified_at IS NULL AND a.email_verified_at IS NOT NULL AND lower(a.email) = lower(c.address);
    UPDATE alert_channels SET verify_grace = true WHERE kind IN ('sms', 'email') AND verified_at IS NULL;
  END IF;
END $$;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS verify_sent_at timestamptz;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS verify_deadline timestamptz;
ALTER TABLE alert_channels ADD COLUMN IF NOT EXISTS unsubscribed_at timestamptz;

CREATE TABLE IF NOT EXISTS alert_channel_verifications (
  id            bigserial PRIMARY KEY,
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel_id    uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  kind          text NOT NULL CHECK (kind IN ('sms', 'email')),
  address_hash  text NOT NULL,
  token_hash    text,
  attempts      smallint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL,
  sent_at       timestamptz,
  expires_at    timestamptz,
  used_at       timestamptz
);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_token_idx ON alert_channel_verifications (token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS alert_channel_verifications_channel_idx ON alert_channel_verifications (channel_id, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_address_idx ON alert_channel_verifications (address_hash, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_account_idx ON alert_channel_verifications (account_id, created_at);
CREATE INDEX IF NOT EXISTS alert_channel_verifications_unsent_idx ON alert_channel_verifications (id) WHERE kind = 'sms' AND sent_at IS NULL AND used_at IS NULL;
-- dzienny limit maili alarmowych na adres (ALERT_EMAIL_DAILY_LIMIT) liczony z outboxu
CREATE INDEX IF NOT EXISTS email_outbox_alert_to_idx ON email_outbox (lower(to_email), created_at) WHERE template = 'glucose_alert';

-- down:
-- DROP INDEX IF EXISTS email_outbox_alert_to_idx;
-- DROP TABLE IF EXISTS alert_channel_verifications;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS unsubscribed_at;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_deadline;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_sent_at;
-- ALTER TABLE alert_channels DROP COLUMN IF EXISTS verify_grace;
