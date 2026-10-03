# Metody płatności

Źródło prawdy w kodzie: `src/ports.ts` (`PAYMENT_METHODS`), `src/config.ts` (`PAYMENT_METHODS`, `parsePaymentMethods`), `src/services/payment-methods.ts`. Publicznie: `GET /v1/payment-methods` (opcjonalnie `?currency=PLN`) i `GET /v1/billing/capabilities`.

## Tryby i waluty

| Metoda | Waluty | Tryb | Uwagi |
|---|---|---|---|
| `card` (w tym Apple Pay / Google Pay – to nadal `card` w Stripe) | EUR, PLN (waluty aktywnych planów) | `recurring` | portfele wymagają konfiguracji domeny/wallet na koncie Stripe – poza backendem |
| `paypal` | EUR, PLN | `recurring` | **do weryfikacji na Stripe test** (dostępność PayPal recurring na koncie); domyślnie wyłączony (`PAYPAL_ENABLED=true` albo wpis w `PAYMENT_METHODS`); można wymusić `paypal:manual_renewal` |
| `blik` | tylko PLN | `manual_renewal`, dopóki `BLIK_RECURRING_ENABLED=false` | `recurring` tylko po włączeniu flagi (API Stripe w preview) |
| `p24` (Przelewy24) | tylko PLN | `manual_renewal` | płatność jednorazowa + przypomnienia (`REMINDER_DAYS`), odnowienie `POST /v1/me/renew` |
| `sepa_debit` | tylko EUR | `recurring` | **do weryfikacji na Stripe test**; polecenie zapłaty rozlicza się z opóźnieniem – aktywacja po `invoice.paid` |

`manual_renewal` = jednorazowa płatność (Stripe Checkout, `mode=payment`), `recurring` = subskrypcja Stripe (`mode=subscription`, wymaga `stripe_price_id` planu).

## Konfiguracja

- `PAYMENT_METHODS` – lista rozdzielona przecinkami, domyślnie `card,blik,p24,sepa_debit`. Wpis może mieć postać `metoda:tryb` (`recurring`/`manual_renewal`), ale tryb `blik` (flaga `BLIK_RECURRING_ENABLED`) i `p24` (zawsze `manual_renewal`) nie jest tu konfigurowalny. Nieznana metoda/tryb ⇒ błąd przy starcie procesu.
- `PAYPAL_ENABLED=true` – dopisuje `paypal` do listy (zgodność wsteczna).
- `BLIK_RECURRING_ENABLED` – patrz wyżej.
- Waluty pochodzą z aktywnych planów (`plans.currency`) przecięte z ograniczeniem metody (BLIK/P24: PLN, SEPA: EUR). Metoda bez żadnej aktywnej waluty nie pojawia się na liście.

## Walidacja

`POST /v1/checkout` i `POST /v1/me/renew`: metoda spoza enuma ⇒ 422 `validation_error`; metoda poza listą z configu ⇒ 422 `method_not_available`; waluta planu niedozwolona dla metody ⇒ 422 `currency_not_supported_for_method` (pola `method`, `currency`, `allowedCurrencies`).

## Baza i webhooki

`subscriptions.payment_method` i `payments.method` to zwykły `text` – bez CHECK, więc nowe metody nie wymagają migracji (migracja 005 nie jest potrzebna). Webhooki: `recurring` ⇒ `invoice.paid` / `invoice.payment_failed` (jak karta), `manual_renewal` ⇒ `payment_intent.succeeded` z metadanymi `gh_*` (jak BLIK). Fake Stripe (`FakePaymentProvider`, `StripeFixtures.paymentIntentSucceeded({ method })`) odtwarza tylko te wzorce – nie udaje zachowania prawdziwego Stripe (asynchroniczne potwierdzenia SEPA, spory, zwroty).

## Niezweryfikowane

Żadna z nowych metod nie była uruchamiana na prawdziwym Stripe (nawet test mode): `StripePaymentProvider` ustawia tylko `allowed_payment_method_types` (od API `2026-09-30.endive` zamiast `payment_method_types`: metoda wyłączona w Dashboardzie albo niezgodna z walutą/kwotą nie daje błędu, tylko znika z Checkout). Do sprawdzenia: PayPal recurring, SEPA Debit (mandat, opóźnione rozliczenie), P24 w `mode=payment`, wymagane ustawienia konta, a także czy plany mają `stripe_price_id` w obu walutach.
