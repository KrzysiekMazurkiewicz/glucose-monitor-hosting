-- 058_provider_cancellations.sql
-- PR-14 (AUD-009, AUD-056): trwała kolejka zleceń do dostawcy płatności. Zakończenie usługi bez płatności zapisuje zlecenie w tej samej transakcji
-- co przejście subskrypcji (dawniej jedna próba po commicie, błąd tylko w logu): anulowanie (cancel) przy RODO, purge, wygaśnięciu zamówienia
-- i zastąpieniu subskrypcji u dostawcy; wstrzymanie pobierania (pause) po nieudanym zakładaniu po wpłacie i wznowienie (resume) po udanym.
-- Wykonuje je pętla maintenance orchestratora (services/provider-cancellations.ts): attempts rośnie przy zajęciu wiersza, next_attempt_at to
-- termin kolejnej próby (backoff) albo koniec dzierżawy przebiegu, który właśnie wywołuje dostawcę. status: pending (czeka albo ponawiane),
-- failed (po kilku próbach – audyt i panel admina, ponawiane dalej), done. reason: krótki kod przyczyny (np. gdpr_request, purge_retention),
-- last_error: komunikat dostawcy bez danych osobowych. Jedno anulowanie danej subskrypcji u dostawcy (Stripe nie wznawia anulowanej).
-- Tabela jest nowa i pusta; istniejące dane bez zmian.
CREATE TABLE IF NOT EXISTS provider_cancellations (
  id               bigserial PRIMARY KEY,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id),
  provider_sub_id  text NOT NULL,
  action           text NOT NULL CHECK (action IN ('cancel', 'pause', 'resume')),
  reason           text NOT NULL,
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  attempts         integer NOT NULL DEFAULT 0,
  next_attempt_at  timestamptz NOT NULL,
  last_error       text,
  created_at       timestamptz NOT NULL,
  done_at          timestamptz
);
CREATE INDEX IF NOT EXISTS provider_cancellations_due_idx ON provider_cancellations (next_attempt_at, id) WHERE status <> 'done';
CREATE INDEX IF NOT EXISTS provider_cancellations_subscription_idx ON provider_cancellations (subscription_id);
CREATE INDEX IF NOT EXISTS provider_cancellations_provider_sub_idx ON provider_cancellations (provider_sub_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS provider_cancellations_one_cancel_idx ON provider_cancellations (provider_sub_id) WHERE action = 'cancel';

-- down:
-- DROP TABLE IF EXISTS provider_cancellations;
