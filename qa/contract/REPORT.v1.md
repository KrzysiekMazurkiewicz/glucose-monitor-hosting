# Raport testów kontraktowych front ↔ backend — ns-hosting

Data uruchomienia: 1.10.2026, 07:52:46 (Europe/Warsaw). Uruchomienie: `./run.sh` w tym katalogu (restart launchera → `tsx run.ts` → zatrzymanie launchera); sprawdzenie typów frontu: `npm run typecheck`.

## Wynik

- **Przypadków: 256, przeszło: 255, nie przeszło: 1.**
- Odpowiedzi nagrane z żywego API: 217; sprawdzone schematem openapi (Ajv 2020-12): 209; z uwagami walidatora: 4 (patrz rozbieżności 2).
- Wszystkie odpowiedzi 4xx miały `Content-Type: application/problem+json` (0 wyjątków).
- Pokrycie openapi: 90 z 108 zadeklarowanych par operacja+status zostało zaobserwowanych (31 operacji w 30 ścieżkach).
- `tsc` na fixture'ach z prawdziwych odpowiedzi względem `app/src/api/types.ts`: **4 błędy typów** (rozbieżności 4).
- Kod backendu (`backend/src`) i frontu (`app/src`) nie był modyfikowany. Proces `node serve.mjs` na :4173 nie był ruszany. Launcher po teście zatrzymany.

## Metoda

1. Launcher `/workspace/smoke/launcher.ts` (prawdziwe Fastify API, embedded-postgres :54777, fake'i Stripe/Docker/Mailer; endpointy kontrolne :3001). Każdy `run.sh` startuje na świeżej bazie. Launcher uruchamiany z `NODE_MEMORY_MB=40000`, `NODE_RESERVE_MB=3000` (domyślna pojemność dawała `capacity_full` w trakcie testów).
2. `lib.ts`: klient HTTP nagrywający każde żądanie/odpowiedź i walidujący odpowiedź względem `backend/openapi.yaml` (status zadeklarowany? ciało zgodne ze schematem? pola spoza schematu).
3. Obszary testów w `areas/*.ts`; po każdym obszarze zapis częściowy (`partial/results.json`, `partial/progress.json`, `REPORT.partial.md`).
4. `gen-fixtures.ts` generuje `fixtures.generated.ts` (156 odpowiedzi) i `tsc` sprawdza je z typami frontu (`ProblemDetails`, `ProblemCode`, `Me` itd.).
5. Obszar 08 używa **prawdziwego** adaptera frontu `app/src/api/http.ts` (`createHttpApi`, bundle esbuild → `dist/adapter.mjs`) wobec żywego backendu.
6. Dane osobowe/sekrety w zapisanych wynikach są zredagowane (`<email>`, `<token>`, `<apiSecret>`); progi alarmów nie są cytowane.

## Rozbieżności

### R1. `GET /v1/admin/webhooks?status=bogus` zwraca 200 zamiast 422 (jedyny test, który nie przeszedł)
- openapi: parametr query `status` jest enumem `received | processed | ignored | skipped_stale | manual_review | failed | rejected`.
- Kod: walidator `pageQuery.status` przyjmuje dowolny string do 40 znaków.
- Żądanie: `GET /v1/admin/webhooks?status=bogus` (sesja admina)
- Odpowiedź: `200 {"items":[]}`
- Oczekiwane (wg openapi): 422 `validation_error`. Faktyczne: 200 z pustą listą. Wpływ niski (admin; brak błędu danych), ale kontrakt i kod się rozjeżdżają — do poprawy po jednej ze stron.

### R2. Statusy zwracane przez backend, niezadeklarowane w openapi (4 odpowiedzi, wszystkie poprawny problem+json)
| Operacja | Żądanie | Odpowiedź | W openapi |
|---|---|---|---|
| `GET /v1/me/subscription` | sesja admina | `403 {"code":"forbidden","detail":"Customer session required"}` | deklaruje 200, 401, 404 |
| `POST /v1/checkout` | sesja admina, body `{"planId":"standard-month-pln","subdomain":"qa-adm-zdred","apiSecret":"<apiSecret>"}` | `403 {"code":"forbidden","detail":"Customer session required"}` | deklaruje 201, 202, 400, 401, 404, 409, 422, 429 |
| `POST /v1/admin/subscriptions/not-a-uuid/suspend` | sesja admina | `422 {"code":"validation_error","errors":[{"field":"id","code":"invalid_format","message":"Invalid UUID"}]}` | deklaruje 200, 401, 403, 404, 409 |
| `POST /v1/admin/payments/xyz/mark-refunded` | sesja admina | `422 {"code":"validation_error","errors":[{"field":"id","code":"invalid_format","message":"Invalid UUID"}]}` | deklaruje 200, 401, 403, 404, 409 |

Oczekiwane: openapi powinno deklarować 403 (dwa pierwsze) i 422 (dwa ostatnie). Zachowanie backendu jest rozsądne; brakuje opisu w specyfikacji.

### R3. Pola odpowiedzi problem+json nieopisane w schemacie `Problem` (openapi)
Schemat `Problem` ma tylko `retryAfterSeconds`, `suspensionReason`, `errors`. Backend zwraca dodatkowo:
- `POST /v1/checkout` i `POST /v1/me/renew`, 422 `currency_not_supported_for_method`:
  - żądanie checkout: `{"planId":"standard-month-eur","subdomain":"qa-d-zdred","method":"blik","apiSecret":"<apiSecret>"}`
  - odpowiedź: `422 {"code":"currency_not_supported_for_method","detail":"Payment method blik does not support EUR (allowed: PLN)","method":"blik","currency":"EUR","allowedCurrencies":["PLN"]}`
- 422 `method_not_available` (checkout `{"planId":"standard-month-pln","subdomain":"qa-d-zdred","method":"paypal","apiSecret":"<apiSecret>"}`; renew `{"method":"paypal"}`):
  - odpowiedź: `422 {"code":"method_not_available","detail":"Payment method paypal is not available","method":"paypal"}`
- `POST /v1/checkout`, 422 `subdomain_invalid` (body `{"planId":"standard-month-pln","subdomain":"Bad_Name","method":"card","apiSecret":"<apiSecret>"}`):
  - odpowiedź: `422 {"code":"subdomain_invalid","detail":"Subdomain is not allowed: invalid_chars","reason":"invalid_chars"}`

Oczekiwane: pola `method`, `currency`, `allowedCurrencies`, `reason` opisane w schemacie (front już z nich korzysta — adapter przenosi `method/currency/allowedCurrencies` do `ApiError`; potwierdzone w obszarze 08).

### R4. Typy frontu (`app/src/api/types.ts`) a odpowiedzi backendu — 4 błędy `tsc` (`tsc.out.txt`)
1. `ProblemCode` nie zawiera `invalid_signature` — `POST /v1/webhooks/stripe` ze złym/brakującym podpisem: `400 {"code":"invalid_signature","detail":"Webhook signature verification failed"}`. Endpoint dla Stripe, front go nie woła → ryzyko niskie.
2. `ProblemDetails` nie ma pola `reason` — patrz R3 (`subdomain_invalid`); `problemFromResponse` pole odrzuca, więc UI nie dostaje powodu (`invalid_chars`) z odpowiedzi 422 checkoutu.
3. `ProblemCode` nie zawiera `webhook_event_not_found` — `POST /v1/admin/webhooks/99999999/resolve` body `{"resolution":"reject","reason":"qa test"}` → `404 {"code":"webhook_event_not_found","detail":"No such event"}`.
4. `ProblemCode` nie zawiera `not_in_review` — `POST /v1/admin/webhooks/{id}/resolve` na zdarzeniu już przetworzonym → `409 {"code":"not_in_review","detail":"Event is not awaiting manual review"}`.
Dodatkowo: `AdminAccountWire` w `http.ts` nie jest eksportowany (fixture ma kopię) i czyta podzbiór pól — zamierzone.

### R5. Dokumentacja a kod: krótki token magic-link
`app/src/api/CONTRACT.md` §7 i `/workspace/smoke/SMOKE.md` mówią, że zbyt krótki token daje 422 `validation_error`. Faktycznie:
- żądanie `POST /v1/auth/magic-link/verify` body `{"token":"abc"}` → `401 {"code":"invalid_token","detail":"Link is invalid"}` (zgodnie z openapi i kodem; min. długość to 1),
- body `{"token":""}` → `422 {"code":"validation_error","errors":[{"field":"token","code":"too_small",…}]}`.
Test sprawdza zachowanie z openapi/kodu (przeszedł); do poprawy są dokumenty.

### R6. Informacyjnie: reconcile po zawieszeniu jest asynchroniczny
Zaraz po `POST /v1/admin/subscriptions/{id}/suspend` (200) odpowiedź `GET /v1/me` ma już `subscription.status=suspended`, `suspensionReason=admin`, ale `instance.state` jeszcze `online`; `stopped` pojawia się po chwili (test czeka do 20 s i przechodzi). UI nie powinno zakładać natychmiastowego `stopped`.

## Skan wycieków (obszar 09)
- Przeszukano: `audit_log` (wszystkie wiersze i meta), `webhook_events`, `idempotency_keys` (w tym `response_body`), `magic_links`, log launchera. Szukano pełnych adresów e-mail, progów glikemii, tokenów magic-link/JWT i `API_SECRET`. **Nie znaleziono wycieków.**
- Wpis audytu `instance_settings.alarms_disabled` ma meta tylko z nazwami kluczy (`{"keys":["…"]}`), bez wartości. `magic_links` przechowuje wyłącznie hash.
- **Uwaga metodologiczna (słaby dowód dla logów):** logger launchera jest wyciszony (`info/warn/error` puste), więc `launcher.out.log`/`launcher.final.log` zawierają tylko linię `SMOKE READY`. „Brak wycieku w logu” nie dowodzi, że prawdziwe logowanie backendu (`console.log` w `runtime.ts`, `ctx.log.error` w serwisach) nie zawiera danych — to **niesprawdzone**. Statycznie w `backend/src` wywołania logów przekazują m.in. `err.message`, `subscriptionId`, `eventRowId`, `job` (bez treści żądań), ale tego nie testowałem na żywo.
- Wcześniejszy fałszywy alarm: dopasowanie lokalnej części e-maila do nazwy subdomeny w `idempotency_keys.response_body.instanceUrl` — zbieżność nazw, nie wyciek (skan zawężono do pełnych adresów).

## Niesprawdzone / ograniczenia
- Wszystkie odpowiedzi **429** (8 par: `subdomain/available`, `waitlist`, `signup`, `auth/login`, `auth/magic-link`, `magic-link/verify`, `admin/login`, `checkout`) — limity w launcherze są podniesione do 100000, więc rate limiting nieprzetestowany.
- `DELETE /v1/me` → 409 (przy aktywnej subskrypcji) nie zaobserwowane; `POST /v1/me/renew` 401 bez tokenu; `POST /v1/admin/webhooks/{id}/resolve` 401/403; `admin/subscriptions/{id}/resume` 401/403; `unsuspend` 403 (klient); `retry-provisioning` 200/401/403 (wszystkie 3 inne niż 404/409 niepokryte) — dokładna lista par niepokrytych: patrz tabela w sekcji „Pokrycie”.
- `POST /v1/admin/webhooks/{id}/resolve` z rozstrzygnięciem „approve” (200) nie testowane (przetestowano reject).
- Nie sprawdzono: prawdziwego Stripe/PayPal (PayPal wyłączony), prawdziwego Dockera/Mongo/Redis/BullMQ, `BLIK_RECURRING_ENABLED=true`, wielu węzłów, `npm run dev:api`, przeglądarki/UI (tylko adapter `http.ts` w Node, bez DOM), cookies/CSRF, realnego cache `Cache-Control` w przeglądarce.
- Zmiany w bazie fake (jawne w nazwach przypadków): przeterminowanie magic-linka (`token_expired`) i zmiana planu na EUR przy renew BLIK — potrzebne, bo API nie pozwala tych stanów wywołać.
- Admin TOTP pochodzi z endpointu kontrolnego launchera (`/totp`), nie z prawdziwego urządzenia.
- Testy zakładają zachowanie launchera/fake'ów; zachowanie na produkcji (QNAP) nie było sprawdzane i nie było dotykane.

## Pokrycie
Niepokryte pary operacja+status z openapi (18):
- GET /v1/subdomain/{name}/available 429
- POST /v1/waitlist 429
- POST /v1/signup 429
- POST /v1/auth/login 429
- POST /v1/auth/magic-link 429
- POST /v1/auth/magic-link/verify 429
- POST /v1/admin/login 429
- POST /v1/checkout 429
- DELETE /v1/me 409
- POST /v1/me/renew 401
- POST /v1/admin/webhooks/{id}/resolve 401
- POST /v1/admin/webhooks/{id}/resolve 403
- POST /v1/admin/subscriptions/{id}/resume 401
- POST /v1/admin/subscriptions/{id}/resume 403
- POST /v1/admin/subscriptions/{id}/unsuspend 403
- POST /v1/admin/subscriptions/{id}/retry-provisioning 200
- POST /v1/admin/subscriptions/{id}/retry-provisioning 401
- POST /v1/admin/subscriptions/{id}/retry-provisioning 403

## Pliki
- Raport: `REPORT.md` (zapisy częściowe: `REPORT.partial.md`, `partial/*.json`)
- Testy: `areas/01-public.ts`, `02-customers.ts`, `03-instance-settings.ts`, `04-magic-link.ts`, `05-admin.ts`, `06-suspension.ts`, `065-extra-endpoints.ts`, `07-logout.ts`, `08-front-adapter.ts`, `09-leaks.ts`
- Infrastruktura: `lib.ts`, `common.ts`, `run.ts`, `run.sh`, `report-util.ts`, `gen-fixtures.ts`, `adapter-entry.ts`, `build-adapter.mjs`, `dist/adapter.mjs`, `tsconfig.*.json`
- Wyniki: `partial/results.json` (przypadki + zredagowane odpowiedzi), `fixtures.generated.ts`, `fixtures.meta.json`, `tsc.out.txt`, `run.out.txt`
- Logi launchera: `launcher.out.log`, `launcher.final.log` (`launcher.prev*.log` – z wcześniejszych przebiegów; ostatni to artefakt sprzątania Postgresa, nie błąd backendu)

## Tabela przypadków

| ID | Obszar | Przypadek | Wynik | Szczegół |
|---|---|---|---|---|
| T001 | public | GET /healthz → 200 {ok:true} | przeszedł |  |
| T002 | public | GET /v1/plans → 200, 4 plany (trial-14d, standard-month-eur, standard-month-pln, standard-year-eur) | przeszedł | ["standard-month-eur","standard-month-pln","standard-year-eur","trial-14d"] |
| T003 | public | /v1/plans: priceMinor integer ≥ 0 (0 = zwykła wartość), currency ^[A-Z]{3}$ | przeszedł |  |
| T004 | capabilities | GET /v1/billing/capabilities → 200, wszystkie pola required (methods, currencies, blikMode, reminderDays) | przeszedł | ["methods","currencies","blikMode","reminderDays"] |
| T005 | capabilities | nagłówek Cache-Control = "public, max-age=60" | przeszedł | public, max-age=60 |
| T006 | capabilities | methods = [card, blik] (PAYPAL_ENABLED=false) | przeszedł | ["card","blik"] |
| T007 | capabilities | currencies = {card:[EUR,PLN], blik:[PLN]} | przeszedł | {"card":["EUR","PLN"],"blik":["PLN"]} |
| T008 | capabilities | klucze currencies == elementy methods | przeszedł |  |
| T009 | capabilities | blikMode = manual_renewal, reminderDays = [7,3,1] | przeszedł | manual_renewal [7,3,1] |
| T010 | public | GET /v1/status → 200, capacity.{total,taken,free} integer | przeszedł | {"status":"operational","beta":true,"capacity":{"total":192,"taken":0,"free":192},"instances":{"online":0,"offline":0}} |
| T011 | public | GET /v1/subdomain/{name}/available → available:true | przeszedł |  |
| T012 | public | subdomena "ab" → available:false, reason too_short | przeszedł | {"name":"ab","available":false,"reason":"too_short"} |
| T013 | public | POST /v1/waitlist → 202 {position ≥ 1} | przeszedł | {"position":1} |
| T014 | public | POST /v1/waitlist zły e-mail → 422 validation_error | przeszedł | {"type":"https://glucohost.example/problems/validation_error","title":"Unprocessable Entity","status":422,"code":"validation_error","detail":"Request validation failed","instance":"/v1/waitlist","errors":[{"field":"email","code":"invalid_format","message":"Invalid email address"}]} |
| T015 | signup | POST /v1/signup → 201 {accountId uuid, session{token,tokenType Bearer,expiresAt ISO}} | przeszedł |  |
| T016 | signup | duplikat e-maila → 409 email_in_use | przeszedł | {"type":"https://glucohost.example/problems/email_in_use","title":"Conflict","status":409,"code":"email_in_use","detail":"An account with this email already exists","instance":"/v1/signup"} |
| T017 | signup | hasło < 10 znaków → 422 validation_error, errors[0].field = password | przeszedł | [{"field":"password","code":"too_small","message":"Too small: expected string to have >=10 characters"}] |
| T018 | signup | brak zgody healthData → 422 validation_error | przeszedł | [{"field":"consents.healthData","code":"invalid_value","message":"Invalid input: expected true"}] |
| T019 | me | /me bez subskrypcji: wszystkie klucze Me.required obecne; status, subscription, instance === null; role customer | przeszedł | ["id","email","role","locale","timezone","createdAt","status","subscription","instance"] |
| T020 | me | /me/subscription bez subskrypcji → 404 subscription_not_found | przeszedł | {"type":"https://glucohost.example/problems/subscription_not_found","title":"Not Found","status":404,"code":"subscription_not_found","detail":"No subscription","instance":"/v1/me/subscription"} |
| T021 | me | /me bez tokenu → 401 unauthorized | przeszedł |  |
| T022 | me | /me ze złym tokenem → 401 unauthorized | przeszedł |  |
| T023 | checkout | bez Idempotency-Key → 400 idempotency_key_required | przeszedł | {"type":"https://glucohost.example/problems/idempotency_key_required","title":"Bad Request","status":400,"code":"idempotency_key_required","detail":"Header Idempotency-Key is required for this operation","instance":"/v1/checkout"} |
| T024 | checkout | Idempotency-Key "short" → 400 idempotency_key_invalid | przeszedł | {"type":"https://glucohost.example/problems/idempotency_key_invalid","title":"Bad Request","status":400,"code":"idempotency_key_invalid","detail":"Idempotency-Key must be 8-128 chars [A-Za-z0-9_-:.]","instance":"/v1/checkout"} |
| T025 | checkout | karta PLN → 201 CheckoutResponse (pending, method card, recurring, blikMode null, 1499 PLN, checkoutUrl fake Stripe) | przeszedł | {"subscriptionId":"1c06787b-a44e-471c-8696-f713adc81bcd","instanceId":"90ab8d6f-9a90-4d8c-b459-f1216096956a","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T026 | checkout | powtórka Idempotency-Key → 201, Idempotent-Replayed: true, ten sam subscriptionId | przeszedł | replayed=true |
| T027 | checkout | ten sam klucz, inna treść → 422 idempotency_key_reuse | przeszedł | {"type":"https://glucohost.example/problems/idempotency_key_reuse","title":"Unprocessable Entity","status":422,"code":"idempotency_key_reuse","detail":"Idempotency-Key was already used with a different request","instance":"/v1/checkout"} |
| T028 | checkout | fake Stripe dostał successUrl …/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID} i cancelUrl …&canceled=1 | przeszedł | http://localhost:4173/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID} \| http://localhost:4173/payment/return?ctx=order&canceled=1 |
| T029 | me | /me po checkout: status pending, suspensionReason null, instance.provisioning ≠ null | przeszedł | {"s":"pending","p":{"step":null,"failed":false,"waitlisted":false}} |
| T030 | webhook | zły podpis → 400 invalid_signature | przeszedł |  |
| T031 | webhook | brak Stripe-Signature → 400 invalid_signature | przeszedł |  |
| T032 | webhook | puste ciało → 400 empty_body | przeszedł | {"type":"https://glucohost.example/problems/empty_body","title":"Bad Request","status":400,"code":"empty_body","detail":"Empty body","instance":"/v1/webhooks/stripe"} |
| T033 | webhook | POST :3001/pay → checkout.session.completed 200 + invoice.paid 200 | przeszedł | {"checkout":200,"invoice":200} |
| T034 | webhook | po płatności: /me → subscription.status active, instance.state online (≤25 s) | przeszedł |  |
| T035 | webhook | duplikat event.id → 200 {received:true, duplicate:true} | przeszedł | [{"received":true,"duplicate":false},{"received":true,"duplicate":true}] |
| T036 | me | /me (active): klucze Me.required, role customer, status == subscription.status | przeszedł |  |
| T037 | suspensionReason | suspensionReason ZAWSZE obecne; null przy active (także suspendedAt, dataRetainedUntil) | przeszedł | {"r":null,"a":null,"d":null} |
| T038 | me/subscription | karta: billingMode recurring, paymentMethod card, blikMode null, nextBillingAt ISO, currentPeriodEnd ISO, renewalRequired false | przeszedł | {"id":"1c06787b-a44e-471c-8696-f713adc81bcd","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T05:50:24.000Z"," |
| T039 | me/subscription | booleany deletionScheduled, deletionRequestedByCustomer, cancelAtPeriodEnd = false | przeszedł |  |
| T040 | me | instance: state online, healthy boolean, provisioning null, settings.instanceSettings zachowane | przeszedł |  |
| T041 | me | GET /v1/me/backups → 200 {retentionDays, lastBackupAt, items[]} | przeszedł | {"retentionDays":14,"items":[],"lastBackupAt":null} |
| T042 | me | POST /v1/me/instance/restart → 202 {instanceId uuid, accepted true} | przeszedł | {"instanceId":"90ab8d6f-9a90-4d8c-b459-f1216096956a","accepted":true} |
| T043 | me | POST /v1/me/cancel → 200 Subscription, cancelAtPeriodEnd true, nextBillingAt null | przeszedł | {"id":"1c06787b-a44e-471c-8696-f713adc81bcd","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T05:50:24.000Z"," |
| T044 | me | POST /v1/me/resume → 200, cancelAtPeriodEnd false | przeszedł |  |
| T045 | checkout | checkout przy istniejącej subskrypcji → 409 subscription_exists | przeszedł | {"type":"https://glucohost.example/problems/subscription_exists","title":"Conflict","status":409,"code":"subscription_exists","detail":"Account already has a subscription","instance":"/v1/checkout"} |
| T046 | renew | renew przy billingMode recurring → 409 not_manual_renewal | przeszedł | {"type":"https://glucohost.example/problems/not_manual_renewal","title":"Conflict","status":409,"code":"not_manual_renewal","detail":"This subscription renews automatically","instance":"/v1/me/renew"} |
| T047 | audyt | alarmLow:false → dokładnie 1 wpis instance_settings.alarms_disabled (actor customer) | przeszedł | wpisów: 1 |
| T048 | audyt | meta wpisu alarms_disabled = {"keys":["alarmLow"]} – bez wartości progów | przeszedł | {"keys":["alarmLow"]} |
| T049 | checkout | karta EUR → 201, 349 EUR, method card, recurring, blikMode null | przeszedł | {"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":349,"currency":"EUR","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_2"} |
| T050 | checkout | pominięte method → domyślnie card (rok EUR 3490) | przeszedł | {"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":3490,"currency":"EUR","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_3"} |
| T051 | webhook | B: /pay → 200/200 | przeszedł | {"checkout":200,"invoice":200} |
| T052 | webhook | B po płatności EUR: status active | przeszedł |  |
| T053 | webhook | B: payments 349 EUR succeeded (bez manual_review) | przeszedł | [{"amount_minor":349,"currency":"EUR","status":"succeeded"}] |
| T054 | checkout | BLIK PLN → 201, method blik, blikMode manual_renewal, billingMode manual_renewal, 1499 PLN | przeszedł | {"method":"blik","provider":"stripe","billingMode":"manual_renewal","blikMode":"manual_renewal","amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_4"} |
| T055 | webhook | payment_intent.succeeded (BLIK) → 200 {received:true,duplicate:false} | przeszedł | {"received":true,"duplicate":false} |
| T056 | webhook | C po płatności BLIK: status active | przeszedł |  |
| T057 | me/subscription | BLIK: billingMode manual_renewal, paymentMethod blik, blikMode manual_renewal, nextBillingAt null, renewalRequired true | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-11-01 |
| T058 | renew | renew BLIK PLN → 201 {subscriptionId, payment{blik, manual_renewal, checkoutUrl}} | przeszedł | {"subscriptionId":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","payment":{"method":"blik","provider":"stripe","billingMode":"manual_renewal","blikMode":"manual_renewal","amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_5"}} |
| T059 | renew | renew: powtórka klucza → Idempotent-Replayed: true | przeszedł |  |
| T060 | renew | renew kartą (manual_renewal) → 201, blikMode null | przeszedł | {"method":"card","provider":"stripe","billingMode":"manual_renewal","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_6"} |
| T061 | renew | renew method=paypal → 422 method_not_available (method:"paypal") | przeszedł | {"type":"https://glucohost.example/problems/method_not_available","title":"Unprocessable Entity","status":422,"code":"method_not_available","detail":"Payment method paypal is not available","instance":"/v1/me/renew","method":"paypal"} |
| T062 | renew | renew bez Idempotency-Key → 400 idempotency_key_required | przeszedł |  |
| T063 | renew | renew BLIK przy planie EUR → 422 currency_not_supported_for_method {blik, EUR, [PLN]} (wymagało zmiany planu w bazie fake) | przeszedł | {"type":"https://glucohost.example/problems/currency_not_supported_for_method","title":"Unprocessable Entity","status":422,"code":"currency_not_supported_for_method","detail":"Payment method blik does not support EUR (allowed: PLN)","instance":"/v1/me/renew","method":"blik","currency":"EUR","allowed |
| T064 | checkout | BLIK + plan EUR → 422 currency_not_supported_for_method {method:blik, currency:EUR, allowedCurrencies:[PLN]} | przeszedł | {"type":"https://glucohost.example/problems/currency_not_supported_for_method","title":"Unprocessable Entity","status":422,"code":"currency_not_supported_for_method","detail":"Payment method blik does not support EUR (allowed: PLN)","instance":"/v1/checkout","method":"blik","currency":"EUR","allowed |
| T065 | checkout | 422 currency nie tworzy subskrypcji ani instancji | przeszedł |  |
| T066 | checkout | method=paypal (wyłączony) → 422 method_not_available (method:"paypal") | przeszedł | {"type":"https://glucohost.example/problems/method_not_available","title":"Unprocessable Entity","status":422,"code":"method_not_available","detail":"Payment method paypal is not available","instance":"/v1/checkout","method":"paypal"} |
| T067 | checkout | nieznany plan → 404 plan_not_found | przeszedł |  |
| T068 | checkout | zła subdomena → 422 subdomain_invalid | przeszedł | {"type":"https://glucohost.example/problems/subdomain_invalid","title":"Unprocessable Entity","status":422,"code":"subdomain_invalid","detail":"Subdomain is not allowed: invalid_chars","instance":"/v1/checkout","reason":"invalid_chars"} |
| T069 | checkout | zajęta subdomena → 409 subdomain_taken | przeszedł |  |
| T070 | checkout | apiSecret < 12 znaków → 422 validation_error | przeszedł | [{"field":"apiSecret","code":"too_small","message":"Too small: expected string to have >=12 characters"}] |
| T071 | instanceSettings | nieznany klucz w instanceSettings → 422 validation_error (nie invalid_instance_settings) | przeszedł | {"type":"https://glucohost.example/problems/validation_error","title":"Unprocessable Entity","status":422,"code":"validation_error","detail":"Request validation failed","instance":"/v1/checkout","errors":[{"field":"instanceSettings","code":"unrecognized_keys","message":"Unrecognized key: \"extra\""} |
| T072 | checkout | bez tokenu → 401 unauthorized | przeszedł |  |
| T073 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=40 → out_of_range | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","out_of_range"]] |
| T074 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=33.4 (luka 33,4–49) → out_of_range | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","out_of_range"]] |
| T075 | instanceSettings | 422 invalid_instance_settings: mg/dl bgHigh=700 → out_of_range | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","out_of_range"]] |
| T076 | instanceSettings | 422 invalid_instance_settings: mg/dl bgTargetTop=50 → out_of_range | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgTargetTop","out_of_range"]] |
| T077 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=16.7 → out_of_range (maks. 16,6) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgTargetTop","out_of_range"]] |
| T078 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=180 → wrong_units | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgTargetTop","wrong_units"]] |
| T079 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=50 → wrong_units (próg ≥ 50) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","wrong_units"]] |
| T080 | instanceSettings | 422 invalid_instance_settings: bgLow podane w jednostkach mg/dl dla trybu mmol → wrong_units | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","wrong_units"]] |
| T081 | instanceSettings | 422 invalid_instance_settings: jednostka tylko w settings.units=mmol, bgHigh=260 → wrong_units | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","wrong_units"]] |
| T082 | instanceSettings | 422 invalid_instance_settings: bgLow=90 > bgTargetBottom=80 → threshold_order (pole bgLow) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","threshold_order"]] |
| T083 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop (górna granica zakresu mmol) bez bgHigh (wartość przeliczona ≥ domyślny bgHigh) → threshold_order (pole bgLow) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","threshold_order"]] |
| T084 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60 + alarmTimeagoUrgent=true → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T085 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60, Urgent pominięte (domyślne 30) → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T086 | instanceSettings | 422 invalid_instance_settings: Warn=30, Urgent=30 → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T087 | instanceSettings | 422 invalid_instance_settings: dwa błędy naraz (bgHigh out_of_range + timeago_order) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","out_of_range"],["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T088 | instanceSettings | alarmTimeagoWarn=4 (min. 5) → 422 validation_error (strukturalny, nie invalid_instance_settings) | przeszedł | [{"field":"instanceSettings.alarmTimeagoWarn","code":"too_small","message":"Too small: expected number to be >=5"}] |
| T089 | instanceSettings | żaden z błędnych checkoutów nie zapisał subskrypcji („nic nie jest zapisywane”) | przeszedł | subskrypcji: 0 |
| T090 | dane zdrowotne | 422 invalid_instance_settings nie odsyła wartości progów z żądania | przeszedł |  |
| T091 | instanceSettings | alarmTimeagoWarn=60 + Urgent=90 → 201 | przeszedł | {"subscriptionId":"ede17718-fdd4-4beb-a5e1-ee7ee9af4ea1","instanceId":"74064c8b-3ca6-45db-957c-2ddeab5a229e","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T092 | instanceSettings | alarmTimeagoWarn=60 + Urgent=false (wyłączony → bez porównania) → 201 | przeszedł | {"subscriptionId":"ede17718-fdd4-4beb-a5e1-ee7ee9af4ea1","instanceId":"74064c8b-3ca6-45db-957c-2ddeab5a229e","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T093 | instanceSettings | wartości graniczne zakresu mmol (dolna i górna granica każdego progu) → 201 | przeszedł | {"subscriptionId":"ede17718-fdd4-4beb-a5e1-ee7ee9af4ea1","instanceId":"74064c8b-3ca6-45db-957c-2ddeab5a229e","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T094 | instanceSettings | alarmUrgentLow:false → 201 (backend nie blokuje) | przeszedł | {"subscriptionId":"ede17718-fdd4-4beb-a5e1-ee7ee9af4ea1","instanceId":"74064c8b-3ca6-45db-957c-2ddeab5a229e","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T095 | instanceSettings | alarmHigh:false + alarmLow:true → 201 | przeszedł | {"subscriptionId":"ede17718-fdd4-4beb-a5e1-ee7ee9af4ea1","instanceId":"74064c8b-3ca6-45db-957c-2ddeab5a229e","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T096 | audyt | G: jeden wpis alarms_disabled {"keys":["alarmUrgentLow"]}; alarmHigh:false i alarmLow:true nie tworzą wpisu | przeszedł | [{"keys":["alarmUrgentLow"]}] |
| T097 | checkout | wielokrotny checkout w stanie pending: nadal 1 subskrypcja (aktualizacja, nie duplikat) | przeszedł | subskrypcji: 1 |
| T098 | checkout | plan za 0 → 202, payment {method none, provider null, checkoutUrl null, blikMode null, amountMinor 0}; metoda/waluta niesprawdzane | przeszedł | {"subscriptionId":"1b5b8b14-7da8-44f6-9925-b65edbcb2efa","instanceId":"4ab6b8d5-1f1f-449d-9624-02f4883ad148","status":"pending","payment":{"method":"none","provider":null,"billingMode":"manual_renewal","blikMode":null,"amountMinor":0,"currency":"EUR","checkoutUrl":null},"instanceUrl":"https://qa-e-z |
| T099 | renew | renew planu darmowego → 409 free_plan (lub renewal_not_allowed) | przeszedł | {"type":"https://glucohost.example/problems/renewal_not_allowed","title":"Conflict","status":409,"code":"renewal_not_allowed","detail":"Renewal is not possible in the current state","instance":"/v1/me/renew"} |
| T100 | magic-link | POST /v1/auth/magic-link → 202 {accepted:true} | przeszedł | {"accepted":true} |
| T101 | magic-link | nieznany e-mail → identyczne 202 {accepted:true} (brak enumeracji) | przeszedł |  |
| T102 | magic-link | zły e-mail → 422 validation_error | przeszedł |  |
| T103 | magic-link | mail magic_link trafił do outboxu (≤15 s) | przeszedł |  |
| T104 | magic-link | link: http://localhost:4173/#/auth/verify?token=<base64url ≥40 zn.> (hashowy) | przeszedł | http://localhost:4173/#/auth/verify?token=<token> |
| T105 | magic-link | verify → 200 {session{token,tokenType Bearer,expiresAt ISO}} | przeszedł | ["session"] |
| T106 | magic-link | sesja z magic-linku: /me → 200, to samo konto | przeszedł |  |
| T107 | magic-link | powtórka użytego tokenu → 401 token_used | przeszedł | {"type":"https://glucohost.example/problems/token_used","title":"Unauthorized","status":401,"code":"token_used","detail":"This link has already been used","instance":"/v1/auth/magic-link/verify"} |
| T108 | magic-link | nieznany token → 401 invalid_token | przeszedł | {"type":"https://glucohost.example/problems/invalid_token","title":"Unauthorized","status":401,"code":"invalid_token","detail":"Link is invalid","instance":"/v1/auth/magic-link/verify"} |
| T109 | magic-link | krótki token "abc" → 401 invalid_token (kod + openapi; app/src/api/CONTRACT.md §7 i SMOKE.md twierdzą 422 validation_error) | przeszedł | faktycznie: 401 invalid_token |
| T110 | magic-link | pusty token "" → 422 validation_error | przeszedł | faktycznie: 422 validation_error |
| T111 | magic-link | brak pola token → 422 validation_error | przeszedł |  |
| T112 | magic-link | (przygotowanie) token #2 znaleziony po SHA-256 i przeterminowany w bazie fake | przeszedł | rowCount=1 |
| T113 | magic-link | przeterminowany token → 401 token_expired | przeszedł | {"type":"https://glucohost.example/problems/token_expired","title":"Unauthorized","status":401,"code":"token_expired","detail":"This link has expired","instance":"/v1/auth/magic-link/verify"} |
| T114 | magic-link | przeterminowany token drugi raz → nadal token_expired (nie token_used) | przeszedł | {"type":"https://glucohost.example/problems/token_expired","title":"Unauthorized","status":401,"code":"token_expired","detail":"This link has expired","instance":"/v1/auth/magic-link/verify"} |
| T115 | magic-link | magic_links przechowuje tylko hash (surowe tokeny nie występują w token_hash) | przeszedł | trafień: 0 |
| T116 | magic-link | konto bez hasła: magic link → 200 sesja | przeszedł |  |
| T117 | auth | logowanie hasłem na konto bez hasła → 401 invalid_credentials | przeszedł |  |
| T118 | admin | zły hasło → 401 invalid_credentials | przeszedł |  |
| T119 | admin | zły kod TOTP → 401 totp_required | przeszedł |  |
| T120 | admin | brak pola totp → 422 validation_error, errors[0].field = totp | przeszedł | [{"field":"totp","code":"invalid_type","message":"Invalid input: expected string, received undefined"}] |
| T121 | admin | totp "abcdef" → 422 validation_error | przeszedł |  |
| T122 | admin | konto klienta na /admin/login → 401 invalid_credentials | przeszedł |  |
| T123 | admin | poprawne hasło + TOTP → 200 {session{Bearer, expiresAt}} | przeszedł | ["session"] |
| T124 | admin | sesja admina ważna ≈2 h (115–125 min) | przeszedł | 120 min |
| T125 | admin | ten sam kod TOTP drugi raz → 401 totp_required (anty-replay) | przeszedł |  |
| T126 | admin | admin na /auth/login → 401 invalid_credentials | przeszedł |  |
| T127 | me | admin /me → role admin; status/subscription/instance = null; wszystkie klucze Me.required obecne | przeszedł | {"id":"12b0ba56-761b-4264-bc53-1a2f962f44e3","email":"<email>","role":"admin","locale":"en","timezone":"UTC","createdAt":"2026-10-01T05:50:22.233Z","status":null,"subscription":null,"instance":null} |
| T128 | admin | admin na /me/subscription → 403 forbidden | przeszedł |  |
| T129 | admin | admin na POST /checkout → 403 forbidden | przeszedł |  |
| T130 | admin | klient na /admin/accounts → 403 admin_2fa_required | przeszedł |  |
| T131 | admin | /admin/accounts bez tokenu → 401 unauthorized | przeszedł |  |
| T132 | webhook | customer.subscription.deleted → 200 | przeszedł | {"received":true,"duplicate":false} |
| T133 | suspensionReason | B (brak płatności): status suspended, suspensionReason "payment", suspendedAt i dataRetainedUntil ISO, renewalRequired false | przeszedł | {"id":"369697b1-586b-4b3d-9b13-f1b93bc7ea6a","status":"suspended","plan":{"id":"standard-month-eur","name":"Standard","priceMinor":349,"currency":"EUR","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T05:50:25.000Z" |
| T134 | suspensionReason | B /me: status suspended zgodny z subscription.status, reason payment | przeszedł |  |
| T135 | checkout | checkout na koncie zawieszonym z braku płatności → 409 subscription_exists, BEZ suspensionReason | przeszedł | {"type":"https://glucohost.example/problems/subscription_exists","title":"Conflict","status":409,"code":"subscription_exists","detail":"Account already has a subscription","instance":"/v1/checkout"} |
| T136 | renew | renew na recurring zawieszonym z braku płatności → 409 not_manual_renewal, BEZ suspensionReason | przeszedł | {"type":"https://glucohost.example/problems/not_manual_renewal","title":"Conflict","status":409,"code":"not_manual_renewal","detail":"This subscription renews automatically","instance":"/v1/me/renew"} |
| T137 | admin | suspend na koncie już zawieszonym → 409 transition_not_allowed | przeszedł |  |
| T138 | admin | unsuspend konta niezawieszonego przez admina → 409 not_suspended_by_admin | przeszedł |  |
| T139 | admin/accounts | C przed zawieszeniem: suspendedByAdmin false, paidWhileAdminSuspended false (boolean), unrefundedPayments [] | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"active","clientStatus":"active","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-11-01T05:50:25.000Z","deleteAfter":null,"suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefundedPayments":[]} |
| T140 | admin | suspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T141 | admin | suspend z id nie-uuid → 422 validation_error | przeszedł | faktycznie 422 validation_error |
| T142 | admin | suspend → 200 {id, status:"suspended"} | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"suspended"} |
| T143 | suspensionReason | C: status suspended, suspensionReason "admin", suspendedAt/dataRetainedUntil ISO, renewalRequired false | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"suspended","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-11 |
| T144 | suspensionReason | C /me: status suspended zgodny z subscription (reason admin) | przeszedł | {"s":"suspended"} |
| T145 | suspensionReason | C /me: instance.state przechodzi na stopped po zawieszeniu (reconcile asynchroniczny, ≤20 s; natychmiast po 200 jeszcze online) | przeszedł | /me tuż po suspend: instance.state=online |
| T146 | 409 suspended_by_admin | POST /me/renew → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł | {"type":"https://glucohost.example/problems/suspended-by-admin","title":"Conflict","status":409,"code":"suspended_by_admin","detail":"This account was suspended by an administrator; a payment will not restore it. Contact support.","instance":"/v1/me/renew","suspensionReason":"admin"} |
| T147 | 409 suspended_by_admin | POST /checkout → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł | {"type":"https://glucohost.example/problems/suspended-by-admin","title":"Conflict","status":409,"code":"suspended_by_admin","detail":"This account was suspended by an administrator; a payment will not restore it. Contact support.","instance":"/v1/checkout","suspensionReason":"admin"} |
| T148 | 409 suspended_by_admin | kolejność walidacji: BLIK+plan EUR na koncie zawieszonym przez admina → 409 suspended_by_admin (nie 422 currency), jak w CONTRACT.md §4 | przeszedł | faktycznie 409 suspended_by_admin |
| T149 | webhook | payment_intent.succeeded na koncie zawieszonym przez admina → 200 {received:true} | przeszedł | {"received":true,"duplicate":false} |
| T150 | paidWhileAdminSuspended | po płatności na zawieszonym: paidWhileAdminSuspended true (≤20 s) | przeszedł |  |
| T151 | suspensionReason | po płatności status nadal suspended / reason admin (płatność nie odblokowuje) | przeszedł | {"s":"suspended","r":"admin"} |
| T152 | paidWhileAdminSuspended | C: paidWhileAdminSuspended === true (typeof boolean); unrefundedPayments = tablica z 1 pozycją {id uuid, amountMinor 1499, currency PLN, receivedAt ISO} | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"suspended","clientStatus":"suspended","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-12-01T05:50:25.000Z","deleteAfter":"2026-12-14T05:50:27.655Z","suspendedByAdmin":true,"paidWhileAdminSuspended":true,"unr |
| T153 | paidWhileAdminSuspended | dla KAŻDEGO konta: paidWhileAdminSuspended jest boolean, unrefundedPayments tablicą, flaga ⇔ tablica niepusta | przeszedł |  |
| T154 | paidWhileAdminSuspended | inne konta z subskrypcją (A, B, E, G…): paidWhileAdminSuspended false | przeszedł |  |
| T155 | admin/accounts | B: clientStatus suspended, suspendedByAdmin false | przeszedł | {"id":"369697b1-586b-4b3d-9b13-f1b93bc7ea6a","status":"suspended","clientStatus":"suspended","billingMode":"recurring","planId":"standard-month-eur","currentPeriodEnd":"2026-11-01T05:50:25.000Z","deleteAfter":"2026-12-14T05:50:27.366Z","suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefu |
| T156 | admin/accounts | D (bez subskrypcji): subscription null, subdomain null | przeszedł | {"id":"0dede784-9332-4d6b-a4e6-aa447a8a5677","email":"<email>","createdAt":"2026-10-01T05:50:26.560Z","deleted":false,"subscription":null,"subdomain":null} |
| T157 | admin/accounts | konto admina nie występuje na liście (role=customer) | przeszedł |  |
| T158 | admin | GET /admin/instances → 200 {capacity, items[]} | przeszedł | {"total":192,"used":4,"free":188} |
| T159 | admin | GET /admin/webhooks → 200 {items[]} | przeszedł |  |
| T160 | admin | GET /admin/webhooks?status=bogus → 422 (openapi: query status ∈ enum received\|processed\|ignored\|skipped_stale\|manual_review\|failed\|rejected) | **NIE** | faktycznie 200 – openapi: status ∈ enum, kod: pageQuery.status = dowolny string ≤40 |
| T161 | admin | unsuspend → 200 {id, status:"active"} | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"active"} |
| T162 | suspensionReason | po unsuspend: status active, suspensionReason null, suspendedAt null, dataRetainedUntil null | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-12-01 |
| T163 | paidWhileAdminSuspended | po unsuspend flaga nadal true do oznaczenia zwrotu (WEBHOOKS.md) | przeszedł | true |
| T164 | admin | unsuspend ponownie → 409 not_suspended_by_admin | przeszedł |  |
| T165 | mark-refunded | nieznane id → 404 payment_not_found | przeszedł |  |
| T166 | mark-refunded | płatność nieodebrana na koncie zawieszonym przez admina → 409 payment_not_received_on_admin_suspended | przeszedł |  |
| T167 | mark-refunded | id nie-uuid → 422 validation_error | przeszedł | faktycznie 422 validation_error |
| T168 | mark-refunded | 200 {id, refundHandledAt ISO, alreadyMarked:false} | przeszedł | {"id":"9c0b722c-0711-44d6-83bc-f259e60fca42","refundHandledAt":"2026-10-01T05:50:28.775Z","alreadyMarked":false} |
| T169 | mark-refunded | powtórka → 200, alreadyMarked:true, ten sam refundHandledAt | przeszedł | {"id":"9c0b722c-0711-44d6-83bc-f259e60fca42","refundHandledAt":"2026-10-01T05:50:28.775Z","alreadyMarked":true} |
| T170 | paidWhileAdminSuspended | po mark-refunded: paidWhileAdminSuspended false, unrefundedPayments [] | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","status":"active","clientStatus":"active","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-12-01T05:50:25.000Z","deleteAfter":null,"suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefundedPayments":[]} |
| T171 | audyt | payment.received_on_admin_suspended ×1 i payment.refund_marked ×1 (powtórka nie dopisuje) | przeszedł | {"payment.received_on_admin_suspended":1,"payment.refund_marked":1} |
| T172 | 401 | GET /v1/me/subscription bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T173 | 401 | POST /v1/me/cancel bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T174 | 401 | POST /v1/me/resume bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T175 | 401 | POST /v1/me/instance/restart bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T176 | 401 | GET /v1/me/backups bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T177 | 401 | DELETE /v1/me bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T178 | 401 | GET /v1/admin/instances bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T179 | 401 | GET /v1/admin/webhooks bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T180 | 401 | POST /v1/admin/subscriptions/{id}/suspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T181 | 401 | POST /v1/admin/subscriptions/{id}/unsuspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T182 | 401 | POST /v1/admin/payments/{id}/mark-refunded bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T183 | 404 | POST /me/cancel bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T184 | 404 | POST /me/resume bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T185 | 404 | POST /me/renew bez subskrypcji → 404 subscription_not_found | przeszedł | {"type":"https://glucohost.example/problems/subscription_not_found","title":"Not Found","status":404,"code":"subscription_not_found","detail":"No subscription","instance":"/v1/me/renew"} |
| T186 | 404 | POST /me/instance/restart bez instancji → 404 | przeszedł | 404 instance_not_found |
| T187 | 409 | POST /me/cancel przy pending → 409 cancel_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/cancel_not_allowed","title":"Conflict","status":409,"code":"cancel_not_allowed","detail":"Only an active subscription can be changed","instance":"/v1/me/cancel"} |
| T188 | 409 | POST /me/resume przy pending → 409 cancel_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/cancel_not_allowed","title":"Conflict","status":409,"code":"cancel_not_allowed","detail":"Only an active subscription can be changed","instance":"/v1/me/resume"} |
| T189 | 409 | POST /me/instance/restart przy pending → 409 (instance_not_running) | przeszedł | 409 instance_not_running |
| T190 | 422 | DELETE /me {confirm:"yes"} → 422 validation_error | przeszedł | [{"field":"confirm","code":"invalid_value","message":"Invalid input: expected \"DELETE\""}] |
| T191 | 202 | DELETE /me {confirm:"DELETE"} (konto testowe bez subskrypcji) → 202 {accepted:true, deleteAfter} | przeszedł | {"accepted":true,"deleteAfter":null,"note":"Data will be erased after deleteAfter. Sessions have been revoked."} |
| T192 | 202 | po DELETE /me token konta jest nieważny (sesje unieważnione) → 401 | przeszedł | 401 |
| T193 | 422 | POST /auth/login bez hasła → 422 validation_error | przeszedł |  |
| T194 | 403 | GET /v1/admin/instances sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T195 | 403 | GET /v1/admin/webhooks sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T196 | 403 | POST /v1/admin/subscriptions/{id}/suspend sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T197 | 403 | POST /v1/admin/payments/{id}/mark-refunded sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T198 | 404 | unsuspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T199 | 404 | resume nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T200 | admin | resume konta zawieszonego z braku płatności → 200 {id, status:"active"} | przeszedł | {"id":"369697b1-586b-4b3d-9b13-f1b93bc7ea6a","status":"active"} |
| T201 | suspensionReason | B po admin resume: status active, suspensionReason null | przeszedł | null |
| T202 | 409 | resume konta aktywnego → 409 transition_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/transition_not_allowed","title":"Conflict","status":409,"code":"transition_not_allowed","detail":"Cannot resume from active","instance":"/v1/admin/subscriptions/369697b1-586b-4b3d-9b13-f1b93bc7ea6a/resume"} |
| T203 | 409 | retry-provisioning na koncie aktywnym → 409 | przeszedł | 409 transition_not_allowed |
| T204 | admin | GET /admin/webhooks: element ma pola id, provider, eventId, type, status, receivedAt, attempts | przeszedł | ["id","provider","eventId","type","status","receivedAt","processedAt","attempts","lastError","resolution"] |
| T205 | 404 | resolve nieistniejącego zdarzenia → 404 webhook_event_not_found | przeszedł |  |
| T206 | 422 | resolve z krótkim reason → 422 validation_error | przeszedł |  |
| T207 | 409 | resolve zdarzenia niebędącego w manual_review → 409 not_in_review | przeszedł | {"type":"https://glucohost.example/problems/not_in_review","title":"Conflict","status":409,"code":"not_in_review","detail":"Event is not awaiting manual review","instance":"/v1/admin/webhooks/9/resolve"} |
| T208 | webhook | invoice.paid z niezgodną kwotą → 200 (przyjęty) | przeszedł | {"received":true,"duplicate":false} |
| T209 | admin | GET /admin/webhooks?status=manual_review pokazuje zdarzenie z niezgodną kwotą | przeszedł | {"id":10,"status":"manual_review","lastError":"amount_or_currency_mismatch"} |
| T210 | admin | resolve reject → 200 {id, status:"rejected"} | przeszedł | {"id":10,"status":"rejected"} |
| T211 | logout | klient: POST /auth/logout → 204 bez ciała | przeszedł | status 204 |
| T212 | logout | klient: token po logout → 401 unauthorized | przeszedł | 401 |
| T213 | logout | klient: logout unieważnia WSZYSTKIE tokeny konta (także z magic-linku) → 401 | przeszedł |  |
| T214 | logout | klient: ponowny logout martwym tokenem → 401 | przeszedł |  |
| T215 | logout | logout bez tokenu → 401 | przeszedł |  |
| T216 | logout | klient: ponowne logowanie hasłem → 200 i nowy token działa | przeszedł |  |
| T217 | auth | złe hasło → 401 invalid_credentials | przeszedł |  |
| T218 | logout | admin: POST /auth/logout → 204 bez ciała | przeszedł | status 204 |
| T219 | logout | admin: token po logout → 401 na /me i /admin/accounts (unieważniony) | przeszedł | 401/401 |
| T220 | adapter frontu | getPlans() → tablica PlanDto (rozpakowane {items}), maxInstances number | przeszedł |  |
| T221 | adapter frontu | getPaymentCapabilities(): currencies/blikMode/reminderDays zgodne z PaymentCapabilitiesDto | przeszedł |  |
| T222 | adapter frontu | getStatus() → capacity.{total,taken,free} | przeszedł |  |
| T223 | adapter frontu | signup() zapisuje token (gh-session-token) i zwraca SignupResultDto | przeszedł |  |
| T224 | adapter frontu | getMe() bez subskrypcji: status/subscription/instance === null (nie undefined), role customer | przeszedł |  |
| T225 | adapter frontu | getSession() → {authenticated:true, email, role:customer} | przeszedł |  |
| T226 | adapter frontu | getSubscription() bez subskrypcji → ApiError{code subscription_not_found, status 404} | przeszedł | {"type":"https://glucohost.example/problems/subscription_not_found","title":"Not Found","status":404,"code":"subscription_not_found","detail":"No subscription","instance":"/v1/me/subscription"} |
| T227 | adapter frontu | checkout() 422 → ApiError{code invalid_instance_settings, errors[0]={field instanceSettings.bgTargetTop, code wrong_units}} | przeszedł | {"type":"https://glucohost.example/problems/invalid_instance_settings","title":"Unprocessable Entity","status":422,"code":"invalid_instance_settings","detail":"bgTargetTop: bgTargetTop looks like mg/dL but units=mmol; thresholds are interpreted in the requested units – send mmol/L (5.6–16.6) or set  |
| T228 | adapter frontu | checkout() BLIK+EUR → ApiError{currency_not_supported_for_method, method blik, currency EUR, allowedCurrencies [PLN]} przepisane przez problem.ts | przeszedł | {"type":"https://glucohost.example/problems/currency_not_supported_for_method","title":"Unprocessable Entity","status":422,"code":"currency_not_supported_for_method","detail":"Payment method blik does not support EUR (allowed: PLN)","instance":"/v1/checkout","method":"blik","currency":"EUR","allowed |
| T229 | adapter frontu | checkout() BLIK PLN → CheckoutResponseDto (pending, payment.blikMode manual_renewal) | przeszedł |  |
| T230 | adapter frontu | getSubscription() pending: klucz suspensionReason obecny i null | przeszedł | {"id":"db80eaf4-3b41-4d44-b785-6cdeacbc45a1","status":"pending","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":null,"next |
| T231 | adapter frontu | verifyMagicLink() → SessionTokenDto i zapis tokenu | przeszedł |  |
| T232 | adapter frontu | verifyMagicLink() powtórka → ApiError token_used; ważna sesja NIE jest kasowana (SIGN_IN_PATHS) | przeszedł | {"type":"https://glucohost.example/problems/token_used","title":"Unauthorized","status":401,"code":"token_used","detail":"This link has already been used","instance":"/v1/auth/magic-link/verify"} |
| T233 | adapter frontu | logout() klienta: 204 obsłużone, token lokalny usunięty | przeszedł |  |
| T234 | adapter frontu | logout() martwym tokenem: 401 połknięty, token usunięty | przeszedł |  |
| T235 | adapter frontu | getMe() martwym tokenem → ApiError unauthorized i lokalny token skasowany | przeszedł |  |
| T236 | adapter frontu | adminLogin() (nowy kod po wylogowaniu) → SessionTokenDto, token zapamiętany | przeszedł |  |
| T237 | adapter frontu | admin getSession() → role admin | przeszedł |  |
| T238 | adapter frontu | listAdminCustomers(): paidWhileAdminSuspended boolean, unrefundedPayments tablica, plan trial\|standard, accountStatus ∈ AccountStatus | przeszedł | [{"id":"db80eaf4-3b41-4d44-b785-6cdeacbc45a1","email":"<email>","subdomain":"qa-h-zdred","plan":"standard","accountStatus":"pending","suspendedByAdmin":false,"billingMode":"manual_renewal","unrefundedPayments":[],"paidWhileAdminSuspended":false,"country":null,"mrrMinorEur":null,"instanceState":null} |
| T239 | adapter frontu | listAdminCustomers() pomija konta bez subskrypcji (D) | przeszedł |  |
| T240 | adapter frontu | adapter na NAGRANEJ odpowiedzi /admin/accounts (niezwrócona wpłata): C.paidWhileAdminSuspended true, suspendedByAdmin true, unrefundedPayments[0].amountMinor 1499 | przeszedł | {"id":"d3e8bc6f-d118-4717-9618-5e30f0fe6a63","email":"<email>","subdomain":"qa-c-zdred","plan":"standard","accountStatus":"suspended","suspendedByAdmin":true,"billingMode":"manual_renewal","unrefundedPayments":[{"id":"9c0b722c-0711-44d6-83bc-f259e60fca42","amountMinor":1499,"currency":"PLN","receive |
| T241 | adapter frontu | filtr „refund” zwraca tylko konta z paidWhileAdminSuspended (1 konto: C) | przeszedł | 1 |
| T242 | logout | admin: logout przez adapter frontu → token unieważniony (401) | przeszedł |  |
| T243 | typy frontu | NS_LANGUAGES (types.ts) == enum InstanceSettings.language (openapi), 24 kody | przeszedł | {"front":24,"spec":24} |
| T244 | typy frontu | AccountStatus (ACCOUNT_TRANSITIONS) == enum Subscription.status (openapi) | przeszedł |  |
| T245 | logi | launcher.out.log (1 linii): brak adresów e-mail testu i admina | przeszedł | 0 |
| T246 | logi | launcher.out.log: brak wartości progów glikemii, nazw pól progów i API_SECRET | przeszedł |  |
| T247 | logi | launcher.out.log: brak tokenów magic-link (4) i JWT (16) | przeszedł | trafień: 0 |
| T248 | audyt | audit_log (43 wierszy): brak pełnych adresów e-mail | przeszedł | 0 |
| T249 | audyt | audit_log: brak lokalnej części adresu e-mail (informacyjnie: zbieżność z nazwą subdomeny) | przeszedł | [] |
| T250 | audyt | audit_log: brak wartości progów i nazw pól bgLow/bgHigh/…/dataSource/apiSecret | przeszedł | {"n":[]} |
| T251 | audyt | audit_log: brak tokenów magic-link, JWT i API_SECRET | przeszedł |  |
| T252 | dane zdrowotne | webhook_events: bez adresów e-mail i bez progów glikemii | przeszedł | {"email":false,"thresholds":false,"tokens":false,"apiSecret":false} |
| T253 | dane zdrowotne | idempotency_keys (response_body zapisany z odpowiedzią): bez adresów e-mail i bez progów glikemii | przeszedł | wiersze z e-mailem: 0, kolumny: [] |
| T254 | dane zdrowotne | API_SECRET nie występuje jawnie w żadnej tabeli (instances.api_secret_enc zaszyfrowane) | przeszedł | {"webhook_events":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"idempotency_keys":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"magic_links":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"email_outbox":{"email":true,"thresholds":fal |
| T255 | dane zdrowotne | magic_links bez surowych tokenów | przeszedł |  |
| T256 | dane zdrowotne | żadna z 122 odpowiedzi 4xx nie odsyła e-maila, progów, API_SECRET ani tokenu z żądania | przeszedł | [] |
