-- 057_email_verification_code.sql
-- AUD-001 (dokończenie): w mailu „potwierdź adres” obok linku jest 6-cyfrowy kod do wpisania w kreatorze (ta sama sesja rejestracji – hasło zostaje).
-- code_hash: HMAC-SHA256 kodu z sekretem serwera (6 cyfr bez klucza dałoby się odgadnąć z samego skrótu); NULL = mail bez kodu (sprzed tej migracji).
-- code_failures: błędne kody wpisane przy tym mailu; suma po koncie ogranicza zgadywanie (po 5 tylko link). Bez danych osobowych.
ALTER TABLE email_verifications ADD COLUMN IF NOT EXISTS code_hash text;
ALTER TABLE email_verifications ADD COLUMN IF NOT EXISTS code_failures integer NOT NULL DEFAULT 0;

-- down:
-- ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_failures;
-- ALTER TABLE email_verifications DROP COLUMN IF EXISTS code_hash;
