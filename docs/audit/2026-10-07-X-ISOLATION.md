# Audyt 2026-10-07 – X-ISOLATION: Przekrój: izolacja danych i autoryzacja

Raport cząstkowy. Zbiorczy raport: [AUDIT-2026-10-07.md](../AUDIT-2026-10-07.md). Kod: `main` 84dbf71.

Przeczytane w całości: 57 plików. Ustalenia: 16 (odrzucone przy weryfikacji: 0).

## Etap 1 – inwentaryzacja obszaru

## X-ISOLATION – inwentaryzacja (stan 84dbf71)

Trasy w kodzie: **169**, w `backend/openapi.yaml`: **169**. Zestaw jest identyczny: porównano metodę i ścieżkę z normalizacją parametrów; nie ma tras tylko w kodzie ani tylko w openapi.

### Moduły na ścieżce izolacji i autoryzacji

| Plik | Za co odpowiada | Linie | Testy, które go pokrywają | Zależności od innych obszarów |
|---|---|---|---|---|
| backend/src/api/app.ts | budowa Fastify, CORS, parsery treści, limiter, zakresy ról (requireUser/AnySession/Admin/WindowAdmin) | 190 | integration/session-csrf, api, contract-backend, qa-contract, openapi-errors, rate-limit-budgets | config.ts, services/auth.ts, Redis |
| backend/src/api/session.ts | cookie gh_session/gh_csrf, CSRF double-submit, resolvePrincipal | 97 | integration/session-csrf, api | services/auth.ts |
| backend/src/api/rate-budgets.ts | klasy budżetów (public/read/write/anon), budgetKey, ipKey, metryka 429 | 150 | integration/rate-limit-budgets, trust-proxy | logging.ts, Redis |
| backend/src/api/account-throttle.ts | limit per e-mail (porażki logowania, prośby o magic link) | 40 | integration/rate-limit-account | @fastify/rate-limit |
| backend/src/api/client-ip.ts | req.ip z CF-Connecting-IP od zaufanego proxy | 54 | integration/client-ip-header, trust-proxy | config |
| backend/src/api/logging.ts | redakcja logów (klucze, JWT, tokeny w ścieżkach), access-log, requestId | 116 | integration/logging, unit/path-only | – |
| backend/src/api/problem.ts | RFC 7807, `instance` bez tokenu | 46 | integration/openapi-errors | logging.ts |
| backend/src/api/schemas.ts | zod ciał (signup, checkout, admin) | 119 | integration/api, contract-backend | domain/country, i18n |
| backend/src/api/routes/public.ts | trasy bez sesji (cennik, status, tokeny /share /school /ice, /alerts/act, waitlist, promo) | 95 | integration/public-status, school, ice, shifts-share, alert-channels, pricing-promo | services/* |
| backend/src/api/routes/auth.ts | signup, login, magic link, logout, login admina | 47 | integration/api, lifecycle, session-csrf, rate-limit-account | services/auth.ts |
| backend/src/api/routes/webhooks.ts | Stripe + Twilio (podpisy) | 44 | integration/webhooks, alert-channels(-qa), nginx-webhook | services/webhooks.ts, alerts.ts, infra/twilio.ts |
| backend/src/api/routes/me.ts | 95 tras klienta /v1/me*, /v1/checkout | 355 | integration/multi-instance, journal-reports, meds, modes, data-sources, supplies, onboarding, push-subscriptions, ice, school, shifts-share, alerts, payment-method-portal, instance-removal, account-country, account-locale | services/* |
| backend/src/api/routes/aaps.ts | AAPS klienta (hook regionu), pobieranie po tokenie, okno budowania | 195 | integration/aaps-*.test.ts (w tym aaps-person-isolation), region-aaps | services/aaps/* |
| backend/src/api/routes/admin.ts | 38 tras /v1/admin/* | 92 | integration/admin-console, admin-suspend, admin-limits, admin-seats, admin-account-deletion, admin-regions, pricing-promo | services/admin*.ts, promo, plans |
| backend/src/api/routes/admin-backups.ts | panel kopii hosta | 22 | integration/admin-host-backups | backup/host-requests.ts |
| backend/src/services/auth.ts | JWT sesji, login, TOTP, magic link, rejestracja | 129 | integration/api, lifecycle, session-csrf, rate-limit-account | crypto/*, outbox |
| backend/src/services/customer.ts | findLiveSub (filtr account_id), checkout, odczyty konta, RODO | 642 | integration/multi-instance, lifecycle, glucose-billing, instance-removal | plans, subscriptions, payments |
| backend/src/services/share.ts | linki /v/ (token+PIN), widok publiczny | 235 | integration/shifts-share | analysis, SecretBox |
| backend/src/services/school.ts | karta szkolna, link /s/ | 221 | integration/school | SecretBox |
| backend/src/services/ice.ts | karta ICE, link /i/ | 292 | integration/ice | plans (screen_ice) |
| backend/src/services/alert-channels.ts | odbiorcy, kanały, tokeny akcji HMAC, targetsOf | 349 | integration/alert-channels, alert-channels-qa | config |
| backend/src/services/alerts.ts | API powiadomień, silnik, wysyłka, Telegram /start /stop, SMS 1/2/STOP, /alerts/act | 1960 | integration/alerts, alert-*.test.ts, telegram-buttons, orchestrator-loops | shifts, mode-rules, outbox |
| backend/src/services/journal.ts / meds.ts | dziennik, raporty, CSV / leki i pomiary | 460 / 462 | integration/journal-reports / meds | customer.findLiveSub |
| backend/src/services/modes.ts, data-sources.ts, supplies.ts, push.ts, account-country.ts, account-locale.ts, idempotency.ts | ekrany konta i pomocnicze | 231/283/260/122/102/103/65 | modes, data-sources, supplies, push-subscriptions, account-country, account-locale, api | alerts.onePerson, customer.findLiveSub |
| backend/src/services/admin.ts, admin-console.ts, admin-limits.ts, admin-account-deletion.ts, promo.ts | konsola admina, role panelu, granty, cennik, promo | 146/775/495/115/204 | admin-*.test.ts, pricing-promo, grant-trial | plans, subscriptions |
| backend/src/services/aaps/service.ts, settings.ts | własność kluczy/zleceń (PERSON), tokeny pobrania, okno | 516/48 | aaps-*.test.ts | vault, runner |
| backend/src/services/region-features.ts, live-subscriptions.ts, grants.ts, retention.ts | bramka regionu, predykat „żywa osoba”, granty, RODO | 33/9/42/129 | region-aaps, retention, data-retention | – |
| backend/src/orchestrator/purge.ts | jedyna ścieżka kasująca dane osoby | 99 | lifecycle, multi-instance, instance-removal, aaps-lifecycle | Docker, Mongo, S3 |
| backend/src/backup/host-requests.ts | zlecenia kopii hosta | 254 | admin-host-backups | system plików QNAP |
| app/src/lib/hashRoute.ts, app/src/features/auth/AuthContext.tsx, app/src/features/entitlements/ScreenGate.tsx, app/src/lib/analytics.ts | front: przepisanie linków z e-maili, wylogowanie z push, bramka ekranów (tylko UI), statystyki | 40/69/28/67 | app/src/lib/hashRoute.test.ts, push.test.ts, api/http.test.ts, features/account/live/alertChannels.test.tsx | api/http.ts |

### Wszystkie trasy: tożsamość, własność, werdykt
Skróty: „klient” = `requireUser` (app.ts:128-131: rola customer, przy cookie CSRF w session.ts:284-285); „admin” = `requireAdmin` (app.ts:141-144: rola admin + otp); „ekran” = brak sprawdzenia `screen_<x>` w backendzie (F3). Numery linii w serwisach dotyczą pliku z kolumny.

| Metoda + ścieżka | Tożsamość | Sprawdzenie własności (plik:linia) | Werdykt |
|---|---|---|---|
| GET /healthz | brak | – | OK |
| GET /readyz | brak (budżet anon omijalny, F10) | – | ryzyko (niskie) |
| GET /v1/me | klient lub admin z 2FA (app.ts:133-136) | customer.ts:448 (id z sesji) | OK |
| GET /v1/plans, /v1/billing/capabilities, /v1/payment-methods, /v1/status, /v1/version | brak (public) | – (dane globalne) | OK |
| GET /v1/country/hint | brak | – | OK |
| GET /v1/subdomain/:name/available | brak, 30/min/IP | customer.ts:122 (odpowiada „taken” także dla usuniętych) | OK (wyliczanie subdomen: niskie) |
| POST /v1/promo/check | brak, 20/min/IP | promo.ts:51 | OK |
| POST /v1/alerts/act | token akcji HMAC, 30/min/IP | alert-channels.ts:305-313; alerts.ts:1778-1781 (kanał należy do konta alarmu) | ryzyko (F2: działa też z niezweryfikowanego kanału) |
| GET /v1/school/:token | token 192 b, 30/min/IP | school.ts:179-180 | OK |
| GET /v1/ice/:token | token 192 b, 30/min/IP | ice.ts:285-286 | OK |
| GET /v1/share/:token | token 192 b + opcjonalny PIN | share.ts:165-166, 170-194 | ryzyko (F9 ujawnia subdomenę, F3 bez screen_share) |
| POST /v1/waitlist | brak, 5/min/IP | customer.ts:145 | OK |
| GET /v1/auth/csrf | brak | session.ts:63-69 | OK |
| POST /v1/signup | brak, 10/15 min/IP | auth.ts(serwis):111-128 (bez weryfikacji e-maila) | luka (F1, F8) |
| POST /v1/auth/login | brak; IP + e-mail | auth.ts(serwis):48-50 | ryzyko (F6) |
| POST /v1/auth/magic-link | brak; IP + e-mail | auth.ts(serwis):68-69 | ryzyko (F6, F1) |
| POST /v1/auth/magic-link/verify | token 256 b, 10/15 min/IP | auth.ts(serwis):90-101 | OK |
| POST /v1/auth/logout | dowolna sesja + CSRF (app.ts:138-140) | auth.ts(serwis):107 (konto z sesji) | OK |
| POST /v1/admin/login | brak; hasło + TOTP z antyreplay | auth.ts(serwis):51-58 | ryzyko (F6) |
| POST /v1/webhooks/stripe | podpis Stripe | services/webhooks.ts:27 | OK |
| POST /v1/webhooks/twilio/sms | podpis Twilio | routes/webhooks.ts:30; alerts.ts:1906-1923 | ryzyko (F5) |
| POST /v1/webhooks/twilio/status | podpis Twilio | alert-channels.ts:270-275 (po provider_ref) | OK |
| GET /v1/me/aaps | klient + hook regionu (routes/aaps.ts:66) | aaps/service.ts:55-60 | OK |
| GET /v1/me/aaps/builder, GET /v1/me/aaps/versions, POST /v1/me/aaps/versions/refresh | klient + region | – (globalne) | OK |
| GET /v1/me/aaps/builds | klient + region | aaps/service.ts:190 | OK |
| GET /v1/me/aaps/builds/:id | klient + region | aaps/service.ts:202 | OK |
| POST /v1/me/aaps/builds | klient + region, ostry limit/sesja | aaps/service.ts:305, 315-316 | OK |
| DELETE /v1/me/aaps/builds/:id | klient + region | aaps/service.ts:352 | OK |
| POST /v1/me/aaps/builds/:id/download | klient + region | aaps/service.ts:387 | OK |
| POST /v1/me/aaps/keys | klient + region, limit w pamięci (routes/aaps.ts:80-90) | aaps/service.ts:248 | OK |
| POST /v1/me/aaps/keys/upload | jw. | aaps/service.ts:255 | OK |
| POST /v1/me/aaps/keys/:id/backup | klient + region | aaps/service.ts:268, 397 | OK |
| DELETE /v1/me/aaps/keys/:id | klient + region | aaps/service.ts:268, 282 | OK |
| DELETE /v1/me/aaps/files/:buildId | klient + region | aaps/service.ts:497 | OK |
| DELETE /v1/me/aaps/files | klient + region | aaps/service.ts:507, 510 | OK |
| HEAD /v1/aaps/downloads/:token | token 256 b | aaps/service.ts:421 | OK (budżet omijalny, F10) |
| GET /v1/aaps/downloads/:token | token 256 b, jednorazowy | aaps/service.ts:432-434, 436, 444 | OK |
| GET /v1/admin/aaps/build-window | admin 2FA (app.ts:147-151) | – | OK |
| PUT /v1/admin/aaps/build-window | admin 2FA, bez roli panelu | – | ryzyko (F4) |
| GET /v1/me/instances | klient | customer.ts:471 | OK |
| GET /v1/me/subscription | klient | customer.ts:166 | OK |
| POST /v1/checkout | klient, ostry limit/sesja | customer.ts:201-202 | ryzyko (F8) |
| PUT /v1/me/country | klient | account-country.ts:76 | OK |
| GET /v1/me/locale, PUT /v1/me/locale | klient | account-locale.ts:46, 70 | OK |
| POST /v1/me/renew | klient | customer.ts:302 | OK |
| POST /v1/me/payment-method | klient, 10/min | customer.ts:344 | OK |
| POST /v1/me/cancel, POST /v1/me/resume | klient | customer.ts:533 | OK |
| DELETE /v1/me | klient + CSRF + {confirm} | customer.ts:555, 575 | OK |
| POST /v1/me/instance/remove | klient | customer.ts:605 | OK |
| POST /v1/me/instance/restart | klient | customer.ts:620-621 | OK |
| GET /v1/me/backups | klient | customer.ts:631-633 | OK |
| POST /v1/me/upgrade | klient | customer.ts:374 | OK |
| GET /v1/me/payments | klient | customer.ts:423 | OK |
| GET /v1/me/glucose | klient | glucose.ts:1191 | OK (ekran, F3) |
| GET /v1/me/meal-cards | klient | journal.ts:80, 144 | OK (ekran) |
| GET /v1/me/journal | klient | journal.ts:80, 144, 233 | OK (ekran) |
| POST /v1/me/journal | klient | journal.ts:285 | OK (ekran) |
| PATCH /v1/me/journal/:id | klient | journal.ts:305, 323 | OK |
| DELETE /v1/me/journal/:id | klient | journal.ts:305, 339 | OK |
| GET /v1/me/meds | klient + screen_meds | meds.ts:162-163, 213 | OK |
| GET /v1/me/meds/export.csv | klient + screen_meds, 10/min | meds.ts:433→162 | OK |
| POST /v1/me/meds/medications | klient + screen_meds | meds.ts:269 | OK |
| PATCH, DELETE /v1/me/meds/medications/:id | klient + screen_meds | meds.ts:262, 290, 301 | OK |
| POST /v1/me/meds/intakes | klient + screen_meds | meds.ts:321 | OK |
| PATCH, DELETE /v1/me/meds/intakes/:id | klient + screen_meds | meds.ts:309, 354, 366 | OK |
| POST /v1/me/meds/readings | klient + screen_meds | meds.ts:380 | OK |
| PATCH, DELETE /v1/me/meds/readings/:id | klient + screen_meds | meds.ts:372, 415, 427 | OK |
| GET /v1/me/reports, GET /v1/me/reports/export.csv | klient | journal.ts:344, 406 | OK (ekran) |
| GET /v1/me/data-sources | klient | data-sources.ts:101 | OK (ekran) |
| PUT /v1/me/data-source, POST /v1/me/data-source/check | klient | data-sources.ts:108-111, 181 | OK (ekran) |
| GET /v1/me/data-source/uploader | klient (API secret, audyt) | data-sources.ts:222-225 | OK |
| GET /v1/me/gear, PUT /v1/me/gear/item, POST /v1/me/gear/delivery, PUT /v1/me/gear/reminder | klient | supplies.ts:108, 128-130, 172, 194 | OK (ekran) |
| GET, PUT /v1/me/school; POST, DELETE /v1/me/school/link | klient | school.ts:87, 94-96, 129, 146 | OK (ekran) |
| GET /v1/me/ice | klient + screen_ice | ice.ts:202-203, 206-209 | OK |
| PUT /v1/me/ice, POST /v1/me/ice/link | klient + screen_ice | ice.ts:216-218, 243-245 | OK |
| DELETE /v1/me/ice/link | klient (celowo bez ekranu) | ice.ts:262 | OK |
| GET /v1/me/shifts, PUT /v1/me/shifts, PUT /v1/me/shifts/override | klient | shifts.ts:102, 107, 164, 189, 235 | OK (ekran) |
| GET /v1/me/share | klient | share.ts:83-84 | OK (ekran) |
| POST /v1/me/share | klient | share.ts:110-114 | ryzyko (F3) |
| DELETE /v1/me/share/:id | klient | share.ts:134 | OK |
| GET /v1/me/alerts | klient | alerts.ts:351, 442; alert-channels.ts:86 | OK (ekran) |
| PUT /v1/me/alerts | klient | alerts.ts:488-493 | OK |
| POST /v1/me/alerts/test | klient | alerts.ts:658 | OK |
| POST /v1/me/alerts/telegram/link | klient | alerts.ts:538, 547 | OK |
| POST /v1/me/alerts/recipients | klient | alerts.ts:591, 596 | ryzyko (F2) |
| POST /v1/me/alerts/recipients/:id/channels | klient | alerts.ts:618→547 | ryzyko (F2) |
| PATCH, DELETE /v1/me/alerts/recipients/:id/channels/:channelId | klient | alerts.ts:629-632, 644-646 | OK |
| PATCH, DELETE /v1/me/alerts/recipients/:id | klient | alerts.ts:563, 579 | OK |
| GET, POST /v1/me/modes; POST /v1/me/modes/deactivate | klient + screen_modes | modes.ts:57-59, 121, 224-227 | OK |
| PUT, DELETE /v1/me/modes/:id; POST /v1/me/modes/:id/activate | klient + screen_modes | modes.ts:151, 169, 204 | OK |
| GET, PUT /v1/me/instance/preferences | klient | therapy.ts:73-84, 120 | OK |
| GET /v1/me/therapy, PUT /v1/me/therapy/profile | klient | therapy.ts:210, 245→73 | OK (ekran) |
| POST /v1/me/visit-questions | klient | journal.ts:433 | OK |
| PATCH, DELETE /v1/me/visit-questions/:id | klient | journal.ts:446, 452, 459 | OK |
| GET, PUT /v1/me/onboarding; POST /v1/me/onboarding/no-data-alarm | klient | onboarding.ts (personsOf `WHERE s.account_id=$1`; updateOnboarding `WHERE account_id=$1`) → alerts.ts:488 | OK |
| PUT /v1/me/push-subscriptions | klient | push.ts:92-101 (przeniesienie tylko z tymi samymi kluczami) | OK |
| DELETE /v1/me/push-subscriptions | klient | push.ts:117 | OK |
| GET /v1/admin/accounts, /instances, /webhooks, /servers, /regions, /activity, /grants, /revenue, /payments, /aaps/builds, /aaps/builds/:id, /logs, /rate-limits, /settings, /plans, /promo-codes, /clients/:subscriptionId, /backups | admin 2FA | – (odczyt wszystkich kont, bez danych zdrowotnych: admin-console.ts:222-248) | OK |
| POST /v1/admin/plans/:id/features/preview | admin 2FA | – (podgląd) | OK |
| PUT /v1/admin/settings/seats | admin + właściciel | admin-console.ts:516 | OK |
| PUT /v1/admin/settings/limits, POST /v1/admin/settings/limits/preview | admin + właściciel | admin-limits.ts:220, 406 | OK |
| POST /v1/admin/clients/:subscriptionId/delete-account | admin + właściciel + e-mail | admin-account-deletion.ts:102-109 | OK |
| POST /v1/admin/webhooks/:id/resolve; POST /v1/admin/subscriptions/:id/suspend, /resume, /unsuspend, /retry-provisioning; POST /v1/admin/payments/:id/mark-refunded; POST /v1/admin/grants; POST /v1/admin/grants/:id/extend; DELETE /v1/admin/grants/:id; PUT /v1/admin/plans/:id; POST /v1/admin/promo-codes; PATCH /v1/admin/promo-codes/:code; PUT /v1/admin/clients/:subscriptionId/note; PUT /v1/admin/clients/:subscriptionId/country; POST /v1/admin/backups/run; DELETE /v1/admin/backups/:id | admin 2FA, **dowolna rola panelu** | brak sprawdzenia panel_role | ryzyko (F4) |

### Tokeny

| Rodzaj | Generowanie (plik:linia) | Losowość | Wygasanie | Cofanie | Limit prób | Trafia do logów? |
|---|---|---|---|---|---|---|
| Sesja JWT `gh_session` | services/auth.ts:19-24 (HS256, JWT_SECRET ≥32, config.ts:306) | podpis HMAC | 12 h klient / 2 h admin (auth.ts:21) | token_version: logout wszystkich urządzeń (auth.ts:106-108), usunięcie konta (customer.ts:592) | n/d | nie (redakcja cookie/Authorization: logging.ts:67, 75, 127) |
| CSRF `gh_csrf` | api/session.ts:65 `randomBytes(32)` | 256 b | Max-Age = SESSION_TTL_HOURS | wylogowanie czyści (session.ts:53-58); niepowiązany z sesją | n/d | nie (logging.ts:67, 75) |
| Magic link | services/auth.ts:70 `randomToken(32)` (w bazie SHA-256) | 256 b | 15 min (config.ts:309) | jednorazowy, atomowo (auth.ts:90-93); starsze niezużyte linki działają dalej | 10/15 min/IP na verify; 5/15 min/e-mail na żądania (auth.ts:15-18) | API: nie (ciało nie jest logowane); front: token w query `/auth/verify?token=` (hashRoute.ts:28) → Referer → access-log nginx (F12) |
| Link udostępniania /v/ | services/share.ts:118 `randomBytes(24)` (SHA-256 + SecretBox, share.ts:124) | 192 b | 1/7/30/90/365 dni albo bez końca (share.ts:34) | DELETE /v1/me/share/:id (share.ts:134); purge (purge.ts:51) | PIN 4 cyfry: 5 prób, potem 15 min blokady (share.ts:27-28, 178-186); 30/min/IP | nie (logging.ts:78, 115; nginx /v/ access_log off) |
| Link szkolny /s/ | services/school.ts:131 `randomBytes(24)` | 192 b | 180 dni (config.ts:403) | DELETE /v1/me/school/link (school.ts:148-151); nowy link unieważnia stary | 30/min/IP | nie (logging.ts:77) |
| Karta ICE /i/ | services/ice.ts:248 `randomBytes(24)` | 192 b | bez wygasania (celowo, ice.ts:22) | DELETE /v1/me/ice/link (ice.ts:264-267), także bez ekranu | 30/min/IP | nie (logging.ts:79) |
| Token akcji alarmu (push, e-mail) | services/alert-channels.ts:300-304 (HMAC-SHA256 z klucza pochodnego JWT_SECRET, 32 znaki b64) | 192 b | 48 h (alert-channels.ts:290) | tylko pośrednio: usunięcie kanału (alerts.ts:1778-1785); w ciągu 48 h można go użyć wielokrotnie | 30/min/IP (public.ts:70) | nie (token w ciele; w e-mailu we fragmencie URL, alerts.ts:1303) |
| Kod Telegrama `/start` | services/alerts.ts:539 `randomBytes(12)` | 96 b | 1 h (alerts.ts:79) | jednorazowy (alerts.ts:1405-1408) | brak (bot) | nie |
| Pobranie AAPS (APK / klucz .p12) | services/aaps/service.ts:375 `randomBytes(32)` (SHA-256) | 256 b | 10 min (config.ts:462) | jednorazowy (service.ts:434); HEAD go nie zużywa | brak własnego limitu, budżet anon omijalny (F10) | nie (logging.ts:76, 115) |
| TOTP admina | crypto/totp.ts; services/auth.ts:53-58 | 6 cyfr | krok 30 s, antyreplay | n/d | 10 porażek/15 min/e-mail (wspólne z klientem) + IP | nie |
| Podpis Stripe | infra/stripe-provider.ts:118 | sekret whsec | tolerancja 5 min | n/d | allowList, bez limitu | nie (logging.ts:73, 127) |
| Podpis Twilio | infra/twilio.ts:47-52 (HMAC-SHA1) | sekret konta | brak znacznika czasu; dedupe po MessageSid (alerts.ts:1880-1887) | n/d | bez limitu | nie |
| Link wypisu z e-maili | nie istnieje | – | – | – | – | – |

## Etap 2 – ustalenia

### AUD-001 · krytyczne · bezpieczeństwo · Rejestracja bez potwierdzenia e-maila: alarmy i magic link idą do obcej skrzynki, a ta osoba może przejąć konto
Obszar: X-ISOLATION (`X-ISOLATION#0`) · Status: potwierdzone
Miejsce: `backend/src/api/routes/auth.ts:26` · **sprawdzone osobiście w kodzie**

```
    const acc = await createAccount(ctx, { email: b.email, password: b.password, locale, timezone: b.timezone, consents: b.consents, country: b.country });
```

**Scenariusz.** (a) Rodzic wpisuje w kreatorze e-mail z literówką (StepPayment.tsx:101 woła signup, zaraz potem checkout) i loguje się dalej hasłem. Alarm „brak danych” (e-mail domyślnie włączony, alerts.ts:50), „sensor się kończy” (alerts.ts:56), przypomnienia o zapasach i błędy źródła danych trafiają do obcej osoby z imieniem dziecka. Ta osoba prosi o magic link na swój adres (auth.ts:67-79) i wchodzi do konta: widzi glikemię, kartę ICE i API secret (GET /v1/me/data-source/uploader), może też zmienić profil terapii wysyłany do Nightscouta (therapy.ts:245-268). (b) Przejęcie z wyprzedzeniem: napastnik rejestruje konto na cudzy e-mail z własnym hasłem. Ofiara dostaje później 409 email_in_use, loguje się magic linkiem i wpisuje dane dziecka, a hasło napastnika nadal działa: consumeMagicLink nie unieważnia hasła, a zmiany hasła w API nie ma.

**Propozycja.** Konto bez potwierdzonego adresu nie dostaje sesji hasłem ani e-maili z danymi; potwierdzenie (kliknięcie linku) unieważnia hasło ustawione przed weryfikacją i wszystkie sesje. Szacunek: 2–3 dni (migracja email_verified_at, ścieżka w kreatorze, testy).

**Test, którego brakuje.** Test integracyjny: signup z hasłem → POST /v1/auth/login przed potwierdzeniem daje 403 email_unverified, a w outboxie nie ma glucose_alert; po verify stare hasło zwraca 401.

**Weryfikacja.** Cytat jest w routes/auth.ts:26-27: signup od razu wydaje sesję (startSession(issueToken(...))). services/auth.ts:111-133 (createAccount) robi tylko INSERT do accounts, bez weryfikacji adresu. W backend/src i migracjach nie ma kolumny email_verified ani ścieżki potwierdzenia. loginWithPassword (auth.ts:47-65) nie sprawdza żadnej weryfikacji. requestMagicLink (auth.ts:67-79) wysyła link na accounts.email każdego konta klienta, a consumeMagicLink (auth.ts:87-104) nie rusza password_hash ani token_version. W API nie ma zmiany hasła: password_hash zmienia tylko retention.ts:30 przy anonimizacji. E-mail konta dostaje alarmy no_data i sensor_ending (RULE_DEFS email:true, alerts.ts:50 i 56; enqueueEmail do account_email, alerts.ts:1221). Kreator woła api.signup, a zaraz potem checkout (StepPayment.tsx:100-106). Oba scenariusze są wykonalne: przy literówce obca skrzynka dostaje alarmy i może wejść magic linkiem; przy przejęciu z wyprzedzeniem hasło napastnika działa dalej po zalogowaniu ofiary magic linkiem. Skutek to dostęp do cudzych danych zdrowotnych i alarmy wysyłane na zły adres, więc waga krytyczna jest uzasadniona.

**Sceptyk.** Potwierdzam. Obie sekwencje przechodzą przez wszystkie strażniki. routes/auth.ts:22-27: signup bez weryfikacji od razu wydaje sesję (startSession(issueToken)). Strażniki są tylko dwa: limit per IP (strict, ipKey) i assertCountryOpen. Żaden nie sprawdza własności adresu. schemas.ts:51-53: hasło przy rejestracji jest opcjonalne, ale można je podać. services/auth.ts:113-133 robi czysty INSERT, a w migracjach (001_init.sql:12) i w backend/src nie ma kolumny email_verified. (b) Przejęcie z wyprzedzeniem: 1) napastnik robi POST /v1/signup {email: ofiara, password: X} i dostaje 201; 2) ofiara przy rejestracji dostaje 409 email_in_use (auth.ts:131); 3) ofiara robi POST /v1/auth/magic-link (auth.ts:67-79). Link idzie na prawdziwą skrzynkę ofiary, ona go zużywa w consumeMagicLink (auth.ts:87-104), który nie zeruje password_hash i nie podbija token_version; 4) ofiara płaci i podłącza dane dziecka; 5) napastnik robi POST /v1/auth/login z hasłem X: loginWithPassword (auth.ts:47-65) sprawdza tylko hash i rolę, więc dostaje sesję z dostępem do glikemii, karty ICE i GET /v1/me/data-source/uploader (me.ts:244). Ofiara nie może zmienić hasła, bo w API nie ma takiej trasy (password_hash zmienia tylko retention.ts:30). Wylogowanie (logout, token_version+1) kasuje bieżące sesje napastnika, ale nie zabiera mu hasła. (a) Literówka: alarmy no_data (email:true, alerts.ts:51) i sensor_ending (alerts.ts:57) idą na account_email (alerts.ts:1219-1221) z wartością i osobą (alertMailPayload). Obca osoba może sama poprosić o magic link na swój adres i wejść do konta. Wpływ dziś (QNAP, ok. 10 kont beta): przejęcie z wyprzedzeniem wymaga celowania w konkretną osobę, ale literówka może się zdarzyć każdemu, a jej skutkiem jest wyciek danych zdrowotnych (RODO art. 9). Przy ok. 1000 użytkowników i publicznej rejestracji oba scenariusze są realne, a możliwość zmiany profilu terapii wysyłanego do Nightscouta grozi bezpieczeństwu dziecka. Waga krytyczna jest utrzymana.

**To samo zgłoszono też w:** `B-API#0`

### AUD-006 · wysokie · bezpieczeństwo · Odbiorcy e-mail i SMS bez potwierdzenia adresu i bez wypisu; obca osoba może kliknąć „Zajmuję się” i zatrzymać ponowienia alarmu
Obszar: X-ISOLATION (`X-ISOLATION#1`) · Status: potwierdzone
Miejsce: `backend/src/services/alert-channels.ts:109`

```
      WHERE r.account_id = $1 AND r.enabled AND c.enabled AND c.failed_at IS NULL AND c.kind = ANY($3::text[])
```

**Scenariusz.** Rodzic dodaje babcię z e-mailem albo numerem z literówką (POST /v1/me/alerts/recipients, alerts.ts:599; adres jest tylko normalizowany, alert-channels.ts:340-349, a verified_at zostaje NULL). Każdy alarm z wartością glikemii i imieniem osoby idzie na obcy adres (alerts.ts:1201-1205, treść z alertMailPayload alerts.ts:1299-1304). Obca osoba klika „Zajmuję się” (token 48 h) albo odpisuje „1” na SMS (alerts.ts:1915-1923). alert_state.acked_by blokuje ponowienia i eskalację (alerts.ts:765, 818-819), a w Telegramie rodzina widzi „✋ Babcia zajmuje się” (alerts.ts:1569-1571), więc nikt nie reaguje na niski cukier w nocy. E-mail nie ma linku wypisu ani List-Unsubscribe, więc obca osoba nie może tego zatrzymać.

**Propozycja.** Kanał e-mail i SMS staje się aktywny dopiero po potwierdzeniu kodem lub linkiem wysłanym na ten adres; akcje z tokenu i odpowiedzi SMS przyjmujemy tylko z potwierdzonych kanałów; każdy e-mail alarmu ma link wypisu i nagłówek List-Unsubscribe. Szacunek: 2 dni.

**Test, którego brakuje.** Test: addChannel(email) → evaluateAlerts + flushAlerts nie dodaje maila do outboxu, dopóki kanał nie jest potwierdzony; actWithToken z tokenem niepotwierdzonego kanału → 403; handleSmsInbound('1') z niepotwierdzonego numeru → 'unverified'.

**Weryfikacja.** targetsOf (alert-channels.ts:104-113) wybiera kanały bez warunku verified_at. addRecipient i addChannel (alerts.ts:590-626) zapisują kanał przez insertChannel z verified_at=NULL (extra.verified domyślnie false) i od razu enabled=true. normalizeAddress (alert-channels.ts:340-349) tylko waliduje format. processSmsReply (alerts.ts:1906-1923) przyjmuje „1/2/3” z dowolnego numeru zapisanego w alert_channels, bez sprawdzenia weryfikacji. Ustawienie acked_by blokuje eskalację (warunek !st.acked_by w alerts.ts:765 i `acked_by IS NULL` w UPDATE) oraz ponowienia (`!acked` w warunku due, ok. alerts.ts:818). W backend/src nie ma List-Unsubscribe ani linku wypisu w mailach. Drobna korekta: SMS nie niesie wartości glikemii, tylko osobę i rodzaj alarmu (komentarz alerts.ts:40, smsText 897-909). Wartość jest w e-mailu (alertMailPayload, alerts.ts:1299-1304). Scenariusz z literówką i z obcą osobą, która zatrzymuje ponowienia nocnego alarmu, jest realny, więc waga wysoka jest uzasadniona.

**Sceptyk.** Potwierdzam, z korektą. Sekwencja: 1) POST /v1/me/alerts/recipients z adresem z literówką. addRecipient i insertChannel (alerts.ts:590-616) zapisują kanał z enabled=true i verified_at=NULL; normalizeAddress tylko waliduje format. 2) targetsOf (alert-channels.ts:104-113) nie sprawdza verified_at, więc deliverOne kolejkuje glucose_alert na obcy adres (alerts.ts:1198-1204). Treść z wartością i osobą oraz ackUrl z actionToken składa alertMailPayload (alerts.ts:1299-1305). 3) Obca osoba otwiera link albo odpisuje „1” na SMS. actOnAlert (alerts.ts:1774-1797) sprawdza tylko, czy kanał należy do konta alarmu, a processSmsReply (alerts.ts:1898-1923) dopasowuje numer bez warunku weryfikacji. 4) acked_by blokuje ponowienia (`!acked` w warunku due, alerts.ts:819) i eskalację (warunek !st.acked_by w alerts.ts:765 i `acked_by IS NULL` w UPDATE, alerts.ts:782). flushFollowups rozsyła rodzinie „✋ X zajmuje się” (alerts.ts:1567-1571). Najgroźniejszy wariant to tryb dyżuru. Jeśli na dyżurze jest osoba z błędnym adresem, pierwszy alarm idzie tylko do niej (only_recipient). Reszta rodziny dostaje go dopiero po eskalacji. Po kliknięciu „Zajmuję się” eskalacji nie ma wcale, więc nikt z rodziny nie dowiaduje się o nocnym urgent_low. Bez dyżuru pierwszy alarm i tak trafia do wszystkich, a szkodą są zablokowane ponowienia i fałszywe „zajmuje się”. Korekta: dla SMS wypis jednak istnieje, bo odpowiedź „stop” albo „0” wyłącza kanał (alerts.ts:1914-1917). Brak wypisu dotyczy tylko e-maili. Wpływ dziś: niewielu odbiorców, ale każda literówka ujawnia dane zdrowotne komuś obcemu. Docelowo przy ok. 1000 kontach i do 20 odbiorców na konto literówki są pewne, a koszt SMS na obce numery też rośnie. Waga wysoka jest uzasadniona.

**To samo zgłoszono też w:** `B-ALERTS#2`

### AUD-027 · średnie · bezpieczeństwo · 12 z 15 ekranów planu jest blokowanych tylko we froncie (ScreenGate); backend sprawdza wyłącznie ICE, leki i tryby
Obszar: X-ISOLATION (`X-ISOLATION#2`) · Status: potwierdzone
Miejsce: `backend/src/services/share.ts:109`

```
export async function createShare(ctx: Ctx, accountId: string, subscriptionId: string | undefined, b: z.infer<typeof shareBody>) {
```

**Scenariusz.** Admin zabiera planowi Standard ekran screen_share (panel na to pozwala, plan-screens.test.ts:63). Front pokazuje UpgradePrompt (ScreenGate.tsx:26), ale klient wywołuje POST /v1/me/share curl-em i dostaje działający link; istniejące linki /v/ też działają dalej, bo sharedView nie sprawdza funkcji. To samo dotyczy dziennika, raportów, kart posiłków, terapii, źródeł, sprzętu, powiadomień, dyżurów, pakietu szkolnego i ekranu Dziś: assertScreenEntitled wołają tylko modes.ts:59, ice.ts:203/218/245 i meds.ts:163. openapi.yaml:3039 obiecuje, że screen_not_entitled jest „sprawdzane przy każdym odczycie i zapisie danych ekranu”, a komentarz w plans.ts:296-299 zawęża to do trzech nowych ekranów. Skutek: płatna funkcja działa bez opłaty.

**Propozycja.** Hook preHandler zakresu /v1/me* mapujący wzorzec trasy na screen_<klucz> i wołający assertScreenEntitled (jak hook regionu AAPS w routes/aaps.ts:63-69), plus sprawdzenie w sharedView/teacherView. Szacunek: 1 dzień.

**Test, którego brakuje.** Test przechodzący po app.routeTable (wzór region-aaps.test.ts): subskrypcja bez screen_<x> dostaje 403 screen_not_entitled na każdej trasie tego ekranu.

**Weryfikacja.** assertScreenEntitled wołają tylko modes.ts:59, ice.ts:203/218/245 i meds.ts:163 (grep po backend/src). Poza tym hasEntitlement z kluczem screen_ sprawdzają tylko ice.ts:208 i onboarding.ts:123-124, i to wyłącznie do pokazania kroku. createShare (share.ts:109) ani sharedView (share.ts:~160-166, warunek tylko na status i ważność) nie sprawdzają funkcji. ScreenGate.tsx:26 blokuje ekran tylko w interfejsie. Opis w openapi („sprawdzane przy każdym odczycie i zapisie danych ekranu”) jest szerszy niż kod, a komentarz plans.ts:296-299 zawęża go do ICE, leków i trybów. Ryzyko jest dziś ograniczone: seed daje wszystkie 15 ekranów planom trial, standard i plus (plan-screens.test.ts:52-54). Luka otwiera się dopiero, gdy admin odbierze ekran planowi, co test plan-screens.test.ts:63-72 opisuje jako wspierany scenariusz. To rzadszy scenariusz, więc waga średnia jest trafna.

**To samo zgłoszono też w:** `F-SHELL#0`, `F-CARE#7`, `F-HEALTH#6`

### AUD-087 · średnie · bezpieczeństwo · Role panelu support/finance są egzekwowane tylko przy limitach, miejscach i usuwaniu konta
Obszar: X-ISOLATION (`X-ISOLATION#3`) · Status: potwierdzone
Miejsce: `backend/src/api/routes/admin.ts:42`

```
  app.post('/v1/admin/grants', async (req) => adminCreateGrant(ctx, principalOf(req).accountId, adminGrantBody.parse(req.body)));
```

**Scenariusz.** Konto z panel_role='support' (migracja 025) loguje się z 2FA i może: dać bezterminowy grant Plus (usługa bez płatności), zmienić cenę planu (PUT /v1/admin/plans/:id), utworzyć kod -90%, zawiesić dowolnego klienta (ADMIN_SUSPEND zatrzymuje Nightscouta, więc alarmy tej rodziny ustają), oznaczyć zwrot, zatwierdzić webhook w manual_review, usunąć kopie hosta (poza ostatnią) i zmienić okno AAPS. Rolę sprawdzają tylko admin-account-deletion.ts:102-103 i admin-limits.ts:174-178 (limity, podgląd, miejsca). Front oznacza jako tylko do odczytu tylko karty miejsc i limitów (Builds.tsx:326, LimitsCard.tsx:121).

**Propozycja.** Jedna macierz uprawnień w routes/admin.ts: preHandler requirePanelRole(['owner'] | ['owner','finance']) na każdej trasie zapisu, zamiast kopii warunku w dwóch serwisach. Szacunek: 4 h.

**Test, którego brakuje.** Test po app.routeTable: sesja admina z panel_role support i finance na każdej trasie POST/PUT/PATCH/DELETE /v1/admin/* poza zatwierdzoną listą → 403 forbidden.

**Weryfikacja.** panel_role sprawdzają tylko admin-account-deletion.ts:102-103 i assertLimitsWriter (admin-limits.ts:174-178, wołany w admin-limits.ts:220 i 406 oraz admin-console.ts:516 dla miejsc). Wszystkie pozostałe trasy zapisu w routes/admin.ts (grants:42-49, suspend/resume/unsuspend:30-32, mark-refunded:33, webhooks resolve:25-29, plans PUT:66, promo-codes:72-73) przekazują tylko accountId, bez sprawdzenia roli. Migracja 025 i CONTRACT-DIFF.md:211/346/623 zawężają role support i finance tylko w limitach, miejscach i usuwaniu konta, więc reszta mogła być świadoma, ale nazwy ról sugerują ograniczony dostęp. Zastrzeżenie: w kodzie nie ma trasy nadającej panel_role (ustawia się ją ręcznie w SQL), a rola wymaga konta admina z 2FA. To ryzyko insidera, nie zewnętrznego napastnika, więc waga średnia jest trafna.

### AUD-028 · średnie · niezawodność · Wypis odbiorcy (SMS „0”/STOP, Telegram /stop) wyłącza kanał we wszystkich kontach po cichu: bez audytu, bez potwierdzenia i bez informacji dla właściciela
Obszar: X-ISOLATION (`X-ISOLATION#4`) · Status: potwierdzone
Miejsce: `backend/src/services/alerts.ts:1911`

```
  if (body === 'stop' || body === '0') {
    await ctx.db.query(`UPDATE alert_channels SET enabled=false WHERE kind='sms' AND address=$1`, [from]);
    return finish('stopped');
```

**Scenariusz.** Dziadek o 3:00 odpisuje „0” (SMS podpowiada tylko „1 = zajmuję się, 2 = drzemka”, alerts.ts:903) albo „STOP” na SMS testowy. Wszystkie jego kanały SMS we wszystkich kontach zostają wyłączone. Odpowiedź TwiML jest pusta (routes/webhooks.ts:37), więc nie dostaje potwierdzenia. Nie powstaje wpis audytu, właściciel nie dostaje powiadomienia, a failed_at zostaje NULL, więc panel pokazuje zwykłe „wyłączony”, bez powodu. Telegram /stop (alerts.ts:1424-1429) usuwa kanał we wszystkich kontach i kasuje odbiorcę bez innych kanałów, też bez śladu. Rodzina, która ma dziadka jako jedynego odbiorcę SMS, myśli, że alarmy SMS działają.

**Propozycja.** Przy wypisie: wpis audytu alerts.channel_opted_out, e-mail lub push do właściciela każdego konta z tym kanałem, SMS z potwierdzeniem; usunąć skrót „0” (zostawić STOP). Szacunek: 4 h.

**Test, którego brakuje.** Test: handleSmsInbound({body:'0'}) daje wpis audytu i e-mail do właściciela w outboxie; '/stop' w Telegramie tak samo.

**Weryfikacja.** alerts.ts:1911-1913 wyłącza kanały SMS z tym numerem we wszystkich kontach, bez warunku na konto, bez audit() i bez powiadomienia właściciela. Webhook zwraca pusty TwiML (routes/webhooks.ts:37), więc SMS z potwierdzeniem nie wychodzi. Treść SMS podpowiada tylko „1” i „2” (smsText, alerts.ts:903), więc „0” to nieudokumentowany skrót. Telegram /stop (alerts.ts:1424-1430) usuwa kanał i odbiorcę bez innych kanałów we wszystkich kontach, bez audytu. Korekta: Telegram wysyła odbiorcy potwierdzenie („Nie będziesz już dostawać…”), więc „bez potwierdzenia” dotyczy tylko SMS. Panel pokaże kanał jako wyłączony (enabled=false), ale bez powodu. Waga średnia jest trafna.

### AUD-054 · średnie · bezpieczeństwo · Licznik porażek per e-mail blokuje także poprawne logowanie: każdy, kto zna e-mail admina, może trwale zamknąć panel
Obszar: X-ISOLATION (`X-ISOLATION#5`) · Status: potwierdzone
Miejsce: `backend/src/api/account-throttle.ts:32`

```
    const r = await limiter(req, { increment: false });
    if (!r.isAllowed && r.remaining <= 0) throw rateLimited(r.ttl);
```

**Scenariusz.** Napastnik wysyła co 15 min 10 błędnych haseł na e-mail właściciela, z jednego IP albo przez /v1/auth/login (wspólny scope 'login', routes/auth.ts:17, 29, 43). Admin dostaje 429 nawet z poprawnym hasłem i TOTP (rate-limit-account.test.ts:27 to potwierdza), a magic link jest dla admina zablokowany (auth.ts:68, 101). W czasie incydentu (webhook w manual_review, zawieszona instancja) nikt nie wejdzie do panelu. Klienta da się zablokować tak samo: hasło 10 porażek, magic link 5 próśb na 15 min (routes/auth.ts:18). Do tego dochodzi zalew skrzynki ofiary mailami z magic linkiem.

**Propozycja.** Liczyć porażki per (e-mail, prefiks IP) albo opóźniać kolejne próby zamiast twardej blokady; dla admina blokować tylko po poprawnym haśle ze złym TOTP. Szacunek: 1 dzień.

**Test, którego brakuje.** Test: 10 złych haseł z IP A, potem poprawne logowanie z IP B → 200 (dziś 429).

**Weryfikacja.** account-throttle.ts:31-32: preHandler odrzuca żądanie, gdy licznik porażek dla SHA-256 e-maila jest wyczerpany, także przy poprawnym haśle. Klucz nie zależy od IP. routes/auth.ts:17 tworzy wspólny scope 'login' dla /v1/auth/login (29) i /v1/admin/login (43). Domyślnie 10 porażek na 15 min (config.ts:417-419). Test rate-limit-account.test.ts:27-36 potwierdza 429 dla poprawnego hasła. Admin nie może użyć magic linku, bo requestMagicLink filtruje role='customer' (auth.ts:68), a consumeMagicLink odrzuca admina (auth.ts:101). Każdy, kto zna e-mail, może więc stale blokować logowanie. Istniejące sesje działają dalej. Waga średnia.

### AUD-053 · średnie · bezpieczeństwo · Limity per IP liczą pełny adres IPv6 (bez agregacji /64), więc ostre limity rejestracji, logowania i magic linku nie działają dla IPv6
Obszar: X-ISOLATION (`X-ISOLATION#6`) · Status: potwierdzone
Miejsce: `backend/src/api/rate-budgets.ts:67`

```
export function ipKey(req: Pick<FastifyRequest, 'ip'>): string {
  return `anon:ip:${req.ip}`;
}
```

**Scenariusz.** Napastnik z dowolnego VPS albo łącza domowego z IPv6 /64 zmienia adres przy każdym żądaniu: rejestruje dowolnie wiele kont (10/15 min na adres), wysyła magic linki na cudze skrzynki, sprawdza kody promocyjne i robi credential stuffing na wielu kontach. Własny keyGenerator (budgetKey/ipKey) omija agregację ipv6Subnet, którą @fastify/rate-limit ma w domyślnym generatorze. Razem z F8 pozwala to zająć wszystkie miejsca w becie.

**Propozycja.** W ipKey i budgetKey dla adresu IPv6 brać prefiks /64 (albo /56), w jednym miejscu. Szacunek: 2 h.

**Test, którego brakuje.** Test: dwa signupy z adresów z tej samej /64 dzielą licznik; 11. próba → 429.

**Weryfikacja.** ipKey (rate-budgets.ts:67-69) i budgetKey (rate-budgets.ts:57) używają pełnego req.ip, bez agregacji prefiksu IPv6. Produkcja stoi za Cloudflare (CUTOVER-KROK-PO-KROKU.md:26, rekordy proxied), który domyślnie przyjmuje klientów IPv6 i przekazuje ich adres w CF-Connecting-IP. Edge-proxy i API biorą ten nagłówek (docker-compose.glucarehub.yml:7). Klient z /64 dostaje więc praktycznie nieograniczoną liczbę liczników, a ostre limity per IP z routes/auth.ts:15 przestają działać. Limit per e-mail z accountThrottle nadal chroni pojedyncze konto, ale nie rejestrację wielu kont ani wysyłki magic linków na wiele adresów. Nie sprawdziłem, czy @fastify/rate-limit ma ipv6Subnet (brak node_modules), ale własny keyGenerator i tak omija domyślny generator. Waga średnia.

### AUD-058 · średnie · bezpieczeństwo · Darmowy trial bez weryfikacji i bez limitu na osobę: jedno konto zajmuje 5 miejsc i stawia 5 kontenerów na NAS-ie
Obszar: X-ISOLATION (`X-ISOLATION#7`) · Status: potwierdzone
Miejsce: `backend/src/services/customer.ts:261`

```
  if (plan.priceMinor === 0) {
```

**Scenariusz.** Skrypt: POST /v1/signup bez potwierdzenia e-maila, potem 5× POST /v1/checkout z planId=trial. Domyślne MAX_INSTANCES_PER_ACCOUNT=5 (config.ts:758), plan trial jest aktywny (seed.ts), aktywacja następuje od razu bez dostawcy płatności (customer.ts:261-275), a reguły „jeden trial na osobę/e-mail/kartę” nie ma. Dwa konta zapełniają ok. 10 miejsc bety: prawdziwi klienci dostają capacity_full i trafiają na listę oczekujących, a NAS uruchamia kontenery Nightscout i bazy Mongo dla atakującego.

**Propozycja.** Trial raz na konto (409 trial_used przy drugim) i dopiero po potwierdzeniu e-maila; dzienny limit trialów per prefiks IP. Szacunek: 4 h.

**Test, którego brakuje.** Test: drugi checkout planId=trial na tym samym koncie → 409 trial_used; trial na koncie z niepotwierdzonym e-mailem → 403.

**Weryfikacja.** checkout (customer.ts:175-276) nie sprawdza wcześniejszego trialu. Jedyny limit to held >= maxInstancesPerAccount (customer.ts:212), a domyślnie 5 albo 3 w FREE_PLAN_ONLY_TEST_MODE (config.ts:758). plans.max_instances=1 dla trial (seed.ts:43) nie jest nigdzie egzekwowane: grep max_instances pokazuje tylko odczyt w plans.ts i panelu. Cena 0 aktywuje subskrypcję od razu, bez dostawcy (customer.ts:261-275), a e-mail nie jest weryfikowany (patrz index 0). Jedno konto może więc zająć do 5 miejsc i 5 kontenerów, a kilka kont zapełnia pulę bety (capacity_full, customer.ts:214). Limit per IP dla signup jest słaby, zwłaszcza przez IPv6 (index 6). Waga średnia.

### AUD-250 · niskie · dokumentacja sprzeczna z kodem · Widok linku /v/ pokazuje subdomenę, czyli adres Nightscouta, wbrew komentarzowi i regule z pakietu szkolnego
Obszar: X-ISOLATION (`X-ISOLATION#8`) · Status: potwierdzone
Miejsce: `backend/src/services/share.ts:202`

```
    person: personOf(r.subdomain),
```

**Scenariusz.** Rodzic wysyła link /v/ lekarzowi, a link krąży dalej (skrzynka przychodni, czat). Każdy, kto go otworzy, widzi np. „Ania”, czyli subdomenę `ania.glucarehub.com` (INSTANCE_HOST_SUFFIX pusty). Komentarz share.ts:19 obiecuje, że „link nie pokazuje adresu Nightscouta”, a school.ts:50-51 celowo nie pokazuje subdomeny. Dane chroni AUTH_DEFAULT_ROLES=denied (instance-spec.ts:43), ale adres instancji staje się celem zgadywania API secret (min. 12 znaków, schemas.ts:66) i phishingu.

**Propozycja.** Pokazywać nazwę osoby z osobnego pola (jak childName w pakiecie szkolnym), a bez niej neutralne „Osoba”. Szacunek: 2 h.

**Test, którego brakuje.** Test: GET /v1/share/:token nie zawiera subdomeny instancji w żadnym polu.

**Weryfikacja.** share.ts:47 personOf zwraca subdomenę z wielką literą, a share.ts:202 zwraca ją w publicznym widoku /v/. Komentarz share.ts:18 („Link nie pokazuje adresu Nightscouta”) przeczy temu, bo subdomena to adres instancji <sub>.glucarehub.com (DOMENA-GLUCAREHUB.md:19, INSTANCE_HOST_SUFFIX pusty). school.ts:50-51 (publicChildName) celowo nie odsłania subdomeny. Dane instancji chroni dalej API secret i domyślna rola denied, więc to głównie ujawnienie celu ataku. Waga niska.

### AUD-011 · niskie · bezpieczeństwo · Fałszywe cookie gh_session daje własny licznik na trasach anonimowych bez własnego limitu (pozostałość poprzedniego ustalenia)
Obszar: X-ISOLATION (`X-ISOLATION#9`) · Status: potwierdzone
Miejsce: `backend/src/api/rate-budgets.ts:46`

```
  if (!sessionTokenOf(req)) return 'anon';
  return SAFE.has(method) ? 'read' : 'write';
```

**Scenariusz.** Dla logowania, rejestracji i magic linku poprawka działa (ipKey, routes/auth.ts:13-15). Trasy bez własnego config.rateLimit nadal dziedziczą budgetKey: GET/HEAD /v1/aaps/downloads/:token, GET /readyz (ping Postgresa i Redisa), GET /v1/auth/csrf i GET /v1/country/hint. Każde żądanie z losowym `Cookie: gh_session=x` dostaje własny klucz `read:s:<hash>`, więc globalny limit anonimowy nie działa. Zgadnięcie tokenów 256-bitowych jest niemożliwe, ale /readyz i pobrania można zalewać bez ograniczeń.

**Propozycja.** Klasę read/write przyznawać dopiero po weryfikacji podpisu JWT (HS256 jest tani) albo ustawić keyGenerator: ipKey na wszystkich trasach bez preHandlera sesji. Szacunek: 2 h.

**Test, którego brakuje.** Test: 200 × GET /readyz z losowym cookie z jednego IP → 429 (dziś 200).

**Weryfikacja.** classify (rate-budgets.ts:43-47) i budgetKey (50-57) przyznają klucz sesji każdemu żądaniu z dowolnym cookie gh_session, bez weryfikacji JWT. Globalny limiter (app.ts:77-81) używa budgetKey. Trasy GET /readyz (app.ts:155), GET/HEAD /v1/aaps/downloads/:token (aaps.ts:169-174), GET /v1/auth/csrf (auth.ts:21) i GET /v1/country/hint (public.ts:41) nie mają własnego config.rateLimit z ipKey. Losowe cookie daje więc nowy licznik przy każdym żądaniu. Tokeny są 256-bitowe, więc skutkiem jest tylko obejście limitu anty-DoS. Waga niska.

### AUD-200 · niskie · bezpieczeństwo · Limity logowania, TOTP i magic linku są fail-open przy awarii Redisa
Obszar: X-ISOLATION (`X-ISOLATION#10`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/api/app.ts:82`

```
    // błąd Redisa nie zatrzymuje API: żądanie przechodzi bez limitu (fail-open)
    ...(opts.rateLimitRedis ? { redis: opts.rateLimitRedis, nameSpace: 'gh-rl:', skipOnError: true } : {}),
```

**Scenariusz.** Redis na tym samym NAS-ie pada (OOM, restart). skipOnError dziedziczą też ostre trasy i accountThrottle (mergeParams w @fastify/rate-limit). Przez czas awarii nie ma limitu prób hasła ani TOTP admina (6 cyfr, okno ±1 krok): kilkaset tysięcy prób w kilka godzin wystarcza. rate-limit-account.test.ts:152 utrwala to zachowanie.

**Propozycja.** Dla tras uwierzytelniania zapasowy limiter w pamięci procesu albo fail-closed (503) przy błędzie magazynu. Szacunek: 3 h.

**Test, którego brakuje.** Test z niedostępnym Redisem: 11. próba logowania z jednego IP → 429 albo 503 (dziś 401).

**Weryfikacja.** app.ts:82-83 ustawia skipOnError:true dla globalnego limitera. Test rate-limit-account.test.ts:152-158 utrwala fail-open także dla logowania (3× 401 przy limitach 1). Mechanizm się potwierdza. Korekta opisu: brute force TOTP admina wymaga najpierw poprawnego hasła admina (loginWithPassword sprawdza hasło przed TOTP, auth.ts:49-52), a anty-replay kroku (auth.ts:57-58) i koszt hashowania hasła spowalniają próby. Samo zgadywanie hasła przy awarii Redisa jest ograniczone kosztem hashowania. Wymaga to awarii Redisa i zbiegu okoliczności, więc waga niska.

### AUD-380 · niskie · bezpieczeństwo · Token magic linku trafia do query (/auth/verify?token=), a stamtąd do Referer i access-loga nginx
Obszar: X-ISOLATION (`X-ISOLATION#11`) · Status: potwierdzone
Miejsce: `app/src/lib/hashRoute.ts:28`

```
    w.history.replaceState(null, '', m[1] === 'alerts/act' ? alertActUrl(params) : `/${m[1]}${qs ? `?${qs}` : ''}`);
```

**Scenariusz.** Link z e-maila `/#/auth/verify?token=X` zostaje przepisany na `/auth/verify?token=X`. VerifyPage ładuje się leniwie (router.tsx:55), więc żądanie o chunk w /assets/ niesie `Referer: …/auth/verify?token=X` (polityka strict-origin-when-cross-origin, to samo źródło). Domyślny log combined nginx (nginx.traefik-only.conf, location /assets/) zapisuje Referer. Token jest jednorazowy i zwykle zużywa się w kilka sekund, ale gdy verify padnie na sieci, zostaje ważny przez 15 min w `docker logs web`. Dla tokenu alarmu ten sam problem rozwiązano przeniesieniem do fragmentu (hashRoute.ts:7-9).

**Propozycja.** Token magic linku do fragmentu (`/auth/verify#token=`) jak przy /alerts/act, a w nginx dla /auth/verify `access_log off` i no-referrer. Szacunek: 1 h.

**Test, którego brakuje.** Test w hashRoute.test.ts: `/#/auth/verify?token=x` → location.search bez tokenu, token w location.hash.

**Weryfikacja.** hashRoute.ts:28 przenosi token magic linku z /#/auth/verify?token= do query (/auth/verify?token=), a token alarmu do fragmentu (hashRoute.ts:7-19). Domyślny szablon to `${appBase}/#/auth/verify?token={token}` (config.ts:804). VerifyPage ładuje się leniwie (router.tsx:55, page(()=>import)), więc chunk /assets/ jest pobierany, gdy URL zawiera już token w query, a Referrer-Policy strict-origin-when-cross-origin (nginx.traefik-only.conf:25/52) wysyła pełny URL przy żądaniu z tego samego źródła. Lokacja /assets/ nie ma access_log off (wyłączony jest tylko /nginx-health), a domyślny format logu nginx zapisuje Referer. Token jest jednorazowy z TTL 15 min, więc waga niska.

### AUD-298 · niskie · dokumentacja sprzeczna z kodem · Traefik instancji loguje pełną ścieżkę z query (Nightscout ?token=), choć komentarz mówi „bez query”
Obszar: X-ISOLATION (`X-ISOLATION#12`) · Status: potwierdzone
Miejsce: `backend/deploy/staging/traefik/traefik.behind-proxy.yml:28`

```
accessLog: {}                          # bez nagłówków i query w logu (domyślnie Traefik nie loguje nagłówków)
```

**Scenariusz.** Followerzy (xDrip, Loop, Nightscout Reporter) i linki do Nightscouta używają `?token=<token dostępu>`. Domyślny format CLF Traefika zapisuje RequestPath razem z query, więc tokeny dostępu do odczytów glikemii lądują w `docker logs` Traefika instancji. Konfiguracja proxy krawędzi wyłącza RequestPath właśnie z tego powodu („Nightscout ?token=…”, edge-proxy/traefik.yml:84-85); Traefik instancji tego nie robi.

**Propozycja.** W traefik.yml i traefik.behind-proxy.yml format json z `fields.names.RequestPath: drop` (jak na krawędzi) albo accessLog wyłączony. Szacunek: 30 min.

**Test, którego brakuje.** Test konfiguracji (jak traefik-only-config.test.ts): każdy traefik*.yml z accessLog ma RequestPath: drop.

**Weryfikacja.** traefik.behind-proxy.yml:28 i traefik.yml:19 mają `accessLog: {}`, czyli domyślny format CLF z RequestPath. Traefik zapisuje tam URI razem z query. Komentarz „bez … query” jest więc nieprawdziwy. Edge-proxy/traefik.yml:79-85 robi to poprawnie (format json, RequestPath: drop) i podaje ten sam powód: Nightscout ?token=. Traefik instancji obsługuje ruch Nightscoutów (docker-compose.traefik-only.yml:48 montuje behind-proxy jako jego konfigurację). Tokeny dostępu do odczytów trafiają więc do docker logs. Waga niska.

### AUD-201 · niskie · bezpieczeństwo · Imiona członków rodziny i chatId Telegrama trafiają do logu przy każdym naciśnięciu przycisku
Obszar: X-ISOLATION (`X-ISOLATION#13`) · Status: potwierdzone
Miejsce: `backend/src/services/alerts.ts:1492`

```
  ctx.log.info({ user: e.user, chatId: e.chatId, alertId: e.alertId, action: e.action, result: e.result, reason: e.reason, via: e.via ?? 'telegram' }, 'telegram button');
```

**Scenariusz.** Logi orchestratora i API zawierają imię i nazwisko z Telegrama oraz chatId powiązane z id alarmu, czyli kontekst zdrowotny. Redakcja (logging.ts:67) nie obejmuje kluczy `user` i `chatId`, a usunięcie konta (eraseAccount) nie czyści logów.

**Propozycja.** Logować id odbiorcy i kanału zamiast imienia i chatId. Szacunek: 1 h.

**Test, którego brakuje.** Test logging: wpis 'telegram button' nie zawiera pól user ani chatId.

**Weryfikacja.** logPress (alerts.ts:1491-1493) loguje user (imię z Telegrama, wywołania 1732/1738/1752/1764) i chatId. SENSITIVE_KEY (logging.ts:13) i ścieżki redact (logging.ts:71-77) nie obejmują kluczy user ani chatId, więc nie są redagowane. Wpis wiąże osobę z alertId, czyli z kontekstem zdrowotnym. To dane osobowe w logach, a nie wyciek na zewnątrz, więc waga niska.

**To samo zgłoszono też w:** `X-STATE#15`, `F-TESTS-DOCS#12`

### AUD-055 · niskie · bezpieczeństwo · Cookie bez prefiksu __Host-: Nightscout klienta pod tą samą domeną może podrzucić gh_session (login CSRF)
Obszar: X-ISOLATION (`X-ISOLATION#14`) · Status: potwierdzone
Miejsce: `backend/src/api/session.ts:30`

```
  return `${name}=${value}; Max-Age=${Math.max(0, Math.floor(o.maxAgeSec))}; Path=/; SameSite=Lax${o.httpOnly ? '; HttpOnly' : ''}${o.secure ? '; Secure' : ''}`;
```

**Scenariusz.** Panel działa na app.glucarehub.com, a Nightscouty na <sub>.glucarehub.com (DOMENA-GLUCAREHUB.md:17-19), czyli w tej samej witrynie. JavaScript na dowolnej instancji (XSS w Nightscoucie, który klient zasila własnymi danymi) ustawia `gh_session=<JWT napastnika>; Domain=glucarehub.com; Path=/v1`. Przeglądarka wysyła je przed cookie host-only, a parseCookies bierze pierwsze (session.ts:23). Ofiara pracuje w panelu na koncie napastnika i wpisuje tam dziennik, kartę ICE i odbiorców.

**Propozycja.** Nazwy `__Host-gh_session` i `__Host-gh_csrf` (Secure, Path=/, bez Domain): przeglądarka odrzuci cookie podrzucone z subdomeny. Szacunek: 2 h (+ okres przejściowy dla starych nazw).

**Test, którego brakuje.** Test session: cookie z nagłówka Set-Cookie ma prefiks __Host-, a resolvePrincipal ignoruje gh_session bez prefiksu.

**Weryfikacja.** session.ts:8-9: nazwy gh_session i gh_csrf są bez prefiksu __Host-. serializeCookie (session.ts:29-31) ustawia cookie host-only, ale przeglądarka przyjmie też cookie z Domain=glucarehub.com ustawione z <sub>.glucarehub.com (DOMENA-GLUCAREHUB.md:17-19, ta sama witryna). Cookie z dłuższą ścieżką (Path=/v1) idzie w nagłówku przed host-only, a parseCookies bierze pierwsze wystąpienie (session.ts:23). Warunek wstępny: wykonanie JS na którejś instancji Nightscout (XSS w kodzie zewnętrznym). Skutek to login CSRF, nie odczyt sesji ofiary. Waga niska.

### AUD-094 · niskie · duplikacja · Zapytanie „osoba konta” jest skopiowane w 7 serwisach, a wraz z nim unitsOf ×4, tzOf ×3 i personOf ×3
Obszar: X-ISOLATION (`X-ISOLATION#15`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/services/alerts.ts:347`

```
async function people(ctx: Ctx, accountId: string, subscriptionId?: string): Promise<PersonRow[]> {
```

**Scenariusz.** Filtr własności (s.account_id = $1 AND liveSubscriptionSql) jest powielony w alerts.ts:347, share.ts:52, school.ts:83, ice.ts:172, data-sources.ts:99, supplies.ts:106 i onboarding.ts:118. Do tego unitsOf (share.ts:48, school.ts:48, alerts.ts:330, therapy.ts:92), tzOf (share.ts:49, alerts.ts:314, therapy.ts:91) i personOf (share.ts:47, alerts.ts:313, shifts.ts:296). Nowy ekran kopiuje najbliższy wzór; kopia bez warunku account_id albo z inną definicją „żywej osoby” (shifts.ts:326 używa `sub.status <> 'deleted'`) przejdzie niezauważona. Predykat liveSubscriptionSql jest już wspólny (11 użyć, poprzednie ustalenie ×11 naprawione), ale samo zapytanie nie.

**Propozycja.** Jeden moduł services/people.ts z peopleOf(accountId, subscriptionId?) i onePerson(), a także unitsOf, tzOf i personOf. Szacunek: 4 h.

**Test, którego brakuje.** Test statyczny (grep w teście jednostkowym): `FROM subscriptions s JOIN instances i` występuje tylko w people.ts.

**Weryfikacja.** Zapytanie „FROM subscriptions s JOIN instances i ON i.subscription_id = s.id AND i.status <> 'deleted'” występuje w 7 plikach. Faktyczne linie są inne niż w zgłoszeniu: alerts.ts:350, share.ts:55, school.ts:86, ice.ts:175, data-sources.ts:58, supplies.ts:51, onboarding.ts:126. unitsOf jest skopiowany 5 razy, nie 4: alerts.ts:330, school.ts:48, share.ts:48, shifts.ts:297 i therapy.ts:92. tzOf ×3 (alerts:314, share:49, therapy:91) i personOf ×3 (alerts:313, share:47, shifts:296) się zgadzają. shifts.ts:326 rzeczywiście używa `sub.status <> 'deleted'` zamiast liveSubscriptionSql. Dziś nie widać konkretnej luki izolacji, bo każda kopia filtruje s.account_id = $1. To dług techniczny, waga niska.

## Etap 2a – niezawodność w produkcji

| Punkt | Ocena | Dowód |
|---|---|---|
| 1 | częściowo | Wywołania dostawców mają timeouty (infra/twilio.ts:14, 10 s), błędy Telegrama są klasyfikowane i ponawiane (alerts.ts:1334-1342, 1372-1382). Limiter jest jednak fail-open (app.ts:82-83), metryka 429 połyka błąd Redisa (rate-budgets.ts:124), a safeEdit tylko loguje (alerts.ts:1482-1484). |
| 2 | spełnione | withIdempotency per konto i trasa (idempotency.ts:31-46, PK w 001_init.sql:207). Atomowe zużycie: magic linku (services/auth.ts:90-93), tokenu pobrania (aaps/service.ts:434), kodu Telegrama (alerts.ts:1405-1408). Dedupe SMS po MessageSid (alerts.ts:1880-1887), Stripe po event_id (services/webhooks.ts:35-37). |
| 3 | częściowo | Anulowanie u Stripe wewnątrz transakcji DB (customer.ts:541-546): sukces u dostawcy i wycofanie w bazie dają rozjazd. Purge kasuje kontener, bazę Mongo i kopie przed commitem (purge.ts:34-38), świadomie idempotentnie. |
| 4 | częściowo | Atomowa rezerwacja prób PIN (share.ts:178-186), FOR UPDATE przy push (push.ts:90-101) i u właściciela odbiorców (alert-channels.ts:185-187). Limit generowania kluczy AAPS liczony w pamięci procesu (routes/aaps.ts:78-90): przy dwóch replikach API się mnoży. |
| 5 | częściowo | zod .strict() na ciałach, bodyLimit 64 KiB (app.ts:52), multipart tylko na jednej trasie (app.ts:119-126), regex tokenów przed zapytaniem (share.ts:155, school.ts:170, ice.ts:277, aaps/service.ts:415). Brak weryfikacji własności adresu e-mail konta (services/auth.ts:111-128) i adresów odbiorców (alert-channels.ts:340-349). |
| 6 | spełnione | TTL tokenów z ctx.clock (services/auth.ts:20, 71-73; share.ts:124; aaps/service.ts:376-377; alert-channels.ts:300-301). Date.now tylko w metryce 429 (rate-budgets.ts:110) i cache limitów (admin-limits.ts:122), bez wpływu na autoryzację. |
| 7 | spełnione | Mapa keyHits przycinana powyżej 5000 kluczy (routes/aaps.ts:89), koszyki metryk z TTL (rate-budgets.ts:111-124), retencja wygasłych tokenów i kodów (retention.ts:118-125). |
| 8 | spełnione | Start odmawia przy JWT_SECRET < 32 znaki (config.ts:306), CORS z '*' (config.ts:263-265) i liczbie skoków w TRUST_PROXY (komentarz w app.ts:53, README-STAGING.md:195). |
| 9 | częściowo | requestId w logu i nagłówku (app.ts:50, logging.ts:141). Audyt utworzenia i cofnięcia linków (share.ts:126, 136; school.ts:140, 152; ice.ts:253, 268) oraz akcji admina. Brak audytu wypisu odbiorcy (alerts.ts:1911-1913, 1422-1430); imiona i chatId w logu info (alerts.ts:1492). |
| 10 | częściowo | Role jako preHandler zakresów (app.ts:165-182), własność w każdym zapytaniu (customer.ts:166 i inne), CSRF double-submit (session.ts:84-85), cookie HttpOnly, SameSite=Lax, host-only (session.ts:30). Luki: brak weryfikacji e-maila (routes/auth.ts:26-27), role panelu (routes/admin.ts:42), ekrany tylko w UI (share.ts:109-111), IPv6 w limitach (rate-budgets.ts:67-69). |
| 11 | częściowo | Tokeny linków są w bazie jako SHA-256 i szyfrogram SecretBox z AAD wiersza (share.ts:44, 124; school.ts:52, 138; ice.ts:109, 251): po odtworzeniu kopii działają tylko z tym samym ENCRYPTION_KEY. Tokeny akcji alarmów zależą od JWT_SECRET (alert-channels.ts:293). Kopia bez sekretów z .env unieważnia wszystkie linki rodzin. |

## Etap 2b – jakość

| Moduł | Ocena | Poziom | Uzasadnienie | Pierwsza zmiana |
|---|---|---|---|---|
| backend/src/api (app.ts, session.ts, rate-budgets.ts, account-throttle.ts, client-ip.ts, logging.ts, problem.ts) | 4/5 | produkcyjny | Role jako zakresy z preHandlerem (trasy nie da się „zapomnieć” zabezpieczyć), komentarze wyjaśniają „dlaczego”, redakcja logów ma dwie warstwy. Słabsze strony: `(req as any).rawBody` ×3 (app.ts:96, 114; routes/webhooks.ts:11, 26), klasyfikacja budżetu „sesja” bez weryfikacji tokenu, IPv6 bez agregacji. | W rate-budgets.ts jeden generator klucza: sesja dopiero po jwt.verify, a IPv6 jako prefiks /64. |
| backend/src/api/routes/*.ts | 4/5 | produkcyjny | Cienkie handlery, account_id zawsze z principalOf, zgodność 169/169 z openapi. Ten sam blok idempotencji powtórzony 9× w me.ts, dwie kopie walidatora UUID w ścieżce (me.ts:44-52, routes/aaps.ts:42-46), brak macierzy ról panelu. | Dodać requirePanelRole do każdej trasy zapisu w routes/admin.ts. |
| backend/src/services/auth.ts | 2/5 | działa, ale | Logowanie, TOTP z antyreplay i magic link są poprawne, ale model tożsamości jest niepełny: brak weryfikacji e-maila, brak zmiany i resetu hasła, magic link nie unieważnia hasła ani innych niezużytych linków. | Kolumna email_verified_at i blokada logowania hasłem oraz e-maili z danymi do czasu potwierdzenia. |
| backend/src/services/share.ts, school.ts, ice.ts | 4/5 | produkcyjny | Jednolity wzorzec tokenów (SHA-256 + SecretBox z AAD), ten sam 404 dla każdej przyczyny, atomowe PIN-y. Kopie people(), unitsOf i personOf; share ujawnia subdomenę wbrew własnemu komentarzowi. | Wspólny moduł people.ts i osobne pole nazwy osoby w widoku /v/. |
| backend/src/services/alerts.ts + alert-channels.ts | 3/5 | działa, ale | Izolacja kont w wysyłce jest poprawna (deliverOne bierze konto z instancji, przyciski sprawdzają przynależność czatu i kanału), ale plik ma 1960 linii: silnik, wysyłka, Telegram, SMS, /alerts/act i API panelu razem. Kanały bez weryfikacji, wypis bez audytu. | Wydzielić alert-inbound.ts (Telegram /start /stop, SMS, /alerts/act) z jedną polityką opt-out i weryfikacji kanału. |
| backend/src/services/admin.ts, admin-console.ts, admin-limits.ts, admin-account-deletion.ts | 3/5 | działa, ale | Brak danych zdrowotnych w widokach admina, audyt każdej zmiany. Warunek roli panelu skopiowany w dwóch serwisach (admin-account-deletion.ts:102-103, admin-limits.ts:175-176), reszta tras zapisu bez roli; admin-console.ts (775 linii) łączy granty, przychody, logi, serwery i buildy. | Przenieść sprawdzanie ról do warstwy tras jedną macierzą uprawnień. |
| backend/src/api/routes/aaps.ts + services/aaps/service.ts | 4/5 | produkcyjny | Każde zapytanie po id ma account_id i opcjonalną osobę (stała PERSON), bramka regionu jako hook zakresu z testem po routeTable, tokeny pobrania jednorazowe. Limiter kluczy żyje w pamięci procesu. | Limit kluczy przez app.createRateLimit (Redis) zamiast Map w procesie. |
| backend/src/services/customer.ts | 3/5 | działa, ale | findLiveSub to dobry, jedyny punkt własności subskrypcji, ale checkout ma 120 linii z kilkoma odpowiedzialnościami, listInstances robi N+1 (customer.ts:475), getMe trzykrotnie wybiera tę samą subskrypcję; brak reguły jednego trialu. | Reguła „trial raz na konto” i wydzielenie rezerwacji (transakcja 1) z części płatności w checkout. |
| backend/src/services/journal.ts, meds.ts, modes.ts, data-sources.ts, supplies.ts, push.ts | 4/5 | produkcyjny | Każdy zasób po id ma warunek account_id (journal.ts:305, meds.ts:262, modes.ts:151); meds i modes sprawdzają ekran po stronie serwera. Pozostałe ekrany polegają na ScreenGate. | Hook ekranu na zakres tras zamiast wywołań w pojedynczych serwisach. |
| app/src (hashRoute.ts, AuthContext.tsx, ScreenGate.tsx, analytics.ts, api/http.ts) | 4/5 | produkcyjny | Front nie trzyma tokenu sesji, przy wylogowaniu zdejmuje urządzenie z push, statystyki wysyłają tylko oczyszczoną ścieżkę i pomijają strony tokenowe. ScreenGate ukrywa ekrany, ale backend ich nie pilnuje; magic link trafia do query. | Token magic linku do fragmentu URL tak jak token alarmu. |

## Co jest dobre i czego nie ruszać

- Role sprawdzane jako preHandler całego zakresu tras (backend/src/api/app.ts:165-182): nowa trasa /v1/me* albo /v1/admin* dziedziczy wymaganie sesji i 2FA.
- authenticateSession sprawdza przy każdym żądaniu token_version, rolę i deleted_at w bazie (backend/src/services/auth.ts:41-44): wylogowanie i usunięcie konta unieważniają sesje od razu.
- TOTP admina ma atomowy antyreplay kroku (backend/src/services/auth.ts:55-58), a magic link jest zużywany jednym UPDATE … RETURNING (backend/src/services/auth.ts:90-93).
- findLiveSub jako jedyny punkt wyboru osoby z warunkiem account_id (backend/src/services/customer.ts:163-172); cudze subscriptionId daje 404, nie 403.
- Zasoby po id zawsze z `AND account_id=$2` (journal.ts:305, meds.ts:262, alerts.ts:547, share.ts:134, aaps/service.ts:202, 268).
- Tokeny linków przechowywane jako SHA-256 i szyfrogram SecretBox z AAD wiersza (share.ts:44, 124; school.ts:52, 138; ice.ts:109, 251): wyciek bazy nie daje działających linków.
- Atomowa rezerwacja próby PIN razem z blokadą w jednym UPDATE (backend/src/services/share.ts:175-186).
- Przyciski Telegrama działają tylko z czatu odbiorcy konta alarmu (backend/src/services/alerts.ts:1743-1749), a token akcji tylko z kanałem tego samego konta (backend/src/services/alerts.ts:1778-1785).
- Endpoint push przechodzi na inne konto tylko z tymi samymi kluczami (backend/src/services/push.ts:92-101).
- Bramka regionu AAPS jako hook zakresu z testem przechodzącym po tablicy tras (backend/src/api/routes/aaps.ts:58-70).
- Poprzednie ustalenie o kluczu limitu z niezweryfikowanego cookie jest naprawione dla logowania, rejestracji, magic linku i logowania admina (backend/src/api/routes/auth.ts:13-15, backend/src/api/rate-budgets.ts:60-69).
- Redakcja logów: klucze wrażliwe, JWT, klucze Stripe, PAN i tokeny w ścieżkach /v1/share, /v1/school, /v1/ice, /v1/aaps/downloads (backend/src/api/logging.ts:67-80, 115); `instance` w błędach też bez tokenu (backend/src/api/problem.ts:38).
- Token alarmu w linku e-mail trafia do fragmentu URL, nie do query (app/src/lib/hashRoute.ts:7-19), a strony /s/, /v/, /i/ i /alerts/act mają w nginx wyłączony access_log i no-referrer.
- Widoki admina nie zawierają danych zdrowotnych (backend/src/services/admin-console.ts:222-248, backend/src/services/admin.ts:17).
- Usunięcie konta przez panel wymaga roli właściciela i przepisania e-maila (backend/src/services/admin-account-deletion.ts:101-109).
- Proxy krawędzi nie loguje RequestPath ani nagłówków (backend/deploy/edge-proxy/traefik.yml:79-88).
- Zgodność tras z openapi: 169 w kodzie i 169 w backend/openapi.yaml, bez różnic.

## Do sprawdzenia na produkcji

- Literówki w e-mailach kont (F1): `SELECT to_email, status, last_error FROM email_outbox WHERE template IN ('glucose_alert','magic_link') AND status='failed'` oraz raport odbić w panelu Resend; każde odbicie oznacza, że dane szły na zły adres albo nigdzie.
- Niezweryfikowane kanały odbiorców (F2): `SELECT kind, count(*) FROM alert_channels WHERE kind IN ('email','sms') AND verified_at IS NULL GROUP BY kind`; potem ręcznie potwierdzić z rodzinami poprawność adresów.
- Wypisy odbiorców (F5): `SELECT provider_ref, from_number, at FROM sms_inbound WHERE handled='stopped'` oraz kanały `enabled=false AND failed_at IS NULL`; właściciele tych kont nie wiedzą o wypisie.
- Role panelu (F4): `SELECT email, panel_role FROM accounts WHERE role='admin' AND deleted_at IS NULL`. Jeśli istnieje support/finance, przejrzeć audit_log pod kątem admin.grant.*, admin.plan.updated, admin.promo.*.
- Ekrany odebrane planom (F3): sprawdzić, czy któryś plan nie ma funkcji screen_* (tabela funkcji planu wobec features); jeśli tak, policzyć share_links i school_cards subskrypcji bez screen_share i screen_school.
- Triale (F8): `SELECT account_id, count(*) FROM subscriptions WHERE plan_id='trial' AND status NOT IN ('deleted','failed') GROUP BY 1 HAVING count(*)>1`.
- IPv6 (F7): `dig AAAA app.glucarehub.com api.glucarehub.com`; w logu API (pole ip) poszukać adresów IPv6 i sprawdzić, czy kilka adresów z tej samej /64 dzieli ruch.
- Prawdziwe IP klienta: porównać pole `ip` w `docker logs api` z własnym adresem przy logowaniu. Jeśli wszędzie jest adres proxy, wszyscy dzielą jeden licznik 10/15 min, a strict limit staje się globalną blokadą.
- Tokeny w logach (F12, F13): `docker logs <traefik instancji> 2>&1 | grep -c 'token='` i `docker logs <web> 2>&1 | grep -c 'auth/verify?token'`.
- Fail-open (F11): sprawdzić maxmemory i politykę Redisa oraz historię restartów (`docker inspect --format '{{.RestartCount}}' redis`); każdy restart to okno bez limitów logowania.
- Odporność na podrzucenie cookie (F15): sprawdzić wersję Nightscouta w obrazie wobec znanych podatności XSS i czy któraś instancja serwuje treść od klienta (CUSTOM_TITLE, notatki) bez escapowania.
- Blokada admina (F6): w Redisie `SCAN 0 MATCH 'gh-rl:*acct:login*'`, czy klucz e-maila właściciela ma licznik bez jego nieudanych prób.

## Pliki przeczytane w całości

- `backend/src/api/app.ts`
- `backend/src/api/session.ts`
- `backend/src/api/rate-budgets.ts`
- `backend/src/api/account-throttle.ts`
- `backend/src/api/client-ip.ts`
- `backend/src/api/logging.ts`
- `backend/src/api/problem.ts`
- `backend/src/api/schemas.ts`
- `backend/src/api/routes/public.ts`
- `backend/src/api/routes/auth.ts`
- `backend/src/api/routes/webhooks.ts`
- `backend/src/api/routes/me.ts`
- `backend/src/api/routes/aaps.ts`
- `backend/src/api/routes/admin.ts`
- `backend/src/api/routes/admin-backups.ts`
- `backend/src/services/auth.ts`
- `backend/src/services/customer.ts`
- `backend/src/services/journal.ts`
- `backend/src/services/meds.ts`
- `backend/src/services/share.ts`
- `backend/src/services/school.ts`
- `backend/src/services/ice.ts`
- `backend/src/services/alerts.ts`
- `backend/src/services/alert-channels.ts`
- `backend/src/services/modes.ts`
- `backend/src/services/data-sources.ts`
- `backend/src/services/supplies.ts`
- `backend/src/services/push.ts`
- `backend/src/services/idempotency.ts`
- `backend/src/services/retention.ts`
- `backend/src/services/account-country.ts`
- `backend/src/services/account-locale.ts`
- `backend/src/services/admin.ts`
- `backend/src/services/admin-console.ts`
- `backend/src/services/admin-limits.ts`
- `backend/src/services/admin-account-deletion.ts`
- `backend/src/services/promo.ts`
- `backend/src/services/region-features.ts`
- `backend/src/services/live-subscriptions.ts`
- `backend/src/services/grants.ts`
- `backend/src/services/audit.ts`
- `backend/src/services/errors.ts`
- `backend/src/services/urls.ts`
- `backend/src/services/aaps/service.ts`
- `backend/src/services/aaps/settings.ts`
- `backend/src/backup/host-requests.ts`
- `backend/src/orchestrator/purge.ts`
- `backend/src/infra/mongo-admin.ts`
- `backend/src/infra/twilio.ts`
- `backend/src/crypto/password.ts`
- `backend/migrations/025_admin_panel_role.sql`
- `backend/deploy/staging/traefik/traefik.yml`
- `backend/deploy/staging/traefik/traefik.behind-proxy.yml`
- `app/src/lib/hashRoute.ts`
- `app/src/lib/analytics.ts`
- `app/src/features/auth/AuthContext.tsx`
- `app/src/features/entitlements/ScreenGate.tsx`
