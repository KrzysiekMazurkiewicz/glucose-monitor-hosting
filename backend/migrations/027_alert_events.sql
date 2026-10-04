-- Oś zdarzeń alarmu. alert_log trzyma tylko ostatni stan (acked_by / undone_by),
-- więc Zajmuję się → Cofnij → Zajmuję się gubi wcześniejsze kroki.
-- Imię aktora jak w alert_log.acked_by (tekst z Telegrama), nie user_id konta:
-- przycisk klika odbiorca czatu, który nie musi mieć konta.
CREATE TABLE IF NOT EXISTS alert_events (
  id          bigserial PRIMARY KEY,
  alert_id    bigint NOT NULL REFERENCES alert_log(id) ON DELETE CASCADE,
  action      text NOT NULL CHECK (action IN ('ack', 'undo', 'snooze')),
  actor_name  text NOT NULL,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS alert_events_alert_at_idx ON alert_events (alert_id, at);

-- down:
-- DROP TABLE IF EXISTS alert_events;
