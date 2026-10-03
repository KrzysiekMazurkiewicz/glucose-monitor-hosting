# Metody płatności

Źródło prawdy w kodzie: `src/ports.ts` (`PAYMENT_METHODS`), `src/config.ts` (`PAYMENT_METHODS`, `parsePaymentMethods`), `src/services/payment-methods.ts`. Publicznie: `GET /v1/payment-methods` (opcjonalnie `?currency=PLN`) i `GET /v1/billing/capabilities`.

## Tryby i waluty

| Metoda | Waluty | Tryb | Uwagi |
|---|---|---|---|
| `card` (w tym Apple Pay / Google Pay – to nadal `card` w Stripe) | EUR, PLN (waluty aktywnych planów) | `recurring` | portfele wymagają konfiguracji domeny/wallet na koncie Stripe – poza backendem |
| `paypal` | EUR, PLN | `recurring` | sprawdzone w piaskownicy Stripe (2026-10-03); na koncie live wymaga aktywacji PayPal; domyślnie wyłączony (`PAYPAL_ENABLED=true` albo wpis w `PAYMENT_METHODS`); można wymusić `paypal:manual_renewal` |
| `blik` | tylko PLN | `manual_renewal`, dopóki `BLIK_RECURRING_ENABLED=false` | `recurring` tylko po włączeniu flagi (API Stripe w preview) |
| `p24` (Przelewy24) | tylko PLN | `manual_renewal` | płatność jednorazowa + przypomnienia (`REMINDER_DAYS`), odnowienie `POST /v1/me/renew` |
| `sepa_debit` | tylko EUR | `recurring` | sprawdzone w piaskownicy Stripe (2026-10-03); polecenie zapłaty rozlicza się z opóźnieniem – aktywacja po `invoice.paid` (sesja kończy się `unpaid`) |

`manual_renewal` = jednorazowa płatność (Stripe Checkout, `mode=payment`), `recurring` = subskrypcja Stripe (`mode=subscription`; cena z `plan_prices.stripe_price_id`, a bez niej `price_data`).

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

Sprawdzone na koncie testowym Stripe 2026-10-03 (lokalnie przez `stripe listen`: karta, BLIK, P24, SEPA, PayPal, BLIK recurring w piaskownicy): metoda niezgodna z walutą albo trybem daje w sesji Checkout **400 całej sesji** (nie znika z listy), dlatego API odrzuca ją wcześniej (`422 currency_not_supported_for_method`), a `StripePaymentProvider` wysyła tylko metodę zgodną z `methodSupports` (`src/ports.ts`: BLIK tylko PLN, SEPA tylko EUR, P24 tylko jednorazowo). Metoda wyłączona w Dashboardzie też daje 400; API odpowiada wtedy `502 payment_provider_error`. SEPA rozliczane jest później: sesja kończy się `payment_status=unpaid`, wpłatę potwierdza `invoice.paid` po kilkunastu sekundach (w trybie live dni).
