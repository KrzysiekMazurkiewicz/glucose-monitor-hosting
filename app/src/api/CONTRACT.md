# GlucareHub – kontrakt API frontu (zestawiony z `backend/openapi.yaml`)

Stan: **2026-10-01** (sesja w cookie + CSRF, `suspendedAt`/`dataDeletionAt`, `GET /payment-methods` – `backend/CONTRACT-DIFF.md` §6.6; wcześniej:  `currencies` w capabilities, 422 `currency_not_supported_for_method`, `required` w `Me`, logout admina, zakresy `instanceSettings`). Źródło prawdy po stronie backendu: `/workspace/ns-hosting/backend/openapi.yaml` (+ `docs/WEBHOOKS.md`, `docs/STATE-MACHINE.md`).
Po stronie frontu: `src/api/types.ts` (DTO = kształty z openapi), `src/api/ports.ts` (interfejs `GlucoApi`), `src/api/http.ts` (jedyne miejsce znające URL-e), `src/api/mock/*` (zwraca **te same kształty i kody błędów**).
Backend nie był zmieniany. Wszystko poniżej dotyczy frontu; to, co wymaga zmiany po stronie backendu, jest w §8.

Przełączniki (`.env*`):

| Zmienna | Domyślnie | Znaczenie |
|---|---|---|
| `VITE_API_MODE` | `mock` | `mock` \| `http` |
| `VITE_API_BASE_URL` | `` (ten sam origin); build produkcyjny bez zmiennej: `https://api.glucarehub.com` | **Origin** backendu bez `/v1` – prefiks `/v1` dokleja adapter. Pusty string zostaje pusty (staging, ten sam origin) |
| `VITE_CSRF_COOKIE` / `VITE_CSRF_HEADER` | `gh_csrf` / `X-CSRF-Token` | nazwa czytelnego dla JS ciasteczka CSRF i nagłówka (double submit). **`VITE_AUTH_MODE` już nie istnieje** – front zawsze używa sesji w cookie `gh_session` (httpOnly) |
| `VITE_CONFIRM_TIMEOUT_MS` | `60000` | po tym czasie ekran powrotu ze Stripe pokazuje „potwierdzenie może potrwać” + „Odśwież” |
| `VITE_POLL_MS` | `1200` | baza backoffu (opóźnienie = `POLL_MS·2^n`, max `8·POLL_MS`) |
| `VITE_MOCK_*` | | tylko mock: `LATENCY_MS`, `STEP_MS`, `CONFIRM_MS` (opóźnienie webhooka Stripe), `BLIK_RECURRING` |

## 0. Sesja w cookie i CSRF (zamyka dawne §8.1 i zgłoszenie §10.5)

Zgodnie z `openapi.yaml` i `CONTRACT-DIFF.md` §6.6:

- **Cookie.** `gh_session` (httpOnly, ustawia backend) = sesja; `gh_csrf` (czytelne dla JS) = token CSRF. Każde żądanie idzie z `credentials: 'include'`. **Front nie przechowuje żadnego tokenu sesji** (ani w `localStorage`, ani w `sessionStorage`, ani w pamięci); przy starcie usuwa stary klucz `gh-session-token`.
- **Token CSRF.** `GET /v1/auth/csrf` → `{csrfToken}`. Front woła to (a) przy starcie (`initSession` w `AuthContext`), (b) po logowaniu/rejestracji/magic linku/logowaniu admina, (c) leniwie przed pierwszą mutacją, gdy tokenu nie ma, (d) po 401 i po 403 `csrf_invalid`. Równoległe wywołania dzielą jedno żądanie (jeden inflight).
- **Mutacje.** `POST/PUT/PATCH/DELETE` poza publicznymi (`/signup`, `/auth/login`, `/auth/magic-link`, `/auth/magic-link/verify`, `/admin/login`, `/waitlist`) niosą `X-CSRF-Token` = cookie `gh_csrf` (gdy JS go nie widzi, np. API na innym hoście – token z body `GET /auth/csrf`). `Idempotency-Key` bez zmian.
- **403 `csrf_invalid`** → odświeżenie tokenu i **jedna** ponowna próba z tym samym `Idempotency-Key` i body. Drugi 403 trafia do UI (`problem_csrf_invalid`), **bez pętli**.
- **401** (`invalid_token`; dla Bearera `unauthorized` – front traktuje oba jako utratę sesji) na wywołaniu uwierzytelnionym → zdarzenie „sesja wygasła” (`lib/sessionEvents.ts`; tylko gdy front wiedział o sesji) → `AuthContext` ustawia „wylogowany”, `Dashboard`/`ProvisionPage` przechodzą na `/login` z banerem (`login_expired_*`, `data-testid=session-expired`), w tle pobierany jest nowy token CSRF. Nieudane logowanie, martwy magic link i logout to nie „wygaśnięcie sesji”.
- **Odpowiedź logowania.** `{tokenType, expiresAt, token?}`. `token` (tylko przy `SESSION_BEARER_ENABLED=true`, przejściowo) jest **ignorowany** – nie jest zapisywany, zwracany ani wysyłany jako `Authorization`. Typy: `SessionTokenDto` (token opcjonalny), `SessionInfoDto` (bez tokenu).
- **Wymaganie wdrożeniowe.** Front i API muszą być same-site (np. `app.glucarehub.com` + `api.glucarehub.com`); `CORS_ORIGIN` = dokładny origin frontu (CORS z `credentials`). Smoke zbudowany z `VITE_AUTH_MODE=bearer` nie ma już sensu (zmienna jest ignorowana).
- **Mock** (`?mock=csrf-stale`, `csrf-broken`, `session-expired`) odtwarza te przypadki; liczniki `csrfFetches`, `csrfRejections`, `sessionRejections` w `gh-mock-db-v3`.

## 1. Mapowanie front ↔ openapi (wszystko pod `/v1`)

| Metoda portu | Backend | Uwagi |
|---|---|---|
| `getPlans` | `GET /plans` → `{suggestedCurrency, items}` | jeden moduł (`trial`/`standard`/`plus`); `prices[interval][currency] = {priceMinor, purchasable}`; `suggestedCurrency` to podpowiedź (camelCase jak w openapi): stosuje ją kreator zamówienia, a blok cen strony głównej bierze walutę rynku strony (`market.currency`, np. /pl → PLN), dopóki klient sam nie wybierze waluty. Komórka `purchasable:false` jest w cenniku, ale nie do kupienia. Checkout/upgrade takiej komórki → 422 `price_not_purchasable`. Plus + `month` → 422 `plus_yearly_only`. Front nie interpretuje `CF-IPCountry`. |
| `getStatus` | `GET /status` | pojemność (`capacity{total,taken,free}`); **nie ma `/capacity`** |
| `getSystemVersion` | `GET /version` | publiczne, bez sesji i bez CSRF. `{version, commit, builtAt, env}`. `version` to semver. `commit` to 7–12 znaków hex albo `unknown`. `builtAt` to ISO 8601 albo `null` (puste `APP_BUILT_AT`). `env` to krótka etykieta `NODE_ENV` albo `unknown`. `Cache-Control: no-store`. Front trzyma odpowiedź w pamięci na czas wizyty (sidebar, ustawienia, stopka) |
| `getPaymentMethods` | `GET /payment-methods[?currency=EUR]` → `{items:[{method,currencies,recurring,manualRenewal}]}` (publiczne) | **źródło listy metod w kreatorze i `PayDialog`** (§4): `card, blik, paypal, p24, sepa_debit`; `recurring`/`manualRenewal` = tryb odnowienia (dla `?currency=` – dla tej waluty) |
| `initSession` | `GET /auth/csrf` → `{csrfToken}` | §0 |
| `getPaymentCapabilities` | `GET /billing/capabilities` → `{reminderDays,…}` | front używa już tylko `reminderDays` (metody → `getPaymentMethods`) |
| `checkSubdomain` | `GET /subdomain/{name}/available` | `reason`: `taken\|reserved\|too_short\|too_long\|invalid_chars\|invalid_edges` |
| `getCountryHint` | `GET /country/hint` → `{country,source}` (publiczne, `no-store`, bez zapisu) | **nowe (RL2).** Podpowiedź kraju do pola „Kraj” w kroku 1: `source` = `ip` (`CF-IPCountry`) albo `language` (region z `Accept-Language`), `country: null` = brak podpowiedzi. Front nie widzi nagłówka `CF-IPCountry`, więc pyta backend; kraj zapisuje się tylko z deklaracji użytkownika. Tę samą trasę czyta powłoka strony publicznej (P1, `<MarketHint />`) dla rynku strony głównej i stopki: raz na wizytę, odpowiedź w pamięci i w `sessionStorage` (`gh-country-hint`) do 5 minut; brak odpowiedzi = brak podpowiedzi, bez błędu w UI (`CONTRACT-DIFF` §6.37) |
| `setCountry` | `PUT /me/country` `{country}` → 200 `{country}` (znormalizowany; wymaga sesji klienta i CSRF) | **nowe (QA RL2).** Kreator woła je, gdy klient poprawia kraj po założeniu konta w kreatorze: serwer pozwala do czasu pierwszej osoby, potem 409 `country_locked`; 409 `region_not_open` dla US i CA; 422 `validation_error` na `country`. Błąd pokazuje pole „Kraj”, a przy utraconej sesji kreator zakłada konto od nowa z nowym krajem |
| `joinWaitlist` | `POST /waitlist` → 202 `{position}` | opcjonalne `country` (popyt per kraj; USA i Kanada trafiają tu po 409 `region_not_open`) |
| `signup` | `POST /signup` → 201 `{accountId,session}` | zgody `{terms,privacy,healthData,termsVersion}`; opcjonalne `country` (ISO 3166-1 alfa-2, kreator zawsze je wysyła); kraj z regionu, który jeszcze nie przyjmuje osób (US, CA) → 409 `region_not_open` (`country`, `region`), konto nie powstaje |
| `login` | `POST /auth/login` → `{session}` (cookie; `token` ignorowany) | **tylko klient**; dla konta admina backend zawsze 401 `invalid_credentials` |
| `adminLogin` | `POST /admin/login` `{email,password,totp}` → `{session}` | **nowe**, §3. Sesja 2 h z claimem `otp` |
| `requestMagicLink` | `POST /auth/magic-link` → 202 | |
| `verifyMagicLink` | `POST /auth/magic-link/verify` `{token}` → 200 `{session}` | §7 |
| `logout` | `POST /auth/logout` → 204 | **klient i admin** (także sesja admina bez 2FA); podnosi `token_version` → unieważnia WSZYSTKIE tokeny konta. 401 (token już martwy) adapter traktuje jako sukces; token lokalny czyszczony zawsze, inne błędy (5xx, sieć) są zgłaszane. Panel admina: przycisk „Wyloguj” (`admin-signout`) → logout → `/admin/login`. **Komunikaty UI mówią wprost, że to wylogowanie ze wszystkich urządzeń** (klucze `a_signout_*`, `signout_done|failed|hint`; tooltip `title` na przyciskach „Wyloguj” w nagłówku i panelu admina) |
| `getSession` / `getMe` | `GET /me` | `required: [id,email,role,locale,timezone,country,createdAt,status,subscription,instance,instances,suspendedAt,dataDeletionAt]` – wszystkie klucze ZAWSZE obecne; `country` = kraj konta (ISO alfa-2) albo `null` (konta sprzed pola; `SessionDto.country` bierze się stąd); `instances` = wszystkie instancje konta `[{subscription,instance}]` od najstarszej, a `subscription`/`instance` = instancja główna (najnowsza nieczekająca na płatność); `suspendedAt`/`dataDeletionAt` = ISO albo `null` (§4a); `status`/`subscription`/`instance` mogą być `null` (konto bez subskrypcji, admin z 2FA); **nowe (RL3):** `instance.regionFeatures` (`{ aaps_build: boolean }`, w `instances[]` też) mówi, co oferuje region danych TEJ osoby; `false` = brak wiersza menu i ekranu AAPS (bez „ulepsz plan”), a trasy `/v1/me/aaps*` dają 403 `feature_not_in_region`; brak pola albo flagi = oferowane (starszy backend nic nie bramkuje) |
| `getSubscription` | `GET /me/subscription?subscriptionId=` | zawsze zawiera `suspensionReason`; bez `subscriptionId` = instancja główna, cudze id → 404 |
| `checkout` | `POST /checkout` + **Idempotency-Key** | wysyła `planId, subdomain, apiSecret, method, settings{units,timezone,language}` **oraz `instanceSettings`** (§5) i `country` (zapisywany tylko na koncie bez kraju; 409 `region_not_open` dla US i CA, kreator wtedy pokazuje listę oczekujących). Płatny: 201 + `payment.checkoutUrl` → **jeden redirect** do Stripe; darmowy: 202/201 z `checkoutUrl:null`. Powtórka z tym samym kluczem → ta sama odpowiedź + nagłówek `Idempotent-Replayed: true`. Zalogowany klient zamawia tym samym kolejną instancję (kreator pomija krok konta i `signup`); 409 `instance_limit_reached` (`limit`), 409 `outstanding_payment` (inna instancja czeka na opłatę) |
| `renew` | `POST /me/renew?subscriptionId=` + **Idempotency-Key** | body `{method: card\|blik\|paypal\|p24\|sepa_debit}` (domyślnie `blik`); tylko `billingMode=manual_renewal`; 409 `suspended_by_admin`; 422 `method_not_available` i 422 `currency_not_supported_for_method` (§4) |
| `cancelSubscription` / `resumeSubscription` | `POST /me/cancel`, `POST /me/resume` (`?subscriptionId=`) | |
| `deleteAccount` | `DELETE /me` `{confirm:'DELETE'}` → 202 | usunięcie zaplanowane (okno RODO) – wszystkich instancji konta |
| `restartInstance` | `POST /me/instance/restart?subscriptionId=` → 202 | |
| `getBackups` | `GET /me/backups?subscriptionId=` | tylko metadane |
| `upgrade` | `POST /me/upgrade?subscriptionId=` | okres próbny → płatny plan (Idempotency-Key); plan zmienia webhook wpłaty |
| `listPayments` | `GET /me/payments` | historia płatności |
| `getGlucose` | `GET /me/glucose` | skróty glukozy instancji (zbiera orchestrator co minutę) |

Wiele instancji na koncie: wszystkie wywołania `/me/*` dotyczące instancji przyjmują opcjonalne `subscriptionId` (porty: ostatni argument albo pole w `CallOptions`). Panel wybiera instancję parametrem `?i=<subscriptionId>` i pokazuje przełącznik, gdy instancji jest więcej niż jedna; „Dodaj kolejnego Nightscouta” → `/order/1?new=1` (czysty szkic kreatora). Przed przekierowaniem do Stripe front zapamiętuje `subscriptionId` (sessionStorage `gh-pending-payment`), żeby strona potwierdzenia odpytywała właściwą instancję.
| `listAdminCustomerPage` | `GET /admin/accounts?q&status&region&subscriptionId&limit&offset` → `{items, total, counts, regions}` | jedna strona: `limit`/`offset` liczą KONTA (osoba = subskrypcja, wierszy bywa więcej), `total` i sumy (`counts` per stan, `regions` per region) liczy serwer jako `count(DISTINCT account_id)` po wszystkich stronach; szukanie i filtry robi serwer (PR-20, backend `CONTRACT-DIFF.md` §6.62) |
| `listAdminCustomers` | `GET /admin/accounts` → `{items}` | WSZYSTKIE pasujące wiersze (strony po 200 kont czytane po kolei): CSV, zwroty, „Wymaga uwagi”, wybór klienta przy przyznawaniu dostępu. Wiersz tabeli + `unrefundedPayments`, `paidWhileAdminSuspended` (**boolean**, nie tablica); `peopleInAccount` = osoby całego konta; `country` = kraj konta (`items[].country`, ISO alfa-2 albo `null`); `mrr/instanceState` = `null` |
| `suspendCustomer` / `resumeCustomer` | `POST /admin/subscriptions/{id}/suspend`, `/unsuspend` (zawieszenie admina) albo `/resume` (płatność), z wymaganym ciałem `{ reason }` (3–500 znaków po przycięciu, do audytu; bez niego 422 `validation_error`); `suspend` odpowiada `{ id, status, deleteAfter }` | 409 `transition_not_allowed` np. dla `pending_payment`. UI: okno ze skutkami i polem powodu (PR-21, backend `CONTRACT-DIFF.md` §6.63) |
| `getAdminClientImpact` | `GET /admin/clients/{subscriptionId}/impact` → `{ people[], suspend, resume, removePerson }` | skutki akcji karty klienta liczone przez serwer przy otwarciu okna: osoby całego konta, termin usunięcia po zawieszeniu, okno usunięcia osoby |
| `deleteCustomerPerson` | `POST /admin/clients/{subscriptionId}/delete-person` `{ confirmEmail }` → 202 `{ subscriptionId, accountId, deleteAfter, peopleLeft }` | „Usuń tylko tę osobę”: ścieżka usuwania osoby przez klienta (okno RODO, mail do klienta), pozostałe osoby zostają; tylko właściciel panelu (403 `forbidden`), 422 `confirm_mismatch` |
| `getAdminWebhookReview` / `resolveAdminWebhook` | `GET /admin/webhooks/{id}/review` → `{ customer, received, expected[], reason, … }`; `POST /admin/webhooks/{id}/resolve` → `{ id, status, resolution, lastError }` | okno „Zatwierdź”; zatwierdzenie, które zostawia zdarzenie w `manual_review`, ma `resolution: null` (nic się nie zmieniło) |
| `deleteCustomerAccount` | `POST /admin/clients/{subscriptionId}/delete-account` `{ confirmEmail }` → 202 `{ accountId, result, deleteAfter, people }` | całe konto (każda osoba) przy najbliższym ticku orchestratora, bez maila do klienta; tylko właściciel panelu: 403 `forbidden` dla support / finance, 422 `confirm_mismatch`, 409 `account_not_deletable`, 404 `subscription_not_found`. UI: „Usuń konto” w karcie klienta (`adm-delete-account`), okno z przepisaniem e-maila (backend `CONTRACT-DIFF.md` §6.47) |
| `markPaymentRefunded` | `POST /admin/payments/{id}/mark-refunded` (bez body) → `{id,refundHandledAt,alreadyMarked}` | **nowe**, §3.3 |

Instancja w postępie wdrożenia: `ProvisionPage` odpytuje `GET /me` i wyprowadza kroki z `instance.provisioning.step`; osobnego endpointu nie ma.

## 2. Role i ekrany

- `role` z `GET /me` jest źródłem prawdy (`AuthContext.session.role`).
- **Admin** wchodzący na `/dashboard` jest przekierowany na `/admin` (bez żadnych wywołań `/me/*` – backend odpowiada na nie 403/404).
- **Klient** na `/admin` widzi ekran `admin-forbidden` (link do `/dashboard` i do `/admin/login`), **bez** danych panelu i bez wywołania `/admin/*`. Niezalogowany – ten sam ekran z linkiem do logowania admina.
- Admin bez 2FA (sesja bez claimu `otp`) → 403 `admin_2fa_required` → ekran `admin-2fa-required` z instrukcją (zalogować się przez `/admin/login`).
- Magic link po sukcesie: admin → `/admin`, klient → `/dashboard`.

## 3. Admin

### 3.1 Logowanie (`/admin/login`, link „Zaloguj jako administrator” na `/login`)
Jedna strona, jeden formularz: **e-mail + hasło + kod TOTP** (`^\d{6}$`; `inputMode=numeric`, `autocomplete=one-time-code`, tylko cyfry) → `POST /admin/login`.

| Odpowiedź | UI |
|---|---|
| 200 `{session}` | nowy token CSRF, `refresh()` (`/me`), `replace` → `/admin` |
| 401 `invalid_credentials` | komunikat bez wskazania, co było błędne; czyści i fokusuje hasło |
| 401 `totp_required` | „kod nieprawidłowy lub już użyty” (kod jest jednorazowy – anty-replay backendu); czyści i fokusuje pole kodu |
| 422 `validation_error` (`errors[].field=totp\|email\|password`) | komunikat przy polu |
| 429 `rate_limited` | osobny komunikat |

Kod TOTP nie jest zapamiętywany ani logowany. Sesja admina to cookie jak u klienta; **nie ma** step-upu 2FA per akcja (patrz §8).

### 3.2 Panel (`/admin`)
Tabela kont, KPI liczone z listy kont (brak metryk w backendzie, §6), sekcja „Płatności do zwrotu” (`data-testid=refunds`: kwota, waluta, data, konto), badge „Do zwrotu” (`refund-badge`) w wierszu konta i w nagłówku sekcji, filtr „Do zwrotu” (przycisk z `aria-pressed`).

### 3.3 Niezwrócone płatności
Płatność, która wpłynęła na subskrypcję zawieszoną przez admina, trafia do `AdminAccount.subscription.unrefundedPayments[{id,amountMinor,currency,receivedAt}]`; `paidWhileAdminSuspended` = tablica niepusta (**boolean**).
„Oznacz jako zwrócone” otwiera dialog potwierdzenia (`refund-dialog`: kwota, konto, informacja, że to **tylko zapis** – pieniądze zwraca się u operatora płatności). Potwierdzenie → `POST /admin/payments/{id}/mark-refunded`:

| Odpowiedź | UI |
|---|---|
| 200 `alreadyMarked:false` | komunikat sukcesu, płatność znika z listy, badge znika gdy lista pusta |
| 200 `alreadyMarked:true` | „już wcześniej oznaczona” (idempotentne, bez błędu) |
| 404 `payment_not_found` | komunikat w dialogu |
| 409 `payment_not_received_on_admin_suspended` | komunikat w dialogu |

Fokus wraca do przycisku otwierającego; po usunięciu ostatniej pozycji – na stan pusty `refunds-none`.

## 4. Metody płatności (`GET /payment-methods`), 422 `method_not_available` i 422 `currency_not_supported_for_method`

Kolejność walidacji backendu (checkout): **dostępność metody → semantyka `instanceSettings` → admin-suspended → plan (404) → waluta planu vs metoda (tylko cena > 0) → subdomena → pojemność**; renew: dostępność metody → subskrypcja → admin-suspended → `not_manual_renewal` (poza subskrypcją cykliczną zakończoną u dostawcy, `providerSubscriptionEnded`) → stan → `free_plan` → waluta → przy wznowieniu metoda odnawiana automatycznie (inaczej 422 `method_not_available`). Mock zachowuje tę kolejność.

Lista metod nie jest zaszyta: kreator (krok 4) i `PayDialog` wołają `GET /payment-methods?currency=<waluta planu>` (hook `usePaymentMethods(currency)`; odpowiedź jest otagowana walutą, więc po zmianie waluty stara lista nigdy nie jest pokazywana) oraz raz bez filtra (tylko by wyjaśnić, w jakich walutach działa brakująca metoda). `GET /billing/capabilities` służy już tylko do `reminderDays`.

| Miejsce | Zachowanie |
|---|---|
| Opcja metody | tytuł + oznaczenie słowem i ikoną (nie samym kolorem): „Odnawia się automatycznie” (`recurring`) albo „Odnowienie ręczne” (`manualRenewal`); `data-testid="mode-<metoda>"`, `data-mode`. Radio ma nazwę = tytuł, opis (`aria-describedby`) = tryb + opis |
| Notka po wyborze | `blik-mode-<tryb>` dla BLIK, `method-mode-<tryb>` dla pozostałych; ręczne odnowienie → zgoda „X to płatność jednorazowa…” (`renew_manual` z nazwą metody) i przypomnienia z `reminderDays` |
| Ładowanie / błąd / pusta lista | `role=status` „Wczytuję…” (przycisk płatności nieaktywny); błąd → `ProblemAlert` z „Spróbuj ponownie”; pusta lista → komunikat, przycisk nieaktywny. Front nie zgaduje „domyślnej karty” |
| 422 `method_not_available` (pole `method`) | metoda jest odrzucana dla tej waluty, lista przeładowana, wybrana pierwsza dostępna; komunikat `pay_method_gone` (polite) + `ProblemAlert` |
| Metody niedostępne dla waluty | notka „BLIK nie jest oferowany dla planów w EUR (dostępny w: PLN)” (`method-blocked-<metoda>`) wg `currencies` z listy bez filtra |
| 422 `currency_not_supported_for_method` (pola `method`, `currency`, `allowedCurrencies`; dla planu 0 nie występuje) | `CurrencyMethodAlert`: `role=alert`, tekst co zrobić, widoczny przycisk **„Zapłać kartą”** (`currency-switch-card`, tylko gdy `card` jest na liście dla tej waluty), link do zmiany planu (kreator → `/order/1`) lub `mailto:` do supportu (odnowienie). Lista przeładowana, metoda wypada z niej |
| PayPal | tylko gdy API go zwraca (`PAYPAL_ENABLED`); tryb z `recurring`/`manualRenewal` – §6.6 mówi `recurring`, §3.5 `manual_renewal` (pytanie do backendu), front nie zakłada żadnego |
| BLIK | tryb z listy dla wybranej waluty (`recurring` tylko przy `BLIK_RECURRING_ENABLED`; backend: PLN) |

## 4a. Konto zawieszone: odliczanie do usunięcia danych

`DeletionCountdown` (`features/dashboard/`) pokazuje się przy `status=suspended` (także `deletionScheduled`, także zawieszenie przez admina). Termin: `me.dataDeletionAt ?? subscription.dataRetainedUntil` (retencja z API: **60 + 14 = 74 dni** od zawieszenia, front sama jej nie liczy; mock: `RETENTION_DAYS = 74`); początek: `me.suspendedAt`. Treść: liczba dni (zaokrąglana w górę, `Intl` – poprawna polska odmiana), termin w `<time datetime>`, ostrzeżenie słowami; ostatni tydzień i `deletionScheduled` = stan „pilny” (`data-state=urgent`: kolor + ikona + tekst), po terminie „Termin minął”. Region `aria-labelledby` (nie `role=alert`; asertywny pozostaje `suspended-banner`, bez liczby dni). Kolory z tokenów `warn`/`bad` (jasny i ciemny motyw, axe w `e2e/session-contract.spec.ts`).

## 5. `instanceSettings` (sekcja „Ustawienia instancji” w kroku 3 kreatora)

Front wysyła w `POST /checkout` obiekt `instanceSettings` (progi, alarmy, `language`, `dataSource` – wg openapi). **Nie zbiera już haseł do usług glikemii** (backend ich nie przyjmuje).

- Pola: `bgHigh`, `bgTargetTop`, `bgTargetBottom`, `bgLow` (id pól `#f-th-<klucz>`), alarmy (wysoki/niski/pilny), `alarmTimeagoWarn`/`alarmTimeagoUrgent` (`#f-ta-warn-mins`, `#f-ta-urgent-mins`), język.
- **Jedna jednostka dla wszystkich progów** – ta z pola `units`; zmiana jednostki **przelicza** wpisane progi (mmol↔mg/dL, 18,01559 jak w backendzie) i zapamiętuje oryginał (`thOrigin`), więc powrót mg/dL→mmol→mg/dL nie dryfuje (55/80/180/260).
- Przelicznik mmol↔mg/dL widoczny przy polach.
- Domyślne wartości: Nightscout 55/80/180/260 mg/dL; timeago 15/30 min.
- Zakresy (klient = backend): mmol `bgLow` 1,1–5,5; `bgTargetBottom` 2,2–8,3; `bgTargetTop` 5,6–**16,6**; `bgHigh` 6,7–33,3 (mg/dL odpowiednio ×18,01559, zaokrąglone).
- **Wyłączenie alarmu niskiego** (`alarmLow:false` lub `alarmUrgentLow:false`): ostrzeżenie (`role=alert`) i jawne potwierdzenie (checkbox `#c-lowalarm`); bez niego nie da się przejść dalej. Backend zapisuje audyt `instance_settings.alarms_disabled`.
- `alarmTimeagoWarn < alarmTimeagoUrgent` – walidacja po stronie klienta; wartości domyślne 15/30 gdy pole puste.
- **Brakujący próg = domyślny Nightscouta** (bgHigh **260 mg/dL = 14,4 mmol/L**, top 180, bottom 80, low 55). Puste pole pokazuje domyślną wartość jako `placeholder` **i** widoczną podpowiedź „Puste = domyślna wartość Nightscouta: 14,4 mmol/L” (`th-default-<klucz>`, w bieżącej jednostce). Gdy wpisane progi kolidują z domyślnym (np. `bgTargetTop=16,6 mmol` przy pustym `bgHigh` → 299 ≥ 260), klient pokazuje `threshold_order` **przy pustym polu** (nie przy `bgLow`), z nazwą wartości domyślnej, **natychmiast po wpisaniu** i przy „Dalej”, zanim pójdzie request (backend odpowiedziałby 422 `threshold_order` na `bgLow`). Gdy oba pola pary wpisano – zwykły komunikat przy `bgLow`.

### 5.1 Cztery kody `errors[]` z 422 `invalid_instance_settings`
Każdy pokazywany **przy właściwym polu** (komunikat + `aria-invalid`, pozycja w `ErrorSummary`, fokus) w PL/EN/DE. Ten sam tekst pojawia się przy walidacji po stronie klienta i przy odpowiedzi serwera (kreator wraca na `/order/3`, jeśli błąd przyszedł na kroku 4).

| `errors[].code` | Kiedy (backend) | Pole w UI | Klucze i18n |
|---|---|---|---|
| `out_of_range` | wartość poza zakresem, ale poniżej progu „pomylonej jednostki”, np. mmol **33,4–49** (`bgHigh` max 33,3) | pole z `errors[].field` (`instanceSettings.bgHigh` → `#f-th-bgHigh` itd.) | `is_err_out_of_range*` |
| `wrong_units` | mmol ≥ **50** albo mg/dL < **20** (wygląda na pomyloną jednostkę) | to samo pole | `is_err_wrong_units*` |
| `threshold_order` | naruszony warunek `bgLow < bgTargetBottom < bgTargetTop < bgHigh` | **`bgLow`** (backend zawsze wskazuje to pole) | `is_err_threshold_order` |
| `timeago_order` | `alarmTimeagoWarn ≥ alarmTimeagoUrgent` | **`alarmTimeagoWarn`** | `is_err_timeago_order` |

Mapowanie: `src/features/wizard/instanceErrors.ts` + `src/lib/instanceSettings.ts`; teksty: `src/i18n/locales/{en,pl,de}.json` (`is_err_*`, `problem_invalid_instance_settings`). Błędy strukturalne (zły typ, enum) przychodzą jako 422 `validation_error` i dostają ogólny komunikat przy polu.
Testy: Vitest `features/wizard/InstanceSettings.test.tsx` (cztery kody × PL/EN/DE, klient i serwer), `lib/instanceSettings.test.ts`, `api/api.test.ts`, `i18n/locales.test.ts`; E2E `e2e/instance-settings.spec.ts`.

**Potwierdzone smoke'iem na prawdziwym backendzie** (§9): `bgHigh=40 mmol` → `out_of_range`; `bgTargetTop=180 mmol` → `wrong_units`; `bgLow=90 > bgTargetBottom=80` → `threshold_order` na `instanceSettings.bgLow`; `alarmTimeagoWarn=60` → `timeago_order` na `instanceSettings.alarmTimeagoWarn`.

## 6. Powrót ze Stripe

URL-e ustawia backend z szablonów (`CHECKOUT_SUCCESS_URL_TEMPLATE` / `CHECKOUT_CANCEL_URL_TEMPLATE`); obecne wartości domyślne pasują do frontu **bez zmian**:

| Przypadek | URL | Front |
|---|---|---|
| Sukces | `/payment/return?ctx=order\|renewal&session_id={CHECKOUT_SESSION_ID}` | „Potwierdzamy płatność”, polling `GET /me/subscription` z backoffem do `VITE_CONFIRM_TIMEOUT_MS`; po `active`/starcie provisioningu → `/provision/:id` albo `/dashboard`; po timeoucie komunikat + „Odśwież”. Redirect niczego nie dowodzi – źródłem prawdy jest webhook |
| **Anulowanie** | `/payment/return?ctx=order\|renewal&canceled=1` | ekran `payment-canceled` (`role=status`, fokus): „Płatność anulowana – nic nie pobrano”, przycisk „Wróć do płatności” (`order` → `/order/4?canceled=1`, `renewal` → `/dashboard`). **Bez pollingu** (komponent nie używa hooka potwierdzania) |

**Zachowanie `API_SECRET` po anulowaniu:** `apiSecret` żyje tylko w pamięci (celowo nie jest w `sessionStorage` ani w szkicu), a pełna nawigacja do Stripe i z powrotem ją kasuje. Po „Wróć do płatności” guard kreatora odsyła `/order/4?canceled=1` → `/order/3?canceled=1` (flaga jest zachowana), a krok 3 pokazuje **wyraźną podpowiedź przy polu API_SECRET** (`secret-canceled-hint`, `aria-describedby`): trzeba wpisać je od nowa, **dokładnie ten sam sekret, którego użytkownik zamierza używać** w Nightscout i aplikacjach (nie da się go odzyskać ani zmienić tu po zamówieniu). Pole jest puste, reszta szkicu (subdomena, ustawienia, zgody) zachowana. Świadoma decyzja (sekret nie trafia do storage); do potwierdzenia przez produkt.

## 7. Magic link (`/auth/verify`, `/#/auth/verify?token=`) – ZAMKNIĘTE

Backend rozróżnia przyczyny: 401 **`token_expired`** / **`token_used`** / **`invalid_token`** (poprzednia wersja tego dokumentu twierdziła, że jest tylko `invalid_token` – nieaktualne). Każdy ma osobny komunikat w PL/EN/DE. Potwierdzone smoke'iem: pierwsze użycie 200, powtórka `token_used`, śmieciowy token `invalid_token`, token krótki/nieprawidłowy (np. `abc`) → 401 `invalid_token` (min. długość w backendzie to 1); dopiero **pusty** token (`""`) → 422 `validation_error` (`errors[0]={field:token, code:too_small}`). Front: UI nie wysyła pustego tokenu (brak parametru → ekran „niekompletny” bez requestu), a gdyby 422 jednak przyszło, `failureOf` mapuje je na „nieprawidłowy” tak samo jak 401 `invalid_token`.

- **Trasa.** Backend wysyła link hashowy `{APP_URL}/#/auth/verify?token=…`; front ma routing ścieżkowy. `main.tsx` przed startem routera wywołuje `normalizeHashRoute()` (`src/lib/hashRoute.ts`): `#/auth/verify?token=X` → `history.replaceState` na `/auth/verify?token=X` (jedyna przepisywana trasa hash). Działają oba adresy. Host SPA musi serwować `index.html` dla `/auth/verify` (patrz `DEPLOY.md`).
- **Wywołanie.** `POST /v1/auth/magic-link/verify {token}` dokładnie raz (StrictMode nie powtarza); ponowienie tylko przyciskiem po błędzie przejściowym.
- **Sesja.** Cookie `gh_session` ustawia backend (§0), front nic nie zapisuje. Po sukcesie `GET /me` → `replace` do `/dashboard` (admin → `/admin`).
- **Token.** Czytany z query raz, usuwany z URL (`replace`), trzymany w pamięci komponentu, nie jest logowany ani wstawiany do DOM. Fragment hash nie trafia do logów serwera WWW – dlatego link z maila zostaje hashowy.
- **Błędy** (`role="alert"`, fokus, zawsze link „Wyślij nowy link”): brak tokenu → „niekompletny” (bez requestu); `invalid_token` → „nieprawidłowy”; `token_expired` → „wygasł”; `token_used` → „już użyty”; `network_error`, 429, 5xx → osobne komunikaty + „Spróbuj ponownie”.
- **Mock:** token `expired` → `token_expired`; `used` → `token_used`; `invalid`/krótki/ze znakami spoza `[A-Za-z0-9._~-]` → 401 `invalid_token`; pusty token → 422 `validation_error`; inny poprawny loguje klienta raz. Przykłady: `/#/auth/verify?token=demo-token-1234`, `/auth/verify?token=expired`.

## 8. Stan 17 pytań: rozstrzygnięte i otwarte

### Rozstrzygnięte (zamknięte w tej wersji)
| Było | Rozstrzygnięcie |
|---|---|
| §4.1 URL-e Stripe success/cancel | zgodne: `/payment/return?ctx=…&session_id=…` i `…&canceled=1` (§6) |
| §4.2 link magic w mailu | hashowy, front normalizuje (§7) |
| §4.4 kreator zbierał więcej niż przyjmuje checkout | wysyłane przez `instanceSettings`; hasła usług glikemii usunięte (§5) |
| §4.6 PayPal | realna metoda za `PAYPAL_ENABLED` + 422 `method_not_available` (§4) |
| §4.7 `POST /admin/login` niepodpięty, brak `role` | `adminLogin` + UI, `role` w `/me` (§2, §3.1) |
| §4.8 kody problemów | `ProblemCode` rozszerzone o kody backendu: `method_not_available`, `invalid_instance_settings`, `totp_required`, `admin_2fa_required`, `payment_not_found`, `payment_not_received_on_admin_suspended`, `token_*`, `transition_not_allowed`… |
| §5.2 magic link – kody błędów | backend zwraca `token_expired/used/invalid` (§7) |
| §5.3 rola admina i logowanie admina | `role` w `/me` + `/admin/login` (hasło + TOTP) |
| §5.4 PayPal | tak, jako opcja z capabilities |
| §5.6 `GET /billing/capabilities` | istnieje; front go używa (§1) |
| §4.11 / §4.9 / §4.10 | bez zmian (opis poniżej w §9a) |

### OTWARTE (nie rozstrzygnięte – nie zgadywać)
1. ~~Sesja: httpOnly cookie vs Bearer JWT (+ CORS/CSRF)~~ – **zamknięte 2026-10-01** (§0): cookie + CSRF, same-site, CORS z `credentials`. Pytania szczegółowe: PayPal `recurring` vs `manual_renewal` (CONTRACT-DIFF §3.5 vs §6.6); czy 401 sesji cookie to zawsze `invalid_token`; czytelność `gh_csrf` cross-origin; termin wyłączenia `SESSION_BEARER_ENABLED`.
2. **Faktury** (`listInvoices`) – brak w backendzie; sekcja ukryta w `http`.
3. **Zmiana planu** (`changePlan`) – brak; przycisk ukryty.
4. **Zmiana `API_SECRET`** (`changeApiSecret`) – brak; przycisk ukryty. Powiązane: zachowanie `apiSecret` po powrocie ze Stripe (§6).
5. **Pełny eksport danych** (`requestExport`/`getExport`) – jest tylko `GET /me/backups` (metadane, bez linku). W `http` przycisków eksportu nie ma (`exportAvailable` = tylko mock); teksty (AUD-184) wskazują to, co działa: pliki CSV z Raportów (`GET /me/reports/export.csv`, 14/30/90 dni) i z Leków i pomiarów (`GET /me/meds/export.csv`, 90 dni), także po zawieszeniu, oraz pełną kopię na prośbę e-mailem (skrzynka prywatności).
6. **Metryki / MRR / zdarzenia admina** – brak; KPI wyliczane z listy kont, komunikat `a_metrics_missing`.
7. **Komponenty statusu, historia 30 dni, uptime, incydenty** (`getStatusExtras`) – tylko mock; w `http` sekcje ukryte.

## 9. Rozbieżności znalezione przy porównaniu i co z nimi zrobiono

| # | Rozbieżność | Poprawka we froncie |
|---|---|---|
| 1 | capabilities: front miał zaszytą odpowiedź `{methods:[{method,currencies,blikMode}]}`, backend zwraca `{methods:string[],blikMode,reminderDays}` | prawdziwy `GET`, nowe typy, mock w tym samym kształcie |
| 2 | `role` w `/me` jest zawsze obecne; front zakładał `customer` | typ + UI ról (§2) |
| 3 | `POST /admin/login` nie był podpięty | `adminLogin`, `/admin/login` (§3.1) |
| 4 | `AdminAccount.unrefundedPayments`/`paidWhileAdminSuspended` + `mark-refunded` bez obsługi; `paidWhileAdminSuspended` to **boolean** | sekcja zwrotów, badge, filtr, dialog (§3.3) |
| 5 | opis kodów magic linku w CONTRACT.md nieaktualny | poprawione (§7) |
| 6 | powroty Stripe: brak obsługi `canceled=1`, sukces ma `session_id` | ekran anulowania bez pollingu (§6) |
| 7 | `CheckoutRequest` bez progów/alarmów/języka; front zbierał hasła usług glikemii | `instanceSettings`, hasła usunięte (§5) |
| 8 | PayPal: brak w openapi/enum; `manual_renewal` (mock miał `recurring`) | (§4); mock `blikMode=manual_renewal` |
| 9 | kolejność walidacji w mocku ≠ backend | zgodna z backendem (§4) |
| 10 | mock dawał rolę admina przez `/auth/login`; backend: zawsze 401; admin bez 2FA → 403; `/me*` dla admina → 403 | mock jak backend; scenariusz `admin-no-2fa` |
| 11 | `POST /auth/logout` dla admina → 403 (stary openapi) | **od 2026-10-01 działa dla admina** i unieważnia wszystkie tokeny (`token_version`); adapter już nie połyka 403, tylko 401; UI admina wywołuje logout (§1) |
| 12 | stała mmol→mg/dL: front 18.016, backend 18.01559 | kreator i strona główna: `MMOL_TO_MGDL` = 18.01559; ekrany panelu (`live/model.ts` `MMOL`, `medsRules.ts`) i CSV atrapy nadal 18.016 (jedna definicja: `MGDL_PER_MMOL` w `api/medsRules.ts`), bo zmiana przesuwa część wartości (np. 345 mg/dL: 19,1 → 19,2 mmol/L) – czeka na decyzję właściciela; widok nauczyciela, alarmy i tryby dzielą przez 18 |
| 13 | `ProblemCode` bez kodów backendu | rozszerzone |
| 14 | domyślny `VITE_AUTH_MODE=cookie` nie działa z backendem | (historia) od 2026-10-01 backend ma cookie + CSRF → `VITE_AUTH_MODE` usunięte, front zawsze cookie (§0) |
| 15 | capabilities bez `currencies`; front zaszywał „BLIK tylko PLN” | typ `PaymentCapabilitiesDto.currencies`, filtr `methodsFor` wg `currencies[metoda]`, mock zwraca `{card:[EUR,PLN], blik:[PLN]}` (§1, §4) |
| 16 | brak kodu 422 `currency_not_supported_for_method` (mock zwracał `validation_error`/`blik_currency_unsupported`) | `ProblemCode` + pola `method`, `currency`, `allowedCurrencies` w `ProblemDetails`; mock = backend (BLIK + plan EUR, cena > 0, w checkout i renew); UI z przyciskiem „Zapłać kartą” (§4) |
| 17 | `/me/renew` enum `[card, blik]` w openapi | openapi: `[card, blik, paypal]`; typ `RenewRequest.method = PaymentMethodType` |
| 18 | `Me` bez `required` | typ `MeDto` i mock zgodne z `required: [id,email,role,locale,timezone,createdAt,status,subscription,instance]` (test: komplet kluczy także dla admina i konta bez subskrypcji) |
| 19 | brak `method` w 422 `method_not_available` po stronie mocka | mock dodaje `method` jak backend |
| 20 | `threshold_order` przy brakującym progu (domyślne Nightscouta) – użytkownik trafiał na 422 | walidacja klienta z domyślnymi (już była) + komunikat przy **pustym** polu i widoczna wartość domyślna (§5) |
| 21 | sesja Bearer w `sessionStorage` | cookie `gh_session` + CSRF, front nie trzyma tokenu (§0) |
| 22 | lista metod z `capabilities` (card/blik/paypal) | `GET /payment-methods?currency=`, 5 metod, oznaczenie recurring/manual (§4) |
| 23 | brak `suspendedAt`/`dataDeletionAt` w `Me` | typ + odliczanie (§4a); mock 60 + 14 = 74 dni |
| 24 | `ProblemCode` bez `csrf_invalid`, `bad_request`, `payload_too_large`, `unsupported_media_type`; `ProvisionStep` bez `rolled_back` | dopisane + komunikaty PL/EN/DE; `rolled_back` = nieudana konfiguracja już wycofana (osobny tekst, `pv_rolled_back_p`) |
| 25 | mock: waluta nie wynikała z planu | waluta, kwoty i metoda wynikają z planu; `methodMode` jedno źródło dla `/payment-methods`, capabilities i checkoutu; wiersz demo `kasia@example.com` (IE) |
| 26 | `ProblemCode` bez `internal_error` (500); `ProvisionStep` z `finalize` zamiast `done` i bez `rolling_back` | `internal_error` + ogólny komunikat PL/EN/DE (bez szczegółów technicznych) i `requestId` z nagłówka `X-Request-Id` (tylko 5xx, pokazywany jako „numer zgłoszenia”); `ProvisionStep` = `capacity→mongo→container→probe→done`, błąd `rolling_back→rolled_back` (widok „Wycofujemy zmiany…”, lista kroków nie miga); `deletion_not_allowed` nie występuje w backendzie – przeniesiony do kodów legacy po stronie klienta (komunikat zostaje) |
| 27 | nagłówek (QA staging): DE przy 1280 px – linki wychodziły o 15 px, „Mein Konto” nachodziło na przełącznik języka; 300–340 px – poziomy scroll, przycisk menu poza ekranem | logowanie/wylogowanie w pasku tylko jako ikona (pełna etykieta w szufladzie), mniejsze paddingi i gap oraz zwarty przełącznik języka poniżej 380 px, tag Beta ukryty poniżej 340 px (jest w szufladzie); testy w `e2e/header-layout.spec.ts` |

### 9a. Stałe decyzje (bez zmian)
Stany konta `pending/active/past_due/suspended/deleted`; RFC 7807 z polem `code` (typ URI `suspended_by_admin` ma myślnik, `code` – podkreślnik; front bierze `code`); `Idempotency-Key` przy `checkout`/`renew` (klucz generowany raz na próbę); `dataRetainedUntil` jedyne źródło retencji; `suspensionReason='admin'` → brak „Zapłać i wznów”, `mailto:` do supportu; `email_in_use` ujawnia istnienie konta (decyzja backendu); `DELETE /me` asynchroniczne; rejestracja `POST /signup` raz, potem `POST /checkout`; brak planu rocznego PLN i USD/`plus`.

## 10. Zgłoszenia do backendu (front nie zmienia backendu)

1. ~~`/me/renew` enum bez `paypal`~~ – naprawione w openapi (2026-10-01).
2. ~~capabilities bez walut / BLIK w EUR nieodrzucany~~ – naprawione (`currencies`, 422 `currency_not_supported_for_method`).
3. ~~Schemat `Me` bez `required`~~ – naprawione.
4. ~~`backend/CONTRACT-DIFF.md` nieaktualny~~ – §6.6 opisuje nowy kontrakt; do uzgodnienia PayPal (§3.5 vs §6.6).
5. ~~CORS bez `credentials`/CSRF~~ – naprawione (cookie + CSRF, §0).
6. Link magic w mailu jest hashowy, a SPA ma trasy ścieżkowe (front normalizuje; nic do zmiany, tylko informacja).
7. `bgTargetTop` mmol max zmienił się z 16,7 na 16,6 między wersjami spec – front przyjmuje **16,6** z aktualnego openapi/kodu.
8. `out_of_range` (mmol 33,4–49) – front mapuje; warto dopisać kod do opisu odpowiedzi 422 w openapi, jeśli go tam nie ma.
9. Brak step-upu 2FA per akcja `mark-refunded` (2FA = sesja admina).
10. `npm run dev:api` z README backendu używa prawdziwego `StripePaymentProvider` + Redis/BullMQ, a nie fake'ów – przeciwko niemu nie da się zrobić smoke'a bez kont Stripe i Redisa. Smoke wykonano własnym launcherem na `backend/src/fakes/*` (`/workspace/smoke/launcher.ts`).
11. ~~`POST /auth/logout` niedostępne dla admina~~ – naprawione (token_version). Uwaga: logout unieważnia WSZYSTKIE sesje konta (także na innych urządzeniach) – od 2026-10-01 UI komunikuje to uczciwie: PL „Wylogowano ze wszystkich urządzeń.”, EN „Signed out on all devices.”, DE „Auf allen Geräten abgemeldet.” (toast po wylogowaniu klienta i admina + tooltip przy przyciskach; bez osobnego dialogu potwierdzenia – nie ma go w UI). Gdy żądanie się nie powiedzie, komunikat mówi, że wylogowano tylko lokalnie.
12. `InProcessQueue` nie ma własnego workera (`drain()` trzeba wołać ręcznie) – przy uruchomieniu bez Redisa webhooki zostają w `received`; launcher smoke woła `drain()` co 0,5 s.

## 11. Smoke na prawdziwym backendzie (fake'i) – wyniki

Zob. `/workspace/smoke/SMOKE.md` (pełny zapis) i zrzuty `/workspace/smoke/shots/front-*.png`. Skrót: capabilities, signup, checkout (walidacja 4 kodów + `method_not_available`), idempotentna powtórka, webhook płatności → `active/online`, `/me`, magic link (w tym `token_used`), logowanie admina z TOTP (w tym anty-replay), `mark-refunded` (w tym `alreadyMarked` i 404) oraz cały przepływ w przeglądarce (front `VITE_API_MODE=http`) – **działa**. Niedziałające/nieprzetestowane: cookie, PayPal na backendzie (wyłączony), realny Stripe i realny kontener (fake'i).

## 12. Scenariusze mocka (`?mock=<nazwa>[,<nazwa>]`, resetują dane)

`active`, `trial`, `canceled`, `pastdue`, `suspended` (brak płatności), `suspended-admin`, `confirming` (webhook dociera po `VITE_MOCK_CONFIRM_MS`), `confirm-hold` (webhook nigdy → timeout), `empty`, **`admin`** (admin z sesją 2FA; dane demo zawierają niezwrócone płatności), **`admin-no-2fa`** (sesja admina bez 2FA → 403 `admin_2fa_required`), **`suspended-soon`** (zawieszone 71 dni temu, usunięcie za 3 dni – stan pilny), **`scheduled-deletion`** (`deletionScheduled`, 1 dzień), **`no-methods`** (`GET /payment-methods` → pusta lista), **`session-expired`** (następne wywołanie → 401 `invalid_token`), **`csrf-stale`** (pierwsza mutacja → 403 `csrf_invalid`, klient ponawia JEDEN raz), **`csrf-broken`** (403 zawsze – bez pętli), `full` (brak miejsc → waitlist), `offline`, **`paypal`** (capabilities zgłasza PayPal), **`blik-any-currency`** (nieaktualne capabilities: BLIK wymieniony dla każdej waluty → 422 `currency_not_supported_for_method` przy płatności), **`suspended-eur-blik`** (zawieszony, plan EUR, `manual_renewal` BLIK – odnowienie BLIK-iem w EUR), `blik-recurring`, `provision-hold`, `provision-fail`, `slow`.
Logowanie admina w mocku: e-mail `admin@…` lub `owner@…`, dowolne niepuste hasło inne niż `wrong`, 6 cyfr TOTP; `000000` i każdy użyty już kod → 401 `totp_required`.
Klucz storage mocka: `gh-mock-db-v3` (sessionStorage); szkic kreatora `gh-wizard-v2`.
Wartości testowe: subdomena `kasia-cgm` zajęta; `admin`/`test`/`demo` zarezerwowane; mock wymaga Idempotency-Key 8–128 znaków `[A-Za-z0-9_-:.]`; `method=paypal` przy wyłączonych capabilities → 422 `method_not_available`. Menu „Scenariusze demo” (tylko mock): domyślnie ikona 44 × 44 px, „Przesuń na drugą stronę” (zapamiętane w sessionStorage).
