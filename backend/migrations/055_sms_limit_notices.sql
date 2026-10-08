-- 055_sms_limit_notices.sql
-- PR-12 (AUD-073, decyzja właściciela 8.10.2026): po wyczerpaniu miesięcznego limitu SMS planu właściciel konta dostaje JEDNO powiadomienie
-- bezpłatnym kanałem (Telegram, push albo e-mail). Wiersz (konto, miesiąc limitu = pierwszy dzień miesiąca UTC, jak smsUsage) zakłada tylko
-- pierwszy pominięty SMS w miesiącu (PRIMARY KEY + ON CONFLICT DO NOTHING), więc drugi proces ani następny pominięty SMS go nie powtórzą.
-- Bez danych osobowych: tylko id konta i miesiąc; znika z kontem.
CREATE TABLE IF NOT EXISTS sms_limit_notices (
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  period      date NOT NULL,
  at          timestamptz NOT NULL,
  PRIMARY KEY (account_id, period)
);

-- down:
-- DROP TABLE IF EXISTS sms_limit_notices;
