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

`POST /v1/me/renew` dla subskrypcji cyklicznej zakończonej u dostawcy (AUD-013, `providerSubscriptionEnded`): metoda musi odnawiać automatycznie w walucie planu (karta, SEPA, PayPal, BLIK przy `BLIK_RECURRING_ENABLED`); metoda płatna jednorazowo (BLIK bez odnawiania, P24) ⇒ 422 `method_not_available` (pole `method`), bo zmieniłaby tryb rozliczeń.

## Baza i webhooki

`subscriptions.payment_method` i `payments.method` to zwykły `text` – bez CHECK, więc nowe metody nie wymagają migracji (migracja 005 nie jest potrzebna). Webhooki: `recurring` ⇒ `invoice.paid` / `invoice.payment_failed` (jak karta), `manual_renewal` ⇒ `payment_intent.succeeded` z metadanymi `gh_*` (jak BLIK). Fake Stripe (`FakePaymentProvider`, `StripeFixtures.paymentIntentSucceeded({ method })`) odtwarza tylko te wzorce – nie udaje zachowania prawdziwego Stripe (asynchroniczne potwierdzenia SEPA, spory, zwroty).

## Zawieszenie przez admina a pobieranie opłat

Decyzja właściciela z 9.10.2026 (R2B-1): nie pobieramy opłat za usługę, którą sami zablokowaliśmy.

| Tryb | Zawieszenie (`POST /v1/admin/subscriptions/{id}/suspend`) | Wznowienie (`…/unsuspend`, `…/resume`) |
|---|---|---|
| `recurring` z subskrypcją u dostawcy (karta, SEPA, PayPal, BLIK przy `BLIK_RECURRING_ENABLED`) | zlecenie `pause` w kolejce `provider_cancellations` (powód `admin_suspend`), Stripe `pause_collection: { behavior: 'void' }`: faktury z czasu zawieszenia są unieważniane, subskrypcja trwa | zlecenie `resume` (powód `admin_resume`), tylko gdy pobieranie wstrzymało to zawieszenie; kolejna faktura w zwykłym terminie, unieważnione nie są pobierane wstecz |
| `manual_renewal` (BLIK, P24) i okres próbny | bez zlecenia: nic nie jest pobierane automatycznie | bez zlecenia |

Wpłata, która mimo to dojdzie (faktura była już w drodze: wystawiona przed wstrzymaniem, np. zaległa przy `past_due`), jest zapisywana, nie wznawia konta i trafia do „Do zwrotu” (`docs/WEBHOOKS.md`). Czy Stripe ponawia płatność faktury wystawionej przed wstrzymaniem, nie sprawdzono na koncie testowym; obsługa wpłaty jest ta sama w obu przypadkach. Pobierania wstrzymanego z innego powodu (nieudane zakładanie) wznowienie przez admina nie zdejmuje. Anulowanie (RODO, purge) wygrywa ze wstrzymaniem. Szczegóły: `docs/STATE-MACHINE.md` (reguła 6).

## Dane do faktury (firma, NIP)

Dane nabywcy zbiera Stripe, nie my. W Checkout subskrypcji kartą jest pole „Kupuję jako firma” (`tax_id_collection`), a nazwa firmy i adres zapisują się w kliencie Stripe (`customer_update.name` i `address` = `auto`; klient jest już założony, więc bez `name` Stripe odrzuca sesję) i trafiają na fakturę. U nas nie ma kopii tych danych: mniej danych osobowych do ochrony i kasowania. BLIK, P24 i SEPA nie mają tego pola (to płatności konsumenckie). Ekran „Plan i faktury” mówi klientowi, jak to zrobić. Faktura już wystawiona w Stripe się nie zmienia; zmianę danych na kolejnych fakturach klient zgłasza do wsparcia albo robi sam w portalu płatności, jeśli właściciel włączy w Stripe (Ustawienia, Billing, Portal klienta) sekcję z informacjami o kliencie (nazwa, adres, numery podatkowe).

Niezweryfikowane: zachowanie pola na prawdziwej stronie Checkout. Sprawdziły je tylko test parametrów (`stripe-checkout-params.test.ts`) i schemat przypiętej wersji API (stripe-mock). Przed produkcją zrób próbny zakup kartą testową na stagingu: zaznacz „Kupuję jako firma”, wpisz NIP i adres, sprawdź fakturę. Faktury Stripe nie są fakturami z KSeF: jeśli sprzedajemy firmom w Polsce, ustal z księgową, czy potrzebny jest zewnętrzny system fakturowania podłączony do KSeF (dane nabywcy da się pobrać ze Stripe).

## Niezweryfikowane

Sprawdzone na koncie testowym Stripe 2026-10-03 (lokalnie przez `stripe listen`: karta, BLIK, P24, SEPA, PayPal, BLIK recurring w piaskownicy): metoda niezgodna z walutą albo trybem daje w sesji Checkout **400 całej sesji** (nie znika z listy), dlatego API odrzuca ją wcześniej (`422 currency_not_supported_for_method`), a `StripePaymentProvider` wysyła tylko metodę zgodną z `methodSupports` (`src/ports.ts`: BLIK tylko PLN, SEPA tylko EUR, P24 tylko jednorazowo). Metoda wyłączona w Dashboardzie też daje 400; API odpowiada wtedy `502 payment_provider_error`. SEPA rozliczane jest później: sesja kończy się `payment_status=unpaid`, wpłatę potwierdza `invoice.paid` po kilkunastu sekundach (w trybie live dni).

**Zamówienie z wpłatą w drodze (AUD-004).** Sesja zakończona `unpaid` nie przypina subskrypcji (`provider_sub_id`), ale zamówienie (`pending_payment`) zapisuje `payment_pending_at` (czas zakończenia sesji) i `pending_provider_sub_id` (subskrypcja Stripe utworzona przez sesję). Takie zamówienie nie wygasa po `CHECKOUT_TTL_HOURS`, tylko po `PENDING_PAYMENT_MAX_DAYS` (domyślnie 14, min. 1) od zakończenia sesji; `invoice.paid` w tym czasie uruchamia instancję jak zwykle. Nieudana pierwsza faktura (`invoice.payment_failed` z `billing_reason=subscription_create` dla tej subskrypcji) zeruje `payment_pending_at`, więc działa zwykły TTL. TTL zamówienia liczy się od ostatniej sesji Checkout (`checkout_session_at`, ponowione zamówienie nie wygasa w trakcie płacenia), a sama sesja zamówienia ma `expires_at` godzinę przed TTL (Stripe: 30 min – 24 h). Wygaśnięcie zamówienia (`CHECKOUT_EXPIRED`) po commicie zamyka sesję u dostawcy (`checkout.sessions.expire`; błąd ⇒ audyt `checkout.expire_failed`), a anulowanie subskrypcji u dostawcy – przypiętej albo oczekującej – zapisuje w trwałej kolejce zleceń (PR-14, `docs/ORCHESTRATOR.md`): ponawiane do skutku, po 5 nieudanych próbach audyt `subscription.provider_cancel_failed`; audyt `checkout.expired`.
