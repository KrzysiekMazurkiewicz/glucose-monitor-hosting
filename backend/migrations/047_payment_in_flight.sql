-- 047_payment_in_flight.sql
-- AUD-004, AUD-037: zamówienie (pending_payment), za które wpłata jest w drodze, nie może wygasnąć po CHECKOUT_TTL_HOURS, a TTL liczy się od ostatniej sesji.
-- payment_pending_at: sesja Checkout zakończona przed obciążeniem (payment_status=unpaid, np. SEPA rozliczane dniami) – zamówienie czeka na wpłatę
--   najwyżej PENDING_PAYMENT_MAX_DAYS; NULL = wpłaty w drodze nie ma (albo pierwsza faktura się nie udała).
-- pending_provider_sub_id: subskrypcja u dostawcy utworzona przez taką sesję. NIE jest przypięciem (provider_sub_id przypina dopiero wpłata) –
--   tylko po to, żeby anulować ją, gdy zamówienie wygaśnie bez wpłaty.
-- checkout_session_at: kiedy powstała ostatnia sesja Checkout zamówienia (checkout_session_id); od niej liczy się TTL ponowionego zamówienia.
-- Tylko dodaje kolumny (NULL); istniejące zamówienia liczą TTL od created_at jak dotąd.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS payment_pending_at timestamptz;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS pending_provider_sub_id text;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS checkout_session_at timestamptz;

-- down:
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS checkout_session_at;
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS pending_provider_sub_id;
-- ALTER TABLE subscriptions DROP COLUMN IF EXISTS payment_pending_at;
