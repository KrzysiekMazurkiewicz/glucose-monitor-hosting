# Smoke: front (VITE_API_MODE=http, bearer) ↔ prawdziwa aplikacja backendu na fake'ach

Data: 2026-09-30. Backend NIE był zmieniany. `npm run dev:api` używa prawdziwego Stripe + Redis/BullMQ (na boxie brak Dockera/Redisa),
więc użyto własnego launchera `smoke/launcher.ts`: ten sam `buildApp` (Fastify), co `backend/test/helpers/harness.ts`, na
`FakePaymentProvider` (podpis webhooka jak Stripe), `FakeMailer`, `FakeContainerRuntime`, `FakeMongoAdmin`, `MemoryStorage`, `InProcessQueue`,
z embedded-postgres (:54777), migracjami i `seedPlans`. Dołożone poza backendem: pętla `flushOutbox` (jak scheduler), pętla `queue.drain()`
(InProcessQueue nie ma workera), endpointy kontrolne :3001 (`/outbox-db`, `/totp`, `/pay?sub=`, `/checkouts`).
Front: `VITE_API_MODE=http VITE_AUTH_MODE=bearer VITE_API_BASE_URL=http://127.0.0.1:3000` → `smoke/front-dist` (build frontu: `cd app && VITE_API_MODE=http VITE_AUTH_MODE=bearer VITE_API_BASE_URL=http://127.0.0.1:3000 npx vite build --outDir ../smoke/front-dist --emptyOutDir`; `node smoke/serve.mjs`, katalog nadpisuje `FRONT_DIST`), serwowany na :4173 (origin w CORS) z fallbackiem SPA.

## A. API (curl/python) – wszystko OK
| Sprawdzenie | Wynik |
|---|---|
| `GET /billing/capabilities` | `{"methods":["card","blik"],"blikMode":"manual_renewal","reminderDays":[7,3,1]}` (PayPal wyłączony) |
| CORS preflight z `Origin: http://localhost:4173` | 204, `allow-headers: content-type, authorization, idempotency-key`, brak `allow-credentials` |
| `POST /signup` | 201 `{accountId, session{token,tokenType:Bearer,expiresAt}}` |
| `POST /checkout` (karta, mmol, `alarmLow:false`) | 201, `payment.checkoutUrl=https://checkout.fake.invalid/pay/cs_fake_N`, status `pending` |
| Powtórka tego samego `Idempotency-Key` | 201, `Idempotent-Replayed: true`, ten sam `subscriptionId` |
| URL-e zapisane w sesji Stripe | success `…/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID}`, cancel `…/payment/return?ctx=order&canceled=1` |
| `instanceSettings` mmol `bgHigh=40` | 422 `invalid_instance_settings`, `errors[0]={field:instanceSettings.bgHigh, code:out_of_range}` |
| mmol `bgTargetTop=180` | 422 `wrong_units` na `instanceSettings.bgTargetTop` |
| `bgLow=90, bgTargetBottom=80` | 422 `threshold_order` na `instanceSettings.bgLow` |
| `alarmTimeagoWarn=60` | 422 `timeago_order` na `instanceSettings.alarmTimeagoWarn` |
| `method=paypal` (wyłączony) | 422 `method_not_available` (`method:"paypal"`) |
| Webhook `checkout.session.completed` + `invoice.paid` (podpisane) | 200/200; `/me`: `active`, instancja `online` |
| Magic link: `POST /auth/magic-link` | 202; mail w outboxie z linkiem `http://localhost:4173/#/auth/verify?token=…` (hashowy) |
| `POST /auth/magic-link/verify` | 200 `{session}`; powtórka 401 `token_used`; śmieć lub krótki token (np. `abc`) 401 `invalid_token`; dopiero pusty token `""` 422 `validation_error` |
| `POST /admin/login` | 200; zły kod 401 `totp_required`; ten sam kod drugi raz 401 `totp_required` (anty-replay); zła hasło 401 `invalid_credentials`; brak `totp` 422 na polu `totp` |
| `POST /auth/login` jako admin | 401 `invalid_credentials` |
| `GET /me` jako admin | 200 `role:admin, subscription:null, instance:null` |
| `GET /me/payments`, `/me/instance` jako admin | 404 (nie istnieją) |
| `POST /auth/logout` jako admin | 403 `forbidden` |
| `GET /admin/accounts` | `{items:[…]}` z `unrefundedPayments`, `paidWhileAdminSuspended` (boolean) |
| suspend (`/admin/subscriptions/{id}/suspend`) → płatność → `unrefundedPayments` | 1 pozycja `{id,amountMinor,currency,receivedAt}` |
| `mark-refunded` | 200 `alreadyMarked:false`; druga próba 200 `alreadyMarked:true`; nieznane id 404 `payment_not_found`; lista pusta po oznaczeniu |
| suspend z `pending_payment` | 409 `transition_not_allowed` |

## B. Front w przeglądarce (Chrome, `smoke/front-smoke2.mjs`) – 18/18 po poprawkach mojego skryptu
Wizard → `POST /checkout` → redirect na `checkout.fake.invalid` · `payment/return?…&session_id` → ekran „Potwierdzamy” · po webhooku → `/provision/:id` → „gotowe” ·
token `gh-session-token` w sessionStorage · `/dashboard` ładuje `/me` z Bearer · `canceled=1` → ekran anulowania **bez** wywołań `/me/subscription` ·
magic link z maila (hashowy) → `/dashboard`; ponowny link → błąd, brak logowania · `/admin/login`: zły TOTP zostaje na stronie, poprawny → `/admin` ·
sekcja zwrotów + badge „Do zwrotu” + dialog + „Oznacz jako zwrócone” → płatność znika.
Zrzuty: `smoke/shots/front-*.png` (01 redirect, 02 confirming, 03 ready, 04 dashboard, 05 canceled-de, 06 magic→dashboard, 07 magic użyty, 08 admin zły kod, 09 refunds, 10 dialog, 11 po oznaczeniu).

## C. Co NIE działa / nie sprawdzone
- Cookie zamiast Bearer: backend nie ustawia `Set-Cookie`, CORS bez `credentials`/CSRF (otwarte).
- PayPal po stronie backendu: wyłączony (`PAYPAL_ENABLED=false`); ścieżka `method_not_available` potwierdzona.
- Prawdziwy Stripe (hosted checkout, podpis prawdziwego webhooka), prawdziwy kontener Nightscout, Mongo – fake'i.
- Przeciwko `npm run dev:api` (prawdziwy Stripe + Redis) nie uruchamiano.
- Wpadki narzędziowe w trakcie (nie front, nie backend): 1) `InProcessQueue` bez workera → webhooki w `received` (dodano drain), 2) fake webhook z kwotą 349 EUR dla planu PLN → `manual_review: amount_or_currency_mismatch` (launcher bierze teraz kwotę z planu).

---
## Aktualizacja 2026-10-01 (front po zmianach: currencies, 422 currency_not_supported_for_method, admin logout, progi, hint po canceled)
Ten sam launcher/serve; front zbudowany w trybie http/bearer. Backend niezmieniony.
- `front-smoke2.mjs` (stary zestaw): **18/18** PASS (brak regresji).
- `front-smoke3.mjs` (nowy): **23/23** PASS. API: `capabilities.currencies` = `{card:[EUR,PLN],blik:[PLN]}`; BLIK + plan EUR → 422 `currency_not_supported_for_method` (`method`,`currency`,`allowedCurrencies`); `bgTargetTop=16.6 mmol` bez `bgHigh` → `threshold_order`; BLIK + PLN → 201; admin `POST /auth/logout` → 204, token potem 401.
  UI: plan EUR bez BLIK + notka; komunikat progów na pustym `bgHigh` (domyślnie 14.4) bez żądania; prawdziwy 422 (przez przestarzałe capabilities) → alert z instrukcją + przycisk „Zapłać kartą” → płatność kartą; `/order/3?canceled=1` z podpowiedzią API_SECRET; przycisk „Wyloguj” admina → POST /auth/logout 204, redirect `/admin/login`, token unieważniony.
  Zrzuty: `shots/front-12..17-*.png`.
