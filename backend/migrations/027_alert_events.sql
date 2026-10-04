-- Oś zdarzeń alarmu. alert_log trzyma tylko ostatni stan (acked_by / undone_by),
-- więc Zajmuję się → Cofnij → Zajmuję się gubi wcześniejsze kroki.
-- Imię aktora jak w alert_log.acked_by (tekst z Telegrama), nie user_id konta:
-- przycisk klika odbiorca czatu, który nie musi mieć konta.
-- `delivered`: kto dostał alarm i którym kanałem (telegram | email). channel jest
-- wtedy wymagany; przy ack / undo / snooze zostaje NULL.
CREATE TABLE IF NOT EXISTS alert_events (
  id          bigserial PRIMARY KEY,
  alert_id    bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('ack', 'undo', 'snooze', 'delivered')),
  actor_name  text NOT NULL,
  channel     text,
  at          timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (action = 'delivered' AND channel IN ('telegram', 'email'))
    OR (action <> 'delivered' AND channel IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS alert_events_alert_at_idx ON alert_events (alert_id, at);

-- down:
-- DROP TABLE IF EXISTS alert_events;
