-- 076_aaps_wait_reason.sql
-- Powód powrotu zlecenia do kolejki po kodzie 75 hosta (za mało RAM).
-- NULL = zwykła kolejka albo inne ponowienie (host nie podjął zlecenia).
-- Odpowiedź API pokazuje wtedy status waiting_resources; kolumna status zostaje queued,
-- żeby dyspozytor mógł zlecenie podjąć po backoffie.
ALTER TABLE aaps_builds ADD COLUMN IF NOT EXISTS wait_reason text;
ALTER TABLE aaps_builds DROP CONSTRAINT IF EXISTS aaps_builds_wait_reason_check;
ALTER TABLE aaps_builds ADD CONSTRAINT aaps_builds_wait_reason_check
  CHECK (wait_reason IS NULL OR wait_reason = 'insufficient_memory');

-- down:
-- ALTER TABLE aaps_builds DROP CONSTRAINT IF EXISTS aaps_builds_wait_reason_check;
-- ALTER TABLE aaps_builds DROP COLUMN IF EXISTS wait_reason;
