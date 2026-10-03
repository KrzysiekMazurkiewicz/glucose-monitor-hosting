-- Powiadomienia: wiadomość „koniec alarmu” (rule = 'resolved') pamięta, którego alarmu dotyczy.
ALTER TABLE alert_log ADD COLUMN IF NOT EXISTS of_rule text;
