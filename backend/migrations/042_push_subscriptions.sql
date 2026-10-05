-- Powiadomienia push w przeglądarce (Web Push): subskrypcje urządzeń konta. Pierwsze kroki › „Zainstaluj aplikację” jest gotowe,
-- gdy konto ma choć jedną subskrypcję (P3). Wysyłka alarmów tym kanałem to osobne zadanie (klucze VAPID: PUSH_VAPID_PUBLIC_KEY,
-- PUSH_VAPID_PRIVATE_KEY, PUSH_VAPID_SUBJECT); tu zapisujemy tylko to, co odda przeglądarka (endpoint i klucze szyfrowania).
-- endpoint jest unikalny globalnie (jedna przeglądarka = jedna subskrypcja); ponowna rejestracja z innego konta przepisuje właściciela.
-- Bez danych zdrowotnych ani osobowych poza account_id i etykietą urządzenia podaną przez klienta (user_agent, do 80 znaków). Znika razem z kontem.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE,
  p256dh        text NOT NULL,
  auth          text NOT NULL,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_subscriptions_account_idx ON push_subscriptions (account_id);

-- down:
-- DROP TABLE IF EXISTS push_subscriptions;
