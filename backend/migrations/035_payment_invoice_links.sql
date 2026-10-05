-- Linki do faktury Stripe przy płatności (historia płatności klienta, kolumna „Faktura”).
-- invoice_url: strona faktury hostowana przez Stripe (hosted_invoice_url ze zdarzenia invoice.paid). invoice_pdf_url: bezpośredni PDF tej faktury.
-- Tylko https i rozsądna długość. NULL = brak faktury (płatności jednorazowe BLIK i Przelewy24, płatności sprzed tej migracji).
-- Migracja addytywna: nie zmienia istniejących wierszy.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_url text;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS invoice_pdf_url text;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_url_https;
ALTER TABLE payments ADD CONSTRAINT payments_invoice_url_https
  CHECK (invoice_url IS NULL OR (invoice_url ~ '^https://' AND char_length(invoice_url) <= 2048));
ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_pdf_url_https;
ALTER TABLE payments ADD CONSTRAINT payments_invoice_pdf_url_https
  CHECK (invoice_pdf_url IS NULL OR (invoice_pdf_url ~ '^https://' AND char_length(invoice_pdf_url) <= 2048));

-- down:
-- ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_pdf_url_https;
-- ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_invoice_url_https;
-- ALTER TABLE payments DROP COLUMN IF EXISTS invoice_pdf_url;
-- ALTER TABLE payments DROP COLUMN IF EXISTS invoice_url;
