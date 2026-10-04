-- Cofnięcie „Zajmuję się”: ślad zostaje, bieżące potwierdzenie znika z historii.
-- undone_at / undone_by – kto i kiedy cofnął (acked_at / acked_by wracają do NULL).
-- snooze_until – drzemka alarmu testowego. Prawdziwy epizod dalej trzyma drzemkę w alert_state;
-- test nie dostaje wiersza alert_state, więc nie rusza eskalacji ani ponowień prawdziwych reguł.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS undone_at timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS undone_by text;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS snooze_until timestamptz;

-- down:
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS snooze_until;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_by;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS undone_at;
