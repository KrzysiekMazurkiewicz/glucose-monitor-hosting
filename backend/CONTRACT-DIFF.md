# CONTRACT-DIFF – rozbieżności backend ↔ front

**Stan na 2026-10-04.** Porównanie z `app/src/api/CONTRACT.md` (istnieje; §10 to zgłoszenia UI/UX po smoke teście, `/workspace/smoke/SMOKE.md`) oraz z warstwą typów frontu `app/src/api/{types,ports,problem,http}.ts` i `UX-PLAN.md`.
Źródło prawdy po stronie backendu: `openapi.yaml` (**109 ścieżek, 125 operacji**; test `schema.test.ts` sprawdza zgodność tras Fastify ze specyfikacją w obie strony). Podgląd zmiany funkcji planu: `POST /v1/admin/plans/{id}/features/preview`. Komórka `GET /v1/plans` → `prices[interval][currency]` ma `purchasable` (boolean). Checkout i upgrade niekupowalnej komórki: 422 `price_not_purchasable`. Stripe w `stripe-provider.ts` nie wymaga `stripe_price_id` (recurring i płatność jednorazowa używają `price_data`), więc na prawdziwym Stripe i na atrapie `purchasable` jest true także bez id. Fałszywy dostawca zawsze true. `CF-IPCountry` `XX` i `T1` są jak brak kraju. Access-log `GET /v1/plans` nie zapisuje `ip`. `GET /v1/version` (publiczne, bez sesji i bez CSRF, ten sam globalny limit co `GET /v1/status`) → `{version, commit, builtAt, env}`. `GET /readyz` (publiczne, bez sesji, sonda gotowości) → 200 `{ok, checks}` albo 503 `not_ready` (Postgres `SELECT 1`, Redis `PING`). Pakiet szkolny (#42): `GET /v1/school/{token}` (widok nauczycielki bez logowania), `GET`/`PUT /v1/me/school`, `POST`/`DELETE /v1/me/school/link`. Dyżury: `GET`/`PUT /v1/me/shifts`, `PUT /v1/me/shifts/override`. Udostępnianie: `GET`/`POST /v1/me/share`, `DELETE /v1/me/share/{id}`, `GET /v1/share/{token}` (bez logowania, PIN w `X-Share-Pin`). Konsola admina: `GET /v1/admin/aaps/builds/{id}` – szczegóły błędu buildu (kod, komunikat, powód techniczny, dziennik, do 60 linii logu hosta; migracja 024 `aaps_builds.admin_diag`). Rozdziały 1–5 to porównanie historyczne (model danych), rozdział 6 to **aktualny stan wdrożonych zmian** – w razie sprzeczności obowiązuje rozdział 6.

Legenda: ✅ zgodne · ⚠️ różnica do decyzji · ❌ brak po stronie backendu.

## 1. Zgodne z ustaleniami (zaimplementowane po stronie backendu)

| Ustalenie | Status | Gdzie |
|---|---|---|
| Stany klienta `pending/active/past_due/suspended/deleted`; żadna akcja klienta nie prowadzi do `deleted` | ✅ | `src/domain/client-status.ts`; `docs/STATE-MACHINE.md` |
| Błędy RFC 7807 `application/problem+json`, pole `code`, `errors[{field,code,message}]`, `retryAfterSeconds` przy 429 | ✅ | `src/api/problem.ts` |
| `Idempotency-Key` – zapis klucza i wyniku, powtórka = ten sam wynik | ✅ (zakres w pkt 3.4) | `src/services/idempotency.ts` |
| `dataRetainedUntil` (= `delete_after`) dla `suspended` | ✅ | `GET /v1/me/subscription` |
| Tryb BLIK `recurring` / `manual_renewal` w odpowiedzi o płatności | ✅ (nazwy: pkt 3.3) | `payment.blikMode` |
| Kody problem: `validation_error`, `capacity_full`, `email_in_use`, `idempotency_key_reuse`, `rate_limited`, `unauthorized`, `forbidden`, `not_found`, `subdomain_taken` | ✅ | |
| Prefiks typu problemu | ⚠️ **zmiana kontraktu (2026-10-04)** | Backend i front: `https://glucarehub.com/problems/<code>` (`ERROR_TYPE_BASE_URL`, domyślnie; wyjątek `suspended_by_admin` → `…/suspended-by-admin`). Historyczna zaślepka: `https://glucohost.example/problems/`. Szczegóły: §6.22 |
| Adres instancji | ⚠️ **zmiana kontraktu** | `Instance.url` to zapisany adres kanoniczny. Nowe pola `legacyHost` i `legacyUntil` (zawsze obecne, para albo oba null). Szczegóły: §6.23 |

## 2. Ścieżki i transport

| Front (`http.ts`/`ports.ts`) | Backend | Uwagi |
|---|---|---|
| brak prefiksu (`/plans`) | prefiks `/v1` | ⚠️ `baseUrl` frontu może zawierać `/v1` – wystarczy konfiguracja |
| `GET /plans` | `GET /v1/plans` | ✅ poza kształtem (pkt 4) |
| `GET /capacity` | ❌ brak osobnej trasy; pojemność w `GET /v1/status` (`capacity{total,taken,free}`) | ⚠️ dodać alias albo użyć `/status` |
| `GET /billing/capabilities` | ✅ `GET /v1/billing/capabilities` (publiczne, `Cache-Control: public, max-age=60`) | `{methods, currencies:{<metoda>:[waluty]}, blikMode, reminderDays}` – patrz rozdział 6; pole nazywa się `reminderDays` (nie `reminderDaysBefore`) |
| `GET /subdomains/check?name=` | `GET /v1/subdomain/:name/available` | ⚠️ inna ścieżka i kształt (pkt 4) |
| `POST /waitlist` | `POST /v1/waitlist` | ✅ (Idempotency-Key: front wysyła, backend nie wymaga) |
| `GET /session` | ❌; `GET /v1/me` (klient lub admin z 2FA, zawsze `role`) | ⚠️ inna ścieżka |
| `POST /auth/login`, `/auth/magic-link`, `/auth/logout` | `POST /v1/auth/login`, `/v1/auth/magic-link`, `/v1/auth/logout` | ✅ ścieżki; dodatkowo `POST /v1/auth/magic-link/verify` (token z maila → sesja) oraz `POST /v1/signup` |
| `POST /orders`, `GET /orders/:id`, `POST /orders/:id/payments`, `GET /payments/:id` | ❌; jeden `POST /v1/checkout` | ⚠️ **model zamówienia – pkt 3.1** |
| `GET /account`, `DELETE /account` (`{confirmation}`) | `GET /v1/me`, `DELETE /v1/me` (`{confirm:'DELETE'}`) | ⚠️ nazwa pola `confirm` vs `confirmation`; backend: okno RODO 72 h, nie natychmiastowe |
| `GET /instances/:id/provisioning`, `POST …/retry`, `POST …/restart`, `GET …/backups`, `POST …/exports`, `POST …/api-secret` | `POST /v1/me/instance/restart`, `GET /v1/me/backups` (jedna instancja na konto); `retry-provisioning` tylko admin | ⚠️ ścieżki bez `:id`; ❌ exports, zmiana API_SECRET |
| `POST /subscription/cancel`, `/resume` | `POST /v1/me/cancel`, `/v1/me/resume` | ✅ poza prefiksem |
| `POST /subscription/change-plan` | ❌ | nie zaimplementowane (zmiana planu/proration) |
| `POST /subscription/payments` | `POST /v1/me/renew` | ⚠️ nazwa; ❌ upgrade z trialu (`plan`,`period` w body) |
| `GET /invoices` | ❌ | wpłaty są w `payments` (DB), nie wystawiamy faktur; dla Stripe – faktury Stripe |
| `GET /status` | `GET /v1/status` | ⚠️ kształt (pkt 4) |
| `GET /admin/metrics`, `/admin/customers`, `/admin/events` | `GET /v1/admin/{accounts,instances,webhooks}` + akcje (`suspend`, `resume`, `retry-provisioning`, `webhooks/:id/resolve`) | ⚠️ inne zasoby; ❌ metryki/MRR |

## 3. Decyzje do podjęcia

1. **Model zamówienia / płatności.** Front: `orders` + `payments` (próby płatności, `nextAction: redirect | blik_confirm_in_app`, kod BLIK wpisywany w aplikacji). Backend: Stripe Checkout (redirect) – odpowiedź `checkoutUrl`; kodu BLIK aplikacja nie zbiera. Opcje: (a) front przechodzi na redirect do Stripe Checkout (prostsze, mniej danych płatniczych po naszej stronie), (b) backend dodaje `PaymentIntent` + potwierdzenie BLIK w aplikacji (Stripe Elements/`confirmBlikPayment`) i encję „próby płatności” (`GET /payments/:id`). Rekomendacja: (a) na start.
2. **Sesja.** Front: httpOnly cookie (`credentials:'include'`). Backend: `Authorization: Bearer <JWT>` (token w odpowiedzi logowania). Do ujednolicenia: ustawić cookie `Set-Cookie` (+ CSRF/SameSite) albo przejść we froncie na nagłówek. Cookie wymaga też konkretnego `CORS_ORIGIN` z `credentials`.
3. **Nazwy trybu odnowienia / BLIK.** Front `RenewalMode = automatic | manual_reminder`; backend (i uzgodnienie z UI z 30.09) `recurring | manual_renewal`. Backend zwraca `billingMode` i `blikMode` w nowych nazwach; front powinien mapować (`recurring→automatic`, `manual_renewal→manual_reminder`) albo zmienić typ.
4. **Zakres `Idempotency-Key`.** Backend **wymaga** go dla `POST /v1/checkout` i `/v1/me/renew` (brak ⇒ 400 `idempotency_key_required`), akceptuje przy `instance/restart`; `cancel`/`resume` są idempotentne z natury i klucza nie zapisują (front wysyła – jest ignorowany). Nagłówek odpowiedzi przy powtórce: `Idempotent-Replayed: true`. Brak obsługi klucza w `waitlist`, `retryProvisioning`, `changeApiSecret`, `requestExport`, `changePlan` (tras nie ma lub nie są finansowe).
5. **PayPal.** Front ma `PaymentMethodType = paypal | blik | card`; decyzja projektowa: PayPal wypada (Stripe + BLIK + karta). `checkout` i `renew` przyjmują `method: card | blik` oraz `paypal` **tylko gdy `PAYPAL_ENABLED=true`** (domyślnie wyłączone; inaczej 422 `method_not_available`). PayPal = domyślnie `recurring` (zmiana z `manual_renewal`, patrz §6.6; aktualne jest §6.6); po stronie Stripe wymaga włączonej metody na koncie (**niezweryfikowane**).
6. **Retencja.** UX-PLAN: „dane zachowane 30 dni”. Backend: domyślnie **60 dni** (`RETENTION_DAYS`) + 14 dni po mailu ostrzegawczym; konfigurowalne. Tekst w UI („30 dni”) trzeba zsynchronizować z wartością z API (`dataRetainedUntil`), nie na sztywno.
7. **Dunning.** UX-PLAN: ponowienia D+1/D+3/D+5 (`DunningDto{failedAt,retryCount,nextRetryAt,suspendAt}`). Backend: grace 7 dni, ponowienia robi Stripe (Smart Retries – konfiguracja na koncie), zwracamy tylko `graceUntil`; `retryCount`/`nextRetryAt` niedostępne.
8. **Czy klient widzi `scheduled_deletion` jako `suspended`** (tak, z flagą `deletionScheduled`; po żądaniu RODO dodatkowo `deletionRequestedByCustomer`). Front nie ma tych pól.

## 4. Kształty DTO

| Obiekt | Front | Backend |
|---|---|---|
| **Plan** | `id: trial\|standard\|plus`, `prices{EUR,PLN,USD}{month,year}`, `features[]`, `backupRetentionDays`, `trialDays` | osobny plan na kombinację okres×waluta (`trial-14d`, `standard-month-eur`, `standard-year-eur`, `standard-month-pln`; `id,name,priceMinor,currency,interval,intervalCount`). Brak `plus`, USD, `features`. Do zmapowania lub przebudowy seeda/odpowiedzi |
| **Capacity** | `{total, taken, waitlist}` | `{total, taken, free}` (brak `waitlist` – liczba oczekujących jest w DB, łatwo dodać) |
| **Status** | `overall, components[], instances{online,offline}, capacity, days[30], measuredUptimePct, incidents[]` | tylko `status`, `beta`, `capacity`, `instances` (❌ komponenty, historia 30 dni, uptime, incydenty – wymagają monitoringu/źródła danych) |
| **SubdomainCheck** | `{name, available, reason: invalid\|reserved\|taken\|null, suggestions[]}` | `{available, reason: too_short\|too_long\|invalid_chars\|invalid_edges\|reserved\|taken}`; brak `suggestions` |
| **Account** | `{id,email,role:customer\|owner,status,statusChangedAt,createdAt,locale,dataRetention{suspendedAt,deleteAt,exportAvailable}}` | `GET /v1/me`: konto + `subscription` + `instance`; role `customer\|admin`; `dataRetention` ↔ `suspendedAt` + `dataRetainedUntil` w subskrypcji; `exportAvailable` ❌ |
| **Subscription** | `{plan,period,currency,amountMinor,renewal,paymentMethod{type,label},currentPeriodEnd,trialEndsAt,cancelAtPeriodEnd,nextPaymentAt,dunning}` | `{id,status,plan{id,name,priceMinor,currency,interval,intervalCount},billingMode,paymentMethod,blikMode,currentPeriodEnd,nextBillingAt,cancelAtPeriodEnd,renewalRequired,graceUntil,suspendedAt,dataRetainedUntil,deletionScheduled,deletionRequestedByCustomer}`; ❌ `label` metody (maskowany opis), `trialEndsAt` (okres próbny = `currentPeriodEnd` planu `trial-14d`) |
| **Payment attempt** | `{id,status,method,context,nextAction,renewal,error,createdAt}` | `CheckoutResponse{subscriptionId,instanceId,status:'pending',payment{method,provider,billingMode,blikMode,amountMinor,currency,checkoutUrl},instanceUrl}`; o wyniku płatności informuje stan subskrypcji (webhook), nie zasób płatności |
| **Instance** | `state: provisioning\|online\|offline\|restarting\|suspended\|failed` | `state: online\|stopped\|waitlisted\|failed\|provisioning` (+`healthy`, `lastHealthAt`, `provisioning{step,failed,waitlisted}`); ❌ `restarting` |
| **Provisioning** | kroki `payment/container/database/ssl/ready` ze statusami | `provisioning.step` = `capacity/mongo/container/probe/finalize` (inne nazwy, bez statusów per krok; ❌ osobny endpoint) |
| **Backups** | `{retentionDays,lastBackupAt,healthy,items[{id,createdAt,type,sizeBytes}]}` | `{retentionDays,lastBackupAt,items[{id,createdAt,sizeBytes}]}`; ❌ `type` (auto/manual – backupy ręczne nie istnieją), `healthy` |
| **Export** | `requestExport/getExport` | ❌ nie zaimplementowane (wymaga decyzji: dump Mongo → link; dane zdrowotne!) |
| **Invoice** | `InvoiceDto` | ❌ |
| **Problem `code`** | `validation_error, subdomain_taken, subdomain_reserved, capacity_full, email_in_use, unauthorized, forbidden, not_found, rate_limited, idempotency_key_reuse, invalid_state_transition, payment_declined, blik_code_invalid, blik_code_expired, blik_not_confirmed, blik_currency_unsupported, payment_canceled, provisioning_failed, network_error, server_error, unknown` | wspólne: pierwsze 9 (bez `subdomain_reserved`). Własne w backendzie: `subdomain_invalid` (422; front: `validation_error` + `errors[]`), `transition_not_allowed` (409; front: `invalid_state_transition`), `idempotency_key_required`, `idempotency_key_invalid`, `idempotency_in_progress`, `invalid_credentials`, `invalid_token`, `totp_required`, `subscription_not_found`, `instance_not_found`, `plan_not_found`, `subscription_exists`, `cancel_not_allowed`, `renewal_not_allowed`, `free_plan`, `not_manual_renewal`, `instance_not_running`, `invalid_signature`, `invalid_payload`, `empty_body`, `internal_error`, `bad_request`, `payload_too_large`, `unsupported_media_type` … (pełna lista: opis `Problem.code` w openapi; test pilnuje, by każdy kod z `src/` tam był). Front mapuje nieznane kody po statusie HTTP (409 → `invalid_state_transition`, 422 → …); backend **nie zwraca** `payment_declined`, `blik_*`, `provisioning_failed` (błędy płatności dotyczą Stripe Checkout, nie naszego API) |
| **Pole `errors[]`** | `{field, code, message?}` | ✅ zgodne; `field` w notacji z kropką, dla ciała bez ścieżki `(body)`; `code` = kod zod (`too_small`, `invalid_string`, …), nie kody domenowe |

## 5. Zachowania, o których front powinien wiedzieć
- `status=pending` obejmuje też oczekiwanie w kolejce (waitlist) i nieudany provisioning (`failed`); rozróżnienie w `instance.provisioning`.
- `deleted` jest praktycznie niewidoczny dla klienta (konto zanonimizowane, sesje unieważnione).
- Płatność po żądaniu RODO nie wskrzesza konta (webhook ⇒ `manual_review` u admina).
- `POST /v1/checkout` dla planu za 0 zwraca 202 bez `checkoutUrl` (natychmiastowa aktywacja okresu próbnego); płatne – 201 z `checkoutUrl`.
- Rate limit: `120/min` ogólnie, `10/min` dla `/v1/auth/*` (konfigurowalne), odpowiedź 429 z `retryAfterSeconds`.

## 6. Aktualny stan – co dodano po stronie backendu (testy: `test/integration/{contract-backend,admin-suspend,pass4,api}.test.ts`)

### 6.1 Zrobione (✅)
| Obszar | Stan faktyczny |
|---|---|
| `GET /v1/billing/capabilities` | Publiczne, `Cache-Control: public, max-age=60`. `{methods, currencies, blikMode, reminderDays}`. `methods`: `card`, `blik` (+ `paypal` tylko przy `PAYPAL_ENABLED=true`). **`currencies`**: mapa metoda → waluty, w których backend metodę przyjmie (waluty aktywnych planów z tabeli `plans`; BLIK tylko `PLN`), np. `{card:[EUR,PLN], blik:[PLN]}`; klucze = `methods`. |
| BLIK a waluta | `POST /v1/checkout` i `POST /v1/me/renew`: BLIK dla planu w walucie ≠ PLN → **422 `currency_not_supported_for_method`** (`method`, `currency`, `allowedCurrencies`); metoda spoza `methods` → 422 `method_not_available`. Plan za 0 (trial) nie jest sprawdzany. Dotyczy też `BLIK_RECURRING_ENABLED=true`. Wcześniej: BLIK w EUR był przyjmowany jako `manual_renewal` (UI ograniczał sam). |
| `POST /v1/me/renew` – enum | `method` ∈ `card`, `blik`, `paypal` (jak `CheckoutRequest.method`, domyślnie `blik`); dostępność = capabilities; 422 opisane w openapi. (Wcześniej openapi miało tylko `card`, `blik`, choć zod przyjmował też `paypal`.) |
| PayPal | Tylko za flagą `PAYPAL_ENABLED` (domyślnie `false`); domyślnie `recurring` (patrz §6.6; tryb do nadpisania przez `paypal:manual_renewal`). Działanie na koncie Stripe – **niezweryfikowane**. |
| `GET /v1/me` | Klient lub admin z 2FA; zawsze `role` (`customer`\|`admin`); admin: `subscription`/`instance`/`status` = `null`. Schemat `Me` ma teraz `required: [id, email, role, locale, timezone, createdAt, status, subscription, instance]` (klucze zawsze obecne, trzy ostatnie mogą być `null`) – test egzekwuje zgodność z odpowiedzią klienta i admina. Reszta `/v1/me*` tylko dla klienta (admin → 403). |
| Admin: logowanie i sesja | `POST /v1/admin/login` – jeden krok `{email,password,totp}`; 401 `invalid_credentials` / `totp_required` (anty-replay). **2FA jest wymuszane przy logowaniu** (token z `otp=true`), nie per akcja – `mark-refunded` itp. nie pytają ponownie o TOTP. Sesja admina 2 h. |
| **`POST /v1/auth/logout`** | Teraz dla klienta **i admina** (także sesji bez 2FA; nie wymaga TOTP). Podnosi `accounts.token_version` ⇒ unieważnia wszystkie tokeny konta (JWT ma claim `tv`; osobna lista jti niepotrzebna). Brak tokenu/nieważny ⇒ 401. (Wcześniej admin dostawał 403.) |
| Admin: niezwrócone wpłaty | `GET /v1/admin/accounts` → `subscription.unrefundedPayments[]` (**tablica** `{id, amountMinor, currency, receivedAt}`) oraz `subscription.paidWhileAdminSuspended` (**boolean**, `true` ⇔ tablica niepusta). `POST /v1/admin/payments/{id}/mark-refunded` (`id` = `payments.id`): 200 `{…, alreadyMarked}`, idempotentne; 404 `payment_not_found`; 409 `payment_not_received_on_admin_suspended`; audyt `payment.refund_marked`. Wpłata na koncie zawieszonym przez admina: audyt `payment.received_on_admin_suspended`. |
| Magic link | URL z `MAGIC_LINK_URL_TEMPLATE` (domyślnie `${APP_URL}/#/auth/verify?token={token}`); token jednorazowy (atomowo), TTL `MAGIC_LINK_TTL_MINUTES` (15). `POST /v1/auth/magic-link/verify`: 401 `token_expired` / `token_used` / `invalid_token`. |
| `instanceSettings` w `POST /v1/checkout` | Opcjonalna whitelista (progi, `units`, alarmy, `language`, `dataSource`=metadane), `additionalProperties:false`. Błąd semantyczny → 422 `invalid_instance_settings` z `errors[].code` ∈ `out_of_range`, `wrong_units`, `threshold_order`, `timeago_order`. Zakresy (włącznie): mg/dl `bgLow` 20–100, `bgTargetBottom` 40–150, `bgTargetTop` 100–300, `bgHigh` 120–600; mmol/L 1,1–5,5 / 2,2–8,3 / 5,6–**16,6** / 6,7–33,3. `wrong_units`: mmol ≥ 50 albo mg/dl < 20. **Luka:** mmol 33,4–49,99 → `out_of_range` (nie `wrong_units`). Maks. `bgTargetTop` w mmol to 16,6 (nie 16,7): 16,6 → 299 mg/dL ≤ 300, 16,7 → 301 > 300. Wyłączenie `alarmLow`/`alarmUrgentLow` – audyt `instance_settings.alarms_disabled`; **UI musi wymagać potwierdzenia** (backend nie blokuje). |
| URL-e powrotu Stripe | `CHECKOUT_SUCCESS_URL_TEMPLATE` (domyślnie `${APP_URL}/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}`) i `CHECKOUT_CANCEL_URL_TEMPLATE` (`…?ctx={ctx}&canceled=1`); `ctx=order` dla `/v1/checkout`, `ctx=renewal` dla `/v1/me/renew`. Serwer statyczny frontu musi mieć fallback SPA (patrz `app/DEPLOY.md`). |
| Tryb dev | `npm run dev:api:fake` (lub `DEV_FAKES=true`): API na fake'ach + worker `InProcessQueue` (`DEV_WORKER_INTERVAL_MS`, domyślnie 500) + opróżnianie outboxa; odmowa startu przy `NODE_ENV=production`. `npm run dev:api` nadal używa prawdziwego Stripe i Redisa (BullMQ). Patrz README. |
| Kody w `Problem.code` (openapi) | dopisane: `method_not_available`, `currency_not_supported_for_method`, `invalid_instance_settings`, `token_*`, `payment_not_found`, `payment_not_received_on_admin_suspended`, `admin_2fa_required`, `suspended_by_admin`, `not_suspended_by_admin`. |

### 6.2 Sesja i CORS – decyzja podjęta, patrz 6.6 (⚠️ → ✅)
- Brak step-upu 2FA per akcja admina (świadomie: 2FA = sesja admina). Decyzja o cookie vs Bearer: **cookie httpOnly + CSRF wdrożone, Bearer tymczasowo zostaje** (6.6); szczegóły wdrożeniowe i CORS: `docs/DEPLOY.md`.

### 6.3 Nadal nie zaimplementowane (❌, bez zmian)
Faktury (`GET /invoices`), zmiana planu, eksport danych, metryki/MRR, komponenty/historia statusu, `GET /capacity` jako osobna trasa (jest w `GET /v1/status`), osobny zasób „próby płatności”.

### 6.4 Odpowiedzi na pozostałe zgłoszenia UI (CONTRACT.md §10)
- Link magic w mailu jest hashowy, a SPA ma trasy ścieżkowe (§10.6): informacja; backend bez zmian (szablon konfigurowalny).
- Zgłoszenie o zmianie 16,7 → 16,6 (§10.7): aktualny kod i openapi mają 16,6; nie znaleziono w repozytorium backendu wystąpienia 16,7 (ani w kodzie, ani w dokumentach) – to ślad starszej wersji specyfikacji, którą można było tylko odczytać z historii UI.

### 6.5 Doprecyzowania kontraktu po raporcie QA (`qa/contract/REPORT.md`, 2026-10-01)
- `GET /v1/admin/webhooks?status=bogus` → teraz **422 `validation_error`** (wcześniej 200 `{"items":[]}`); `status` to enum zgodny z openapi i z CHECK w bazie (`received, processed, ignored, skipped_stale, manual_review, failed, rejected`). `GET /v1/admin/accounts?status=` pozostaje wolnym stringiem (openapi też go tak opisuje; nieznany status = pusta lista).
- openapi deklaruje teraz statusy, które backend już zwracał: **403 `forbidden`** (sesja admina na trasach klienta: `/v1/me/*`, `POST /v1/checkout`, `DELETE /v1/me`; `GET /v1/me` – 403 `admin_2fa_required` dla admina bez 2FA) oraz **422 `validation_error`** (nie-UUID w `{id}` na `suspend`, `resume`, `unsuspend`, `retry-provisioning`, `mark-refunded`; błędne `limit`/`offset` na listach admina).
- Schemat `Problem` opisuje dodatkowe pola: `method`, `currency`, `allowedCurrencies` (422 `currency_not_supported_for_method`; `method` także przy `method_not_available`) oraz `reason` (422 `subdomain_invalid`: `too_short`, `too_long`, `invalid_chars`, `invalid_edges`, `reserved`). Front już z nich korzysta (adapter przenosi `method/currency/allowedCurrencies`); `reason` front dziś odrzuca – po stronie UI.
- Bez zmian w kodzie, tylko do wiadomości frontu (R4 z raportu QA): kody `invalid_signature`, `webhook_event_not_found`, `not_in_review` istnieją w backendzie.

### 6.6 Decyzje właściciela (2026-10-01): sesja cookie + CSRF, retencja zawieszenia przez admina, metody płatności
Testy: `test/integration/{session-csrf,retention-methods}.test.ts` (+ poprawki w `pass4`, `qa-contract`, `contract-backend`, `admin-suspend`, `state-machine`). openapi: **32 ścieżki, 33 operacje**.

**A. Sesja w cookie httpOnly + CSRF (Bearer przejściowo działa)**
- Logowanie/rejestracja/magic link/logowanie admina ustawiają cookie **`gh_session`** (`HttpOnly`, `Secure` wg `COOKIE_SECURE` – domyślnie tylko w `NODE_ENV=production`, `SameSite=Lax`, `Path=/`, `Max-Age` = czas życia tokenu: klient 12 h, admin 2 h). Ciało odpowiedzi `session` ma `tokenType` i `expiresAt`; pole `token` jest **opcjonalne** – zwracane tylko przy `SESSION_BEARER_ENABLED=true` (domyślnie `false`; włączaj tylko dla skryptów/testów). Przy `false`: `{tokenType:'cookie', expiresAt}` i nagłówek `Authorization` jest ignorowany.
- Nowy `GET /v1/auth/csrf` → `{csrfToken}` + cookie **`gh_csrf`** (nie httpOnly, `SameSite=Lax`, `Secure` wg `COOKIE_SECURE`/produkcja). Wzorzec double-submit; istniejące poprawne cookie jest ponownie używane.
- `POST/PUT/PATCH/DELETE` uwierzytelnione cookie wymagają nagłówka **`X-CSRF-Token`** = cookie `gh_csrf` (porównanie stałoczasowe, sha256 + `timingSafeEqual`); brak/niezgodność ⇒ **403 `csrf_invalid`** (problem+json). Bez wymogu CSRF: żądania z `Authorization: Bearer`, webhooki Stripe (podpis), endpointy publiczne bez sesji (login, rejestracja, magic link, waitlist). Operacje dostępne cookie w openapi mają parametr `X-CSRF-Token` i odpowiedź 403 (także `POST /v1/auth/logout`).
- Brak/wygasła/unieważniona sesja w cookie ⇒ **401 `invalid_token`** (Bearer: bez zmian, 401 `unauthorized`). Logout czyści `gh_session` i `gh_csrf` (`Max-Age=0`) i nadal podnosi `token_version` (wszystkie urządzenia).
- CORS: konkretny `CORS_ORIGIN` (walidowany przy starcie – `*`, ścieżka, końcowy `/` ⇒ odmowa startu), `credentials: true`, nagłówki `content-type, authorization, idempotency-key, x-csrf-token`, metody `GET, POST, PUT, PATCH, DELETE, OPTIONS`. securitySchemes: `bearer` i `cookieAuth` (apiKey w cookie `gh_session`). Nowy kod `csrf_invalid` w `Problem.code`.
- Dla frontu: `credentials: 'include'`, `GET /v1/auth/csrf` przed mutacjami, `X-CSRF-Token` na mutacjach. `SameSite=Lax` działa tylko, gdy front i API są *same-site*. Typ `ProblemCode` we froncie (`app/`) **nie został zaktualizowany** (poza zakresem tego zadania) – trzeba dopisać `csrf_invalid`.

**B. Retencja i zawieszenie przez admina**
- Zawieszenie przez admina **nie jest bezterminowe**: ten sam zegar co brak płatności – `RETENTION_DAYS` (60 dni od zawieszenia) → mail ostrzegawczy i `scheduled_deletion` → `DELETION_WARNING_DAYS` (14 dni) do usunięcia danych; wartości konfigurowalne (bez zmiany domyślnych). Usunięto wstrzymanie `admin_suspension_hold`/`adminHoldElapsed` (maszyna stanów, scheduler). Nadal **brak krawędzi `suspended → deleted`** – droga przez `scheduled_deletion`. Płatność na koncie z flagą nie wznawia i nie przesuwa zegara; `unsuspend` zeruje zegar.
- `GET /v1/me`: nowe pola **`suspendedAt`** i **`dataDeletionAt`** (ISO albo `null`; `null`, gdy konto nie jest `suspended`). `dataDeletionAt` = `delete_after` (= `subscription.dataRetainedUntil`). Zmiana zachowania: konta zawieszone przez admina, które dotąd czekały bez końca, zostaną po terminie usunięte.

**C. Metody płatności**
- Enum `method` (zod, openapi: CheckoutRequest, renew, `Problem.method`, `PaymentInfo`) rozszerzony o **`p24`** i **`sepa_debit`**; wspólne źródło `PAYMENT_METHODS` w `src/ports.ts`. Migracja 005 **niepotrzebna** – `subscriptions.payment_method` i `payments.method` to `text` bez CHECK.
- Konfiguracja: `PAYMENT_METHODS` (domyślnie `card,blik,p24,sepa_debit`; opcjonalnie `metoda:tryb`), `PAYPAL_ENABLED`, `BLIK_RECURRING_ENABLED`. Tryby: `card` recurring (Apple/Google Pay = `card`), `paypal` recurring (**do weryfikacji na Stripe test**; wcześniej było `manual_renewal` – zmiana domyślnego trybu), `blik` PLN `manual_renewal` (recurring po `BLIK_RECURRING_ENABLED=true`), `p24` PLN `manual_renewal`, `sepa_debit` EUR recurring. Opis: `docs/PAYMENT-METHODS.md`.
- Nowy publiczny **`GET /v1/payment-methods`** (`?currency=EUR`, wielkie litery, inaczej 422) → `{items:[{method, currencies, recurring, manualRenewal}]}`. Checkout/renew walidują metodę względem listy (422 `method_not_available`) i waluty (422 `currency_not_supported_for_method`). `GET /v1/billing/capabilities` obejmuje nowe metody (`currencies` ma klucze `p24`, `sepa_debit`).
- **Staging (2026-10-01):** nowa zmienna `COOKIE_SECURE` (true/false; domyślnie `true` tylko przy `NODE_ENV=production`; nierozpoznana wartość = błąd startu) – pozwala na staging po HTTP z `NODE_ENV=production`; zmienia tylko atrybut `Secure` cookie `gh_session`/`gh_csrf`. Nowa `ALLOW_FAKES_IN_PRODUCTION` (tryb fake przy `production`, wymaga prywatnego `STRIPE_WEBHOOK_SECRET`). Kontrakt HTTP bez zmian. Pakiet: `deploy/staging/`.
- Niezweryfikowane: PayPal recurring, SEPA Debit i P24 na prawdziwym Stripe; fake/webhooki obsługują je tylko na poziomie istniejących wzorców (`invoice.paid` dla recurring, `payment_intent.succeeded` dla manual_renewal).

### 6.7 Poprawki po raporcie QA v3 (N1–N7, N10)
Testy: `test/integration/qa-v3.test.ts` (+ drobne zmiany w `schema.test.ts`, `harness.ts`, `pass4.test.ts`). openapi: nadal **32 ścieżki, 33 operacje** (zmiany dotyczą odpowiedzi i opisów, nie tras).
- **N1 `TRUST_PROXY`** (zamiast na sztywno `trustProxy:true`): `false` (domyślnie) | `true` | lista IP/CIDR po przecinku; walidacja przy starcie (zła wartość = odmowa startu). **Liczba skoków nie działa** (Fastify 5.12.5 traktuje liczbę fail-closed: `req.ip` = adres proxy, wspólny licznik limitu), więc jest odrzucana przy starcie (QA v4 M1). Bez zaufanego proxy `X-Forwarded-For` jest ignorowany, więc 15 logowań z różnymi nagłówkami daje `429` od 11. próby. `docker-compose.yml` i staging ustawiają domyślnie listę CIDR (podsieć sieci proxy), nie liczbę. Skutek dla operacji: **za proxy bez `TRUST_PROXY` wszyscy klienci dzielą jeden licznik** (IP proxy).
- **N2 logi:** pino z redakcją (`Authorization`, `Cookie`, `Set-Cookie`, `X-CSRF-Token`, hasła, `API_SECRET`, tokeny, dane karty, e-maile), access-log (`method`, `path` bez query, `status`, `responseTimeMs`, `requestId`) i błąd 500 z `requestId`; odpowiedź niesie `X-Request-Id`. `LOG_LEVEL` (domyślnie `info`). Ciała żądań nie są logowane.
- **N3 `webhook_events.payload`:** zapisywana jest tylko whitelista pól (`src/services/webhook-payload.ts`, opis w `docs/WEBHOOKS.md`); dane karty, `billing_details`, e-mail, adres i cudze metadane nie trafiają do bazy, przetwarzanie i ponowny review działają na zredukowanym payloadzie. Wiersze zapisane wcześniej zachowują pełny payload (bez migracji czyszczącej).
- **N6/N7 `Retry-After`:** `components.responses.RateLimited` z nagłówkiem `Retry-After` (sekundy, ≥ 1, równy `retryAfterSeconds`; backend już go wysyłał, dodano test) i **429 zadeklarowane we wszystkich operacjach poza `POST /v1/webhooks/stripe`** (globalny limit `RATE_LIMIT_MAX` dotyczy każdej trasy; wcześniej było w 8).
- **N5 `DELETE /v1/me`:** usunięty `409` ze specyfikacji i martwy kod błędu 409 (nigdy nie był zwracany: zdarzenie `GDPR_DELETE_REQUESTED` jest dozwolone z każdego stanu). Odpowiedzi: `202, 401, 403, 422, 429`.
- **N10 `Problem.code`:** opis zawiera teraz `bad_request` (400), `payload_too_large` (413), `unsupported_media_type` (415), `internal_error` i pozostałe kody domenowe; `provisionStep` ma enum `capacity, mongo, container, probe, done, rolling_back, rolled_back, null`. Testy skanują `src/` i `provisioning.ts`, więc nowy kod/krok bez wpisu w spec zawali test.
- Nowe zmienne env: `TRUST_PROXY`, `LOG_LEVEL`.

### 6.8 Poprawki po raporcie QA v4 (M1–M6)
Testy: `test/integration/qa-v3.test.ts` (sekcje M1–M6). openapi: nadal **32 ścieżki, 33 operacji**; dodano `components.responses.InternalError`.
- **M1 `TRUST_PROXY`:** liczba skoków nie działa w Fastify 5.12.5 (fail-closed: `req.ip` = adres proxy, wspólny licznik limitu). `parseTrustProxy` odrzuca teraz liczbę przy starcie z czytelnym komunikatem; domyślne/zalecane wartości w compose, `.env.example` i dokumentacji to lista IP/CIDR podsieci proxy (staging: `172.29.28.0/22` jako przykład). Test „1 hop” zastąpiony testem, który realnie sprawdza, że `X-Forwarded-For` z zaufanego proxy jest honorowany (inny klient ma własny licznik).
- **M2 logi runtime:** `ctx.log` (`runtime.ts`, `dev-runtime.ts`, orchestrator) używa `createConsoleLogger` z tą samą redakcją co pino (`sk_live_`/`sk_test_`/`whsec_`, Bearer/JWT, PAN, klucze wrażliwe).
- **M3:** każda operacja deklaruje `500` = `InternalError` (Problem, `internal_error`, `X-Request-Id`).
- **M4:** maskowanie PAN w `scrubText` wymaga sumy Luhna i granic tokenu; UUID `requestId` z samych cyfr nie jest psuty.
- **M5:** `requestId` występuje raz w linii access-logu i w `unhandled error` (binding child loggera).
- **M6:** dev mailer nie loguje adresu e-mail adresata (`toRef` = skrót); link magic-linku zostaje w logu.

### 6.9 Panel klienta na prawdziwych danych (Start, Dziś, Plan i faktury)
- `GET /v1/me/glucose` – skróty glukozy wszystkich instancji konta (24 h odczytów, wpisy, pętla, sprzęt, statystyki 14 dni). Pobiera je orchestrator (jedyny proces w sieci instancji) co tick do tabeli `glucose_snapshots`; API tylko czyta.
- `POST /v1/me/upgrade` – przejście instancji z okresu próbnego na płatny plan (Idempotency-Key, `?subscriptionId=`); plan zmienia webhook wpłaty z `gh_kind=upgrade` i `gh_plan_id`, gdy kwota zgadza się z planem. Nowe kody: 409 `already_paid_plan`, `upgrade_pending`, `upgrade_not_allowed`. Powrót z płatności `ctx=upgrade`.
- `GET /v1/me/payments` – wpłaty konta u dostawcy (historia płatności w „Plan i faktury”).

### 6.10 Dziennik i raporty
- Archiwum odczytów i wpisów z Nightscouta (`glucose_readings`, `ns_treatments`, 90 dni) – dopisuje je orchestrator w zadaniu `glucose` (nowe odczyty co tick, pełne uzupełnienie raz na dobę); purge kasuje je razem z instancją.
- `GET/POST /v1/me/journal`, `PATCH/DELETE /v1/me/journal/{id}` – dziennik (wpisy klienta to notatki, nie trafiają do pompy ani pętli; wpisy z Nightscouta tylko do odczytu) z reakcją cukru na posiłki i ruch oraz podsumowaniem.
- `GET /v1/me/reports` (14 / 30 / 90 dni) i `GET /v1/me/reports/export.csv` – statystyki, porównanie okresów, AGP, profile dzienne, wnioski (kody do tłumaczenia), HbA1c z dziennika; `POST /v1/me/visit-questions`, `PATCH/DELETE /v1/me/visit-questions/{id}` – pytania do lekarza.
- Nowe kody: 404 `journal_entry_not_found`, `question_not_found`; 409 `too_many_questions`; 422 `journal_at_out_of_range`.

### 6.11 Dziennik w Nightscoucie i terapia z pętli
- Zadanie orchestratora `journalSync`: wpisy dziennika trafiają do Nightscouta (`/api/v1/treatments`, `enteredBy: GlucoHost`, `glucohost_id`); posiłek i insulina domyślnie jako notatka tekstowa (bez pól `carbs` / `insulin`), ruch jako `Exercise`; usunięcie w panelu kasuje wpis w Nightscoucie. Archiwum pomija własne wpisy GlucoHost.
- `GET/PUT /v1/me/instance/preferences` – zapis dziennika do Nightscouta (domyślnie tak), wartości węglowodanów / insuliny (domyślnie nie; potwierdzenie, blokada przy pętli: 409 `loop_detected`, 422 `confirmation_required`), pobieranie terapii (domyślnie tak).
- `GET /v1/me/therapy` – profil Nightscouta (bazy, przeliczniki, wrażliwość, cele, DIA), stan pętli, dawki dzienne (bolus, baza z profilu i baz tymczasowych pętli, TDD, węglowodany). Raport: `therapy.basalPerDay`, `therapy.tddPerDay`.
- Wpis może opisywać posiłek z pętli (`attachTo`): nazwa, tagi i notatka przechodzą na wpis z Nightscouta, węglowodany liczą się raz (422 `attach_target_not_found`, 409 `meal_already_described`).

### 6.13 Konsola admina (serwery, aktywność, granty, MRR, płatności, buildy, logi, ustawienia, klient)
- Nowe trasy pod `/v1/admin`: `servers`, `activity`, `grants` (+ `POST`, `POST …/extend`, `DELETE`), `revenue`, `payments` (GET), `aaps/builds`, `logs?who=`, `settings`, `PUT settings/seats`, `GET clients/{subscriptionId}`, `PUT clients/{subscriptionId}/note`. Sesja admina z 2FA, CSRF na mutacjach.
- Migracja 013: `subscriptions.admin_note`, `admin_grants`, `admin_settings` (limit miejsc bety), `host_metric_samples`. Limit miejsc obniża `effectiveMaxInstances` (checkout i provisioning). Brak wiersza = dotychczasowy budżet pamięci.
- `GET /v1/admin/instances`: `subscriptionId`, `metrics` (null) oraz `capacity.waitlist`. Kody: 404 `grant_not_found`, 422 `validation_failed` (limit miejsc). `who` w `GET /logs` jest stringiem (walidacja w kodzie), nie enumem w query.

### 6.12 Edycja profilu terapii w panelu
- `PUT /v1/me/therapy/profile` – bazy, przeliczniki, wrażliwość, cele i DIA edytowane w panelu (bloki co 30 min od 00:00). Kolejka `ns_profile_writes` (migracja 010) → orchestrator (`journalSync` → `syncProfiles`) zapisuje nowy dokument `/api/v1/profile` w jednostkach instancji. Przy pętli zapis wymaga `confirmLoop: true` (inaczej 409 `loop_detected`).
- `GET /v1/me/therapy`: nowe pola `profileEditable` i `profileEdit` (`pending` / `synced`, błąd, czasy); oczekująca zmiana jest od razu widoczna jako `profile`.

### 6.14 Numer wersji systemu
- `GET /v1/version` (publiczne, bez sesji i bez CSRF, ten sam globalny limit co `GET /v1/status`) → `{version, commit, builtAt, env}`. `version` pochodzi wyłącznie z `backend/package.json` (semver, teraz `0.9.0-beta.1`). Front nie trzyma osobnego numeru. `commit` = skrót `APP_COMMIT` (albo `unknown`), `builtAt` = `APP_BUILT_AT` (ISO 8601 albo `null`), `env` = etykieta `NODE_ENV` bez hostów, ścieżek i sekretów.

### 6.15 Pakiet szkolny
- Migracja `019_school.sql`: tabela `school_cards` (karta dziecka przy instancji, token linku dla nauczycielki).
- `GET /v1/school/{token}` – publiczny widok nauczycielki, bez sesji i bez CSRF (`no-store`, `noindex`). Nieznany albo wyłączony link → 404. `childName`: puste lub same białe znaki w karcie (także link utworzony zanim rodzic zapisze imię) wracają jako „Dziecko”; odpowiedź nie podstawia subdomeny Nightscouta.
- `GET /v1/me/school`, `PUT /v1/me/school`, `POST /v1/me/school/link`, `DELETE /v1/me/school/link` – karta i link po stronie rodzica (sesja, CSRF na mutacjach). `PUT` zapisuje `childName` po `trim` (białe znaki na brzegach są obcinane); puste imię jest dozwolone i w odpowiedzi rodzica wraca puste (bez `personOf(subdomain)`). `POST /v1/me/school/link` przy pierwszym wierszu wstawia pusty `child_name`; odnowienie linku nie nadpisuje zapisanego imienia.

### 6.16 Niski cukier w godzinach ciszy, liczba w widoku nauczycielki
- Migracja `022_quiet_low_school_value.sql`: `alert_settings.quiet_mute_low` (domyślnie `false`) i `school_cards.show_value` (domyślnie `true`). Oba ustawienia są per osoba (instancja), jak godziny ciszy i karta szkolna.
- **Zmiana zachowania:** zwykły alarm `low` przebija godziny ciszy (dotąd był w nich zawsze wyciszony). `PUT /v1/me/alerts` `quiet.muteLow: true` wycisza go w nocy; pominięte pole = bez zmian. `AlertPerson.quiet.muteLow` jest zawsze w odpowiedzi, a `rules[].breaksQuiet` dla `low` odpowiada temu ustawieniu. `no_data` i `urgent_low` przebijają ciszę zawsze.
- `PUT /v1/me/school` przyjmuje opcjonalne `showValue` (pominięte = bez zmian), `SchoolCard.card.showValue` jest zawsze w odpowiedzi. `GET /v1/school/{token}` ma nowe pole `showValue`; przy `false` `value` i `delta5` są `null` (zostają `status`, `direction`, `at`). Domyślnie liczba widoczna, jak dotąd.

### 6.17 Panel backupów hosta (manifest na QNAP, bez dostępu do archiwów)
Testy: `test/unit/host-backup.test.ts`, `test/integration/admin-host-backups.test.ts`, `test/integration/host-backup-alert.test.ts`. openapi: **101 ścieżek, 115 operacji** (po Dyżurach i Udostępnianiu: 106 ścieżek, 122 operacji; ze szczegółami buildu APK: 107 ścieżek, 123 operacji).

- `GET /v1/admin/backups`, `POST /v1/admin/backups/run` (202), `DELETE /v1/admin/backups/{id}` (202, body `{ confirm: true }`). Sesja admina z 2FA, CSRF na mutacjach, audyt `admin.backup.run_requested` / `admin.backup.delete_requested` (bez treści błędów).
- Komunikacja plikowa: `BACKUP_MANIFEST_PATH` (odczyt, schemat `HostBackupManifest` walidowany Ajv) i `BACKUP_REQUESTS_DIR` (jedyny zapis: `run-now.json`, `delete-<id>.json`, atomowo, 0600). Puste = 503 `backup_not_configured`. Zły manifest = 502 `backup_manifest_invalid` bez treści pliku. Brak pobierania i odtwarzania.
- Plik na dysku jest kształtem skryptu QNAP (`refresh_manifest`): wymagane tylko `backups[]`. `generated_at` i `last_restore_test` mogą być null. Wpis ma `time_utc`, `kind` (`daily|weekly|monthly|manual|unknown`), `targets` jako obiekt (`ok|missing|error`), `size_bytes` liczba lub null, `sha256` 64 hex. Nieznane pola nie odrzucają całości. `updated_at`, `pending_requests`, `created_at` i `targets` jako tablica nie są wymagane na wejściu.
- Odpowiedź `GET /v1/admin/backups` (to na niej stoi UI): `updated_at` = `generated_at` (null = brak danych), `created_at` = `time_utc`, `targets` obiekt → tablica `{name,status,error}`. `status` wpisu liczy API (wszystkie cele `ok` → `ok`, co najmniej jeden → `partial`, żaden → `error`). `google_drive: missing` przy `storage.google_drive=not_configured` jest w odpowiedzi `unverified` (nie błąd i nie `ok`). `stale` = `generated_at` null albo starsze niż 26 h, albo żadna kopia z ostatnich 26 h nie ma celu `ok`. Szkielet (`generated_at` null) → 200, puste `backups`, `stale: true`.
- Addytywnie (stary manifest bez `components` nadal 200): `components[]` (zawsze 6: `postgres`, `mongo`, `config`, `local_disk`, `google_drive`, `restore_test`; brak klucza w pliku → `status: unknown`) oraz `disasterRecovery { ready, missing[{code, message}] }`. `ready` liczy serwer: Postgres, Mongo i config `ok`, `google_drive` `ok` i nie starsze niż 26 h, `restore_test` `ok` i nie starsze niż 8 dni. `local_disk` nie wchodzi do `ready`. Komunikaty `missing` po angielsku. Szczegóły w §6.19.
- `pending_requests` biorą się z plików `run-now.json` i `delete-<id>.json` (plik jest = oczekuje; treść ignorowana, czas = mtime). Odpowiedź ma też skrócone `last_run`, `last_request` i `storage`. `message`/`error` obcięte do 200 znaków, bez ścieżek.
- Uruchomienie: idempotentne, gdy plik już leży (202 z czasem pliku). Nowe zlecenie: 429 `backup_run_too_soon`, gdy `last_run.status=running` albo od najpóźniejszego z `last_request.time_utc` (type `run_now`) i `last_run.started_utc` minęło mniej niż 5 minut. Usunięcie jedynej kopii `ok` albo `partial` z celem `ok` = 409 `last_ok_backup` (kopie z czekającym `delete-<id>.json` nie liczą się jako zachowane; nakładające się DELETE są szeregowane blokadą w Postgresie). Id `^[A-Za-z0-9_-]{1,64}$` wyłącznie z nazwy `delete-<id>.json`.
- Orchestrator, ta sama pętla zadań: sprawdzenie co 30 min. Mail `host_backup_alert` na jeden adres `BACKUP_ALERT_EMAIL` (istniejący outbox / Resend), gdy `stale` albo nieudany test odtwarzania, najwyżej raz na 24 h. Pusty adres = alarm wyłączony, `warn` w logu, bez błędu startu i bez maila. Znacznik wysłania jest w `admin_settings` (`host_backup_alert`), nie w pamięci. Mail nie zawiera błędów ze skryptu ani ścieżek. Brak ścieżek manifestu/zleceń = brak maila.

### 6.20 Limity w ustawieniach (override w `admin_settings.limits`)
Test: `test/integration/admin-limits.test.ts`, `test/unit/admin-limits.test.ts`. openapi: **109 ścieżek, 125 operacji** (dwie nowe operacje: `PUT /v1/admin/settings/limits`, `POST /v1/admin/settings/limits/preview`).

- `GET /v1/admin/settings` → `limits` zostawia pola płaskie (`buildsPerDay`, `apkFiles`, `apkStorageMb`, `fileDays`, `dataAfterSuspendDays`) jako wartość efektywną (override z bazy, inaczej env). Addytywnie: `limits.bounds` `{min,max}`, `limits.defaults` (env) i `limits.version` (integer, 0 gdy brak wiersza, +1 przy każdym udanym PUT).
- `PUT /v1/admin/settings/limits`: body częściowe + wymagane `version`. Niezgodna wersja → 409 `stale_version` z aktualną `version` (zapis z dwóch kart nie nadpisuje się po cichu). 422 `validation_failed`: `errors[{field, code: min|max|type, message}]` (po angielsku, `Must be at most N`) oraz obok `bounds` granic pól, które nie przeszły. Zapis atomowy. Tylko `panel_role` NULL/owner; support i finance → 403 `forbidden`. Audyt `admin.limits.updated` (stare/nowe wartości, bez danych klientów). Odpowiedź 200: `{value, version}`.
- Zapis niczego nie kasuje wstecz. `file_expires_at` istniejących plików i `warn_deletion_at` / `delete_after` istniejących zawieszeń zostają. Termin kasowania jest liczony przy wejściu w `suspended` (`set_retention`: `warn_deletion_at = now + dataAfterSuspendDays`, `delete_after = warn_deletion_at + DELETION_WARNING_DAYS`), nie w chwili purge. Job `warnBeforeDeletion` / `purgeDue` porównuje zapisane znaczniki. Osobne potwierdzane stosowanie wstecz nie wchodzi w ten PR.
- `POST /v1/admin/settings/limits/preview`: bez zapisu i bez audytu. Te same walidacje `limits`. `accounts` to liczba całkowita 0…1000000 (powyżej → 422 `validation_failed`, `errors[].field=accounts`, `code=max`, `Must be at most 1000000`); pominięte = liczba kont `role=customer`. `source: assumed` gdy brak plików albo buildów (stałe 100 MB i 20 min), nigdy udawany pomiar. Wolne miejsce ze `statfs` katalogu artefaktów; niedostępne → null i `disk.status: unknown`. `impacted.byLimit` zawsze ma pięć kluczy (`buildsPerDay`, `apkFiles`, `apkStorageMb`, `fileDays`, `dataAfterSuspendDays`), liczby całkowite, także 0. Każdy klucz to konta, które ten limit by przekroczył (konto może być w kilku). `accountsOverNewLimits` to unikalne konta. `dataAfterSuspendDays` nie bierze się z plików: konta zawieszone w retencji, których zapisany `warn_deletion_at − suspended_at` jest dłuższy niż nowy limit, inaczej 0.
- Migracja 025: `accounts.panel_role` (NULL | owner | support | finance). NULL zostaje właścicielem.

### 6.19 Gotowość odtworzenia po awarii NAS-a

Testy: `test/unit/host-backup.test.ts` (parser), `test/integration/admin-host-backups.test.ts` (GET), `test/unit/container-backup.test.ts` (skrypty). Liczba ścieżek OpenAPI bez zmian.

- Plik `manifest.json` może mieć `components.{postgres,mongo,config,local_disk,google_drive,restore_test}` = `{ status: ok|error|disabled|never_run, last_ok_utc, detail }`. Brak pola nie odrzuca pliku.
- `GET /v1/admin/backups` dokłada `components[]` (`code`, `status` także `unknown`, `last_ok_utc`, `detail` obcięte jak inne teksty, bez ścieżek) i `disasterRecovery`.
- `disasterRecovery.ready` jest true tylko gdy w tej odpowiedzi Postgres, Mongo i config mają `ok`, `google_drive` ma `ok` i `last_ok_utc` nie jest starsze niż 26 h (równo 26 h jeszcze świeże), a `restore_test` ma `ok` i `last_ok_utc` nie jest starsze niż 8 dni (równo 8 dni jeszcze świeże). Inaczej false.
- `disasterRecovery.missing` wymienia, czego brakuje do tego warunku. Kody m.in. `offsite_not_configured` (`google_drive` = `disabled`), `offsite_stale`, `offsite_failed`, `restore_test_never_run`, `restore_test_stale`, `mongo_failed`, oraz `*_unknown` gdy stary manifest nie ma klucza. `local_disk` jest widoczny w `components`, ale jego błąd nie dodaje pozycji do `missing` i nie gasi `ready` — po utracie NAS-a liczy się kopia zewnętrzna.
- Skrypt kopii nie ustawia `ready`. `google_drive` = `disabled`, gdy nie ma `rclone.conf` (albo puste `REPO_B`). `restore_test` zostaje `never_run`, dopóki `restore-test.sh` naprawdę się nie skończy; błąd testu to `error`, nie `ok`.

### 6.18 Dyżury i Udostępnianie po przeglądzie #64
- `GET /v1/share/{token}` i `GET /v1/school/{token}` (osobne ścieżki: `sharedView` i `teacherView`): 404 `not_found`, nie 410. 410 nie ma na tych trasach; 404 jest już odpowiedzią na nieznany, odwołany i wygasły link i nie zdradza, czy konto jeszcze istnieje. Dotyczy subskrypcji `suspended` (zawieszona do purge) i `scheduled_deletion` (żądanie usunięcia oraz retencja po mailu ostrzegawczym) oraz konta z `deleted_at`. Aktywna i `past_due` nadal 200.
- `GET /v1/me/share`: `Cache-Control: no-store` (wcześniej tylko POST) na każdej odpowiedzi, także 401, 403 i 429 (hook `onSend`, nie sam handler). Czysty odczyt – wygasłe linki (30 dni po `expires_at`) kasuje zadanie `retention` w schedulerze, nie ten GET.
- `GET /v1/share/{token}` i `GET /v1/school/{token}`: `Referrer-Policy: no-referrer` na każdej odpowiedzi, także 429 z limitera (hook `onSend`). 200 i 404 mają ten nagłówek dokładnie raz (handler go ustawia, hook nie dokłada drugiego).
- `PUT /v1/me/shifts/override`: dzień, którego nie ma w kalendarzu (np. `2026-02-31`) → 422 `validation_error`, `errors[].code` = `invalid_date`. Wcześniej `Date.parse` przelewał datę, a Postgres odrzucał wstawienie (500). Poza oknem wczoraj…+14 dni nadal 422 `out_of_range`.

### 6.20 Cofnięcie potwierdzenia alarmu i przyciski testu
Testy: `test/integration/telegram-buttons.test.ts`, `test/integration/alert-undo-contract.test.ts`. Bez nowej trasy (nadal 107 ścieżek, 123 operacje). Migracja `026_alert_undo.sql`.

- `GET /v1/me/alerts` → `history[]` dokłada `undoneAt` i `undoneBy` (oba zawsze, `null` gdy nikt nie cofał). Po „Cofnij” `ackedAt` i `ackedBy` wracają do `null` – historia nie niesie już potwierdzenia. Ślad cofnięcia jest w nowych polach. Wpis historii ma `additionalProperties: false`.
- Alarm testowy (`POST /v1/me/alerts/test`, throttle 1/min bez zmian): „Zajmuję się”, „Cofnij” i „Drzemka 15 min” robią to samo na wiadomości co prawdziwy alarm. Drzemka i potwierdzenie testu siedzą na wierszu `alert_log` (`snooze_until`, `acked_at`), nie w `alert_state`. Test nie tworzy epizodu żadnej reguły i nie zatrzymuje eskalacji ani ponowień prawdziwego alarmu. „Otwórz wykres” to dotychczasowy link `https` + `/dashboard/today` (na localhost przycisku nie ma – Telegram i tak odrzuca adres prywatny).
- Cofnięcie prawdziwego epizodu czyści `alert_state` i `alert_log` w jednej transakcji. Pozostałym włączonym odbiorcom idzie krótka wiadomość o wycofaniu, tym samym kanałem co „zajmuje się”. Nie idzie, gdy alarm był tylko do osoby na dyżurze (`only_recipient`) ani gdy cofana była sama drzemka (nikt nie dostał „zajmuje się”).
- Front (`AlertHistoryDto`) ma `undoneAt` / `undoneBy`. UI dalej pokazuje „potwierdził(a)” wyłącznie z `ackedBy`, więc po cofnięciu linia znika.

### 6.19 Sufit miejsc w becie (`seats.max`)
Test: `test/integration/admin-console.test.ts`. Bez nowej trasy (nadal 107 ścieżek, 123 operacji).

- `GET /v1/admin/settings` dokłada `seats.max` (integer ≥ 0): twardy sufit węzła `min(budżet pamięci, MAX_INSTANCES)`. Pole addytywne. `seats.total` zostaje efektywnym limitem – wiersz `admin_settings.beta_seats` może go tylko obniżyć, nie podnieść ponad `max`.
- `PUT /v1/admin/settings/seats`: `total` równy `max` → 200 i `seats.total === max`. `total` powyżej `max` → 422 `validation_failed`. Dotychczasowy kształt zostaje: `errors[0] = { field: 'total', code: 'max', message }` (po angielsku, `Must be at most N`). Zmiana addytywna: obok, na poziomie problem+json, pole `max` (ta sama liczba). `total` poniżej zajętych → 422, `errors[0].code = min`, bez pola `max`.
- Front (`app/src/api/types.ts`, `AdminSettingsDto.seats`) jeszcze nie ma `max`. Ten backend go nie dopisuje – osobny agent UI.

### 6.21 Oś zdarzeń alarmu i natychmiastowy test
Testy: `test/integration/alert-events.test.ts`, `test/integration/alert-undo-contract.test.ts`, `app/src/features/account/live/alerts.test.tsx`. Bez nowej trasy. Migracja `027_alert_events.sql` (down: `DROP TABLE alert_events`).

- `GET /v1/me/alerts` → `history[]` dokłada wymagane `events` (rosnąco): `{action: ack|undo|snooze|delivered, by, at}` i opcjonalne `channel` (`telegram`|`email`, tylko przy `delivered`). `additionalProperties: false` na wpisie i na zdarzeniu. `ackedAt` / `ackedBy` / `undoneAt` / `undoneBy` oraz tekstowe `delivered` zostają i znaczą to samo: ostatni stan wiersza `alert_log`. Oś jest w `events`, nie w tych polach.
- Kliknięcie powstaje w tej samej transakcji co zmiana z przycisku Telegrama (prawdziwy epizod i alarm testowy): udany `ack`, `undo` albo `snooze`. Drugie kliknięcie (już zapisane) nie dopisuje zdarzenia. Imię aktora jak `acked_by` (tekst, nie `user_id` konta).
- `delivered` powstaje tam, gdzie `alert_log.delivered` / `delivery` jest zapisywane po udanej wysyłce (ta sama transakcja co UPDATE). `by` to imię odbiorcy Telegrama albo adres e-mail konta, `channel` to `telegram` albo `email`, `at` to chwila wysyłki. Ponowienie nie dopisuje drugi raz osoby już dostarczonej.
- Wiersz bez wpisów `delivered` w `alert_events`: dostarczenia z tekstu `delivered`, jeśli fragment pasuje do „Imię, Imię · Telegram” albo „e-mail” (odbiorca e-maila = adres konta). Niepasujący fragment jest pomijany. Kliknięcia, gdy nie ma żadnych wierszy w `alert_events`: `ack` z `ackedAt`/`ackedBy`, `undo` z `undoneAt`/`undoneBy`, po czasie. Snooze sprzed migracji nie da się odtworzyć (brak aktora). Sam tekst `delivered` bez udanego wzorca nie wymyśla zdarzeń.
- `POST /v1/me/alerts/test` dalej zwraca 202 `{id, queued: true}` i throttle 1/min. Wysyłka (Telegram i e-mail tego testu) dzieje się w tym żądaniu, tą samą dzierżawą wiersza `queued` co pętla. Drugi przebieg `flushAlerts` tego wiersza nie bierze. Prawdziwy alarm zostaje `queued` do ticku. E-mail testu idzie z outboxu tylko po `dedupe_key=alert:<id>` – inne maile czekają na pętlę.
- Front: pod wpisem historii przycisk z `aria-expanded` rozwija dwie listy: „Dostali” (osoba - kanał - godzina) i „Co kto kliknął” (`Imię: zajmuje się - 14:08`). Pusta grupa się nie pokazuje. Nagłówek bierze ostatnie `ack` albo `undo` (`delivered` i `snooze` go nie zmieniają): `ack` → „potwierdził(a): X”, `undo` → bez potwierdzenia. Brak kliknięć → zostaje `ackedBy`.
- Telegram, wielu odbiorców: „Zajmuję się” edytuje oryginał każdego, kto ma kopię w `delivery.messages` / `delivery.chats`, na `✋ <imię> zajmuje się od HH:MM`. Przycisk „Cofnij” zostaje tylko u osoby, która potwierdziła; pozostali bez przycisków albo z samym „Otwórz wykres”. „Cofnij” przywraca trzy przyciski na wszystkich kopiach. Osobna notka do rodziny zostaje tylko u kogoś, kto kopii nie dostał (inaczej dublowałaby edycję). Dyżur (`only_recipient`) nadal nikogo dodatkowo nie budzi.

### 6.22 Marka GlucareHub i prefiks `type` (decyzja właściciela 2026-10-04)
Testy: `test/unit/brand-config.test.ts`, `test/integration/openapi-errors.test.ts`, `test/integration/admin-suspend.test.ts`, `test/integration/session-csrf.test.ts`, `test/unit/misc.test.ts`. Bez nowej trasy (109 ścieżek, 125 operacji).

**Zmiana kontraktu.** Pole `type` w `application/problem+json` nie wskazuje już zaślepki `https://glucohost.example/problems/<code>`. Domyślnie jest `https://glucarehub.com/problems/<code>` (`ERROR_TYPE_BASE_URL`, normalizowane tak, by kończyło się `/`). Wyjątek bez zmiany kształtu: 409 `suspended_by_admin` ma `type` `…/problems/suspended-by-admin` (myślniki, kod zostaje `suspended_by_admin`). Front (`app/src/api/problem.ts`, `problemType()`) składa ten sam prefiks `https://glucarehub.com/problems/`. Klient, który porównuje `type` co do znaku ze starą zaślepką `https://glucohost.example/problems/`, zobaczy różnicę. `qa/contract` sprawdza tylko sufiks `…/problems/suspended-by-admin`.

**Czego nie ma w HTTP.** Nie ma `GET /v1/config` ani innego publicznego endpointu konfiguracji marki i skrzynek. Adresy `support@`, `hello@`, `billing@`, `privacy@`, `security@` (domena `CONTACT_EMAIL_DOMAIN`, domyślnie `glucarehub.com`) oraz `Reply-To` (`support@…`) są tylko w konfiguracji procesu. Front nie może ich dziś odczytać z API. Nowego endpointu nie dodano.

**Cookie.** `gh_session` i `gh_csrf` nie mają atrybutu `Domain` (host-only). To było już tak; test pilnuje, żeby `Domain` nie wrócił. Sesja z `api.glucarehub.com` nie jest wysyłana na `<sub>.glucarehub.com` ani na `app.glucarehub.com`.

**Subdomeny.** Do `RESERVED_SUBDOMAINS` doszły brakujące: `send`, `hello`, `privacy` oraz etykieta marki `glucarehub` (obok istniejącego `glucohost`). Reszta z listy (`app`, `api`, `www`, `mail`, `support`, `billing`, `security`, `status`, `admin`, `staging`, `docs`, `blog`, `cdn`, `static`, `assets`, `noreply`, `smtp`, `imap`, `ftp`, `ns1`, `ns2`) już była. Przy cutoverze doszły jeszcze `autodiscover`, `webmail`, `email`, `mta-sts`, `panel`.

### 6.23 Adres kanoniczny i stary host
Testy: `test/integration/domain-cutover.test.ts`, `test/unit/traefik-file.test.ts`, `test/unit/domain-cutover-args.test.ts`, `test/unit/no-staging-domain.test.ts`, `app/src/features/provision/ProvisionPage.test.tsx`. Bez nowej trasy. Migracja `028_instance_hosts.sql` (down w komentarzu pliku: cztery kolumny i cztery CHECK-i).

Migracja `029_instance_host_unique.sql` dodaje dwa częściowe unikalne indeksy na `canonical_host` i `legacy_host` (`WHERE NOT NULL`). `--apply` wymaga albo `--only`, albo `--all-confirmed` razem z denylistą (`--except`, `CUTOVER_EXCLUDE` albo `RESERVED_SUBDOMAINS_EXTRA`).

**Zmiana kontraktu.** `GET /v1/me` (pole `instance` i każdy `instances[].instance`), a także `url` w `GET /v1/me/data-sources` i `GET /v1/me/data-source/uploader`, zwracają adres kanoniczny: `https://` + `instances.canonical_host`. Gdy kolumna jest pusta, host jest złożony z aktualnego `BASE_DOMAIN` (jak przed migracją). Front pokazuje `url` z API. Nie składa domeny ze stałej.

- `legacyHost` (string albo null) i `legacyUntil` (date-time albo null) są zawsze w obiekcie `Instance`. Oba null, gdy nie ma okresu przejściowego albo `legacy_until` już minął. W oknie: stary host (bez schematu) i koniec okresu. To nie jest przekierowanie: oba hosty wskazują ten sam serwis.
- `POST /v1/checkout` → `instanceUrl` to ten sam kanoniczny adres zapisany przy tworzeniu wiersza.
- Mail `domain_moved` nie wychodzi przy starcie procesu. Kolejkuje go tylko świadome `npm run domain:cutover -- --all-confirmed --except <denylist> --notify --apply` (raz na instancję, z zakresem zapisu). Wysyłka jest w zwykłym opróżnieniu outboxu.
- **Bramka zapisu.** `--apply` bez `--only` albo bez `--all-confirmed` z denylistą (`--except`, `CUTOVER_EXCLUDE`, `RESERVED_SUBDOMAINS_EXTRA`) rzuca `CutoverScopeError` i kończy się kodem 2, zanim otworzy pulę bazy. Samo `--all-confirmed` bez denylisty też jest kodem 2. Denylista wygrywa z `--only`. Dry-run bez listy zostaje i pokazuje `excluded` oraz `held`. Tick `legacyHosts` przekazuje `maintenance: true`, więc wygaszanie schedulera nie jest tą bramką blokowane.
- **Pominięte subskrypcje.** Instancja, której subskrypcja jest `suspended` albo `scheduled_deletion`, jest pomijana także przy `instances.status=running` (dry-run i zapis). Wynik ma `held: [{subdomain, reason}]`. Plik, baza i mail się nie zmieniają. SELECT łączy `subscriptions`.
- **Błąd jednego wiersza.** Wyjątek przy zapisie jednej instancji nie przerywa pozostałych. Wynik ma `errors`. `exitCodeAfterCutover` daje kod różny od 0, gdy `errors` > 0. `CutoverRefused` (jedyny Host w domenie procesu) nadal przerywa przed jakimkolwiek zapisem.
- **Migracja `029_instance_host_unique.sql`.** Częściowe unikalne indeksy `instances_canonical_host_uq` i `instances_legacy_host_uq` (`WHERE NOT NULL`). Dwa NULL zostają. `028_instance_hosts.sql` nie jest ruszane.

