-- 046_previous_provider_sub.sql
-- AUD-003: przejście Standard (karta, subskrypcja u dostawcy) → Plus płacony jednorazowo (BLIK/P24) odpina subskrypcję u dostawcy
-- (provider_sub_id = NULL) i anuluje ją po commicie. Późniejsze zdarzenia tej starej subskrypcji (odnowienie, nieudana płatność, koniec)
-- muszą być rozpoznane jako dotyczące zastąpionej subskrypcji, inaczej zawieszałyby opłacony Plus. Audyt nie wystarcza (retencja
-- audit_log), więc identyfikator zostaje w kolumnie. Tylko dodaje kolumnę; istniejące wiersze bez zmian (NULL).
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS previous_provider_sub_id text;

-- down:
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS previous_provider_sub_id;
