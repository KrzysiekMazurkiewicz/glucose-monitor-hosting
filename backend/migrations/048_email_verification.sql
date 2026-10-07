-- 048_email_verification.sql
-- AUD-001: potwierdzenie adresu e-mail konta. Do potwierdzenia konto nie przechodzi do płatności, nie loguje się hasłem i nie dostaje e-maili z danymi;
-- pierwsze potwierdzenie (link z maila po rejestracji albo magic link) kasuje hasło ustawione przed nim i unieważnia stare sesje.
-- email_verified_at: kiedy adres potwierdzono; NULL = niepotwierdzony. Konta sprzed tej migracji są potwierdzone z datą założenia (decyzja właściciela D1:
--   obecni klienci nie tracą alarmów e-mailem ani logowania). Kolumna i to oznaczenie powstają RAZEM (blok DO), więc ponowne wykonanie SQL
--   nie potwierdza kont założonych później.
-- email_verifications: jednorazowe tokeny z maila „potwierdź adres” (jak magic_links: w bazie tylko SHA-256, ważny 48 h); bez danych osobowych.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'accounts'::regclass AND attname = 'email_verified_at' AND NOT attisdropped) THEN
    ALTER TABLE accounts ADD COLUMN email_verified_at timestamptz;
    UPDATE accounts SET email_verified_at = created_at;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS email_verifications (
  token_hash  text PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX IF NOT EXISTS email_verifications_account_idx ON email_verifications (account_id, created_at);

-- down:
-- DROP TABLE IF EXISTS email_verifications;
-- ALTER TABLE accounts DROP COLUMN IF EXISTS email_verified_at;
