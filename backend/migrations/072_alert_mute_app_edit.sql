-- 072_alert_mute_app_edit.sql
-- Polecenie właściciela 10.10.2026:
--  - „Wycisz ten alarm”: drzemka do końca epizodu (alert_state.snooze_until = 9999-12-31, ta sama ścieżka co drzemka: bez ponowień i bez eskalacji
--    dyżuru; koniec epizodu kasuje wiersz stanu, więc kolejny spadek dzwoni od nowa). Nowa akcja `mute` w następstwach akcji z API (alert_followups).
--    alert_events.action nie ma CHECK-a od migracji 043 (zdjęła każdy CHECK tej tabeli z 'delivered'), więc `mute` zapisuje się tam bez zmian.
--  - accounts.app_alerts_edit: czy z aplikacji na telefonie wolno zmieniać reguły alarmów i godziny ciszy (przełącznik w panelu; np. aplikacja na
--    telefonie dziecka). Domyślnie tak.
ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'mute', 'undo', 'resolved'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS app_alerts_edit boolean NOT NULL DEFAULT true;

-- down:
-- DELETE FROM alert_followups WHERE action = 'mute';
-- ALTER TABLE alert_followups DROP CONSTRAINT IF EXISTS alert_followups_action_check;
-- ALTER TABLE alert_followups ADD CONSTRAINT alert_followups_action_check CHECK (action IN ('ack', 'snooze', 'undo', 'resolved'));
-- ALTER TABLE accounts DROP COLUMN IF EXISTS app_alerts_edit;
