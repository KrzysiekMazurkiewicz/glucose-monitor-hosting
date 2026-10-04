# Raport testów kontraktowych

Wygenerowany przez `qa/contract/run.ts` (2026-10-04T11:16:00.977Z).

Przypadków: 297, przeszło: 297, nie: 0. Odpowiedzi nagrane: 253.

| ID | Obszar | Przypadek | Wynik | Szczegół |
|---|---|---|---|---|
| T001 | public | GET /healthz → 200 {ok:true} | przeszedł |  |
| T002 | public | GET /v1/plans → 200 i dokładnie trzy moduły: plus, standard, trial | przeszedł |  |
| T003 | public | Trial: tier trial, trialDays 14, funkcje backups/export/support, bez aaps_build, prices puste | przeszedł |  |
| T004 | public | Standard: dokładnie trzy komórki month/EUR 349, month/PLN 1499, year/EUR 3490, każda purchasable true, bez USD i bez aaps_build | przeszedł |  |
| T005 | public | Plus: tylko year/EUR 9900 purchasable false (AAPS_BUILDER_ENABLED wyłączone, plan ma aaps_build), brak month i innych walut, intervals [year], funkcje aaps_build/backups/export/support | przeszedł |  |
| T006 | public | GET /v1/plans Cache-Control = "public, max-age=60" i Vary = "Accept-Language, CF-IPCountry" | przeszedł |  |
| T007 | public | suggestedCurrency: CF-IPCountry PL → PLN | przeszedł |  |
| T008 | public | suggestedCurrency: CF-IPCountry DE → EUR | przeszedł |  |
| T009 | public | suggestedCurrency: CF-IPCountry US → USD | przeszedł |  |
| T010 | public | suggestedCurrency: CF-IPCountry XX + Accept-Language pl-PL → PLN | przeszedł |  |
| T011 | public | suggestedCurrency: CF-IPCountry T1 + Accept-Language en-US → USD | przeszedł |  |
| T012 | capabilities | GET /v1/billing/capabilities → 200, wszystkie pola required (methods, currencies, blikMode, reminderDays) | przeszedł |  |
| T013 | capabilities | nagłówek Cache-Control = "public, max-age=60" | przeszedł |  |
| T014 | capabilities | methods = [card, blik, p24, sepa_debit] (PAYMENT_METHODS, PAYPAL_ENABLED=false) | przeszedł |  |
| T015 | capabilities | waluty aktywnych planów to EUR i PLN (Plus USD = 0 i nieaktywny): card [EUR,PLN], blik [PLN], p24 [PLN], sepa_debit [EUR] | przeszedł |  |
| T016 | capabilities | klucze currencies == elementy methods | przeszedł |  |
| T017 | capabilities | blikMode = manual_renewal, reminderDays = [7,3,1] | przeszedł |  |
| T018 | public | GET /v1/status → 200, capacity.{total,taken,free} integer | przeszedł |  |
| T019 | public | GET /v1/subdomain/{name}/available → available:true | przeszedł |  |
| T020 | public | subdomena "ab" → available:false, reason too_short | przeszedł |  |
| T021 | public | POST /v1/waitlist → 202 {position ≥ 1} | przeszedł |  |
| T022 | public | POST /v1/waitlist zły e-mail → 422 validation_error | przeszedł |  |
| T023 | signup | POST /v1/signup → 201 {accountId uuid, session{token,tokenType Bearer,expiresAt ISO}} | przeszedł |  |
| T024 | signup | duplikat e-maila → 409 email_in_use | przeszedł |  |
| T025 | signup | hasło < 10 znaków → 422 validation_error, errors[0].field = password | przeszedł |  |
| T026 | signup | brak zgody healthData → 422 validation_error | przeszedł |  |
| T027 | me | /me bez subskrypcji: wszystkie klucze Me.required obecne; status, subscription, instance === null; role customer | przeszedł |  |
| T028 | me | /me/subscription bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T029 | me | /me bez tokenu → 401 unauthorized | przeszedł |  |
| T030 | me | /me ze złym tokenem → 401 unauthorized | przeszedł |  |
| T031 | checkout | bez Idempotency-Key → 400 idempotency_key_required | przeszedł |  |
| T032 | checkout | Idempotency-Key "short" → 400 idempotency_key_invalid | przeszedł |  |
| T033 | checkout | karta PLN → 201 CheckoutResponse (pending, method card, recurring, blikMode null, 1499 PLN, checkoutUrl fake Stripe) | przeszedł |  |
| T034 | checkout | powtórka Idempotency-Key → 201, Idempotent-Replayed: true, ten sam subscriptionId | przeszedł |  |
| T035 | checkout | ten sam klucz, inna treść → 422 idempotency_key_reuse | przeszedł |  |
| T036 | checkout | fake Stripe dostał successUrl …/payment/return?ctx=order&session_id={CHECKOUT_SESSION_ID} i cancelUrl …&canceled=1 | przeszedł |  |
| T037 | me | /me po checkout: status pending, suspensionReason null, instance.provisioning ≠ null | przeszedł |  |
| T038 | webhook | zły podpis → 400 invalid_signature | przeszedł |  |
| T039 | webhook | brak Stripe-Signature → 400 invalid_signature | przeszedł |  |
| T040 | webhook | puste ciało → 400 empty_body | przeszedł |  |
| T041 | webhook | POST :3001/pay → checkout.session.completed 200 + invoice.paid 200 | przeszedł |  |
| T042 | webhook | po płatności: /me → subscription.status active, instance.state online (≤25 s) | przeszedł |  |
| T043 | webhook | duplikat event.id → 200 {received:true, duplicate:true} | przeszedł |  |
| T044 | me | /me (active): klucze Me.required, role customer, status == subscription.status | przeszedł |  |
| T045 | suspensionReason | suspensionReason ZAWSZE obecne; null przy active (także suspendedAt, dataRetainedUntil) | przeszedł |  |
| T046 | me/subscription | karta: billingMode recurring, paymentMethod card, blikMode null, nextBillingAt ISO, currentPeriodEnd ISO, renewalRequired false | przeszedł |  |
| T047 | me/subscription | booleany deletionScheduled, deletionRequestedByCustomer, cancelAtPeriodEnd = false | przeszedł |  |
| T048 | me | instance: state online, healthy boolean, provisioning null, settings.instanceSettings zachowane | przeszedł |  |
| T049 | me | GET /v1/me/backups → 200 {retentionDays, lastBackupAt, items[]} | przeszedł |  |
| T050 | me | POST /v1/me/instance/restart → 202 {instanceId uuid, accepted true} | przeszedł |  |
| T051 | me | POST /v1/me/cancel → 200 Subscription, cancelAtPeriodEnd true, nextBillingAt null | przeszedł |  |
| T052 | me | POST /v1/me/resume → 200, cancelAtPeriodEnd false | przeszedł |  |
| T053 | checkout | checkout przy istniejącej subskrypcji → 201 KOLEJNA instancja (osobna subskrypcja, wiele instancji na konto) | przeszedł |  |
| T054 | me | GET /v1/me/instances: obie subskrypcje; niedokończone zamówienie nie przejmuje /me (status active, ta sama subskrypcja) | przeszedł |  |
| T055 | renew | renew przy billingMode recurring → 409 not_manual_renewal | przeszedł |  |
| T056 | audyt | alarmLow:false → dokładnie 1 wpis instance_settings.alarms_disabled (actor customer) | przeszedł |  |
| T057 | audyt | meta wpisu alarms_disabled = {"keys":["alarmLow"]} – bez wartości progów | przeszedł |  |
| T058 | checkout | karta EUR → 201, 349 EUR, method card, recurring, blikMode null | przeszedł |  |
| T059 | checkout | pominięte method → domyślnie card (rok EUR 3490) | przeszedł |  |
| T060 | webhook | B: /pay → 200/200 | przeszedł |  |
| T061 | webhook | B po płatności EUR: status active | przeszedł |  |
| T062 | webhook | B: payments 349 EUR succeeded (bez manual_review) | przeszedł |  |
| T063 | checkout | BLIK PLN → 201, method blik, blikMode manual_renewal, billingMode manual_renewal, 1499 PLN | przeszedł |  |
| T064 | webhook | payment_intent.succeeded (BLIK) → 200 {received:true,duplicate:false} | przeszedł |  |
| T065 | webhook | C po płatności BLIK: status active | przeszedł |  |
| T066 | me/subscription | BLIK: billingMode manual_renewal, paymentMethod blik, blikMode manual_renewal, nextBillingAt null, renewalRequired true | przeszedł |  |
| T067 | renew | renew BLIK PLN → 201 {subscriptionId, payment{blik, manual_renewal, checkoutUrl}} | przeszedł |  |
| T068 | renew | renew: powtórka klucza → Idempotent-Replayed: true | przeszedł |  |
| T069 | renew | renew kartą (manual_renewal) → 201, blikMode null | przeszedł |  |
| T070 | renew | renew method=paypal → 422 method_not_available (method:"paypal") | przeszedł |  |
| T071 | renew | renew bez Idempotency-Key → 400 idempotency_key_required | przeszedł |  |
| T072 | renew | renew BLIK przy planie EUR → 422 currency_not_supported_for_method {blik, EUR, [PLN]} (wymagało zmiany planu w bazie fake) | przeszedł |  |
| T073 | checkout | BLIK + plan EUR → 422 currency_not_supported_for_method {method:blik, currency:EUR, allowedCurrencies:[PLN]} | przeszedł |  |
| T074 | checkout | 422 currency nie tworzy subskrypcji ani instancji | przeszedł |  |
| T075 | checkout | method=paypal (wyłączony) → 422 method_not_available (method:"paypal") | przeszedł |  |
| T076 | checkout | nieznany plan → 404 plan_not_found | przeszedł |  |
| T077 | checkout | zła subdomena → 422 subdomain_invalid | przeszedł |  |
| T078 | checkout | zajęta subdomena → 409 subdomain_taken | przeszedł |  |
| T079 | checkout | apiSecret < 12 znaków → 422 validation_error | przeszedł |  |
| T080 | instanceSettings | nieznany klucz w instanceSettings → 422 validation_error (nie invalid_instance_settings) | przeszedł |  |
| T081 | checkout | bez tokenu → 401 unauthorized | przeszedł |  |
| T082 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=40 → out_of_range | przeszedł |  |
| T083 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=33.4 (luka 33,4–49) → out_of_range | przeszedł |  |
| T084 | instanceSettings | 422 invalid_instance_settings: mg/dl bgHigh=700 → out_of_range | przeszedł |  |
| T085 | instanceSettings | 422 invalid_instance_settings: mg/dl bgTargetTop=50 → out_of_range | przeszedł |  |
| T086 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=16.7 → out_of_range (maks. 16,6) | przeszedł |  |
| T087 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=180 → wrong_units | przeszedł |  |
| T088 | instanceSettings | 422 invalid_instance_settings: mmol bgHigh=50 → wrong_units (próg ≥ 50) | przeszedł |  |
| T089 | instanceSettings | 422 invalid_instance_settings: mg/dl bgLow=3.3 → wrong_units (< 20) | przeszedł |  |
| T090 | instanceSettings | 422 invalid_instance_settings: jednostka tylko w settings.units=mmol, bgHigh=260 → wrong_units | przeszedł |  |
| T091 | instanceSettings | 422 invalid_instance_settings: bgLow=90 > bgTargetBottom=80 → threshold_order (pole bgLow) | przeszedł |  |
| T092 | instanceSettings | 422 invalid_instance_settings: mmol bgTargetTop=16.6 bez bgHigh (299 ≥ domyślne 260) → threshold_order (pole bgLow) | przeszedł |  |
| T093 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60 + alarmTimeagoUrgent=true → timeago_order | przeszedł |  |
| T094 | instanceSettings | 422 invalid_instance_settings: alarmTimeagoWarn=60, Urgent pominięte (domyślne 30) → timeago_order | przeszedł |  |
| T095 | instanceSettings | 422 invalid_instance_settings: Warn=30, Urgent=30 → timeago_order | przeszedł |  |
| T096 | instanceSettings | 422 invalid_instance_settings: dwa błędy naraz (bgHigh out_of_range + timeago_order) | przeszedł |  |
| T097 | instanceSettings | alarmTimeagoWarn=4 (min. 5) → 422 validation_error (strukturalny, nie invalid_instance_settings) | przeszedł |  |
| T098 | instanceSettings | żaden z błędnych checkoutów nie zapisał subskrypcji („nic nie jest zapisywane”) | przeszedł |  |
| T099 | dane zdrowotne | 422 invalid_instance_settings nie odsyła wartości progów z żądania | przeszedł |  |
| T100 | instanceSettings | alarmTimeagoWarn=60 + Urgent=90 → 201 | przeszedł |  |
| T101 | instanceSettings | alarmTimeagoWarn=60 + Urgent=false (wyłączony → bez porównania) → 201 | przeszedł |  |
| T102 | instanceSettings | granice mmol 5.5 / 8.3 / 16.6 / 33.3 → 201 | przeszedł |  |
| T103 | instanceSettings | alarmUrgentLow:false → 201 (backend nie blokuje) | przeszedł |  |
| T104 | instanceSettings | alarmHigh:false + alarmLow:true → 201 | przeszedł |  |
| T105 | audyt | G: jeden wpis alarms_disabled {"keys":["alarmUrgentLow"]}; alarmHigh:false i alarmLow:true nie tworzą wpisu | przeszedł |  |
| T106 | checkout | wielokrotny checkout w stanie pending: nadal 1 subskrypcja (aktualizacja, nie duplikat) | przeszedł |  |
| T107 | checkout | plan za 0 → 202, payment {method none, provider null, checkoutUrl null, blikMode null, amountMinor 0}; metoda/waluta niesprawdzane | przeszedł |  |
| T108 | renew | renew planu darmowego → 409 free_plan (lub renewal_not_allowed) | przeszedł |  |
| T109 | magic-link | POST /v1/auth/magic-link → 202 {accepted:true} | przeszedł |  |
| T110 | magic-link | nieznany e-mail → identyczne 202 {accepted:true} (brak enumeracji) | przeszedł |  |
| T111 | magic-link | zły e-mail → 422 validation_error | przeszedł |  |
| T112 | magic-link | mail magic_link trafił do outboxu (≤15 s) | przeszedł |  |
| T113 | magic-link | link: http://localhost:4173/#/auth/verify?token=<base64url ≥40 zn.> (hashowy) | przeszedł |  |
| T114 | magic-link | verify → 200 {session{token,tokenType Bearer,expiresAt ISO}} | przeszedł |  |
| T115 | magic-link | sesja z magic-linku: /me → 200, to samo konto | przeszedł |  |
| T116 | magic-link | powtórka użytego tokenu → 401 token_used | przeszedł |  |
| T117 | magic-link | nieznany token → 401 invalid_token | przeszedł |  |
| T118 | magic-link | krótki token "abc" → 401 invalid_token (kod + openapi; app/src/api/CONTRACT.md §7 i SMOKE.md twierdzą 422 validation_error) | przeszedł |  |
| T119 | magic-link | pusty token "" → 422 validation_error | przeszedł |  |
| T120 | magic-link | brak pola token → 422 validation_error | przeszedł |  |
| T121 | magic-link | (przygotowanie) token #2 znaleziony po SHA-256 i przeterminowany w bazie fake | przeszedł |  |
| T122 | magic-link | przeterminowany token → 401 token_expired | przeszedł |  |
| T123 | magic-link | przeterminowany token drugi raz → nadal token_expired (nie token_used) | przeszedł |  |
| T124 | magic-link | magic_links przechowuje tylko hash (surowe tokeny nie występują w token_hash) | przeszedł |  |
| T125 | magic-link | konto bez hasła: magic link → 200 sesja | przeszedł |  |
| T126 | auth | logowanie hasłem na konto bez hasła → 401 invalid_credentials | przeszedł |  |
| T127 | admin | zły hasło → 401 invalid_credentials | przeszedł |  |
| T128 | admin | zły kod TOTP → 401 totp_required | przeszedł |  |
| T129 | admin | brak pola totp → 422 validation_error, errors[0].field = totp | przeszedł |  |
| T130 | admin | totp "abcdef" → 422 validation_error | przeszedł |  |
| T131 | admin | konto klienta na /admin/login → 401 invalid_credentials | przeszedł |  |
| T132 | admin | poprawne hasło + TOTP → 200 {session{Bearer, expiresAt}} | przeszedł |  |
| T133 | admin | sesja admina ważna ≈2 h (115–125 min) | przeszedł |  |
| T134 | admin | ten sam kod TOTP drugi raz → 401 totp_required (anty-replay) | przeszedł |  |
| T135 | admin | admin na /auth/login → 401 invalid_credentials | przeszedł |  |
| T136 | me | admin /me → role admin; status/subscription/instance = null; wszystkie klucze Me.required obecne | przeszedł |  |
| T137 | admin | admin na /me/subscription → 403 forbidden | przeszedł |  |
| T138 | admin | admin na POST /checkout → 403 forbidden | przeszedł |  |
| T139 | admin | klient na /admin/accounts → 403 admin_2fa_required | przeszedł |  |
| T140 | admin | /admin/accounts bez tokenu → 401 unauthorized | przeszedł |  |
| T141 | webhook | customer.subscription.deleted → 200 | przeszedł |  |
| T142 | suspensionReason | B (brak płatności): status suspended, suspensionReason "payment", suspendedAt i dataRetainedUntil ISO, renewalRequired false | przeszedł |  |
| T143 | suspensionReason | B /me: status suspended zgodny z subscription.status, reason payment | przeszedł |  |
| T144 | checkout | checkout kolejnej instancji na koncie zawieszonym z braku płatności → 409 outstanding_payment, BEZ suspensionReason | przeszedł |  |
| T145 | renew | renew na recurring zawieszonym z braku płatności → 409 not_manual_renewal, BEZ suspensionReason | przeszedł |  |
| T146 | admin | suspend na koncie już zawieszonym → 409 transition_not_allowed | przeszedł |  |
| T147 | admin | unsuspend konta niezawieszonego przez admina → 409 not_suspended_by_admin | przeszedł |  |
| T148 | admin/accounts | C przed zawieszeniem: suspendedByAdmin false, paidWhileAdminSuspended false (boolean), unrefundedPayments [] | przeszedł |  |
| T149 | admin | suspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T150 | admin | suspend z id nie-uuid → 422 validation_error | przeszedł |  |
| T151 | admin | suspend → 200 {id, status:"suspended"} | przeszedł |  |
| T152 | suspensionReason | C: status suspended, suspensionReason "admin", suspendedAt/dataRetainedUntil ISO, renewalRequired false | przeszedł |  |
| T153 | suspensionReason | C /me: status suspended zgodny z subscription (reason admin) | przeszedł |  |
| T154 | suspensionReason | C /me: instance.state przechodzi na stopped po zawieszeniu (reconcile asynchroniczny, ≤20 s; natychmiast po 200 jeszcze online) | przeszedł |  |
| T155 | 409 suspended_by_admin | POST /me/renew → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł |  |
| T156 | 409 suspended_by_admin | POST /checkout → 409 suspended_by_admin, suspensionReason:"admin", type …/problems/suspended-by-admin | przeszedł |  |
| T157 | 409 suspended_by_admin | kolejność walidacji: BLIK+plan EUR na koncie zawieszonym przez admina → 409 suspended_by_admin (nie 422 currency), jak w CONTRACT.md §4 | przeszedł |  |
| T158 | webhook | payment_intent.succeeded na koncie zawieszonym przez admina → 200 {received:true} | przeszedł |  |
| T159 | paidWhileAdminSuspended | po płatności na zawieszonym: paidWhileAdminSuspended true (≤20 s) | przeszedł |  |
| T160 | suspensionReason | po płatności status nadal suspended / reason admin (płatność nie odblokowuje) | przeszedł |  |
| T161 | paidWhileAdminSuspended | C: paidWhileAdminSuspended === true (typeof boolean); unrefundedPayments = tablica z 1 pozycją {id uuid, amountMinor 1499, currency PLN, receivedAt ISO} | przeszedł |  |
| T162 | paidWhileAdminSuspended | dla KAŻDEGO konta: paidWhileAdminSuspended jest boolean, unrefundedPayments tablicą, flaga ⇔ tablica niepusta | przeszedł |  |
| T163 | paidWhileAdminSuspended | inne konta z subskrypcją (A, B, E, G…): paidWhileAdminSuspended false | przeszedł |  |
| T164 | admin/accounts | B: clientStatus suspended, suspendedByAdmin false | przeszedł |  |
| T165 | admin/accounts | D (bez subskrypcji): subscription null, subdomain null | przeszedł |  |
| T166 | admin/accounts | konto admina nie występuje na liście (role=customer) | przeszedł |  |
| T167 | admin | GET /admin/instances → 200 {capacity, items[]} | przeszedł |  |
| T168 | admin | GET /admin/webhooks → 200 {items[]} | przeszedł |  |
| T169 | admin | GET /admin/webhooks?status=bogus → 422 validation_error (status ∈ enum w openapi; poprawione po v1) | przeszedł |  |
| T170 | admin | GET /admin/webhooks?status=manual_review (wartość z enum) → 200 {items[]} | przeszedł |  |
| T171 | admin | unsuspend → 200 {id, status:"active"} | przeszedł |  |
| T172 | suspensionReason | po unsuspend: status active, suspensionReason null, suspendedAt null, dataRetainedUntil null | przeszedł |  |
| T173 | paidWhileAdminSuspended | po unsuspend flaga nadal true do oznaczenia zwrotu (WEBHOOKS.md) | przeszedł |  |
| T174 | admin | unsuspend ponownie → 409 not_suspended_by_admin | przeszedł |  |
| T175 | mark-refunded | nieznane id → 404 payment_not_found | przeszedł |  |
| T176 | mark-refunded | płatność nieodebrana na koncie zawieszonym przez admina → 409 payment_not_received_on_admin_suspended | przeszedł |  |
| T177 | mark-refunded | id nie-uuid → 422 validation_error | przeszedł |  |
| T178 | mark-refunded | 200 {id, refundHandledAt ISO, alreadyMarked:false} | przeszedł |  |
| T179 | mark-refunded | powtórka → 200, alreadyMarked:true, ten sam refundHandledAt | przeszedł |  |
| T180 | paidWhileAdminSuspended | po mark-refunded: paidWhileAdminSuspended false, unrefundedPayments [] | przeszedł |  |
| T181 | audyt | payment.received_on_admin_suspended ×1 i payment.refund_marked ×1 (powtórka nie dopisuje) | przeszedł |  |
| T182 | 401 | GET /v1/me/subscription bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T183 | 401 | POST /v1/me/cancel bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T184 | 401 | POST /v1/me/resume bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T185 | 401 | POST /v1/me/instance/restart bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T186 | 401 | GET /v1/me/backups bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T187 | 401 | DELETE /v1/me bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T188 | 401 | GET /v1/admin/instances bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T189 | 401 | GET /v1/admin/webhooks bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T190 | 401 | POST /v1/admin/subscriptions/{id}/suspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T191 | 401 | POST /v1/admin/subscriptions/{id}/unsuspend bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T192 | 401 | POST /v1/admin/payments/{id}/mark-refunded bez tokenu → 401 unauthorized (problem+json zgodny z openapi) | przeszedł |  |
| T193 | 404 | POST /me/cancel bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T194 | 404 | POST /me/resume bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T195 | 404 | POST /me/renew bez subskrypcji → 404 subscription_not_found | przeszedł |  |
| T196 | 404 | POST /me/instance/restart bez instancji → 404 | przeszedł |  |
| T197 | 409 | POST /me/cancel przy pending → 409 cancel_not_allowed | przeszedł |  |
| T198 | 409 | POST /me/resume przy pending → 409 cancel_not_allowed | przeszedł |  |
| T199 | 409 | POST /me/instance/restart przy pending → 409 (instance_not_running) | przeszedł |  |
| T200 | 422 | DELETE /me {confirm:"yes"} → 422 validation_error | przeszedł |  |
| T201 | 202 | DELETE /me {confirm:"DELETE"} (konto testowe bez subskrypcji) → 202 {accepted:true, deleteAfter} | przeszedł |  |
| T202 | 202 | po DELETE /me token konta jest nieważny (sesje unieważnione) → 401 | przeszedł |  |
| T203 | 422 | POST /auth/login bez hasła → 422 validation_error | przeszedł |  |
| T204 | 403 | GET /v1/admin/instances sesją klienta → 403 admin_2fa_required | przeszedł |  |
| T205 | 403 | GET /v1/admin/webhooks sesją klienta → 403 admin_2fa_required | przeszedł |  |
| T206 | 403 | POST /v1/admin/subscriptions/{id}/suspend sesją klienta → 403 admin_2fa_required | przeszedł |  |
| T207 | 403 | POST /v1/admin/payments/{id}/mark-refunded sesją klienta → 403 admin_2fa_required | przeszedł |  |
| T208 | 404 | unsuspend nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T209 | 404 | resume nieistniejącej subskrypcji → 404 subscription_not_found | przeszedł |  |
| T210 | admin | resume konta zawieszonego z braku płatności → 200 {id, status:"active"} | przeszedł |  |
| T211 | suspensionReason | B po admin resume: status active, suspensionReason null | przeszedł |  |
| T212 | 409 | resume konta aktywnego → 409 transition_not_allowed | przeszedł |  |
| T213 | 409 | retry-provisioning na koncie aktywnym → 409 | przeszedł |  |
| T214 | admin | GET /admin/webhooks: element ma pola id, provider, eventId, type, status, receivedAt, attempts | przeszedł |  |
| T215 | 404 | resolve nieistniejącego zdarzenia → 404 webhook_event_not_found | przeszedł |  |
| T216 | 422 | resolve z krótkim reason → 422 validation_error | przeszedł |  |
| T217 | 409 | resolve zdarzenia niebędącego w manual_review → 409 not_in_review | przeszedł |  |
| T218 | webhook | invoice.paid z niezgodną kwotą → 200 (przyjęty) | przeszedł |  |
| T219 | admin | GET /admin/webhooks?status=manual_review pokazuje zdarzenie z niezgodną kwotą | przeszedł |  |
| T220 | admin | resolve reject → 200 {id, status:"rejected"} | przeszedł |  |
| T221 | 403 | sesja admina na POST /v1/me/renew → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T222 | 403 | sesja admina na POST /v1/me/cancel → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T223 | 403 | sesja admina na POST /v1/me/resume → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T224 | 403 | sesja admina na POST /v1/me/instance/restart → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T225 | 403 | sesja admina na GET /v1/me/backups → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T226 | 403 | sesja admina na DELETE /v1/me → 403 forbidden (problem+json, zadeklarowane w openapi) | przeszedł |  |
| T227 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/resume → 403 admin_2fa_required | przeszedł |  |
| T228 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/unsuspend → 403 admin_2fa_required | przeszedł |  |
| T229 | 403 | sesja klienta na POST /v1/admin/subscriptions/{id}/retry-provisioning → 403 admin_2fa_required | przeszedł |  |
| T230 | 403 | sesja klienta na POST /v1/admin/webhooks/1/resolve → 403 admin_2fa_required | przeszedł |  |
| T231 | 422 | POST /admin/subscriptions/not-a-uuid/resume → 422 validation_error (errors[0].field=id) | przeszedł |  |
| T232 | 422 | POST /admin/subscriptions/not-a-uuid/unsuspend → 422 validation_error (errors[0].field=id) | przeszedł |  |
| T233 | 422 | POST /admin/subscriptions/not-a-uuid/retry-provisioning → 422 validation_error (errors[0].field=id) | przeszedł |  |
| T234 | 422 | GET /v1/admin/accounts?limit=0 → 422 validation_error (limit 1..200 wg openapi) | przeszedł |  |
| T235 | 422 | GET /v1/admin/accounts?limit=201 → 422 validation_error (limit 1..200 wg openapi) | przeszedł |  |
| T236 | 422 | GET /v1/admin/instances?limit=0 → 422 validation_error (limit 1..200 wg openapi) | przeszedł |  |
| T237 | 422 | GET /v1/admin/instances?limit=abc → 422 validation_error (limit 1..200 wg openapi) | przeszedł |  |
| T238 | 422 | GET /admin/accounts?limit=200 → 200 | przeszedł |  |
| T239 | logout | klient: POST /auth/logout → 204 bez ciała | przeszedł |  |
| T240 | logout | klient: token po logout → 401 unauthorized | przeszedł |  |
| T241 | logout | klient: logout unieważnia WSZYSTKIE tokeny konta (także z magic-linku) → 401 | przeszedł |  |
| T242 | logout | klient: ponowny logout martwym tokenem → 401 | przeszedł |  |
| T243 | logout | logout bez tokenu → 401 | przeszedł |  |
| T244 | logout | klient: ponowne logowanie hasłem → 200 i nowy token działa | przeszedł |  |
| T245 | auth | złe hasło → 401 invalid_credentials | przeszedł |  |
| T246 | logout | admin: POST /auth/logout → 204 bez ciała | przeszedł |  |
| T247 | logout | admin: token po logout → 401 na /me i /admin/accounts (unieważniony) | przeszedł |  |
| T248 | adapter frontu | getPlans() → {suggestedCurrency, items}: trial i standard (Plus nieaktywny schowany), maxInstances number, prices.month.PLN.priceMinor i purchasable | przeszedł |  |
| T249 | adapter frontu | getPaymentCapabilities(): card/blik/p24/sepa_debit, waluty EUR+PLN, blikMode manual_renewal, reminderDays [7,3,1] | przeszedł |  |
| T250 | adapter frontu | getStatus() → capacity.{total,taken,free} | przeszedł |  |
| T251 | adapter frontu | signup() zwraca SignupResultDto bez tokenu w JS (tokenType Bearer, expiresAt ISO, gh-session-token niezapisywany; surowy JWT jest w ciele) | przeszedł |  |
| T252 | adapter frontu | getMe() bez subskrypcji: status/subscription/instance === null (nie undefined), role customer | przeszedł |  |
| T253 | adapter frontu | getSession() → {authenticated:true, email, role:customer} | przeszedł |  |
| T254 | adapter frontu | getSubscription() bez subskrypcji → ApiError{code subscription_not_found, status 404} | przeszedł |  |
| T255 | adapter frontu | checkout() 422 → ApiError{code invalid_instance_settings, errors[0]={field instanceSettings.bgTargetTop, code wrong_units}} | przeszedł |  |
| T256 | adapter frontu | checkout() BLIK+EUR → ApiError{currency_not_supported_for_method, method blik, currency EUR, allowedCurrencies [PLN]} przepisane przez problem.ts | przeszedł |  |
| T257 | adapter frontu | checkout() BLIK PLN → CheckoutResponseDto (pending, payment.blikMode manual_renewal) | przeszedł |  |
| T258 | adapter frontu | getSubscription() pending: suspensionReason null oraz entitlements[] (backups, export, support, source plan) | przeszedł |  |
| T259 | adapter frontu | verifyMagicLink() → SessionInfoDto (tokenType Bearer, expiresAt) i nie zapisuje gh-session-token | przeszedł |  |
| T260 | adapter frontu | verifyMagicLink() powtórka → ApiError token_used; cookie sesji zostaje (getMe 200, rola customer) | przeszedł |  |
| T261 | adapter frontu | logout() klienta: 204 obsłużone, cookie gh_session wygaszone (getMe → 401 unauthorized), gh-session-token nigdy nie zapisany | przeszedł |  |
| T262 | adapter frontu | logout() bez sesji: 401 połknięty | przeszedł |  |
| T263 | adapter frontu | getMe() bez sesji → ApiError unauthorized (SESSION_BEARER włączony, brak cookie); adapter nie trzyma tokenu | przeszedł |  |
| T264 | adapter frontu | adminLogin() (nowy kod po wylogowaniu) → SessionInfoDto bez tokenu w JS (tokenType Bearer), gh-session-token niezapisywany | przeszedł |  |
| T265 | adapter frontu | admin getSession() → role admin | przeszedł |  |
| T266 | adapter frontu | listAdminCustomers(): paidWhileAdminSuspended boolean, unrefundedPayments tablica, plan trial\|standard, accountStatus ∈ AccountStatus | przeszedł |  |
| T267 | adapter frontu | listAdminCustomers() pomija konta bez subskrypcji (D) | przeszedł |  |
| T268 | adapter frontu | adapter na NAGRANEJ odpowiedzi /admin/accounts (niezwrócona wpłata): C.paidWhileAdminSuspended true, suspendedByAdmin true, unrefundedPayments[0].amountMinor 1499 | przeszedł |  |
| T269 | adapter frontu | filtr „refund” zwraca tylko konta z paidWhileAdminSuspended (1 konto: C) | przeszedł |  |
| T270 | logout | admin: logout przez adapter frontu → surowy JWT z logowania unieważniony (401) | przeszedł |  |
| T271 | typy frontu | NS_LANGUAGES (types.ts) == enum InstanceSettings.language (openapi), 24 kody | przeszedł |  |
| T272 | typy frontu | AccountStatus (ACCOUNT_TRANSITIONS) == enum Subscription.status (openapi) | przeszedł |  |
| T273 | logi | launcher.out.log (276 linii): brak adresów e-mail testu i admina | przeszedł |  |
| T274 | logi | launcher.out.log: brak progów glikemii (3.3/4.7/10.3/14.7), nazw pól progów i API_SECRET | przeszedł |  |
| T275 | logi | launcher.out.log: brak tokenów magic-link (4) i JWT (16) | przeszedł |  |
| T276 | audyt | audit_log (48 wierszy): brak pełnych adresów e-mail | przeszedł |  |
| T277 | audyt | audit_log: brak lokalnej części adresu e-mail (informacyjnie: zbieżność z nazwą subdomeny) | przeszedł |  |
| T278 | audyt | audit_log: brak wartości progów (3.3/4.7/10.3/14.7) i nazw pól bgLow/bgHigh/…/dataSource/apiSecret | przeszedł |  |
| T279 | audyt | audit_log: brak tokenów magic-link, JWT i API_SECRET | przeszedł |  |
| T280 | dane zdrowotne | webhook_events: bez adresów e-mail i bez progów glikemii | przeszedł |  |
| T281 | dane zdrowotne | idempotency_keys (response_body zapisany z odpowiedzią): bez adresów e-mail i bez progów glikemii | przeszedł |  |
| T282 | dane zdrowotne | API_SECRET nie występuje jawnie w żadnej tabeli (instances.api_secret_enc zaszyfrowane) | przeszedł |  |
| T283 | dane zdrowotne | magic_links bez surowych tokenów | przeszedł |  |
| T284 | dane zdrowotne | żadna z 140 odpowiedzi 4xx nie odsyła e-maila, progów, API_SECRET ani tokenu z żądania | przeszedł |  |
| T285 | openapi | openapi deklaruje 403 dla GET /v1/me/subscription | przeszedł |  |
| T286 | openapi | openapi deklaruje 403 dla POST /v1/checkout | przeszedł |  |
| T287 | openapi | openapi deklaruje 422 dla POST /v1/admin/subscriptions/{id}/suspend | przeszedł |  |
| T288 | openapi | openapi deklaruje 422 dla POST /v1/admin/payments/{id}/mark-refunded | przeszedł |  |
| T289 | openapi | openapi deklaruje 422 dla GET /v1/admin/webhooks | przeszedł |  |
| T290 | openapi | schemat Problem ma pole method | przeszedł |  |
| T291 | openapi | schemat Problem ma pole currency | przeszedł |  |
| T292 | openapi | schemat Problem ma pole allowedCurrencies | przeszedł |  |
| T293 | openapi | schemat Problem ma pole reason | przeszedł |  |
| T294 | openapi | Problem.reason ma enum zgodny z GET /subdomain/{name}/available (too_short,too_long,invalid_chars,invalid_edges,reserved) | przeszedł |  |
| T295 | openapi | Problem.method ma enum card\|blik\|paypal\|p24\|sepa_debit | przeszedł |  |
| T296 | openapi | GET /admin/webhooks: parametr status jest enumem | przeszedł |  |
| T297 | openapi | żadna z nagranych odpowiedzi nie ma uwag walidatora (status niezadeklarowany / pole spoza schematu) | przeszedł |  |
