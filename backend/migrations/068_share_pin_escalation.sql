-- 068_share_pin_escalation.sql
-- AUD-078 (PR-24): PIN linku z Udostępniania odporny na zgadywanie.
-- Błędne PIN-y liczą się przez dobę (pin_fail_since = początek doby) i nie są zerowane ani blokadą, ani poprawnym PIN-em. Co piąty błąd w dobie to blokada
-- na 15 min (locked_until), a po trzeciej blokadzie od ostatniej decyzji właściciela link jest nieaktywny (pin_blocked_at) do odblokowania w panelu.
-- pin_len: długość PIN-u. NULL przy istniejącym pin_hash = 4 cyfry (linki sprzed tej migracji, działają dalej); nowe linki mają 6 cyfr.
-- Bez danych osobowych i bez backfillu: istniejące wiersze zostają bez zmian (0 blokad, doba bez błędów).
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_len smallint;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_fail_since timestamptz;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_locks smallint NOT NULL DEFAULT 0;
ALTER TABLE share_links ADD COLUMN IF NOT EXISTS pin_blocked_at timestamptz;
ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_pin_len_chk;
ALTER TABLE share_links ADD CONSTRAINT share_links_pin_len_chk CHECK (pin_len IS NULL OR pin_len IN (4, 6));

-- down:
-- ALTER TABLE share_links DROP CONSTRAINT IF EXISTS share_links_pin_len_chk;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_blocked_at;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_locks;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_fail_since;
-- ALTER TABLE share_links DROP COLUMN IF EXISTS pin_len;
