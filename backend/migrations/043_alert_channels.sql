-- Kanały alarmów (P15): odbiorca = osoba z listą kanałów (Telegram, SMS, push, e-mail) i priorytetem; Telegram przestaje być
-- jedynym kanałem. Dyżury, „Zajmuję się” i „Drzemka” działają na każdym kanale; doręczenia są liczone per wysyłka.
--
-- 1) alert_recipients: dotąd = czat Telegrama konta. Teraz osoba (imię, locale, jednostka). chat_id zostaje dla zgodności
--    (stare zapytania), ale może być NULL (odbiorca bez Telegrama). Kanały są w alert_channels.
ALTER TABLE alert_recipients ALTER COLUMN chat_id DROP NOT NULL;
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS locale text;                  -- NULL = locale konta
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS units text;                   -- NULL = jednostka osoby (instancji)
ALTER TABLE alert_recipients ADD COLUMN IF NOT EXISTS is_owner boolean NOT NULL DEFAULT false; -- właściciel konta (push z panelu)
ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_units_chk;
ALTER TABLE alert_recipients ADD CONSTRAINT alert_recipients_units_chk CHECK (units IS NULL OR units IN ('mg/dl', 'mmol'));
-- jeden właściciel na konto (dwa urządzenia zapisane w tej samej chwili nie zrobią dwóch odbiorców-właścicieli, a z nimi podwójnego push-a)
CREATE UNIQUE INDEX IF NOT EXISTS alert_recipients_one_owner_idx ON alert_recipients (account_id) WHERE is_owner;

-- 2) kanał odbiorcy. address: chat_id (telegram), numer E.164 (sms), adres (email); push: stały znacznik 'devices' – kanał push
--    właściciela konta to JEGO URZĄDZENIA, a te (endpoint i klucze szyfrowania) leżą wyłącznie w push_subscriptions (migracja 042);
--    wiersz kanału tylko je włącza / wyłącza i niesie kolejność, błąd trwały i doręczenia (alert_deliveries.channel_id).
--    priority: mniejsza liczba = wcześniej (kolejność wysyłki i opisu w historii).
--    failed_at: ostatnie urządzenie push wygasło (404/410), SMS odrzucony przez operatora – kanał pomijany do czasu odnowienia.
CREATE TABLE IF NOT EXISTS alert_channels (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid NOT NULL REFERENCES alert_recipients(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('telegram', 'sms', 'push', 'email')),
  address       text NOT NULL,
  label         text,
  priority      smallint NOT NULL DEFAULT 10,
  enabled       boolean NOT NULL DEFAULT true,
  verified_at   timestamptz,
  failed_at     timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_id, kind, address)
);
CREATE INDEX IF NOT EXISTS alert_channels_kind_address_idx ON alert_channels (kind, address);
-- istniejące czaty Telegrama stają się kanałami tych odbiorców
INSERT INTO alert_channels (recipient_id, kind, address, priority, verified_at, created_at)
  SELECT id, 'telegram', chat_id, 10, created_at, created_at FROM alert_recipients WHERE chat_id IS NOT NULL
  ON CONFLICT DO NOTHING;

-- 3) reguła: które kanały dostają ten alarm. NULL = domyślne z definicji reguły (services/alerts.ts RULE_DEFS), jak dotąd telegram.
ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS sms boolean;
ALTER TABLE alert_rules ADD COLUMN IF NOT EXISTS push boolean;
-- reguły, które klient zostawił bez żadnego kanału (Telegram i e-mail wyłączone), zostają bez kanału: domyślne push / SMS nowych kolumn nie ożywiają ich
-- (inaczej każdy taki epizod zapisywałby w historii alarm „skipped”). Idempotentne: po pierwszym uruchomieniu sms / push nie są już NULL.
UPDATE alert_rules SET sms = false, push = false WHERE sms IS NULL AND push IS NULL AND NOT telegram AND NOT email;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS sms boolean NOT NULL DEFAULT false;
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS push boolean NOT NULL DEFAULT false;

-- 4) oś zdarzeń: dostarczenie na każdym kanale; via = kanał, z którego przyszło kliknięcie (telegram, sms, push, email, panel)
DO $$
DECLARE c record;
BEGIN
  -- CHECK z migracji 027 był bez nazwy (Postgres nadał alert_events_check); zdejmujemy każdy CHECK tej tabeli wspominający 'delivered'
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'alert_events'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%delivered%' LOOP
    EXECUTE format('ALTER TABLE alert_events DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE alert_events ADD CONSTRAINT alert_events_channel_chk CHECK (
  (action = 'delivered' AND channel IN ('telegram', 'email', 'sms', 'push'))
  OR (action <> 'delivered' AND channel IS NULL)
);
ALTER TABLE alert_events ADD COLUMN IF NOT EXISTS via text CHECK (via IS NULL OR via IN ('telegram', 'sms', 'push', 'email', 'panel'));

-- 5) doręczenia: jeden wiersz na (alarm, kanał odbiorcy). status: sent = przekazane dostawcy, delivered = dostawca potwierdził
--    doręczenie (Telegram od razu; SMS po statusie z Twilio), confirmed = odbiorca odpowiedział tym kanałem („Zajmuję się”),
--    failed = błąd końcowy, skipped = pominięte (limit SMS planu). cost_micros = cena SMS × 1 000 000 (z Twilio), cost_currency np. USD.
CREATE TABLE IF NOT EXISTS alert_deliveries (
  id              bigserial PRIMARY KEY,
  alert_id        bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  account_id      uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  recipient_id    uuid REFERENCES alert_recipients(id) ON DELETE SET NULL,
  channel_id      uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('telegram', 'sms', 'push', 'email')),
  recipient_name  text NOT NULL,
  status          text NOT NULL CHECK (status IN ('sent', 'delivered', 'confirmed', 'failed', 'skipped')),
  error           text,
  provider_ref    text,
  cost_micros     bigint,
  cost_currency   text,
  at              timestamptz NOT NULL,
  updated_at      timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS alert_deliveries_alert_idx ON alert_deliveries (alert_id);
CREATE INDEX IF NOT EXISTS alert_deliveries_account_kind_at_idx ON alert_deliveries (account_id, kind, at DESC);
CREATE INDEX IF NOT EXISTS alert_deliveries_provider_idx ON alert_deliveries (provider_ref) WHERE provider_ref IS NOT NULL;

-- 6) link do bota może być przypisany do istniejącego odbiorcy (dodanie Telegrama osobie, która ma już SMS / e-mail)
ALTER TABLE telegram_link_codes ADD COLUMN IF NOT EXISTS recipient_id uuid REFERENCES alert_recipients(id) ON DELETE CASCADE;

-- 7) odpowiedzi SMS („1” / „2”) i webhooki statusu Twilio: raz na MessageSid (ponowienia Twilio nie dublują)
CREATE TABLE IF NOT EXISTS sms_inbound (
  provider_ref  text PRIMARY KEY,
  from_number   text NOT NULL,
  body          text NOT NULL,
  handled       text NOT NULL,
  at            timestamptz NOT NULL
);

-- 8) następstwa „Zajmuję się” / „Drzemka” / „Cofnij” przyjętych przez API (odpowiedź SMS, przycisk push, link w e-mailu): API nie ma bota,
--    Twilio ani klucza VAPID (tylko orchestrator), więc edycje kopii alarmu w Telegramie i notki „X zajmuje się” dla reszty rodziny
--    wysyła orchestrator z tej kolejki (alerts.ts flushFollowups, w ticku opieki). Sam zapis akcji i zatrzymanie ponowień dzieją się w API od razu.
CREATE TABLE IF NOT EXISTS alert_followups (
  id                bigserial PRIMARY KEY,
  alert_id          bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  action            text NOT NULL CHECK (action IN ('ack', 'snooze', 'undo')),
  actor_name        text NOT NULL,
  actor_channel_id  uuid REFERENCES alert_channels(id) ON DELETE SET NULL,
  notify            boolean NOT NULL DEFAULT false,
  at                timestamptz NOT NULL,
  claimed_until     timestamptz,
  done_at           timestamptz
);
CREATE INDEX IF NOT EXISTS alert_followups_pending_idx ON alert_followups (id) WHERE done_at IS NULL;

-- down:
-- DROP TABLE IF EXISTS alert_followups;
-- DROP TABLE IF EXISTS sms_inbound;
-- ALTER TABLE telegram_link_codes DROP COLUMN IF EXISTS recipient_id;
-- DROP TABLE IF EXISTS alert_deliveries;
-- ALTER TABLE alert_events DROP COLUMN IF EXISTS via;
-- ALTER TABLE alert_events DROP CONSTRAINT IF EXISTS alert_events_channel_chk;
-- ALTER TABLE alert_events ADD CONSTRAINT alert_events_check CHECK ((action = 'delivered' AND channel IN ('telegram', 'email')) OR (action <> 'delivered' AND channel IS NULL));
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS push;
-- ALTER TABLE alert_log DROP COLUMN IF EXISTS sms;
-- ALTER TABLE alert_rules DROP COLUMN IF EXISTS push;
-- ALTER TABLE alert_rules DROP COLUMN IF EXISTS sms;
-- DROP TABLE IF EXISTS alert_channels;
-- DROP INDEX IF EXISTS alert_recipients_one_owner_idx;
-- ALTER TABLE alert_recipients DROP CONSTRAINT IF EXISTS alert_recipients_units_chk;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS is_owner;
-- ALTER TABLE alert_recipients DROP COLUMN IF EXISTS units;
-- DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'alert_recipients'::regclass AND attname = 'locale_format' AND NOT attisdropped) THEN ALTER TABLE alert_recipients DROP COLUMN IF EXISTS locale; END IF; END $$;   -- conditional: 041_locale_model adds the same column (and locale_format) and its code uses it, so it stays while 041 is applied
-- (chat_id NOT NULL wraca dopiero po usunięciu odbiorców bez Telegrama: UPDATE/DELETE ręcznie, potem ALTER TABLE alert_recipients ALTER COLUMN chat_id SET NOT NULL)
