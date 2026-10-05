-- Pierwsze kroki (lista startowa konta): ukrycie listy, chwila ukończenia, pominięte kroki opcjonalne i zgłoszenie
-- instalacji aplikacji (przeglądarka otworzyła GlucareHub w trybie standalone).
-- Sam postęp kroków NIE jest tu zapisywany: serwer wylicza go z prawdziwych danych (osoby, odczyty, reguły alarmów,
-- odbiorcy Telegrama), więc jest taki sam na każdym urządzeniu i nie da się go „odhaczyć” ręcznie.
-- Jeden wiersz na konto, tworzony dopiero przy pierwszej zmianie. Brak wiersza = lista widoczna, nic nie pominięto.
-- dismissed_at: właściciel ukrył listę (NULL = widoczna). Przywrócenie czyści też completed_at, żeby licznik 3 dni ruszył od nowa.
-- completed_at: pierwszy odczyt stanu „wszystko gotowe”; 3 dni później pigułka znika z menu i nie wraca.
-- done_seen_at: właściciel potwierdził jednorazowy komunikat „wszystko gotowe” (potem się już nie pokazuje; przywrócenie listy czyści).
-- skipped: klucze pominiętych kroków opcjonalnych (second_caregiver, app), tablica JSON.
CREATE TABLE IF NOT EXISTS onboarding_state (
  account_id        uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  dismissed_at      timestamptz,
  completed_at      timestamptz,
  done_seen_at      timestamptz,
  skipped           jsonb NOT NULL DEFAULT '[]'::jsonb,
  app_installed_at  timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT onboarding_skipped_is_array CHECK (jsonb_typeof(skipped) = 'array')
);

-- down:
-- DROP TABLE IF EXISTS onboarding_state;
