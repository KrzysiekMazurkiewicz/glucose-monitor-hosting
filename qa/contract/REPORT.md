# Raport testów kontraktowych front ↔ backend — ns-hosting (v2, po poprawkach)

Data uruchomienia: 1.10.2026, 08:05:10 (Europe/Warsaw). Poprzednia wersja: `REPORT.v1.md` (255/256). Uruchomienie: `./run.sh` w tym katalogu; typy frontu: `npm run typecheck`.

## Wynik

| | v1 (przed poprawkami) | v2 (teraz) |
|---|---|---|
| Przypadki kontraktowe | 255 / 256 przeszło (1 nie) | **288 / 288 przeszło (0 nie)** |
| Odpowiedzi nagrane z API | 217 | 236 |
| Odpowiedzi sprawdzone schematem openapi | 209 | 232 |
| Odpowiedzi z uwagami walidatora (status niezadeklarowany / pole spoza schematu) | 4 + 12 uwag o polach | **0** |
| Błędy `tsc` na fixture'ach z typami frontu | 4 | **0** (fixtures: 175) |
| Pary operacja+status z openapi zaobserwowane | 90 z 108 | 110 z 125 (spec urosła o 17 zadeklarowanych odpowiedzi) |
| Odpowiedzi 4xx inne niż `application/problem+json` | 0 | 0 |

Backend (uruchomione u mnie przed testem kontraktowym): `npx vitest run` → **15 plików, 450/450 testów przeszło** (73,96 s); `npx tsc --noEmit` → **czysty (kod wyjścia 0)**. Surowy wynik vitest: `vitest.out.txt`.

Kod backendu (`backend/src`, `backend/openapi.yaml`) i frontu (`app/src`) nie był przeze mnie modyfikowany. Proces `node serve.mjs` na :4173 (PID 1447697) działa dalej. Launcher po teście zatrzymany, test na świeżej bazie.

## Rozbieżności z v1 — status

| # | Rozbieżność z v1 | Status w v2 | Dowód |
|---|---|---|---|
| R1 | `GET /v1/admin/webhooks?status=bogus` → 200 zamiast 422 | **ZNIKŁA** | T160: 422 `validation_error`, `errors[0].field="status"`; T161: wartość z enuma (`manual_review`) → 200 |
| R2 | 403/422 niezadeklarowane w openapi (4 odpowiedzi) | **ZNIKŁA** | T258–T262 (openapi deklaruje 403 dla `GET /me/subscription` i `POST /checkout`, 422 dla `suspend`, `mark-refunded`, `GET /admin/webhooks`); T270 (brak uwag walidatora we wszystkich 236 odpowiedziach) |
| R3 | Pola `method`, `currency`, `allowedCurrencies`, `reason` nieopisane w `Problem` | **ZNIKŁA** | T263–T268 (pola są w schemacie; `reason` ma enum `too_short,too_long,invalid_chars,invalid_edges,reserved`, `method` enum `card,blik,paypal`); walidator nie zgłasza już żadnych pól spoza schematu |
| R4 | Typy frontu: brak `invalid_signature`, `webhook_event_not_found`, `not_in_review` w `ProblemCode` i `reason` w `ProblemDetails` (4 błędy tsc) | **ZNIKŁA** — `app/src/api/types.ts` został poprawiony (zmodyfikowany 07:55; zawiera te trzy kody i `reason?: string`); `tsc` na fixture'ach: 0 błędów | `tsc.out.txt` (pusty), `tsc.v1.out.txt` (stare 4 błędy) |
| R5 | Dokumentacja (`app/src/api/CONTRACT.md` §7, `/workspace/smoke/SMOKE.md`): krótki token magic-link → 422 | **ZNIKŁA** — oba dokumenty mówią teraz: krótki token (`abc`) → 401 `invalid_token`, dopiero pusty → 422 (sprawdzone odczytem plików, zgodne z zachowaniem API) | `{"token":"abc"}` → 401 `invalid_token`; `{"token":""}` → 422 |
| R6 | Asynchroniczny reconcile po `suspend` (`instance.state` chwilę `online`) | **NADAL** (informacyjnie, zachowanie zamierzone) | test czeka do 20 s |

### Nowe asercje i zmiany w testach (tylko tam, gdzie oczekiwanie wynikało z błędu w spec)
- `areas/06-suspension.ts`: T160 oczekuje teraz 422 `validation_error` z `errors[0].field="status"` (wcześniej asercja była już napisana wg spec i padała; poprawiono komunikat i dodano warunek na `code`/pole); dodany T161 (poprawna wartość enuma → 200).
- `areas/10-spec-declarations.ts` (nowy): deklaracje 403/422 w openapi, pola `Problem` (`method`, `currency`, `allowedCurrencies`, `reason`) + enumy, parametr `status` jako enum, brak uwag walidatora w całym przebiegu.
- `areas/066-new-statuses.ts` (nowy): spec zadeklarowała dodatkowe odpowiedzi, które w v1 nie były w ogóle wywołane. Testuję je na żywym backendzie: sesja admina na `POST /me/renew|cancel|resume|instance/restart`, `GET /me/backups`, `DELETE /me` → 403 `forbidden` (6 przypadków, nic nie zmienia danych); sesja klienta na `resume|unsuspend|retry-provisioning|resolve` → 403 `admin_2fa_required` (4); nie-UUID w `{id}` dla `resume|unsuspend|retry-provisioning` → 422 (3); `limit=0|201|abc` na `/admin/accounts` i `/admin/instances` → 422 (4) + kontrola `limit=200` → 200. **Wszystkie 18 przeszło**, odpowiedzi zgodne ze schematem.
- Pozostałe obszary nie były zmieniane.

## Nadal nie sprawdzone / ograniczenia
- 15 par operacja+status z openapi bez obserwacji: wszystkie odpowiedzi **429** (8: `subdomain/available`, `waitlist`, `signup`, `auth/login`, `auth/magic-link`, `magic-link/verify`, `admin/login`, `checkout` — limity w launcherze podniesione do 100000); `GET /v1/me` 403 (`admin_2fa_required` dla sesji admina bez 2FA — nie ma jak jej uzyskać w teście); `DELETE /v1/me` 409; `POST /v1/me/renew` 401; `POST /v1/admin/webhooks/{id}/resolve` 401; `POST /v1/admin/subscriptions/{id}/resume` 401; `.../retry-provisioning` 200 i 401. Pełna lista pokrycia: sekcja „Pokrycie”.
- `resolve` z rozstrzygnięciem „approve” (200) nie testowane (przetestowano reject).
- Nie sprawdzono: prawdziwego Stripe/PayPal (PayPal wyłączony), prawdziwego Dockera/Mongo/Redis/BullMQ, `BLIK_RECURRING_ENABLED=true`, wielu węzłów, `npm run dev:api`, przeglądarki/UI (adapter `http.ts` testowany w Node bez DOM), cookies/CSRF, cache w przeglądarce.
- Skan wycieków (obszar 09): brak pełnych e-maili, progów, tokenów i `API_SECRET` w `audit_log`, `webhook_events`, `idempotency_keys`, `magic_links` oraz w 123 odpowiedziach 4xx. **Słaby dowód dla logów:** logger launchera jest wyciszony, `launcher.out.log` zawiera tylko linię `SMOKE READY`; prawdziwe logi backendu nie były sprawdzone na żywo. Tabele `email_outbox` (e-mail, link) i `instances` (ustawienia) zawierają dane z założenia — nie traktowane jako wyciek.
- Zmiany w bazie fake (jawne w nazwach przypadków): przeterminowanie magic-linka (`token_expired`) i plan EUR przy renew BLIK. TOTP admina z endpointu kontrolnego launchera. Pojemność launchera podniesiona przez `SMOKE_ENV` w `run.sh`.
- Nic nie testowano na produkcji/QNAP.

## Pokrycie
Niepokryte pary operacja+status z openapi (15 z 125):
- GET /v1/subdomain/{name}/available 429
- POST /v1/waitlist 429
- POST /v1/signup 429
- POST /v1/auth/login 429
- POST /v1/auth/magic-link 429
- POST /v1/auth/magic-link/verify 429
- POST /v1/admin/login 429
- POST /v1/checkout 429
- GET /v1/me 403
- DELETE /v1/me 409
- POST /v1/me/renew 401
- POST /v1/admin/webhooks/{id}/resolve 401
- POST /v1/admin/subscriptions/{id}/resume 401
- POST /v1/admin/subscriptions/{id}/retry-provisioning 200
- POST /v1/admin/subscriptions/{id}/retry-provisioning 401

## Pliki
- Raport: `REPORT.md` (v2), `REPORT.v1.md` (poprzedni), `REPORT.partial.md` + `partial/*.json` (zapisy częściowe; `partial/results.v1.json` = wynik v1)
- Testy: `areas/01-public.ts`, `02-customers.ts`, `03-instance-settings.ts`, `04-magic-link.ts`, `05-admin.ts`, `06-suspension.ts`, `065-extra-endpoints.ts`, `066-new-statuses.ts` (nowy), `07-logout.ts`, `08-front-adapter.ts`, `09-leaks.ts`, `10-spec-declarations.ts` (nowy)
- Infrastruktura: `lib.ts`, `common.ts`, `run.ts`, `run.sh`, `report-util.ts`, `gen-fixtures.ts`, `adapter-entry.ts`, `build-adapter.mjs`
- Wyniki: `partial/results.json`, `fixtures.generated.ts`, `tsc.out.txt` (v1: `tsc.v1.out.txt`), `run.out.txt`, `vitest.out.txt`
- Logi launchera: `launcher.out.log`, `launcher.final.log`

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
| T025 | checkout | karta PLN → 201 CheckoutResponse (pending, method card, recurring, blikMode null, 1499 PLN, checkoutUrl fake Stripe) | przeszedł | {"subscriptionId":"d12984a3-c231-4008-a659-2099e1f56cb0","instanceId":"81f97d9d-e7ea-45dc-9822-b2761ecef500","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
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
| T038 | me/subscription | karta: billingMode recurring, paymentMethod card, blikMode null, nextBillingAt ISO, currentPeriodEnd ISO, renewalRequired false | przeszedł | {"id":"d12984a3-c231-4008-a659-2099e1f56cb0","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T06:03:33.000Z"," |
| T039 | me/subscription | booleany deletionScheduled, deletionRequestedByCustomer, cancelAtPeriodEnd = false | przeszedł |  |
| T040 | me | instance: state online, healthy boolean, provisioning null, settings.instanceSettings zachowane | przeszedł |  |
| T041 | me | GET /v1/me/backups → 200 {retentionDays, lastBackupAt, items[]} | przeszedł | {"retentionDays":14,"items":[],"lastBackupAt":null} |
| T042 | me | POST /v1/me/instance/restart → 202 {instanceId uuid, accepted true} | przeszedł | {"instanceId":"81f97d9d-e7ea-45dc-9822-b2761ecef500","accepted":true} |
| T043 | me | POST /v1/me/cancel → 200 Subscription, cancelAtPeriodEnd true, nextBillingAt null | przeszedł | {"id":"d12984a3-c231-4008-a659-2099e1f56cb0","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T06:03:33.000Z"," |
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
| T057 | me/subscription | BLIK: billingMode manual_renewal, paymentMethod blik, blikMode manual_renewal, nextBillingAt null, renewalRequired true | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-11-01 |
| T058 | renew | renew BLIK PLN → 201 {subscriptionId, payment{blik, manual_renewal, checkoutUrl}} | przeszedł | {"subscriptionId":"4d97ef92-664b-4715-a4de-faf487e4bd1f","payment":{"method":"blik","provider":"stripe","billingMode":"manual_renewal","blikMode":"manual_renewal","amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pay/cs_fake_5"}} |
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
| T080 | instanceSettings | 422 invalid_instance_settings: mg/dl bgLow w jednostkach mg/dl dla trybu mmol → wrong_units | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","wrong_units"]] |
| T081 | instanceSettings | 422 invalid_instance_settings: jednostka tylko w settings.units=mmol, bgHigh=260 → wrong_units | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","wrong_units"]] |
| T082 | instanceSettings | 422 invalid_instance_settings: bgLow=90 > bgTargetBottom=80 → threshold_order (pole bgLow) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","threshold_order"]] |
| T083 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=16.6 bez bgHigh (299 ≥ domyślne 260) → threshold_order (pole bgLow) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgLow","threshold_order"]] |
| T084 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60 + alarmTimeagoUrgent=true → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T085 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60, Urgent pominięte (domyślne 30) → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T086 | instanceSettings | 422 invalid_instance_settings: Warn=30, Urgent=30 → timeago_order | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T087 | instanceSettings | 422 invalid_instance_settings: dwa błędy naraz (bgHigh out_of_range + timeago_order) | przeszedł | status=422 code=invalid_instance_settings errors=[["instanceSettings.bgHigh","out_of_range"],["instanceSettings.alarmTimeagoWarn","timeago_order"]] |
| T088 | instanceSettings | alarmTimeagoWarn=4 (min. 5) → 422 validation_error (strukturalny, nie invalid_instance_settings) | przeszedł | [{"field":"instanceSettings.alarmTimeagoWarn","code":"too_small","message":"Too small: expected number to be >=5"}] |
| T089 | instanceSettings | żaden z błędnych checkoutów nie zapisał subskrypcji („nic nie jest zapisywane”) | przeszedł | subskrypcji: 0 |
| T090 | dane zdrowotne | 422 invalid_instance_settings nie odsyła wartości progów z żądania | przeszedł |  |
| T091 | instanceSettings | alarmTimeagoWarn=60 + Urgent=90 → 201 | przeszedł | {"subscriptionId":"44d081d8-3b55-4f88-90e7-d8634abae1f8","instanceId":"5744be3f-95df-4ec6-ac9e-65c7cbefbd83","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T092 | instanceSettings | alarmTimeagoWarn=60 + Urgent=false (wyłączony → bez porównania) → 201 | przeszedł | {"subscriptionId":"44d081d8-3b55-4f88-90e7-d8634abae1f8","instanceId":"5744be3f-95df-4ec6-ac9e-65c7cbefbd83","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T093 | instanceSettings | granice mmol 5.5 / 8.3 / 16.6 / 33.3 → 201 | przeszedł | {"subscriptionId":"44d081d8-3b55-4f88-90e7-d8634abae1f8","instanceId":"5744be3f-95df-4ec6-ac9e-65c7cbefbd83","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T094 | instanceSettings | alarmUrgentLow:false → 201 (backend nie blokuje) | przeszedł | {"subscriptionId":"44d081d8-3b55-4f88-90e7-d8634abae1f8","instanceId":"5744be3f-95df-4ec6-ac9e-65c7cbefbd83","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T095 | instanceSettings | alarmHigh:false + alarmLow:true → 201 | przeszedł | {"subscriptionId":"44d081d8-3b55-4f88-90e7-d8634abae1f8","instanceId":"5744be3f-95df-4ec6-ac9e-65c7cbefbd83","status":"pending","payment":{"method":"card","provider":"stripe","billingMode":"recurring","blikMode":null,"amountMinor":1499,"currency":"PLN","checkoutUrl":"https://checkout.fake.invalid/pa |
| T096 | audyt | G: jeden wpis alarms_disabled {"keys":["alarmUrgentLow"]}; alarmHigh:false i alarmLow:true nie tworzą wpisu | przeszedł | [{"keys":["alarmUrgentLow"]}] |
| T097 | checkout | wielokrotny checkout w stanie pending: nadal 1 subskrypcja (aktualizacja, nie duplikat) | przeszedł | subskrypcji: 1 |
| T098 | checkout | plan za 0 → 202, payment {method none, provider null, checkoutUrl null, blikMode null, amountMinor 0}; metoda/waluta niesprawdzane | przeszedł | {"subscriptionId":"ebf566af-2667-4b23-8d20-5482c16154cb","instanceId":"52afed7e-ccb5-4e50-aa12-3a42dc252448","status":"pending","payment":{"method":"none","provider":null,"billingMode":"manual_renewal","blikMode":null,"amountMinor":0,"currency":"EUR","checkoutUrl":null},"instanceUrl":"https://qa-e-e |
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
| T127 | me | admin /me → role admin; status/subscription/instance = null; wszystkie klucze Me.required obecne | przeszedł | {"id":"a5e12e86-6c17-44c3-8862-791e23fb41ff","email":"<email>","role":"admin","locale":"en","timezone":"UTC","createdAt":"2026-10-01T06:03:31.380Z","status":null,"subscription":null,"instance":null} |
| T128 | admin | admin na /me/subscription → 403 forbidden | przeszedł |  |
| T129 | admin | admin na POST /checkout → 403 forbidden | przeszedł |  |
| T130 | admin | klient na /admin/accounts → 403 admin_2fa_required | przeszedł |  |
| T131 | admin | /admin/accounts bez tokenu → 401 unauthorized | przeszedł |  |
| T132 | webhook | customer.subscription.deleted → 200 | przeszedł | {"received":true,"duplicate":false} |
| T133 | suspensionReason | B (brak płatności): status suspended, suspensionReason "payment", suspendedAt i dataRetainedUntil ISO, renewalRequired false | przeszedł | {"id":"d369f4a6-4d7a-4301-819b-80a968abb897","status":"suspended","plan":{"id":"standard-month-eur","name":"Standard","priceMinor":349,"currency":"EUR","interval":"month","intervalCount":1},"billingMode":"recurring","paymentMethod":"card","blikMode":null,"currentPeriodEnd":"2026-11-01T06:03:34.000Z" |
| T134 | suspensionReason | B /me: status suspended zgodny z subscription.status, reason payment | przeszedł |  |
| T135 | checkout | checkout na koncie zawieszonym z braku płatności → 409 subscription_exists, BEZ suspensionReason | przeszedł | {"type":"https://glucohost.example/problems/subscription_exists","title":"Conflict","status":409,"code":"subscription_exists","detail":"Account already has a subscription","instance":"/v1/checkout"} |
| T136 | renew | renew na recurring zawieszonym z braku płatności → 409 not_manual_renewal, BEZ suspensionReason | przeszedł | {"type":"https://glucohost.example/problems/not_manual_renewal","title":"Conflict","status":409,"code":"not_manual_renewal","detail":"This subscription renews automatically","instance":"/v1/me/renew"} |
| T137 | admin | suspend na koncie już zawieszonym → 409 transition_not_allowed | przeszedł |  |
| T138 | admin | unsuspend konta niezawieszonego przez admina → 409 not_suspended_by_admin | przeszedł |  |
| T139 | admin/accounts | C przed zawieszeniem: suspendedByAdmin false, paidWhileAdminSuspended false (boolean), unrefundedPayments [] | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"active","clientStatus":"active","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-11-01T06:03:35.000Z","deleteAfter":null,"suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefundedPayments":[]} |
| T140 | admin | suspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T141 | admin | suspend z id nie-uuid → 422 validation_error | przeszedł | faktycznie 422 validation_error |
| T142 | admin | suspend → 200 {id, status:"suspended"} | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"suspended"} |
| T143 | suspensionReason | C: status suspended, suspensionReason "admin", suspendedAt/dataRetainedUntil ISO, renewalRequired false | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"suspended","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-11 |
| T144 | suspensionReason | C /me: status suspended zgodny z subscription (reason admin) | przeszedł | {"s":"suspended"} |
| T145 | suspensionReason | C /me: instance.state przechodzi na stopped po zawieszeniu (reconcile asynchroniczny, ≤20 s; natychmiast po 200 jeszcze online) | przeszedł | /me tuż po suspend: instance.state=online |
| T146 | 409 suspended_by_admin | POST /me/renew → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł | {"type":"https://glucohost.example/problems/suspended-by-admin","title":"Conflict","status":409,"code":"suspended_by_admin","detail":"This account was suspended by an administrator; a payment will not restore it. Contact support.","instance":"/v1/me/renew","suspensionReason":"admin"} |
| T147 | 409 suspended_by_admin | POST /checkout → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł | {"type":"https://glucohost.example/problems/suspended-by-admin","title":"Conflict","status":409,"code":"suspended_by_admin","detail":"This account was suspended by an administrator; a payment will not restore it. Contact support.","instance":"/v1/checkout","suspensionReason":"admin"} |
| T148 | 409 suspended_by_admin | kolejność walidacji: BLIK+plan EUR na koncie zawieszonym przez admina → 409 suspended_by_admin (nie 422 currency), jak w CONTRACT.md §4 | przeszedł | faktycznie 409 suspended_by_admin |
| T149 | webhook | payment_intent.succeeded na koncie zawieszonym przez admina → 200 {received:true} | przeszedł | {"received":true,"duplicate":false} |
| T150 | paidWhileAdminSuspended | po płatności na zawieszonym: paidWhileAdminSuspended true (≤20 s) | przeszedł |  |
| T151 | suspensionReason | po płatności status nadal suspended / reason admin (płatność nie odblokowuje) | przeszedł | {"s":"suspended","r":"admin"} |
| T152 | paidWhileAdminSuspended | C: paidWhileAdminSuspended === true (typeof boolean); unrefundedPayments = tablica z 1 pozycją {id uuid, amountMinor 1499, currency PLN, receivedAt ISO} | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"suspended","clientStatus":"suspended","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-12-01T06:03:35.000Z","deleteAfter":"2026-12-14T06:03:36.979Z","suspendedByAdmin":true,"paidWhileAdminSuspended":true,"unr |
| T153 | paidWhileAdminSuspended | dla KAŻDEGO konta: paidWhileAdminSuspended jest boolean, unrefundedPayments tablicą, flaga ⇔ tablica niepusta | przeszedł |  |
| T154 | paidWhileAdminSuspended | inne konta z subskrypcją (A, B, E, G…): paidWhileAdminSuspended false | przeszedł |  |
| T155 | admin/accounts | B: clientStatus suspended, suspendedByAdmin false | przeszedł | {"id":"d369f4a6-4d7a-4301-819b-80a968abb897","status":"suspended","clientStatus":"suspended","billingMode":"recurring","planId":"standard-month-eur","currentPeriodEnd":"2026-11-01T06:03:34.000Z","deleteAfter":"2026-12-14T06:03:36.529Z","suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefu |
| T156 | admin/accounts | D (bez subskrypcji): subscription null, subdomain null | przeszedł | {"id":"9410bc21-944f-40db-8d0e-55ba33b91a7b","email":"<email>","createdAt":"2026-10-01T06:03:35.831Z","deleted":false,"subscription":null,"subdomain":null} |
| T157 | admin/accounts | konto admina nie występuje na liście (role=customer) | przeszedł |  |
| T158 | admin | GET /admin/instances → 200 {capacity, items[]} | przeszedł | {"total":192,"used":4,"free":188} |
| T159 | admin | GET /admin/webhooks → 200 {items[]} | przeszedł |  |
| T160 | admin | GET /admin/webhooks?status=bogus → 422 validation_error (status ∈ enum w openapi; poprawione po v1) | przeszedł | 422 [{"field":"status","code":"invalid_value","message":"Invalid option: expected one of \"received\"\|\"processed\"\|\"ignored\"\|\"skipped_stale\"\|\"manual_review\"\|\"failed\"\|\"rejected\""}] |
| T161 | admin | GET /admin/webhooks?status=manual_review (wartość z enum) → 200 {items[]} | przeszedł | 200 |
| T162 | admin | unsuspend → 200 {id, status:"active"} | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"active"} |
| T163 | suspensionReason | po unsuspend: status active, suspensionReason null, suspendedAt null, dataRetainedUntil null | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"active","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":"2026-12-01 |
| T164 | paidWhileAdminSuspended | po unsuspend flaga nadal true do oznaczenia zwrotu (WEBHOOKS.md) | przeszedł | true |
| T165 | admin | unsuspend ponownie → 409 not_suspended_by_admin | przeszedł |  |
| T166 | mark-refunded | nieznane id → 404 payment_not_found | przeszedł |  |
| T167 | mark-refunded | płatność nieodebrana na koncie zawieszonym przez admina → 409 payment_not_received_on_admin_suspended | przeszedł |  |
| T168 | mark-refunded | id nie-uuid → 422 validation_error | przeszedł | faktycznie 422 validation_error |
| T169 | mark-refunded | 200 {id, refundHandledAt ISO, alreadyMarked:false} | przeszedł | {"id":"a7e7baf9-4152-4cd9-b4dd-dca73002d8ee","refundHandledAt":"2026-10-01T06:03:38.104Z","alreadyMarked":false} |
| T170 | mark-refunded | powtórka → 200, alreadyMarked:true, ten sam refundHandledAt | przeszedł | {"id":"a7e7baf9-4152-4cd9-b4dd-dca73002d8ee","refundHandledAt":"2026-10-01T06:03:38.104Z","alreadyMarked":true} |
| T171 | paidWhileAdminSuspended | po mark-refunded: paidWhileAdminSuspended false, unrefundedPayments [] | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","status":"active","clientStatus":"active","billingMode":"manual_renewal","planId":"standard-month-pln","currentPeriodEnd":"2026-12-01T06:03:35.000Z","deleteAfter":null,"suspendedByAdmin":false,"paidWhileAdminSuspended":false,"unrefundedPayments":[]} |
| T172 | audyt | payment.received_on_admin_suspended ×1 i payment.refund_marked ×1 (powtórka nie dopisuje) | przeszedł | {"payment.received_on_admin_suspended":1,"payment.refund_marked":1} |
| T173 | 401 | GET /v1/me/subscription bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T174 | 401 | POST /v1/me/cancel bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T175 | 401 | POST /v1/me/resume bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T176 | 401 | POST /v1/me/instance/restart bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T177 | 401 | GET /v1/me/backups bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T178 | 401 | DELETE /v1/me bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T179 | 401 | GET /v1/admin/instances bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T180 | 401 | GET /v1/admin/webhooks bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T181 | 401 | POST /v1/admin/subscriptions/{id}/suspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T182 | 401 | POST /v1/admin/subscriptions/{id}/unsuspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T183 | 401 | POST /v1/admin/payments/{id}/mark-refunded bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł | 401 unauthorized |
| T184 | 404 | POST /me/cancel bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T185 | 404 | POST /me/resume bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T186 | 404 | POST /me/renew bez subskrypcji → 404 subscription_not_found | przeszedł | {"type":"https://glucohost.example/problems/subscription_not_found","title":"Not Found","status":404,"code":"subscription_not_found","detail":"No subscription","instance":"/v1/me/renew"} |
| T187 | 404 | POST /me/instance/restart bez instancji → 404 | przeszedł | 404 instance_not_found |
| T188 | 409 | POST /me/cancel przy pending → 409 cancel_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/cancel_not_allowed","title":"Conflict","status":409,"code":"cancel_not_allowed","detail":"Only an active subscription can be changed","instance":"/v1/me/cancel"} |
| T189 | 409 | POST /me/resume przy pending → 409 cancel_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/cancel_not_allowed","title":"Conflict","status":409,"code":"cancel_not_allowed","detail":"Only an active subscription can be changed","instance":"/v1/me/resume"} |
| T190 | 409 | POST /me/instance/restart przy pending → 409 (instance_not_running) | przeszedł | 409 instance_not_running |
| T191 | 422 | DELETE /me {confirm:"yes"} → 422 validation_error | przeszedł | [{"field":"confirm","code":"invalid_value","message":"Invalid input: expected \"DELETE\""}] |
| T192 | 202 | DELETE /me {confirm:"DELETE"} (konto testowe bez subskrypcji) → 202 {accepted:true, deleteAfter} | przeszedł | {"accepted":true,"deleteAfter":null,"note":"Data will be erased after deleteAfter. Sessions have been revoked."} |
| T193 | 202 | po DELETE /me token konta jest nieważny (sesje unieważnione) → 401 | przeszedł | 401 |
| T194 | 422 | POST /auth/login bez hasła → 422 validation_error | przeszedł |  |
| T195 | 403 | GET /v1/admin/instances sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T196 | 403 | GET /v1/admin/webhooks sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T197 | 403 | POST /v1/admin/subscriptions/{id}/suspend sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T198 | 403 | POST /v1/admin/payments/{id}/mark-refunded sesją klienta → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T199 | 404 | unsuspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T200 | 404 | resume nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T201 | admin | resume konta zawieszonego z braku płatności → 200 {id, status:"active"} | przeszedł | {"id":"d369f4a6-4d7a-4301-819b-80a968abb897","status":"active"} |
| T202 | suspensionReason | B po admin resume: status active, suspensionReason null | przeszedł | null |
| T203 | 409 | resume konta aktywnego → 409 transition_not_allowed | przeszedł | {"type":"https://glucohost.example/problems/transition_not_allowed","title":"Conflict","status":409,"code":"transition_not_allowed","detail":"Cannot resume from active","instance":"/v1/admin/subscriptions/d369f4a6-4d7a-4301-819b-80a968abb897/resume"} |
| T204 | 409 | retry-provisioning na koncie aktywnym → 409 | przeszedł | 409 transition_not_allowed |
| T205 | admin | GET /admin/webhooks: element ma pola id, provider, eventId, type, status, receivedAt, attempts | przeszedł | ["id","provider","eventId","type","status","receivedAt","processedAt","attempts","lastError","resolution"] |
| T206 | 404 | resolve nieistniejącego zdarzenia → 404 webhook_event_not_found | przeszedł |  |
| T207 | 422 | resolve z krótkim reason → 422 validation_error | przeszedł |  |
| T208 | 409 | resolve zdarzenia niebędącego w manual_review → 409 not_in_review | przeszedł | {"type":"https://glucohost.example/problems/not_in_review","title":"Conflict","status":409,"code":"not_in_review","detail":"Event is not awaiting manual review","instance":"/v1/admin/webhooks/9/resolve"} |
| T209 | webhook | invoice.paid z niezgodną kwotą → 200 (przyjęty) | przeszedł | {"received":true,"duplicate":false} |
| T210 | admin | GET /admin/webhooks?status=manual_review pokazuje zdarzenie z niezgodną kwotą | przeszedł | {"id":10,"status":"manual_review","lastError":"amount_or_currency_mismatch"} |
| T211 | admin | resolve reject → 200 {id, status:"rejected"} | przeszedł | {"id":10,"status":"rejected"} |
| T212 | 403 | sesja admina na POST /v1/me/renew → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T213 | 403 | sesja admina na POST /v1/me/cancel → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T214 | 403 | sesja admina na POST /v1/me/resume → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T215 | 403 | sesja admina na POST /v1/me/instance/restart → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T216 | 403 | sesja admina na GET /v1/me/backups → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T217 | 403 | sesja admina na DELETE /v1/me → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł | 403 forbidden |
| T218 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/resume → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T219 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/unsuspend → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T220 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/retry-provisioning → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T221 | 403 | sesja klienta na POST /v1/admin/webhooks/1/resolve → 403 admin_2fa_required | przeszedł | 403 admin_2fa_required |
| T222 | 422 | POST /admin/subscriptions/not-a-uuid/resume → 422 validation_error (errors[0].field=id) | przeszedł | 422 [{"field":"id","code":"invalid_format","message":"Invalid UUID"}] |
| T223 | 422 | POST /admin/subscriptions/not-a-uuid/unsuspend → 422 validation_error (errors[0].field=id) | przeszedł | 422 [{"field":"id","code":"invalid_format","message":"Invalid UUID"}] |
| T224 | 422 | POST /admin/subscriptions/not-a-uuid/retry-provisioning → 422 validation_error (errors[0].field=id) | przeszedł | 422 [{"field":"id","code":"invalid_format","message":"Invalid UUID"}] |
| T225 | 422 | GET /v1/admin/accounts?limit=0 → 422 validation_error (limit 1..200 wg openapi) | przeszedł | 422 validation_error [{"field":"limit","code":"too_small","message":"Too small: expected number to be >=1"}] |
| T226 | 422 | GET /v1/admin/accounts?limit=201 → 422 validation_error (limit 1..200 wg openapi) | przeszedł | 422 validation_error [{"field":"limit","code":"too_big","message":"Too big: expected number to be <=200"}] |
| T227 | 422 | GET /v1/admin/instances?limit=0 → 422 validation_error (limit 1..200 wg openapi) | przeszedł | 422 validation_error [{"field":"limit","code":"too_small","message":"Too small: expected number to be >=1"}] |
| T228 | 422 | GET /v1/admin/instances?limit=abc → 422 validation_error (limit 1..200 wg openapi) | przeszedł | 422 validation_error [{"field":"limit","code":"invalid_type","message":"Invalid input: expected number, received NaN"}] |
| T229 | 422 | GET /admin/accounts?limit=200 → 200 | przeszedł | 200 |
| T230 | logout | klient: POST /auth/logout → 204 bez ciała | przeszedł | status 204 |
| T231 | logout | klient: token po logout → 401 unauthorized | przeszedł | 401 |
| T232 | logout | klient: logout unieważnia WSZYSTKIE tokeny konta (także z magic-linku) → 401 | przeszedł |  |
| T233 | logout | klient: ponowny logout martwym tokenem → 401 | przeszedł |  |
| T234 | logout | logout bez tokenu → 401 | przeszedł |  |
| T235 | logout | klient: ponowne logowanie hasłem → 200 i nowy token działa | przeszedł |  |
| T236 | auth | złe hasło → 401 invalid_credentials | przeszedł |  |
| T237 | logout | admin: POST /auth/logout → 204 bez ciała | przeszedł | status 204 |
| T238 | logout | admin: token po logout → 401 na /me i /admin/accounts (unieważniony) | przeszedł | 401/401 |
| T239 | adapter frontu | getPlans() → tablica PlanDto (rozpakowane {items}), maxInstances number | przeszedł |  |
| T240 | adapter frontu | getPaymentCapabilities(): currencies/blikMode/reminderDays zgodne z PaymentCapabilitiesDto | przeszedł |  |
| T241 | adapter frontu | getStatus() → capacity.{total,taken,free} | przeszedł |  |
| T242 | adapter frontu | signup() zapisuje token (gh-session-token) i zwraca SignupResultDto | przeszedł |  |
| T243 | adapter frontu | getMe() bez subskrypcji: status/subscription/instance === null (nie undefined), role customer | przeszedł |  |
| T244 | adapter frontu | getSession() → {authenticated:true, email, role:customer} | przeszedł |  |
| T245 | adapter frontu | getSubscription() bez subskrypcji → ApiError{code subscription_not_found, status 404} | przeszedł | {"type":"https://glucohost.example/problems/subscription_not_found","title":"Not Found","status":404,"code":"subscription_not_found","detail":"No subscription","instance":"/v1/me/subscription"} |
| T246 | adapter frontu | checkout() 422 → ApiError{code invalid_instance_settings, errors[0]={field instanceSettings.bgTargetTop, code wrong_units}} | przeszedł | {"type":"https://glucohost.example/problems/invalid_instance_settings","title":"Unprocessable Entity","status":422,"code":"invalid_instance_settings","detail":"bgTargetTop: bgTargetTop looks like mg/dL but units=mmol; thresholds are interpreted in the requested units – send mmol/L (5.6–16.6) or set  |
| T247 | adapter frontu | checkout() BLIK+EUR → ApiError{currency_not_supported_for_method, method blik, currency EUR, allowedCurrencies [PLN]} przepisane przez problem.ts | przeszedł | {"type":"https://glucohost.example/problems/currency_not_supported_for_method","title":"Unprocessable Entity","status":422,"code":"currency_not_supported_for_method","detail":"Payment method blik does not support EUR (allowed: PLN)","instance":"/v1/checkout","method":"blik","currency":"EUR","allowed |
| T248 | adapter frontu | checkout() BLIK PLN → CheckoutResponseDto (pending, payment.blikMode manual_renewal) | przeszedł |  |
| T249 | adapter frontu | getSubscription() pending: klucz suspensionReason obecny i null | przeszedł | {"id":"d9b41c03-8d23-47b5-90c2-d5f555ced465","status":"pending","plan":{"id":"standard-month-pln","name":"Standard","priceMinor":1499,"currency":"PLN","interval":"month","intervalCount":1},"billingMode":"manual_renewal","paymentMethod":"blik","blikMode":"manual_renewal","currentPeriodEnd":null,"next |
| T250 | adapter frontu | verifyMagicLink() → SessionTokenDto i zapis tokenu | przeszedł |  |
| T251 | adapter frontu | verifyMagicLink() powtórka → ApiError token_used; ważna sesja NIE jest kasowana (SIGN_IN_PATHS) | przeszedł | {"type":"https://glucohost.example/problems/token_used","title":"Unauthorized","status":401,"code":"token_used","detail":"This link has already been used","instance":"/v1/auth/magic-link/verify"} |
| T252 | adapter frontu | logout() klienta: 204 obsłużone, token lokalny usunięty | przeszedł |  |
| T253 | adapter frontu | logout() martwym tokenem: 401 połknięty, token usunięty | przeszedł |  |
| T254 | adapter frontu | getMe() martwym tokenem → ApiError unauthorized i lokalny token skasowany | przeszedł |  |
| T255 | adapter frontu | adminLogin() (nowy kod po wylogowaniu) → SessionTokenDto, token zapamiętany | przeszedł |  |
| T256 | adapter frontu | admin getSession() → role admin | przeszedł |  |
| T257 | adapter frontu | listAdminCustomers(): paidWhileAdminSuspended boolean, unrefundedPayments tablica, plan trial\|standard, accountStatus ∈ AccountStatus | przeszedł | [{"id":"d9b41c03-8d23-47b5-90c2-d5f555ced465","email":"<email>","subdomain":"qa-h-e0gdi","plan":"standard","accountStatus":"pending","suspendedByAdmin":false,"billingMode":"manual_renewal","unrefundedPayments":[],"paidWhileAdminSuspended":false,"country":null,"mrrMinorEur":null,"instanceState":null} |
| T258 | adapter frontu | listAdminCustomers() pomija konta bez subskrypcji (D) | przeszedł |  |
| T259 | adapter frontu | adapter na NAGRANEJ odpowiedzi /admin/accounts (niezwrócona wpłata): C.paidWhileAdminSuspended true, suspendedByAdmin true, unrefundedPayments[0].amountMinor 1499 | przeszedł | {"id":"4d97ef92-664b-4715-a4de-faf487e4bd1f","email":"<email>","subdomain":"qa-c-e0gdi","plan":"standard","accountStatus":"suspended","suspendedByAdmin":true,"billingMode":"manual_renewal","unrefundedPayments":[{"id":"a7e7baf9-4152-4cd9-b4dd-dca73002d8ee","amountMinor":1499,"currency":"PLN","receive |
| T260 | adapter frontu | filtr „refund” zwraca tylko konta z paidWhileAdminSuspended (1 konto: C) | przeszedł | 1 |
| T261 | logout | admin: logout przez adapter frontu → token unieważniony (401) | przeszedł |  |
| T262 | typy frontu | NS_LANGUAGES (types.ts) == enum InstanceSettings.language (openapi), 24 kody | przeszedł | {"front":24,"spec":24} |
| T263 | typy frontu | AccountStatus (ACCOUNT_TRANSITIONS) == enum Subscription.status (openapi) | przeszedł |  |
| T264 | logi | launcher.out.log (1 linii): brak adresów e-mail testu i admina | przeszedł | 0 |
| T265 | logi | launcher.out.log: brak wartości progów glikemii, nazw pól progów i API_SECRET | przeszedł |  |
| T266 | logi | launcher.out.log: brak tokenów magic-link (4) i JWT (16) | przeszedł | trafień: 0 |
| T267 | audyt | audit_log (43 wierszy): brak pełnych adresów e-mail | przeszedł | 0 |
| T268 | audyt | audit_log: brak lokalnej części adresu e-mail (informacyjnie: zbieżność z nazwą subdomeny) | przeszedł | [] |
| T269 | audyt | audit_log: brak wartości progów i nazw pól bgLow/bgHigh/…/dataSource/apiSecret | przeszedł | {"n":[]} |
| T270 | audyt | audit_log: brak tokenów magic-link, JWT i API_SECRET | przeszedł |  |
| T271 | dane zdrowotne | webhook_events: bez adresów e-mail i bez progów glikemii | przeszedł | {"email":false,"thresholds":false,"tokens":false,"apiSecret":false} |
| T272 | dane zdrowotne | idempotency_keys (response_body zapisany z odpowiedzią): bez adresów e-mail i bez progów glikemii | przeszedł | wiersze z e-mailem: 0, kolumny: [] |
| T273 | dane zdrowotne | API_SECRET nie występuje jawnie w żadnej tabeli (instances.api_secret_enc zaszyfrowane) | przeszedł | {"webhook_events":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"idempotency_keys":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"magic_links":{"email":false,"thresholds":false,"tokens":false,"apiSecret":false},"email_outbox":{"email":true,"thresholds":fal |
| T274 | dane zdrowotne | magic_links bez surowych tokenów | przeszedł |  |
| T275 | dane zdrowotne | żadna z 140 odpowiedzi 4xx nie odsyła e-maila, progów, API_SECRET ani tokenu z żądania | przeszedł | [] |
| T276 | openapi | openapi deklaruje 403 dla GET /v1/me/subscription | przeszedł |  |
| T277 | openapi | openapi deklaruje 403 dla POST /v1/checkout | przeszedł |  |
| T278 | openapi | openapi deklaruje 422 dla POST /v1/admin/subscriptions/{id}/suspend | przeszedł |  |
| T279 | openapi | openapi deklaruje 422 dla POST /v1/admin/payments/{id}/mark-refunded | przeszedł |  |
| T280 | openapi | openapi deklaruje 422 dla GET /v1/admin/webhooks | przeszedł |  |
| T281 | openapi | schemat Problem ma pole method | przeszedł | ["type","title","status","code","detail","instance","errors","retryAfterSeconds","suspensionReason","method","currency","allowedCurrencies","reason"] |
| T282 | openapi | schemat Problem ma pole currency | przeszedł | ["type","title","status","code","detail","instance","errors","retryAfterSeconds","suspensionReason","method","currency","allowedCurrencies","reason"] |
| T283 | openapi | schemat Problem ma pole allowedCurrencies | przeszedł | ["type","title","status","code","detail","instance","errors","retryAfterSeconds","suspensionReason","method","currency","allowedCurrencies","reason"] |
| T284 | openapi | schemat Problem ma pole reason | przeszedł | ["type","title","status","code","detail","instance","errors","retryAfterSeconds","suspensionReason","method","currency","allowedCurrencies","reason"] |
| T285 | openapi | Problem.reason ma enum zgodny z GET /subdomain/{name}/available (too_short,too_long,invalid_chars,invalid_edges,reserved) | przeszedł | ["too_short","too_long","invalid_chars","invalid_edges","reserved"] |
| T286 | openapi | Problem.method ma enum card\|blik\|paypal | przeszedł | ["card","blik","paypal"] |
| T287 | openapi | GET /admin/webhooks: parametr status jest enumem | przeszedł | {"enum":["received","processed","ignored","skipped_stale","manual_review","failed","rejected"]} |
| T288 | openapi | żadna z nagranych odpowiedzi nie ma uwag walidatora (status niezadeklarowany / pole spoza schematu) | przeszedł | [] |
