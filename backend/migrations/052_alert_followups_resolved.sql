-- 052_alert_followups_resolved.sql
-- AUD-065: po „koniec alarmu” kopie alarmów epizodu w Telegramie tracą „Zajmuję się” i „Drzemkę” (zostaje „Otwórz wykres”) i dostają godzinę końca.
-- Edytuje je orchestrator w kroku następstw (`flushFollowups`), po wysyłce alarmów – wolny Telegram nie opóźnia oceny ani wysyłki. Ocena przy końcu
-- epizodu wstawia po jednym wierszu `resolved` na każdy alarm epizodu (alert_id = alarm, at = koniec epizodu, actor_name pusty). Tylko rozszerzenie
-- listy akcji: stare wiersze bez zmian, stary kod wierszy `resolved` nie wstawia (wykonany na nich nic nie edytuje i nikogo nie powiadamia).
ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo', 'resolved'));

-- down:
-- DELETE FROM alert_followups WHERE action = 'resolved';
-- ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
-- ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo'));
