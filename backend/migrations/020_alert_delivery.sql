-- Powiadomienia: niezawodna wysyłka. Wiersz `queued` zajmuje (dzierżawa claimed_until) jeden orchestrator naraz;
-- chwilowy błąd Telegrama = ponowienie z rosnącą przerwą (next_attempt_at), status końcowy dopiero po ostatniej próbie.
-- delivery: wynik per odbiorca {"tg":{"<alert_recipients.id>":"ok"|"blocked"|"failed"},"names":["Kamil"],"email":"ok"} –
-- ponowienie wysyła tylko tym, którzy jeszcze nie dostali.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS attempts smallint NOT NULL DEFAULT 0;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS claimed_until timestamptz;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS delivery jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS last_error text;

-- epizod: last_queued_at = ostatnie zakolejkowanie (rytm ponowień alarmu), last_sent_at = ostatnie DOSTARCZENIE
-- (tylko wtedy rodzina dostaje „koniec alarmu”). Dotąd last_sent_at ustawiało kolejkowanie – trwające epizody przejmują tę wartość.
ALTER TABLE alert_state ADD COLUMN IF NOT EXISTS last_queued_at timestamptz;
UPDATE alert_state SET last_queued_at = last_sent_at WHERE last_queued_at IS NULL AND last_sent_at IS NOT NULL;

-- e-mail alarmu: email_outbox bez danych zdrowotnych – tylko id alarmu, treść (osoba, wartość) składana przy wysyłce
-- z alert_log i skrótu glukozy. Dotychczasowe wiersze (także wysłane) tracą tytuł i szczegóły.
UPDATE email_outbox
   SET payload = (payload - 'title' - 'detail')
              || CASE WHEN dedupe_key LIKE 'alert:%' THEN jsonb_build_object('alertId', substring(dedupe_key FROM 7)) ELSE '{}'::jsonb END
 WHERE template = 'glucose_alert' AND (payload ? 'title' OR payload ? 'detail');

-- pętle orchestratora (maintenance, care, telegram): ostatni skończony przebieg – publiczny status (/v1/status) i diagnostyka.
-- Jeden wiersz na (węzeł, pętla); kilka kopii orchestratora na węźle nadpisuje ten sam wiersz (liczy się, że pętla w ogóle chodzi).
-- failed_tasks = nazwy zadań, które rzuciły błąd (bez treści błędu).
CREATE TABLE IF NOT EXISTS orchestrator_heartbeats (
  host_id text NOT NULL,
  loop text NOT NULL CHECK (loop IN ('maintenance', 'care', 'telegram')),
  interval_ms integer NOT NULL,
  stale_after_ms integer NOT NULL,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,
  duration_ms integer,
  failed_tasks text[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (host_id, loop)
);
