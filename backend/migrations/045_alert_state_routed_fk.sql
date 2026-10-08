-- 045_alert_state_routed_fk.sql
-- AUD-005: alert_state.routed_to (023) wskazuje osobę na dyżurze, do której szedł epizod, ale nie miał klucza obcego. Po usunięciu tej osoby
-- (panel albo /stop w bocie) zostawał identyfikator, którego nie ma, a ponowienie albo „koniec alarmu” wstawiało go do alert_log.only_recipient
-- (klucz obcy z 023) – wyjątek zatrzymywał ocenę i wysyłkę alarmów wszystkich kont w każdym ticku.
-- Teraz: wiszące wskazania wyzerowane (epizod idzie do wszystkich), a usunięcie odbiorcy zeruje routed_to tak jak alert_log.only_recipient.
-- Tylko dodaje ograniczenie; dane alarmów bez zmian poza wyzerowaniem wskazań na nieistniejących odbiorców.
UPDATE alert_state s SET routed_to = NULL
 WHERE s.routed_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM alert_recipients r WHERE r.id = s.routed_to);

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'alert_state_routed_to_fkey' AND conrelid = 'alert_state'::regclass) THEN
    ALTER TABLE alert_state ADD CONSTRAINT alert_state_routed_to_fkey FOREIGN KEY (routed_to) REFERENCES alert_recipients(id) ON DELETE SET NULL;
  END IF;
END $$;

-- down:
-- ALTER TABLE alert_state DROP CONSTRAINT IF EXISTS alert_state_routed_to_fkey;
