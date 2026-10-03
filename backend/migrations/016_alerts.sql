-- Powiadomienia (Opieka › Powiadomienia): reguły alarmów osoby, odbiorcy (czaty Telegrama konta), stan epizodów
-- i historia wysłanych. Alarmy liczy orchestrator ze skrótu glukozy (glucose_snapshots) co tick; wysyła też on
-- (Telegram Bot API, e-mail przez outbox). API tylko zapisuje ustawienia i kolejkuje test.
-- To dodatkowy podgląd – nie zastępuje alarmów aplikacji CGM.

-- reguła osoby; brak wiersza = ustawienia domyślne (services/alerts.ts)
CREATE TABLE IF NOT EXISTS alert_rules (
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule         text NOT NULL CHECK (rule IN ('no_data', 'urgent_low', 'low', 'high', 'fast_drop', 'loop_stale', 'sensor_ending', 'phone_battery')),
  enabled      boolean NOT NULL,
  threshold    integer,                          -- mg/dL, mg/dL/min ×10, minuty albo % – zależnie od reguły
  telegram     boolean NOT NULL DEFAULT true,
  email        boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (instance_id, rule)
);

CREATE TABLE IF NOT EXISTS alert_settings (
  instance_id  uuid PRIMARY KEY REFERENCES instances(id) ON DELETE CASCADE,
  quiet_on     boolean NOT NULL DEFAULT true,
  quiet_start  smallint NOT NULL DEFAULT 1320 CHECK (quiet_start BETWEEN 0 AND 1439),   -- minuty od północy (czas osoby)
  quiet_end    smallint NOT NULL DEFAULT 420 CHECK (quiet_end BETWEEN 0 AND 1439),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- odbiorcy na Telegramie: każdy, kto otworzył link z panelu (rodzic, babcia…), dostaje alarmy wszystkich osób konta
CREATE TABLE IF NOT EXISTS alert_recipients (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  chat_id     text NOT NULL,
  name        text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, chat_id)
);

-- jednorazowe kody linku t.me/<bot>?start=<code> (ważne 1 h)
CREATE TABLE IF NOT EXISTS telegram_link_codes (
  code        text PRIMARY KEY,
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

-- trwający epizod reguły (warunek spełniony): kiedy się zaczął, kiedy ostatnio wysłano, drzemka / „zajmuję się”
CREATE TABLE IF NOT EXISTS alert_state (
  instance_id   uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule          text NOT NULL,
  since         timestamptz NOT NULL,
  last_sent_at  timestamptz,
  snooze_until  timestamptz,
  acked_by      text,
  key           text,                             -- np. czas startu sensora – ten sam sensor nie alarmuje drugi raz
  PRIMARY KEY (instance_id, rule)
);

-- kolejka i historia: wiersz `queued` wysyła orchestrator (alarm albo test z panelu)
CREATE TABLE IF NOT EXISTS alert_log (
  id           bigserial PRIMARY KEY,
  instance_id  uuid NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  rule         text NOT NULL,                     -- reguła albo 'test'
  at           timestamptz NOT NULL,
  value        integer,                           -- mg/dL / minuty / % – co pokazać w historii
  telegram     boolean NOT NULL,
  email        boolean NOT NULL,
  status       text NOT NULL CHECK (status IN ('queued', 'sent', 'partial', 'failed', 'skipped')),
  delivered    text,                              -- „Kamil, Ola · Telegram; e-mail”
  acked_at     timestamptz,
  acked_by     text,
  sent_at      timestamptz
);
CREATE INDEX IF NOT EXISTS alert_log_instance_idx ON alert_log (instance_id, at DESC);
CREATE INDEX IF NOT EXISTS alert_log_queued_idx ON alert_log (id) WHERE status = 'queued';
