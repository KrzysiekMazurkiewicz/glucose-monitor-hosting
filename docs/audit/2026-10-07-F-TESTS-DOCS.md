# Audyt 2026-10-07 – F-TESTS-DOCS: Testy i dokumentacja

Raport cząstkowy. Zbiorczy raport: [AUDIT-2026-10-07.md](../AUDIT-2026-10-07.md). Kod: `main` 84dbf71.

Przeczytane w całości: 144 plików. Ustalenia: 24 (odrzucone przy weryfikacji: 0).

## Etap 1 – inwentaryzacja obszaru

## F-TESTS-DOCS – inwentaryzacja (checkout 84dbf71)

### 1. Moduły obszaru
| Plik / grupa | Za co odpowiada | Linie | Gdzie uruchamiane / co je pokrywa | Zależności od innych obszarów |
|---|---|---|---|---|
| app/playwright.config.ts | Playwright: `vite build --mode e2e` + `vite preview` :4173, Chromium, retries 1 tylko gdy CI | 26 | uruchamia app/e2e; w CI brak joba | app/vite.config.ts, app/.env.e2e (VITE_API_MODE=mock) |
| app/e2e/helpers.ts | uniqueSub, noHorizontalOverflow, mockDb (sessionStorage `gh-mock-db-v3`), fillWizardToPayment | 66 | używany przez 6 specyfikacji | app/src/api/mock (format bazy atrapy) |
| app/e2e: wizard, session-contract, provision-saga, wizard-stale-session, instance-settings, instance-host-suffix | kreator, płatność przez atrapę Stripe, metody płatności, CSRF w atrapie, saga, progi i jednostki, sufiks hosta | 243+212+26+48+147+105 | lokalnie `npm run e2e`; CI: nie | features/wizard, payments, api/mock |
| app/e2e: dashboard, dashboard-mobile-text, modes, first-steps, aaps-person-expired, verify, chunk-reload | panel klienta: zawieszenie i odnowienie, past_due, Tryby, Pierwsze kroki, AAPS, magic link, brakujący chunk | 193+43+132+144+103+109+32 | j.w. | features/dashboard, account/live, auth |
| app/e2e: admin, admin-pricing, plan-screens, admin-backups, admin-regions, limits-settings | panel admina: TOTP, zwroty, cennik, macierz planów, kopie, regiony, limity | 202+79+83+124+133+34 | j.w.; 2 pliki piszą do /opt/cursor/artifacts | features/admin |
| app/e2e: a11y, header-layout, contact, legal, landing-markets, real-api-no-banners | axe WCAG, układ nagłówka, strony prawne, rynki/SEO/sitemap, build `http` bez atrapy | 353+269+68+86+156+72 | j.w. | landing, seo, layout, api/http |
| app/scripts/audit.mjs | overflow + kontrast AA + axe: trasy × pl/en/de × motywy × 390/1440 | 206 | brak testów, nie w CI; serwuje istniejący `dist` | dist z `--mode e2e` |
| app/scripts/shots.mjs, shots-verify.mjs, ui-shots.mjs | zrzuty i montaż ekranów | 356+47+42 | brak; shots.mjs nieaktualny | dist e2e |
| app/scripts/pwa-icons/make-icons.mjs + icon.svg, icon-full-bleed.svg | jednorazowe renderowanie ikon PWA | 34+1+1 | wynik w repo (app/public) | – |
| qa/contract/run.sh, run.ts, lib.ts, common.ts, report-util.ts | launcher → obszary → raport; klient nagrywający, Ajv 2020 na odpowiedziach i żądaniach wg openapi.yaml, słoik cookie dla adaptera frontu | 22+34+243+92+15 | CI: job `contract` | backend/openapi.yaml, smoke/launcher.ts |
| qa/contract/areas/*.ts (12 plików) | 249 wywołań `check()` na 33 operacjach openapi | 746 | CI: job `contract` | backend API, app/src/api/http.ts |
| qa/contract/gen-fixtures.ts, fixtures.generated.ts, fixtures.meta.json, tsconfig.fixtures.json, shims.d.ts | typy frontu (types.ts) na nagranych odpowiedziach | 49+185+1226+9+2 | `npm run typecheck` – nie w CI | app/src/api/types.ts |
| qa/contract/adapter-entry.ts, build-adapter.mjs, tsconfig.adapter.json | bundle esbuild prawdziwego adaptera frontu | 4+6+1 | CI contract | app/src/api/http.ts |
| qa/contract/vectors/units.json, currency.json, locale.json | wspólne wektory app↔backend | 123+30+153 | backend: glucose-units, currency-vectors, i18n-format/locale/languages; app: localeVectors, currencyVectors | backend/src/domain, app/src/i18n, app/src/features/landing |
| qa/contract/README.md, REPORT.md, REPORT.v1.md | opis, raport (zatwierdzony 2026-10-03, 296 przypadków), raport v1 | 33+304+372 | – | – |
| smoke/launcher.ts | prawdziwe Fastify na fake'ach, embedded PG :54777, kontrola :3001 (/pay, /totp, /outbox-db, /checkouts) | 134 | używany przez qa/contract (CI) | backend/src (fakes, handlers, db, outbox) |
| smoke/front-smoke.mjs, front-smoke2.mjs, front-smoke3.mjs, dbg.mjs, flow.sh, adm.py, serve.mjs | smoke przeglądarkowy/curl z czasów sesji Bearer | 33+96+101+24+24+15+6 | nie w CI, nieaktualne | app (build http/bearer) |
| smoke/SMOKE.md | wyniki smoke 2026-09-30/10-01 | 57 | – | – |
| backend/test/helpers/harness.ts | Fastify inject, baza z szablonu, wszystkie fake'i, FakeClock, placeOrder/payRecurring | 213 | wszystkie testy integracyjne | całe backend/src |
| backend/test/helpers/global-setup.ts | embedded-postgres PG18, migracje do gh_template | 64 | vitest globalSetup | backend/src/db.ts |
| backend/test/helpers/mongo-replset.ts, mongo-nightscout.ts | prawdziwy mongod 7.0.43 (RS 1 węzeł / standalone); API Nightscout czytane z Mongo | 48+61 | glucose-stream*.test.ts | mongodb-memory-server |
| backend/test/helpers/scripted-nightscout.ts | atrapa API v1 Nightscout z semantyką zapytań cgm-remote-monitor 15 | 116 | glucose-incremental.test.ts i in. | services/glucose |
| backend/test/helpers/stripe-dahlia.ts | nagrane zdarzenia Stripe z konta testowego | 110 | stripe-real-payloads.test.ts | services/webhooks |
| backend/test/helpers/backup-container.ts, drill-container.ts | stuby restic, pg_dump, pg_restore, mongodump, mongorestore, rclone, psql, initdb, mongod, curl | 409+448 | testy unit container-backup/offsite/drill, restore-drill-crypto | backend/ops/backup |
| backend/test/helpers/aaps.ts, servers.ts, util.ts, unit-vectors.ts, units-scan.ts, i18n-catalog-check.ts | AAPS, rejestr serwerów, deszyfrowanie, generator units.json, skaner TS, strażnik katalogów i18n | 101+11+8+58+203+215 | testy AAPS, regionów, jednostek, i18n | services/aaps, domain, i18n |
| backend/src/fakes/* (14 plików) | atrapy portów: Stripe (podpis jak Stripe, fixtures z typów SDK), Docker, Mongo admin, Nightscout, Telegram, SMS, push, mailer, storage, routes, CGM cloud, dumper, wstrzykiwanie awarii | 675 | harness, launcher, dev-runtime | src/ports.ts |
| .github/workflows/ci.yml | joby: app (tsc, lint, vitest), backend (tsc, build, vitest), contract (run.sh) | 101 | – | – |
| README.md | układ repo, „CI lokalnie” | 36 | – | – |
| app/README.md | uruchomienie frontu, warstwa API, scenariusze atrapy, rynki, SEO | 84 | – | – |
| app/DEPLOY.md | fallback SPA, nginx, Traefik, zmienne backendu, kontrola curl | 146 | traefik-only-config.test.ts:398 (tylko obecność linku) | backend/deploy |
| backend/README.md | uruchomienie backendu, testy, „czego nie zweryfikowano” | 99 | – | – |
| UX-PLAN.md, HOSTING-RESEARCH.md | plan UX i wymagania backendu, research hostingu (oba 2026-09-30) | 138+167 | – | – |

### 2. Testy per katalog
| Katalog | Pliki | Linie | Przypadki | CI |
|---|---|---|---|---|
| backend/test/unit | 80 | 15 649 | ok. 1 015 wywołań it() | tak |
| backend/test/integration | 105 | 27 018 | ok. 1 258 wywołań it() | tak; stripe-mock.test.ts (STRIPE_MOCK_URL) i nightscout-real.test.ts (NS_REAL_URL) pomijane |
| backend/test/helpers | 14 | 2 065 | – | – |
| backend/src/fakes | 14 | 675 | – | – |
| app/src/**/*.test.ts(x) | 136 | 22 272 | (poza tym obszarem) | tak |
| app/e2e | 25 specyfikacji + helpers | 3 262 | 156 wywołań test() (macierze języków/motywów/szerokości) | nie |
| qa/contract/areas | 12 | 746 | 249 wywołań check() | tak |
| smoke | 8 skryptów + SMOKE.md | 433 | – | nie |
Dla porównania: backend/src 27 091 linii TS, app/src bez testów 48 462, atrapa API app/src/api/mock 8 128 linii.

### 3. Trasy: openapi vs kod vs testy
- backend/openapi.yaml: 141 ścieżek, 168 operacji; 165 deklaruje 429 (bez 3 webhooków), wszystkie 500.
- Kod: 168 handlerów (167 `app.<metoda>(...)` w backend/src/api + `s.get('/v1/me')` w app.ts:167) – zbiór identyczny z openapi; brak automatycznego testu parytetu.
- Żywy kontrakt (qa/contract): 33/168 operacji ma choć jedno nagranie. Bez nagrania m.in.: /v1/me/aaps* (15), /v1/me/meds* (11), /v1/me/alerts* (10), /v1/me/modes* (6), journal, school, ice, gear, shifts, share, push-subscriptions, locale, country, data-source(s), glucose, /v1/alerts/act, /v1/webhooks/twilio/*, /v1/admin/{regions,servers,grants,settings,clients,plans,promo-codes,backups,…}, /readyz, /v1/country/hint, /v1/payment-methods.
- Walidacja odpowiedzi schematem openapi (Ajv): qa/contract/lib.ts:192 (33 op.), backend modes.test.ts, onboarding.test.ts, alert-undo-contract.test.ts (tylko element historii alarmu).
- 429: w kontrakcie brak (limity 100000, smoke/launcher.ts:62); kształt 429 – backend/test/integration/openapi-errors.test.ts:17; Redis tylko atrapa (rate-limit-account.test.ts:105).

### 4. Krytyczne ścieżki → testy → zależność → czego brak
| Ścieżka | Testy | Prawdziwe | Fake | Czego brak |
|---|---|---|---|---|
| Zamówienie → płatność (karta/BLIK/P24/SEPA) → webhook → aktywacja | integration/webhooks, lifecycle, stripe-real-payloads, stripe-api-shape, stripe-checkout-params, stripe-provider-errors, payment-methods, pricing-promo, smoke; qa/contract 02, 03, 06; e2e wizard (atrapa) | Postgres 18; SDK Stripe na lokalnym serwerze HTTP; parseWebhook SDK (stripe-api-shape:257); nagrane payloady konta testowego | FakePaymentProvider (bez tolerancji czasu podpisu), InProcessQueue, atrapa Stripe w przeglądarce | Stripe test-mode w CI; stripe-mock pomijany; BullMQ/Redis; e2e na prawdziwym backendzie |
| Provisioning (Mongo → kontener → sonda → aktywacja, rollback, pojemność) | provisioning, glucose-stream-hooks, multi-instance, traefik-routing | Postgres (blokady doradcze, wyścig sag) | FakeMongoAdmin (Map), FakeContainerRuntime, FakeRouteWriter | MongoAdminImpl, DockerContainerRuntime, docker-guard na sockecie, Traefik |
| Ocena glikemii i wysyłka alarmów, ponowienia, ack/undo/drzemka, dyżury | integration alerts, alert-delivery, alert-events, alerts-no-data-24h, alerts-no-data-sms-daily, alert-channels, alert-channels-qa, telegram-buttons, push-subscriptions, orchestrator-loops; unit alerts, alert-channels, telegram-http, web-push-crypto-failure, resend-mailer | Postgres (zajmowanie wierszy, blokady); WebPushSender i HttpTwilioSms z atrapą fetch | FakeTelegramBot, FakeSmsSender, FakePushSender, FakeMailer, FakeNightscoutReader | Bot API, Twilio, FCM, Resend; ustawienia alarmów z prawdziwego adaptera frontu do backendu; e2e konfiguracji alarmów (tylko axe) |
| Pobieranie glikemii (polling przyrostowy, change streams) | glucose-incremental, glucose-stream, glucose-stream-apply, glucose-fractional-ms, glucose-note-surrogate, nightscout-real | mongod 7.0.43 jako replica set; Postgres | ScriptedNightscout, FakeNightscoutReader, MongoNightscout | kontener Nightscout (nightscout-real tylko z NS_REAL_URL); Mongo z auth i użytkownikami per tenant |
| Zawieszenie, retencja, purge, RODO | lifecycle, retention, data-retention, admin-account-deletion, instance-removal, webhooks (wpłata po RODO) | Postgres (skan wszystkich tabel na PII, lifecycle:254) | dropTenant w Map, usunięcie kontenera, MemoryStorage | prawdziwy dropDatabase/dropUser, usuwanie w S3/restic |
| Sesja, CSRF, role, izolacja kont | session-csrf, instance-removal:47, alerts:225, payment-invoice-links:94, aaps-person-isolation; qa/contract 04, 05, 07, 08; e2e session-contract, admin (atrapa) | Fastify inject; adapter frontu z cookie w Node (lib.ts:293) | harness domyślnie Bearer (harness.ts:94); e2e na atrapie | przeglądarka + prawdziwy backend (SameSite, CORS z credentials, Secure za proxy) |
| Kopie i odtwarzanie | unit container-backup, container-offsite, container-drill, restore-drill-crypto, qa70-backup; integration backup, restore-instances | prawdziwe skrypty bash, SecretBox | restic, pg_dump, pg_restore, mongodump, mongorestore, rclone, psql – stuby (backup-container.ts:40) | odtworzenie prawdziwej kopii |
| Limity 429 | rate-limit-account, rate-limit-budgets, openapi-errors:17 | @fastify/rate-limit w pamięci | Redis w pamięci | prawdziwy Redis; kontrakt |
| Regiony, locale, jednostki, waluta | admin-regions, region-aaps, account-locale, account-country, unit i18n-*, glucose-units, currency-vectors; wektory qa/contract/vectors; e2e admin-regions, landing-markets | wspólne pliki wektorów | e2e na atrapie | brak w żywym kontrakcie |
| Kolejka zadań | pośrednio wszystkie powyższe | – | InProcessQueue | BullQueue i startWorker (queue/bullmq.ts) nigdy w testach |

### 5. Testy niedeterministyczne
| Test | Przyczyna |
|---|---|
| app/e2e/wizard.spec.ts:43 | webhook atrapy po 600 ms (.env.e2e) vs odsłonięcie ekranu „Confirming” po fallbacku Suspense; ten sam wzorzec w dashboard.spec dawał 2/40 porażek (commit 8fdb4b5) |
| app/e2e/dashboard.spec.ts:78-84 | `?mock=confirming` bez confirm-hold – ten sam wyścig |
| app/src/i18n/localeVectors.test.ts:78-100 | wynik Intl zależy od ICU/Node (Node 22 bez getHourCycles, inne dayPeriod); wektory deklarują Node 24–26 |
| app/src/features/account/live/modes.test.tsx:379, 432, 527 | `useFakeTimers({ shouldAdvanceTime: true })` + Date.now()/setSystemTime – czas ścienny płynie w trakcie (znana „historia trybów”) |
| backend/test/integration/glucose-stream.test.ts:77, glucose-stream-apply.test.ts:117 | asercja czasu ściennego ≤ 2 s na prawdziwym mongod |
| backend/test/integration/alert-channels-qa.test.ts:760 | asercja < 10 s dla 30 równoległych operacji |
| backend/test/integration/alert-delivery.test.ts:281 | budżet 60 ms vs uśpienie 40 ms na wysyłkę (zegar ścienny) |
| backend/test/integration/telegram-buttons.test.ts:245-253, 406-414 | odpytywanie pg_stat_activity z LIKE na tekście SQL, limit 4–5 s |
| backend/test/helpers/global-setup.ts:36 | losowy port 54000–54899 bez sprawdzenia zajętości |
| .github/workflows/ci.yml:55-62 + backend/package.json `config.mongodbMemoryServer` | mongod 7.0.43 pobierany z sieci w trakcie testów (postinstall wyłączony, brak cache) |
| qa/contract/run.sh:13-17, lib.ts:111-113 | stałe porty 3000/3001/54777; launcher ma 40 s na start |
| qa/contract/areas/08-front-adapter.ts:70-72 | czekanie do 65 s na nowe okno TOTP |
| smoke/front-smoke2.mjs:73, front-smoke3.mjs:87 | waitForTimeout(31000) na okno TOTP, stałe uśpienia 1,5–3,5 s |
| app/e2e/landing-markets.spec.ts:121-122 | `http://localhost:4173` na sztywno, pada przy innym E2E_PORT |
| app/e2e/admin-pricing.spec.ts:3, plan-screens.spec.ts:4 | zapis do /opt/cursor/artifacts – działa tylko w sandboxie agenta albo jako root |
| app/playwright.config.ts:23 | `reuseExistingServer` lokalnie – testy mogą trafić w podgląd innego builda na :4173 |

### 6. CI vs lokalnie
| Zestaw | CI | Lokalnie |
|---|---|---|
| app: tsc, eslint (także e2e), vitest | tak | `npm test`, `npm run lint` |
| app/e2e (Playwright) | nie | `npm run e2e` |
| app/scripts audit/shots | nie | ręcznie |
| backend: tsc, build, vitest (embedded PG, mongod z sieci) | tak | `npm test` |
| backend lint | brak skryptu (ci.yml:60) | – |
| qa/contract run.sh | tak (job contract) | `qa/contract/run.sh` |
| qa/contract typecheck | nie | psuje się (zob. ustalenia) |
| smoke/front-smoke*.mjs | celowo nie (ci.yml:101) | nieaktualne |
| backend/ops/test/qnap-integration.sh | nie | QNAP/Docker |

### 7. Dokumenty vs stan kodu
| Miejsce | Twierdzenie | Stan |
|---|---|---|
| README.md:33, qa/contract/README.md:25 | „== 288/288 przypadków” | zatwierdzony REPORT.md: 296 |
| qa/contract/README.md:12, backend/README.md:4 | Node ≥ 20 | engines node >= 24 |
| app/README.md:6 | „Nothing in this app is real…” | adapter http, build produkcyjny wymaga VITE_API_MODE=http |
| app/README.md:56, app/DEPLOY.md:146, backend/README.md:33, REPORT.v1.md:16 | ścieżki /workspace/smoke/… | katalog smoke/ w repo |
| app/DEPLOY.md:32, :145 | CORS bez credentials i bez x-csrf-token | app.ts:67-69 credentials:true, x-csrf-token |
| smoke/SMOKE.md:45 | backend nie ustawia Set-Cookie | sesja tylko w cookie + CSRF od #51 |
| backend/README.md:55, :79; fakes/fake-mailer.ts:3 | compose nieuruchamiany; tylko FakeMailer | staging/produkcja na QNAP; Resend (runtime.ts:56-62) |
| backend/src/infra/mongo-admin.ts:6 | nieuruchamiane, „brak mongod” | mongod jest w testach, MongoAdminImpl nadal bez testu |
| backend/test/helpers/stripe-dahlia.ts:3 | internal/stripe-real-events.md | katalogu internal/ nie ma w repo |
| qa/contract/vectors/locale.json (description) | backend sprawdzi wektory „once its locale module exists” | backend/test/unit/i18n-format.test.ts już sprawdza |
| UX-PLAN.md:45, :63, :97 | tools/audit.mjs; przypomnienie 3 dni; POST /payments/blik z kodem | app/scripts/audit.mjs; reminderDays [7,3,1]; brak pola kodu BLIK |
| HOSTING-RESEARCH.md:157, :160 | QNAP tylko dev/staging; produkcja po pomiarze RSS i teście odtworzenia | beta na QNAP; backend/README.md:80 – pamięć niezmierzona |
| README.md:36, app/README.md:55 | `npm run shots` | shots.mjs czeka na nieistniejące elementy (:192, :277, :309) |

## Etap 2 – ustalenia

### AUD-194 · średnie · testy · Testy e2e (Playwright, 25 specyfikacji) nie są uruchamiane w CI
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#0`) · Status: potwierdzone
Miejsce: `.github/workflows/ci.yml:20`

```
    name: app (typecheck, lint, vitest)
```

**Scenariusz.** Programista zmienia kreator, powrót ze Stripe albo ekran zawieszenia. Job app robi tylko tsc, eslint i vitest, job contract tylko run.sh; 156 wywołań test() w app/e2e (rozwijanych w macierze języków, motywów i szerokości) nie wykonuje się nigdzie automatycznie. Dowód, że to już boli: na main są trzy grupy czerwonych e2e (a11y.spec.ts:224, header-layout.spec.ts:263, ścieżki /opt/cursor w admin-pricing/plan-screens), których nikt nie zauważył, a paczka stagingu powstaje z każdego commita z zielonym CI (staging-bundle.yml:76).

**Propozycja.** Po naprawie przestarzałych specyfikacji dodać job e2e (npx playwright install --with-deps chromium && npm run e2e) i uczynić go warunkiem paczki stagingu. Szacunek: 1 dzień.

**Test, którego brakuje.** Sam job CI jest testem; dodatkowo test statyczny (jak staging-docs.test.ts) sprawdzający, że ci.yml zawiera krok playwright test.

**Weryfikacja.** ci.yml:19-39: job app robi tylko tsc, lint i vitest. Job backend (41-62) robi npm test, a contract (64-89) uruchamia run.sh. grep 'playwright|e2e' w .github/ nie daje żadnego trafienia, choć app/package.json:19 ma "e2e": "playwright test". W app/e2e jest 25 specyfikacji ze 156 wywołaniami test(). staging-bundle.yml:3 i :84-85 wydaje paczkę po bramce zielonego CI, więc e2e jej nie blokują. Zgłoszone czerwone e2e potwierdziłem osobno w index 7, 8 i 9. Waga średnia, bo to dług procesowy bez bezpośredniej utraty danych.

### AUD-195 · średnie · testy · Kontrakt na żywym backendzie obejmuje 33 ze 168 operacji; ustawienia i kanały alarmów nie są sprawdzane nigdzie end-to-end
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#1`) · Status: potwierdzone-z-korektą
Miejsce: `qa/contract/areas/08-front-adapter.ts:16`

```
  const api = adapter.createHttpApi(API, { storage: st, fetchImpl: recordingFetch(() => label) });
```

**Scenariusz.** Prawdziwy adapter frontu jest sprawdzany na żywym backendzie tylko dla planów, signup, checkout, magic linku, logowania admina i listy klientów. Dla /v1/me/alerts*, push-subscriptions, /v1/alerts/act, locale, country, regionów i 429 nie ma ani jednego nagrania (134 operacje bez przypadku). Gdy backend zmieni nazwę pola w PUT /v1/me/alerts (np. quiet.muteLow) albo jednostkę progu, testy frontu przechodzą na atrapie, testy backendu na bezpośrednich wywołaniach, a brakujący klucz jest po cichu ignorowany (alerts.test.ts:163 pokazuje, że brak muteLow zostawia starą wartość) – rodzic myśli, że wyciszył albo włączył niski cukier w nocy.

**Propozycja.** Dodać obszar 11-alerts.ts przez prawdziwy adapter (ustawienia, odbiorcy, kanały, test alarmu, /alerts/act, push, locale) i bramkę w run.ts, która kończy błędem, gdy operacja z openapi nie ma nagrania i nie jest na jawnej liście wyjątków. Szacunek: 2 dni.

**Test, którego brakuje.** Bramka pokrycia w run.ts porównująca templateOf() nagrań z spec.paths – dziś wypisałaby 135 operacji.

**Weryfikacja.** backend/openapi.yaml ma 168 operacji. Wszystkie wywołania call() w qa/contract/areas dają około 33 różnych szablonów: plans, status, signup, auth, checkout, me, cancel/resume/renew, admin suspend/refund/webhooks. Nie ma żadnego /v1/me/alerts*, push-subscriptions, /alerts/act, locale, country ani regionów. 08-front-adapter.ts używa tylko 11 metod adaptera (getPlans … logout). app/src/api/http.test.ts nie sprawdza ścieżek alarmów, ma tylko przypadek 401 dla /alerts/act. Korekta przykładu: alertsBody w backend/src/services/alerts.ts:299-302 ma .strict(), więc gdy backend zmieni nazwę pola, a front dalej wyśle muteLow, dostanie widoczny błąd 422, a nie cichy zapis. Cicha utrata zachodzi tylko wtedy, gdy front przestanie wysyłać klucz (alerts.test.ts:162-164: brak muteLow zostawia starą wartość) albo czyta pole odpowiedzi pod starą nazwą. Brak pokrycia kontraktowego ścieżki alarmów jest prawdziwy.

### AUD-196 · średnie · testy · Kontrola typów frontu na prawdziwych odpowiedziach (qa/contract npm run typecheck) jest zepsuta i nie ma jej w CI
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#2`) · Status: potwierdzone
Miejsce: `qa/contract/gen-fixtures.ts:9`

```
  [/^GET \/v1\/plans$/, [200], '{ items: PlanDto[] }', (b) => b],
```

**Scenariusz.** GET /v1/plans zwraca {suggestedCurrency, items} (areas/01-public.ts:41, 08-front-adapter.ts:35), więc wygenerowany literał przypisany do { items: PlanDto[] } daje błąd nadmiarowej właściwości w tsc. Zatwierdzony fixtures.generated.ts (2026-10-02) ma kształt planów sprzed migracji 018 (priceMinor, currency, interval, bez tier i prices). README obiecuje „0 błędów”, CI uruchamia tylko run.sh – jedyne sprawdzenie app/src/api/types.ts względem prawdziwych odpowiedzi nie działa i rozjazd MeDto/SubscriptionDto przejdzie niezauważony.

**Propozycja.** Zmienić typ w mapie na PlansCatalogDto, usunąć fixtures.generated.ts i fixtures.meta.json z gita i dodać npm run typecheck po run.sh w jobie contract. Szacunek: 2 h.

**Test, którego brakuje.** Krok CI cd qa/contract && npm run typecheck – dziś czerwony.

**Weryfikacja.** gen-fixtures.ts:9 przypisuje odpowiedź GET /v1/plans do '{ items: PlanDto[] }', a :45 wypisuje ją jako literał obiektowy, więc tsc sprawdza nadmiarowe właściwości. Backend zwraca suggestedCurrency (qa/contract/areas/01-public.ts:41, 08-front-adapter.ts:18-21), a app/src/api/types.ts:319-321 ma osobny typ PlansCatalogDto z suggestedCurrency. Każdy nowy przebieg da więc błąd TS. Zatwierdzony fixtures.generated.ts (ostatni commit 2026-10-02, dfa9e58) ma stary kształt planów (priceMinor/currency/interval, bez tier/prices). qa/contract/README.md:27 obiecuje „0 błędów”, a ci.yml:88-89 uruchamia tylko run.sh, bez npm run typecheck. Częściowo łagodzą to backendowe testy openapi (contract-backend.test.ts) i http.test.ts, ale żaden z nich nie zestawia types.ts z prawdziwymi odpowiedziami.

### AUD-197 · średnie · testy · MongoAdminImpl (użytkownik per tenant, dropDatabase przy purge) nie ma żadnego testu na prawdziwym mongod
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#3`) · Status: potwierdzone
Miejsce: `backend/src/infra/mongo-admin.ts:6`

```
 * Nie była uruchamiana na boxie (brak mongod) – patrz README „Niezweryfikowane”.
```

**Scenariusz.** Izolacja tenantów (rola readWrite tylko na własnej bazie) i nieodwracalne dropTenant (dropUser + dropDatabase przy purge i RODO) są sprawdzane wyłącznie na FakeMongoAdmin (Map w pamięci). Błąd w nazwie bazy/użytkownika, updateUser zostawiający stare role albo drop niewłaściwej bazy przejdzie wszystkie testy, choć zestaw testów już uruchamia prawdziwy mongod 7.0.43 (helpers/mongo-replset.ts). Przy migracji na VPS to pierwsze miejsce, gdzie regresja kasuje cudze dane albo pozwala czytać cudzą bazę.

**Propozycja.** Dodać test integracyjny na MongoMemoryServer z --auth: dwukrotne ensureTenant (idempotencja, zmiana hasła), użytkownik A dostaje Unauthorized na bazie B, dropTenant usuwa tylko swoją bazę i użytkownika. Szacunek: 4 h.

**Test, którego brakuje.** backend/test/integration/mongo-admin.test.ts na mongodb-memory-server z auth.

**Weryfikacja.** grep MongoAdminImpl daje tylko src/runtime.ts i src/infra/mongo-admin.ts, w test/ nie ma żadnego trafienia. Kod (mongo-admin.ts:17-38) wykonuje usersInfo/createUser/updateUser z rolą readWrite oraz dropUser i dropDatabase. Testy używają FakeMongoAdmin. Zestaw testów ma już prawdziwy mongod 7.0.43 (backend/package.json:45-47, test/helpers/mongo-replset.ts), więc test integracyjny jest wykonalny. backend/README.md:77 sam wymienia MongoAdminImpl jako niezweryfikowany. Scenariusz skasowania cudzej bazy jest hipotetyczny, ale to nieodwracalna operacja bez żadnego testu, więc waga średnia jest uzasadniona.

### AUD-198 · średnie · testy · InProcessQueue nie odwzorowuje reguł BullMQ, a BullQueue i startWorker nie są wykonywane w żadnym teście
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#4`) · Status: potwierdzone-z-korektą
Miejsce: `backend/src/queue/in-process.ts:27`

```
  async enqueue<N extends JobName>(name: N, data: JobData[N], o?: { jobId?: string }): Promise<void> {
    if (o?.jobId) {
      if (this.seenIds.has(o.jobId)) return;
```

**Scenariusz.** BullMQ 6 odrzuca jobId z dwukropkiem, chyba że ma dokładnie 3 części (wyjątek dla starych zadań powtarzalnych, oznaczony w bullmq jako do usunięcia); subscriptions.ts:157 używa rec:<id>:<wersja> i działa tylko dzięki temu wyjątkowi. InProcessQueue przyjmuje każdy jobId, deduplikuje na zawsze (seenIds), ignoruje opóźnienie i backoff, a BullMQ deduplikuje tylko póki zadanie jest przechowywane (24 h / 14 dni). Po aktualizacji BullMQ enqueue rekoncyliacji po płatności zacznie rzucać na produkcji, a ponad 1 200 testów integracyjnych dalej będzie zielonych.

**Propozycja.** Dodać do InProcessQueue walidację jobId jak w BullMQ i jeden test BullQueue + startWorker na prawdziwym Redisie (service container w CI) dla webhook.process i instance.reconcile. Szacunek: 1 dzień.

**Test, którego brakuje.** Test jednostkowy: enqueue z jobId 'a:b' rzuca; test integracyjny na Redisie przetwarzający zadanie przez startWorker.

**Weryfikacja.** in-process.ts:27-33 deduplikuje jobId na zawsze (seenIds nigdy nie jest czyszczone) i ignoruje delayMs, który port przyjmuje (ports.ts:240). BullQueue (queue/bullmq.ts:7-26) ma removeOnComplete age 24 h i removeOnFail 14 dni, a startWorker z bullmq.ts:28 nie jest wywoływany w żadnym teście. pass4.test.ts:186 testuje tylko InProcessQueue.startWorker, a grep 'BullQueue|queue/bull' w test/ jest pusty. subscriptions.ts:157 używa jobId `rec:${id}:${version}`. Korekta: regułę BullMQ o dwukropku w jobId (wyjątek dla 3 części) znam z kodu bullmq, ale nie da się jej tu sprawdzić, bo w repo nie ma node_modules, a lock ma bullmq 6.3.11. Skutek „po aktualizacji zacznie rzucać” jest więc hipotezą. Udowodniony rdzeń: produkcyjna kolejka nie ma żadnego testu, a atrapa ma inną semantykę deduplikacji i opóźnień.

### AUD-199 · średnie · dług projektowy · Całe e2e weryfikuje 8-tysięczną atrapę backendu w przeglądarce, która dubluje reguły serwera
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#6`) · Status: potwierdzone-z-korektą
Miejsce: `app/playwright.config.ts:20`

```
    // E2E runs against the production build with the in-memory mock API and fast provisioning.
```

**Scenariusz.** app/src/api/mock (8 128 linii) powiela retencję 60+14 dni (seed.ts:16 RETENTION_DAYS = 74), anty-replay TOTP, reguły walut i metod, idempotencję. Gdy backend zmieni retencję albo kod błędu, e2e session-contract.spec.ts:6 nadal oczekuje „69 days” i przechodzi; 10 specyfikacji zmienia wprost bazę atrapy w sessionStorage. Żaden test w przeglądarce nie rozmawia z prawdziwym backendem (real-api-no-banners odpowiada przez page.route).

**Propozycja.** Dodać projekt Playwright „real-backend” (smoke/launcher.ts + build http) z kilkoma ścieżkami: rejestracja→checkout→powrót, zawieszenie→płatność, logowanie admina, zapis ustawień alarmu. Szacunek: 2 dni.

**Test, którego brakuje.** Projekt real-backend w playwright.config.ts uruchamiany w jobie contract.

**Weryfikacja.** playwright.config.ts:20-21: build --mode e2e na atrapie (.env.e2e VITE_API_MODE=mock). seed.ts:16 ma RETENTION_DAYS = 74, a session-contract.spec.ts:6-12 oczekuje '69 days', czyli wartości z atrapy, nie z backendu. real-api-no-banners.spec.ts:45 odpowiada przez page.route, więc żaden test przeglądarkowy nie rozmawia z prawdziwym backendem. Korekta liczb: src/api/mock ma 8128 linii z testami i 7740 bez nich. gh-mock-db pojawia się w 8 specyfikacjach i w helpers.ts, nie w 10. Teza o dublowaniu reguł serwera w atrapie bez wspólnego testu stoi.

### AUD-411 · niskie · testy · Kopie i odtwarzanie testowane tylko na stubach restic, pg_dump/pg_restore i mongodump/mongorestore
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#5`) · Status: potwierdzone-z-korektą · Waga zgłoszona: średnie
Miejsce: `backend/test/helpers/backup-container.ts:40`

```
export function writeStubs(dir: string) {
```

**Scenariusz.** Wszystkie testy kopii i ćwiczenia odtworzenia (container-backup, container-offsite, container-drill, restore-drill-crypto) podstawiają skrypty bash udające restic, pg_restore, mongorestore, rclone i psql (drill-container.ts dokłada initdb, mongod, mongosh). Zmiana flag restic albo opcji pg_restore w skryptach przejdzie testy; pierwsze prawdziwe odtworzenie odbywa się w dniu awarii. To ostatnia linia obrony przed utratą danych klientów.

**Propozycja.** Dodać ręczny/nocny workflow z prawdziwym restic, Postgresem i mongod (kontenery), który robi kopię danych syntetycznych i odtwarza ją skryptem restore-drill. Szacunek: 1–2 dni.

**Test, którego brakuje.** Workflow restore-drill-real porównujący liczby wierszy i dokumentów po odtworzeniu.

**Weryfikacja.** Prawdą jest, że testy (backup-container.ts:40 i dalej, drill-container.ts:214-247, qa70-backup.test.ts:29, container-*.test.ts) podstawiają bashowe atrapy restic, pg_dump, mongod i mongosh. Teza „pierwsze prawdziwe odtworzenie odbywa się w dniu awarii” jest jednak fałszywa. backend/ops/backup/README.md:5, :200 i :245-256 opisują produkcyjny kontener glucohost-drill (cotygodniowy test odtworzenia z Drive na prawdziwym restic/Postgresie/Mongo, wdrażany krokiem deploy/release/10-drill.sh). Do tego dochodzą wskaźnik disasterRecovery.ready w panelu (drill ok i nie starszy niż 8 dni), alarm healthchecks po 8 dniach bez drilla i kwartalna próba ręczna (§15). Regresja flag zostanie więc wykryta po wdrożeniu, choć nie przed nim. Waga obniżona do niskiej.

### AUD-412 · niskie · testy · a11y.spec.ts oczekuje banera podglądu na ekranach Dyżurów i Udostępniania, które są już prawdziwe
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#7`) · Status: potwierdzone
Miejsce: `app/e2e/a11y.spec.ts:224`

```
  for (const screen of ['shifts', 'share', 'integrations']) {
```

**Scenariusz.** router.tsx:146-147 kieruje /dashboard/shifts i /dashboard/share do ShiftsPage i SharePage; PREVIEW_SCREENS (previews/screens.tsx) ma tylko integrations, a preview-banner jest tylko w PreviewPage.tsx:38. Cztery testy (2 ekrany × 2 motywy) padają na expect(preview-banner), więc dostępność prawdziwych ekranów Dyżurów i Udostępniania nie jest sprawdzana wcale.

**Propozycja.** Zostawić w tej pętli tylko integrations, a shifts i share dodać do bloku ekranów na prawdziwych danych z ich własnym testid. Szacunek: 1 h.

**Test, którego brakuje.** Poprawiona specyfikacja uruchamiana w jobie e2e.

**Weryfikacja.** router.tsx:146-147 kieruje dashboard/shifts i dashboard/share do ShiftsPage i SharePage (przez ScreenGate). PREVIEW_SCREENS w previews/screens.tsx:25-27 ma tylko integrations. data-testid="preview-banner" występuje w app/src wyłącznie w PreviewPage.tsx:38. a11y.spec.ts:232 oczekuje preview-banner, więc dla shifts i share 4 testy (2 ekrany × 2 motywy) padają na tej asercji, zanim dojdą do skanu axe.

### AUD-413 · niskie · testy · Test „most popular” szuka nagłówka jako rodzeństwa znacznika, a w kodzie nim nie jest
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#8`) · Status: potwierdzone
Miejsce: `app/e2e/header-layout.spec.ts:263`

```
        const h = (await tag.locator('xpath=following-sibling::h3').boundingBox())!;
```

**Scenariusz.** PlanCards.tsx:146-153: span.absolute jest pierwszym dzieckiem <article>, a h3 leży w następnym div, więc following-sibling::h3 nie istnieje i boundingBox czeka do limitu 45 s. Test zawsze pada, a regresja, której pilnował (znacznik zasłania nazwę planu), nie jest pilnowana.

**Propozycja.** Szukać nagłówka przez ancestor::article//h3 albo dodać data-testid do znacznika i nagłówka. Szacunek: 30 min.

**Test, którego brakuje.** Poprawiona specyfikacja w jobie e2e.

**Weryfikacja.** /pricing renderuje Landing → PricingSection → PlanCards. W PlanCards.tsx:144-153 span.absolute jest pierwszym dzieckiem <article>, a h3 leży wewnątrz następnego <div> (div.flex > div.min-w-0 > h3). following-sibling::h3 nie istnieje, więc boundingBox() czeka na element do limitu testu (playwright.config.ts:11, 45 s). Test zawsze pada, a regresja „znacznik zasłania nazwę planu” nie jest pilnowana.

### AUD-414 · niskie · testy · Dwie specyfikacje e2e zapisują zrzuty do /opt/cursor/artifacts
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#9`) · Status: potwierdzone-z-korektą
Miejsce: `app/e2e/admin-pricing.spec.ts:3`

```
const SHOTS = '/opt/cursor/artifacts';
```

**Scenariusz.** page.screenshot tworzy katalogi nadrzędne (mkdirIfNeeded w playwright-core), więc na laptopie dewelopera i na runnerze GitHub (bez roota) mkdir /opt/cursor kończy się EACCES. Padają 8 testów admin-pricing i 9 testów plan-screens.spec.ts:4, choć układ strony jest poprawny – pozostałość środowiska agenta.

**Propozycja.** Zapisywać zrzuty tylko przy ustawionym E2E_SHOTS (jak modes.spec.ts:11) albo do test.info().outputPath(). Szacunek: 30 min.

**Test, którego brakuje.** Uruchomienie npm run e2e jako zwykły użytkownik w jobie CI.

**Weryfikacja.** admin-pricing.spec.ts:3 i :65-72: 8 testów robi page.screenshot do /opt/cursor/artifacts, co bez uprawnień do /opt kończy się EACCES. plan-screens.spec.ts:4 i :25-27 robi mkdir(OUT) w beforeAll describe, więc padają wszystkie testy tego describe: 8 testów macierzy (:29-32) plus testy z :50 i :75. To 10, a nie 9. modes.spec.ts:11 pokazuje poprawny wzorzec z E2E_SHOTS. Rdzeń ustalenia stoi.

### AUD-415 · niskie · testy · wizard.spec.ts ma ten sam wyścig „Confirming your payment”, który naprawiono tylko w dashboard.spec
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#10`) · Status: potwierdzone
Miejsce: `app/e2e/wizard.spec.ts:43`

```
    await expect(page.getByTestId('confirming')).toContainText('Confirming your payment');
```

**Scenariusz.** Atrapa „webhooka” przychodzi 600 ms po płatności (.env.e2e VITE_MOCK_CONFIRM_MS=600), a ekran potwierdzenia pojawia się po fallbacku Suspense po pełnym przeładowaniu. Commit 8fdb4b5 zmierzył dla tego wzorca 2/40 porażek w dashboard.spec i dodał confirm-hold; wizard.spec.ts:42-44 i dashboard.spec.ts:78-84 (?mock=confirming) dalej się ścigają, więc po włączeniu e2e w CI dadzą losowe czerwone przebiegi.

**Propozycja.** Dodać confirm-hold do scenariusza i zdejmować blokadę w bazie atrapy jak w dashboard.spec.ts:66-71. Szacunek: 1 h.

**Test, którego brakuje.** Powtórzenie specyfikacji 40× (--repeat-each=40) bez porażki.

**Weryfikacja.** MockCheckout.tsx:28-29 robi pełny redirect (redirect.to). mockApi.ts:398-409 ustawia confirmAt = now + confirmMs przy pierwszym settleDue po powrocie, a .env.e2e ma VITE_MOCK_CONFIRM_MS=600. Opis commita 8fdb4b5 mierzy dokładnie ten wyścig (ekran odsłaniany po ok. 300 ms po fallbacku Suspense, 2/40 porażek) i naprawia go confirm-holdem tylko w jednym teście dashboard.spec (:55-71). wizard.spec.ts:42-43 i dashboard.spec.ts:78-80 (?mock=confirming bez confirm-hold) dalej asertują ekran przejściowy bez blokady.

### AUD-416 · niskie · testy · Kontrola wycieków w logach (obszar 09) sprawdza log, do którego usługi niczego nie piszą
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#11`) · Status: potwierdzone
Miejsce: `smoke/launcher.ts:75`

```
  log: { info() {}, warn() {}, error() {} }, sleep: async () => {},
```

**Scenariusz.** 09-leaks.ts sprawdza brak e-maili, progów glikemii i tokenów w launcher.out.log, ale ctx.log (webhooki, alarmy, provisioning, outbox) jest tu pusty – sprawdzany jest tylko access log Fastify. Usługa logująca token magic linku albo adres e-mail przejdzie test; dodatkowo błędy aplikacji w trakcie przebiegu contract w CI nie trafiają do żadnego logu (REPORT.v1.md sam to nazywa „słabym dowodem”).

**Propozycja.** Dać launcherowi prawdziwy logger runtime z redakcją (createConsoleLogger) zapisujący do pliku i skanować ten plik w 09-leaks. Szacunek: 2 h.

**Test, którego brakuje.** Przypadek w 09-leaks, który celowo loguje znacznik przez ctx.log.info i oczekuje go w pliku (dowód, że skan działa).

**Weryfikacja.** smoke/launcher.ts:75 daje ctx.log jako puste funkcje, więc logi usług (webhooki, alarmy, outbox, provisioning) nigdzie nie trafiają. qa/contract/areas/09-leaks.ts:5-6 sam to przyznaje („launcher ma log {info(){},…} wyciszony”) i skanuje tylko launcher.out.log (stdout, run.sh:13). Usługa logująca e-mail albo token przez ctx.log przejdzie test.

### AUD-201 · niskie · bezpieczeństwo · Test przycisków Telegrama utrwala logowanie imienia opiekuna i chat_id przy każdym naciśnięciu
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#12`) · Status: potwierdzone
Miejsce: `backend/test/integration/telegram-buttons.test.ts:582`

```
      { user: 'Kamil', chatId: '111', alertId: logId, action: 'ack', result: 'ok', reason: 'acked', via: 'telegram' },
```

**Scenariusz.** alerts.ts:1492 (logPress) loguje nazwę wyświetlaną z Telegrama i chat_id członka rodziny pacjenta przy każdym przycisku, a test wymaga dokładnie tych pól. Logi żyją poza retencją alert_log (90 dni) i poza anonimizacją konta (eraseAccount), więc identyfikatory osób zostają po usunięciu konta; próba usunięcia ich z logu wygląda w testach jak regresja.

**Propozycja.** Logować recipientId (UUID) zamiast imienia i chat_id, a w teście sprawdzać brak pól user i chatId. Szacunek: 1 h.

**Test, którego brakuje.** Ten sam test z oczekiwaniem, że JSON logu nie zawiera 'Kamil' ani '111'.

**Weryfikacja.** alerts.ts:1491-1493 (logPress) loguje ctx.log.info z user (nazwa wyświetlana Telegrama) i chatId przy każdym naciśnięciu (wywołania :1732, :1738, :1752, :1764). SENSITIVE_KEY w api/logging.ts:13 nie obejmuje kluczy user ani chatId, więc redakcja ich nie usuwa. Test w :578-588 wymaga dokładnie tych pól. To dane osobowe członka rodziny w logach poza retencją bazy. Waga niska.

### AUD-417 · niskie · dokumentacja sprzeczna z kodem · Skrypty smoke przeglądarkowego i SMOKE.md opisują sesję Bearer, której już nie ma
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#13`) · Status: potwierdzone
Miejsce: `smoke/SMOKE.md:45`

```
- Cookie zamiast Bearer: backend nie ustawia `Set-Cookie`, CORS bez `credentials`/CSRF (otwarte).
```

**Scenariusz.** Od #51 (0200cf2) sesja jest tylko w cookie gh_session z CSRF, front usunął VITE_AUTH_MODE (DEPLOY.md:38) i tylko kasuje stary gh-session-token (http.ts:127). front-smoke2.mjs:38 i :77 oraz front-smoke3.mjs:90 szukają tokenu w storage, a SMOKE.md każe budować z VITE_AUTH_MODE=bearer – skrypty nie przejdą, a app/README.md:56 i DEPLOY.md:146 dalej odsyłają do /workspace/smoke/SMOKE.md.

**Propozycja.** Usunąć front-smoke*.mjs, dbg.mjs i adm.py, przepisać SMOKE.md na krótki opis launcher.ts (używanego przez qa/contract) i poprawić odnośniki. Szacunek: 2 h.

**Test, którego brakuje.** Test statyczny: brak „/workspace/” i „VITE_AUTH_MODE” w dokumentach repo.

**Weryfikacja.** SMOKE.md:1, :8 i :45 opisują front w trybie VITE_AUTH_MODE=bearer i brak cookie. Według app/DEPLOY.md:38 VITE_AUTH_MODE nie istnieje, a http.ts:126-127 ma tylko LEGACY_TOKEN_KEY „never written again”. front-smoke2.mjs:38 i :77 oraz front-smoke3.mjs:90 szukają tokenu w local/sessionStorage, więc nie przejdą. app/README.md:56 i app/DEPLOY.md:146 odsyłają do /workspace/smoke/SMOKE.md (ścieżka sandboxa).

### AUD-418 · niskie · dokumentacja sprzeczna z kodem · app/DEPLOY.md opisuje CORS bez credentials i bez X-CSRF-Token, a kontrola po wdrożeniu tego nie sprawdza
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#14`) · Status: potwierdzone
Miejsce: `app/DEPLOY.md:32`

```
| `CORS_ORIGIN` | `https://app.example.com` (dokładny origin; przy proxy tego samego originu CORS nie jest potrzebny) | backend zezwala tylko na nagłówki `content-type, authorization, idempotency-key`, bez `credentials` |
```

**Scenariusz.** backend/src/api/app.ts:67-69 ma credentials: true i x-csrf-token na liście nagłówków (sprzeczne też z DEPLOY.md:38). Kontrola z DEPLOY.md:145 wysyła preflight tylko z content-type, authorization, idempotency-key i nie sprawdza Access-Control-Allow-Credentials. Przy migracji na VPS proxy, które zdejmuje te nagłówki, przejdzie udokumentowaną kontrolę, a każdy POST z app.<domena> do api.<domena> padnie na CORS.

**Propozycja.** Poprawić wiersz tabeli i dodać do polecenia curl x-csrf-token oraz sprawdzenie access-control-allow-credentials: true. Szacunek: 30 min.

**Test, którego brakuje.** Test statyczny (jak traefik-only-config.test.ts:398) wymagający x-csrf-token w przykładzie preflightu w DEPLOY.md.

**Weryfikacja.** backend/src/api/app.ts:66-69 ma credentials: true i x-csrf-token w allowedHeaders. Ten sam plik w DEPLOY.md:38 mówi o „CORS z credentials”, więc dokument jest wewnętrznie sprzeczny. Polecenie kontrolne w DEPLOY.md:145 wysyła preflight tylko z content-type, authorization i idempotency-key i nie sprawdza Access-Control-Allow-Credentials. Scenariusz proxy zdejmującego nagłówki jest hipotetyczny, a sprzeczność dokumentacji jest prawdziwa.

### AUD-216 · niskie · dokumentacja sprzeczna z kodem · app/README.md twierdzi, że w aplikacji nic nie jest prawdziwe
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#15`) · Status: potwierdzone
Miejsce: `app/README.md:6`

```
**Nothing in this app is real**: payments, e-mails and the backend are mocks, prices are test prices, legal texts are drafts.
```

**Scenariusz.** Front ma adapter http (src/api/http.ts), build produkcyjny wymaga VITE_API_MODE=http (buildGuard), produkcja korzysta z prawdziwego Stripe i Resend. Nowa osoba bierze aplikację za demo na atrapie; ten sam plik w linii 56 odsyła do /workspace/smoke/SMOKE.md (ścieżka sandboxa agenta).

**Propozycja.** Zastąpić zdaniem o dwóch trybach (mock do pracy nad UI, http na produkcji) i poprawić ścieżkę na smoke/SMOKE.md. Szacunek: 15 min.

**Test, którego brakuje.** nie da się testem – przegląd dokumentacji przy zmianie trybu sesji/adaptera.

**Weryfikacja.** app/README.md:6 twierdzi, że nic nie jest prawdziwe. Ten sam plik w :50-53 opisuje build produkcyjny z VITE_API_MODE=http i buildGuard (src/lib/buildGuard.ts istnieje), a backend/src/runtime.ts:56-62 wysyła pocztę przez Resend i płatności przez StripePaymentProvider. Linia 56 odsyła do /workspace/smoke/SMOKE.md.

### AUD-419 · niskie · dokumentacja sprzeczna z kodem · backend/README.md: nieaktualne Node, poczta i stan uruchomienia stosu
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#16`) · Status: potwierdzone
Miejsce: `backend/README.md:79`

```
- Poczta: tylko `FakeMailer`; brak produkcyjnego wysyłania.
```

**Scenariusz.** runtime.ts:56-62 wysyła przez Resend przy RESEND_API_KEY (infra/resend-mailer.ts, resend-mailer.test.ts); linia 4 podaje Node ≥ 20 przy engines >= 24 i Vitest 5; linia 55 mówi, że docker-compose nigdy nie był uruchamiany, a staging/produkcja działa na QNAP; fakes/fake-mailer.ts:3 nazywa FakeMailer „jedyną implementacją”. Osoba stawiająca VPS z README nie dowie się, że bez RESEND_API_KEY e-maile alarmów nie wychodzą.

**Propozycja.** Zaktualizować nagłówek (Node 24), sekcję „Czego nie zweryfikowano” (Resend, produkcja na QNAP) i komentarz w fake-mailer.ts, z datą stanu. Szacunek: 1 h.

**Test, którego brakuje.** Test statyczny porównujący wersję Node w README z engines w package.json.

**Weryfikacja.** backend/README.md:79 jest sprzeczne z runtime.ts:56-62 (mailerFromConfig: RESEND_API_KEY daje Resend). Linia 4 podaje Node ≥ 20, a backend/package.json:7-8 ma engines >=24. fakes/fake-mailer.ts:3 dalej nazywa FakeMailer „jedyną implementacją”. Łagodzi to ostrzeżenie w runtime.ts:57 („RESEND_API_KEY not set: e-mails are NOT sent”) w logu startu, więc waga pozostaje niska. Twierdzenia o QNAP nie weryfikowałem; nie jest potrzebne do werdyktu.

### AUD-420 · niskie · dokumentacja sprzeczna z kodem · Oczekiwana liczba przypadków kontraktu i wymagana wersja Node w README są nieaktualne
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#17`) · Status: potwierdzone
Miejsce: `README.md:33`

```
qa/contract/run.sh        # oczekiwane: "== 288/288 przypadków"
```

**Scenariusz.** Zatwierdzony qa/contract/REPORT.md (2026-10-03) ma 296 przypadków, a obszary zmieniały się później (82801d7); qa/contract/README.md:25 powtarza 288, a :12 podaje Node ≥ 20 (testowane na 20.19). Osoba porównująca lokalny przebieg z README nie wie, czy przypadki zginęły; REPORT.md jest artefaktem CI, a leży w gicie i zmienia się po każdym lokalnym przebiegu.

**Propozycja.** Zamiast liczby podać warunek „0 nie przeszło”, Node 24, a REPORT.md dopisać do .gitignore (artefakt jobu contract). Szacunek: 15 min.

**Test, którego brakuje.** nie da się testem – liczba zależy od obszarów; wystarczy warunek zamiast liczby.

**Weryfikacja.** README.md:33 i qa/contract/README.md:25 podają 288, a zatwierdzony qa/contract/REPORT.md:3-5 (2026-10-03) ma „Przypadków: 296”. Obszary zmieniano później (82801d7 z 2026-10-05, 967bcce). qa/contract/README.md:12 podaje Node ≥ 20 (testowane na 20.19), przy CI z NODE_VERSION 24 (ci.yml:16). REPORT.md jest śledzony w gicie, a .gitignore wyklucza tylko REPORT.partial.md.

### AUD-421 · niskie · testy · app/scripts/shots.mjs czeka na elementy, których nie ma na wskazanych trasach
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#18`) · Status: potwierdzone
Miejsce: `app/scripts/shots.mjs:192`

```
    else await page.locator('[data-testid=instance-badge]').waitFor();
```

**Scenariusz.** /dashboard to teraz StartPage (router.tsx:132), instance-badge jest tylko w Dashboard.tsx:437 (/dashboard/people); linie 277 i 309 czekają na refunds i customers na /admin, które są na /admin/payments i /admin/clients. npm run shots (README.md:36, app/README.md:55) kończy się błędem po 30 s.

**Propozycja.** Zmienić trasy na /dashboard/people, /admin/payments i /admin/clients albo usunąć skrypt. Szacunek: 1 h.

**Test, którego brakuje.** Test statyczny: każdy data-testid z app/scripts istnieje w app/src (taki sam skan jak dla e2e).

**Weryfikacja.** shots.mjs:190-192 otwiera /dashboard?mock=… i czeka na instance-badge (albo dash-empty). router.tsx:132 kieruje dashboard do StartPage, a instance-badge i dash-empty istnieją tylko w Dashboard.tsx:437 i :200, który jest pod dashboard/people (router.tsx:150). Linie 276-277 i 308-309 czekają na data-testid refunds i customers na /admin (overview), a te są w console/Payments.tsx:164 i console/Clients.tsx:93, czyli pod /admin/payments i /admin/clients. Drobna korekta: skrypt wymienia app/README.md:19, nie :55.

### AUD-422 · niskie · duplikacja · Zdublowane pomocniki testów: makeAdmin ×16, trial() ×17, setReadings ×8, downStatements ×6
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#19`) · Status: potwierdzone
Miejsce: `backend/test/integration/alert-delivery.test.ts:43`

```
const setReadings = (hh: Harness, instanceId: string, values: number[]) => {
```

**Scenariusz.** setReadings zapisuje wprost wewnętrzny JSON glucose_snapshots w 8 plikach, makeAdmin (logowanie admina z TOTP) jest w 16 plikach, trial() w 17. Zmiana formatu migawki albo wymagań logowania admina (np. panel_role) wymaga 8–17 identycznych poprawek, a kopie już się różnią parametrami.

**Propozycja.** Przenieść do backend/test/helpers (alerts.ts, admin.ts, orders.ts) i importować. Szacunek: 4 h.

**Test, którego brakuje.** nie da się testem – refaktoryzacja; ewentualnie lint zakazujący ponownej definicji tych nazw w test/integration.

**Weryfikacja.** grep definicji w backend/test: makeAdmin w 16 plikach, trial w 20, setReadings w 8, downStatements w 6. alert-delivery.test.ts:43-46 zapisuje wprost jsonb glucose_snapshots.data. Duplikacja jest prawdziwa, a jej skutkiem jest tylko koszt utrzymania.

### AUD-423 · niskie · testy · Test „strefy czasowe” w lifecycle.test.ts nie może się nie udać
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#20`) · Status: potwierdzone
Miejsce: `backend/test/integration/lifecycle.test.ts:423`

```
    for (const tz of ['Pacific/Kiritimati', 'America/Los_Angeles', 'Europe/Warsaw']) {
      await h.ctx.db.query('UPDATE accounts SET timezone=$2 WHERE id=$1', [o.accountId, tz]);
```

**Scenariusz.** grace_until jest liczone raz, przed pętlą; pętla tylko zmienia accounts.timezone i czyta ten sam wiersz subskrypcji, więc asercja zawsze przechodzi. Teza z nazwy testu (konto w Kiritimati i w Los Angeles dostaje te same terminy UTC) nie jest sprawdzana.

**Propozycja.** Dla każdej strefy utworzyć osobne konto przed tickiem schedulera i porównać grace_until po runSchedulerTick. Szacunek: 1 h.

**Test, którego brakuje.** Poprawiony test, który pada po celowym użyciu strefy konta w markOverdue.

**Weryfikacja.** lifecycle.test.ts:419-422 liczy grace_until jednym runSchedulerTick przed pętlą. Pętla w :423-427 tylko zmienia accounts.timezone i ponownie czyta ten sam wiersz subskrypcji bez żadnego ticka, więc asercja jest tautologią. Teza z nazwy testu (te same terminy UTC dla Kiritimati i LA) nie jest sprawdzana.

### AUD-225 · niskie · testy · Harness domyślnie włącza sesję Bearer, której produkcja nie ma
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#21`) · Status: potwierdzone
Miejsce: `backend/test/helpers/harness.ts:94`

```
    SESSION_BEARER_ENABLED: 'true',
```

**Scenariusz.** Produkcja ma SESSION_BEARER_ENABLED=false (config.ts:268), a Bearer pomija CSRF (session.ts:86). Ok. 1 258 testów integracyjnych uwierzytelnia się Bearerem; ścieżkę cookie + CSRF sprawdzają session-csrf.test.ts i jeden test w instance-removal. Trasa zarejestrowana poza wspólnym rozwiązywaniem sesji byłaby testowana tylko w trybie, którego nie ma na produkcji.

**Propozycja.** Dodać do harnessu tryb cookie (słoik cookie + X-CSRF-Token w h.api) i przełączyć na niego testy tras mutujących. Szacunek: 1 dzień.

**Test, którego brakuje.** Parametryzowany test przechodzący po wszystkich mutujących operacjach openapi z cookie bez CSRF (oczekiwane 403) i z CSRF.

**Weryfikacja.** harness.ts:93-94 domyślnie włącza Bearer, a config.ts:268 ma domyślnie false. session.ts:86 przy Bearerze pomija CSRF (CSRF sprawdza :96-97 tylko dla cookie). Ścieżkę cookie+CSRF sprawdza session-csrf.test.ts i kilka plików (admin-host-backups, logging, pass4, instance-removal). Test :390 sprawdza deklaracje w openapi, ale nie zachowanie każdej mutującej trasy w trybie cookie. Ryzyko dotyczy tylko trasy z własnym uwierzytelnieniem poza resolvePrincipal, więc waga niska.

### AUD-424 · niskie · dług projektowy · adapter-entry.ts eksportuje nieistniejący TOKEN_KEY
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#22`) · Status: potwierdzone
Miejsce: `qa/contract/adapter-entry.ts:2`

```
export { createHttpApi, TOKEN_KEY } from '../../app/src/api/http';
```

**Scenariusz.** http.ts eksportuje tylko LEGACY_TOKEN_KEY (http.ts:127); esbuild traktuje brakujący eksport z pliku TS jako możliwy typ i po cichu daje undefined. To pozostałość ery Bearer: nowy obszar, który go użyje, dostanie undefined zamiast błędu budowania.

**Propozycja.** Usunąć TOKEN_KEY z eksportu. Szacunek: 5 min.

**Test, którego brakuje.** tsc --noEmit na adapter-entry.ts w jobie contract wykryłby brak eksportu.

**Weryfikacja.** app/src/api/http.ts eksportuje LEGACY_TOKEN_KEY (:127) i createHttpApi (:184), a TOKEN_KEY nie istnieje. build-adapter.mjs buduje esbuildem bez tsc, a esbuild przy plikach TS nie zgłasza błędu brakującego eksportu, bo zakłada, że może to być typ. grep TOKEN_KEY w qa/contract daje tylko tę linię, więc dziś nikt go nie używa. Martwy eksport.

### AUD-425 · niskie · dokumentacja sprzeczna z kodem · UX-PLAN.md opisuje API i przepływy, których nie ma, bez oznaczenia jako archiwalny
Obszar: F-TESTS-DOCS (`F-TESTS-DOCS#23`) · Status: potwierdzone
Miejsce: `UX-PLAN.md:97`

```
| `POST /payments/blik` | kod BLIK 6 cyfr → potwierdzenie (lub przez Payment Element) |
```

**Scenariusz.** Sekcja 7 „Wymagania dla backendu” wymienia /auth/register, /orders, /capacity, /subdomains/check i płatność kodem BLIK, a aplikacja nie ma pola kodu BLIK (app/README.md:46); linia 45 wskazuje tools/audit.mjs (jest app/scripts/audit.mjs), linia 63 przypomnienie 3 dni przed (reminderDays [7,3,1]). Dokument z nagłówkiem „wymagania backendu” jest łatwo brany za specyfikację.

**Propozycja.** Dodać na górze dopisek „stan na 2026-09-30, archiwalne; aktualny kontrakt: backend/openapi.yaml”. Szacunek: 10 min.

**Test, którego brakuje.** nie da się testem – dokument planistyczny.

**Weryfikacja.** UX-PLAN.md:88-100 (sekcja 7 „Wymagania dla backendu”) wymienia /auth/register, /capacity, /subdomains/check, /orders i /payments/blik, których grep nie znajduje w backend/openapi.yaml. app/README.md:46 mówi, że w aplikacji nie ma pola kodu BLIK. UX-PLAN.md:45 wskazuje tools/audit.mjs, którego nie ma (jest app/scripts/audit.mjs), a :63 opisuje przypomnienie 3 dni przed, przy reminderDays [7,3,1]. Nagłówek dokumentu nie oznacza go jako archiwalnego.

## Etap 2a – niezawodność w produkcji

| Punkt | Ocena | Dowód |
|---|---|---|
| 1 | częściowo | Testy backendu łapią błędy puli (backend/test/helpers/harness.ts:100) i mają limity (backend/vitest.config.ts:6-7), Playwright ma timeouty (app/playwright.config.ts:11-12). Narzędzia mają luki: qa/contract/run.sh:4 tylko set -u, fetch bez limitu czasu (qa/contract/lib.ts:253), async handler serwera kontrolnego bez try (smoke/launcher.ts:117-121; throw z :101 = unhandled rejection), puste .catch w smoke/front-smoke2.mjs:26. |
| 2 | spełnione | Idempotencja jest sprawdzana zachowaniowo na prawdziwym Postgresie: 20 równoległych dostaw webhooka i 8 workerów (backend/test/integration/webhooks.test.ts:57-82), wznowienie sagi po awarii w każdym kroku (provisioning.test.ts:140-158), jednokrotna wysyłka alarmu przy trzech przebiegach (alert-delivery.test.ts:240-257), powtórka Idempotency-Key (qa/contract/areas/02-customers.ts:33-36). |
| 3 | częściowo | Rollback sagi i odporność na utratę enqueue po commicie są testowane (provisioning.test.ts:67-122, webhooks.test.ts:95-115), ale wyłącznie na atrapach Dockera i Mongo (backend/src/fakes/fake-runtime.ts:14, fake-mongo.ts:17); MongoAdminImpl i DockerContainerRuntime bez testu na prawdziwej zależności (backend/src/infra/mongo-admin.ts:6). |
| 4 | częściowo | Wyścigi na blokadach Postgresa są testowane realnie (backend/test/integration/telegram-buttons.test.ts:223-260, lifecycle.test.ts:219-227, alert-channels-qa.test.ts:510-560), ale kolejka w testach to InProcessQueue (backend/src/queue/in-process.ts:40) – współbieżność workerów BullMQ i wielu replik z Redisem nie jest sprawdzana. |
| 5 | spełnione | Walidacja i limity wejścia: 422 dla progów i jednostek (qa/contract/areas/03-instance-settings.ts:13-27), SSRF i długości kluczy push (backend/test/integration/push-subscriptions.test.ts:109), schematy z nieznanymi kluczami (contract-backend.test.ts:314), Ajv na żądaniach w kontrakcie (qa/contract/lib.ts:227-234). |
| 6 | częściowo | Backend ma FakeClock (backend/test/helpers/harness.ts:101), testy DST i stref (telegram-buttons.test.ts:191, lifecycle.test.ts:404-413), ale test stref w lifecycle.test.ts:423 jest tautologią, kilka testów opiera się na czasie ściennym (glucose-stream.test.ts:77, alert-delivery.test.ts:281), a e2e używa Date.now() i opóźnień atrapy (app/e2e/wizard.spec.ts:43). |
| 7 | częściowo | Harness sprząta pulę, katalog i bazę (backend/test/helpers/harness.ts:143-155), global-setup zatrzymuje Postgresa (global-setup.ts:52-57); app/e2e/instance-host-suffix.spec.ts:45-47 zostawia dwa katalogi mkdtemp po każdym przebiegu, a skrypty app/scripts polegają na istniejącym dist. |
| 8 | częściowo | run.sh startuje i zabija grupę procesów launchera (qa/contract/run.sh:9-17), launcher obsługuje SIGINT/SIGTERM (smoke/launcher.ts:134); gotowość launchera to tylko grep „SMOKE READY” z limitem 40 s, a spec real-api-no-banners zabija preview bez czekania (app/e2e/real-api-no-banners.spec.ts:35-38). |
| 9 | częściowo | Są testy redakcji logów i heartbeatu pętli (backend/test/integration/logging.test.ts:20-142, orchestrator-loops.test.ts:170), ale kontrola wycieków w kontrakcie dotyczy wyciszonego loggera (smoke/launcher.ts:75, qa/contract/areas/09-leaks.ts:9-19), a test utrwala logowanie imienia i chat_id (backend/test/integration/telegram-buttons.test.ts:579-587). |
| 10 | częściowo | Izolacja kont i CSRF są testowane (instance-removal.test.ts:47-51, alerts.test.ts:225, payment-invoice-links.test.ts:94, session-csrf.test.ts:122-145), lecz większość testów działa w trybie Bearer (backend/test/helpers/harness.ts:94), izolacja tenantów Mongo nie ma testu (backend/src/infra/mongo-admin.ts:6), brak testu przeglądarka + prawdziwy backend (SameSite/CORS). |
| 11 | częściowo | Logika skryptów kopii i ćwiczenia odtworzenia jest testowana, ale tylko na stubach restic/pg_restore/mongorestore (backend/test/helpers/backup-container.ts:40, drill-container.ts:9-13); prawdziwe odtworzenie kopii nie jest wykonywane w żadnym teście ani w CI. |

## Etap 2b – jakość

| Moduł | Ocena | Poziom | Uzasadnienie | Pierwsza zmiana |
|---|---|---|---|---|
| app/e2e (25 specyfikacji + helpers.ts) i app/playwright.config.ts | 2/5 | działa, ale | Specyfikacje są zachowaniowe i dbają o dostępność (axe, overflow, fokus), ale nie biegną w CI, trzy grupy są czerwone na main (a11y.spec.ts:224, header-layout.spec.ts:263, /opt/cursor w admin-pricing.spec.ts:3 i plan-screens.spec.ts:4), jeden znany wyścig (wizard.spec.ts:43), 10 plików modyfikuje wprost bazę atrapy w sessionStorage, a całość testuje atrapę zamiast backendu. | Naprawić trzy czerwone grupy i dodać job e2e do ci.yml. |
| app/scripts (audit.mjs, shots.mjs, shots-verify.mjs, ui-shots.mjs, pwa-icons) | 2/5 | działa, ale | audit.mjs ma rzetelny autotest detektora kontrastu (audit.mjs:143-157), ale wszystkie skrypty serwują istniejący dist niewiadomego trybu, shots.mjs jest nieaktualny (:192, :277, :309), ui-shots.mjs nie odrzuca obietnicy przy wyjściu preview. | Poprawić trasy w shots.mjs i budować --mode e2e w samych skryptach. |
| qa/contract (run.sh, lib.ts, common.ts, areas, gen-fixtures, vectors) | 3/5 | działa, ale | Mocne: Ajv na każdej odpowiedzi i żądaniu, porażka przy niezadeklarowanym statusie/polu (areas/10-spec-declarations.ts:20), prawdziwy adapter frontu z cookie (lib.ts:293). Słabe: 33/168 operacji, zepsuty i nieuruchamiany typecheck (gen-fixtures.ts:9), stan współdzielony między obszarami bez try/finally (areas/01-public.ts:17-39), martwy filtr (common.ts:84), nieaktualne README i REPORT w gicie. | Dodać bramkę pokrycia operacji openapi w run.ts i npm run typecheck do joba contract. |
| smoke/launcher.ts | 3/5 | działa, ale | Składa prawdziwą aplikację z fake'ów jak harness i jest fundamentem kontraktu, ale wycisza cały logger aplikacji (:75), serwer kontrolny nie łapie wyjątków (:117-121) i ma stałe porty. | Podłączyć logger runtime z redakcją do pliku. |
| smoke/front-smoke*.mjs, dbg.mjs, adm.py, flow.sh, SMOKE.md | 1/5 | do przepisania | Pisane pod sesję Bearer i VITE_AUTH_MODE, które usunięto (front-smoke2.mjs:38, front-smoke3.mjs:90), z twardymi uśpieniami 31 s i pustymi catch; SMOKE.md przeczy kodowi (:45). | Usunąć skrypty przeglądarkowe i przepisać SMOKE.md na opis launchera. |
| backend/test/helpers + backend/src/fakes | 4/5 | produkcyjny | Harness z bazą klonowaną z szablonu, FakeClock i wstrzykiwaniem awarii (fakes/failures.ts), prawdziwy mongod do change streams, nagrane payloady Stripe, fixtures sprawdzane typami SDK (fake-payments.ts:84-110). Luki: InProcessQueue nie odwzorowuje BullMQ (in-process.ts:27), część pomocników jest kopiowana po plikach testów. | Przenieść makeAdmin, trial i setReadings do helpers i dodać walidację jobId jak w BullMQ. |
| backend/test/integration – płatności, webhooki, alarmy, kanały, provisioning, glucose-stream, usuwanie kont | 4/5 | produkcyjny | Testy opisują zachowanie, nie implementację; prawdziwy Postgres i prawdziwy replica set; współbieżność, kolejność zdarzeń, RODO ze skanem wszystkich tabel (lifecycle.test.ts:254), regresje cichych awarii (glucose-fractional-ms, glucose-note-surrogate). Słabsze: kilka asercji czasu ściennego, sprzężenie z tekstem SQL w pg_stat_activity (telegram-buttons.test.ts:245-253), tautologia stref (lifecycle.test.ts:423), wszystkie kanały i Docker/Mongo admin tylko na atrapach. | Dodać test MongoAdminImpl na mongodb-memory-server z auth. |
| backend/test/unit (próbka: alerts.test.ts) | 4/5 | produkcyjny | Stały NOW i jawna strefa (alerts.test.ts:6, :81), czyste funkcje, sprawdzane konkretne teksty i histereza. | Brak pilnej zmiany; ewentualnie wspólny builder serii odczytów z testami integracyjnymi. |
| .github/workflows/ci.yml | 3/5 | działa, ale | Trzy joby, contract zależny od app i backend, bramka paczki stagingu na zielonym CI; brak e2e, brak lint backendu (ci.yml:60), brak typecheck kontraktu, mongod pobierany z sieci bez cache. | Dodać job e2e i krok npm run typecheck w qa/contract. |
| Dokumentacja: README.md, app/README.md, app/DEPLOY.md, backend/README.md | 2/5 | działa, ale | Z README da się uruchomić CI lokalnie, ale dokumenty mają sprzeczności z kodem: CORS (DEPLOY.md:32), „nic nie jest prawdziwe” (app/README.md:6), FakeMailer i Node 20 (backend/README.md:4, :79), liczba przypadków (README.md:33), ścieżki /workspace. | Poprawić DEPLOY.md:32 i :145 przed migracją na VPS. |
| UX-PLAN.md, HOSTING-RESEARCH.md | 3/5 | działa, ale | Rzetelne dokumenty z datą i rozróżnieniem FAKT/WNIOSEK (HOSTING-RESEARCH.md:6), ale UX-PLAN.md opisuje nieistniejące API (:97) i nie jest oznaczony jako archiwalny. | Dopisać nagłówek „archiwalne, stan na 2026-09-30” w UX-PLAN.md. |

## Co jest dobre i czego nie ruszać

- backend/test/integration/webhooks.test.ts:57 – 20 równoległych dostaw tego samego zdarzenia przez HTTP i 8 workerów na jednym wierszu (:72) na prawdziwym Postgresie: efekt, płatność i e-mail dokładnie raz.
- backend/test/integration/lifecycle.test.ts:158-179 – purge nie przed delete_after, także przy ręcznym wywołaniu purgeSubscription (not_due); :219 trzy schedulery naraz kasują raz.
- backend/test/integration/lifecycle.test.ts:254 – po purge RODO skan wszystkich tabel na dane osobowe (e-mail, hasło CGM, karta szkolna, telefon, czat Telegram, notatka admina).
- backend/test/integration/provisioning.test.ts:140-158 – awaria procesu po każdym kroku sagi i wznowienie bez duplikatu kontenera i tenanta Mongo, te same dane logowania.
- backend/test/integration/alert-delivery.test.ts:101 – harmonogram ponowień 30 s/1/2/4 min, „failed” bez fałszywego „koniec alarmu”, brak spóźnionego alarmu po końcu epizodu.
- backend/test/integration/alerts-no-data-24h.test.ts:24 i alerts-no-data-sms-daily.test.ts:75 – brak danych przez dobę i 50 h: alarm się powtarza z prawdziwym wiekiem odczytu, rytm SMS zgodny z decyzją właściciela.
- backend/test/integration/glucose-stream.test.ts:197 – change streams na prawdziwym replica secie z utratą pozycji (oplog) i pełnym pobraniem; :287 tryb fail-safe na mongod bez replica setu.
- backend/test/integration/glucose-fractional-ms.test.ts:23 i glucose-note-surrogate.test.ts – regresje odtwarzające realne ciche zatrzymania migawki i alarmów.
- backend/test/integration/stripe-real-payloads.test.ts:28 – prawdziwe zdarzenia Stripe w prawdziwej kolejności (invoice.paid przed checkout.session.completed), przejście Standard → Plus, SEPA, zwroty, spór.
- backend/test/integration/push-subscriptions.test.ts:109 – endpointy push tylko z hostów usług push (blokada SSRF na 169.254.169.254, localhost, sieci prywatne).
- backend/test/integration/instance-removal.test.ts:47 – cudza subskrypcja w zapytaniu daje 404 i nic nie usuwa (izolacja kont).
- qa/contract/lib.ts:192 i qa/contract/areas/10-spec-declarations.ts:20 – każda nagrana odpowiedź walidowana Ajv wg openapi.yaml; niezadeklarowany status albo pole spoza schematu oblewa przebieg.
- qa/contract/areas/08-front-adapter.ts:16 – prawdziwy adapter frontu (bundle esbuild) na żywym backendzie z obsługą Set-Cookie (qa/contract/lib.ts:293).
- backend/test/helpers/global-setup.ts:17-28 – zdjęcie haka exit embedded-postgres, który zamieniał czerwone testy na kod 0 w CI.
- backend/test/helpers/harness.ts:79-83 – osobna baza klonowana z szablonu dla każdego harnessu (izolacja testów bez kosztu migracji).
- .github/workflows/staging-bundle.yml:76-85 – paczka stagingu powstaje tylko po zielonym CI z pusha na main dla tego SHA; :231 test negatywny bramki.
- app/e2e/real-api-no-banners.spec.ts:67 – build http nie zawiera kodu atrapy API.
- app/e2e/chunk-reload.spec.ts:6 – jedno automatyczne przeładowanie przy brakującym chunku po wdrożeniu, bez pętli.
- app/scripts/audit.mjs:143-157 – autotest detektora kontrastu przed audytem (bez niego „0 problemów” nic by nie znaczyło).
- qa/contract/vectors/units.json + backend/test/helpers/unit-vectors.ts – wektory jednostek generowane z kodu backendu i czytane przez front, test pada przy rozjeździe.

## Do sprawdzenia na produkcji

- Stripe: wersja API endpointu webhooka w Dashboardzie (Developers → Webhooks) zgodna z STRIPE_API_VERSION 2026-09-30.endive albo z nagranymi payloadami 2026-08-26.dahlia; przejść na stagingu zakup kartą, BLIK, P24 i SEPA w trybie testowym i sprawdzić webhook_events.status (processed, brak manual_review).
- Mongo: czy współdzielony mongod działa z --auth i czy użytkownik tenanta nie czyta cudzej bazy: mongosh -u <user_A> --authenticationDatabase ns_A --eval "db.getSiblingDB('ns_B').entries.findOne()" ma dać Unauthorized.
- Kopie: uruchomić ćwiczenie odtworzenia (restore-drill) na ostatniej kopii offsite i sprawdzić manifest (outcome ok, zgodne liczby wierszy i dokumentów) – testy używają tylko stubów restic/pg_restore/mongorestore.
- Kanały alarmów: alarm testowy z panelu i sprawdzenie alert_deliveries (Telegram delivered, SMS sent→confirmed po callbacku Twilio, push sent, e-mail sent); zmierzyć czas od zapisu odczytu w Mongo do wiadomości na Telegramie.
- Orchestrator: czy heartbeat pętli (zapisywany wg orchestrator-loops.test.ts:170) jest monitorowany z zewnątrz – zatrzymać orchestrator na stagingu i sprawdzić, czy właściciel dostaje powiadomienie.
- BullMQ/Redis: zadania w zbiorze failed (redis-cli ZRANGE bull:glucohost:failed 0 -1) i czy zadania instance.reconcile z jobId rec:<uuid>:<wersja> są przyjmowane i wykonywane.
- Sesja w przeglądarce: logowanie i mutacja z app.<domena> do api.<domena> przez HTTPS za proxy – cookie gh_session z Secure i SameSite=Lax, preflight z X-CSRF-Token i Access-Control-Allow-Credentials: true (kontrola z app/DEPLOY.md:145 tego nie obejmuje).
- Pamięć: RSS kontenerów Nightscout (docker stats) wobec INSTANCE_MEM_LIMIT_MB=192 – założenie niezmierzone (backend/README.md:80, HOSTING-RESEARCH.md:160).
- Uruchomić npm run e2e na main jako zwykły użytkownik oraz cd qa/contract && npm run typecheck, żeby potwierdzić przestarzałe testy z tego audytu.
- Historia przebiegów joba backend w GitHub Actions: czy pobieranie mongod 7.0.43 przez mongodb-memory-server bywa wolne lub nieudane.
- Artefakt contract-report z ostatniego przebiegu CI na main: rzeczywista liczba przypadków (README podaje 288, zatwierdzony raport 296).

## Pliki przeczytane w całości

- `app/playwright.config.ts`
- `app/e2e/helpers.ts`
- `app/e2e/a11y.spec.ts`
- `app/e2e/aaps-person-expired.spec.ts`
- `app/e2e/admin-backups.spec.ts`
- `app/e2e/admin-pricing.spec.ts`
- `app/e2e/admin-regions.spec.ts`
- `app/e2e/admin.spec.ts`
- `app/e2e/chunk-reload.spec.ts`
- `app/e2e/contact.spec.ts`
- `app/e2e/dashboard-mobile-text.spec.ts`
- `app/e2e/dashboard.spec.ts`
- `app/e2e/first-steps.spec.ts`
- `app/e2e/header-layout.spec.ts`
- `app/e2e/instance-host-suffix.spec.ts`
- `app/e2e/instance-settings.spec.ts`
- `app/e2e/landing-markets.spec.ts`
- `app/e2e/legal.spec.ts`
- `app/e2e/limits-settings.spec.ts`
- `app/e2e/modes.spec.ts`
- `app/e2e/plan-screens.spec.ts`
- `app/e2e/provision-saga.spec.ts`
- `app/e2e/real-api-no-banners.spec.ts`
- `app/e2e/session-contract.spec.ts`
- `app/e2e/verify.spec.ts`
- `app/e2e/wizard-stale-session.spec.ts`
- `app/e2e/wizard.spec.ts`
- `app/scripts/audit.mjs`
- `app/scripts/shots.mjs`
- `app/scripts/shots-verify.mjs`
- `app/scripts/ui-shots.mjs`
- `app/scripts/pwa-icons/make-icons.mjs`
- `app/scripts/pwa-icons/icon.svg`
- `app/scripts/pwa-icons/icon-full-bleed.svg`
- `app/.env.e2e`
- `app/.env.example`
- `app/.env.production`
- `app/tsconfig.json`
- `app/tsconfig.node.json`
- `app/tsconfig.app.json`
- `app/eslint.config.js`
- `app/eslint-rules/index.js`
- `app/src/i18n/localeVectors.test.ts`
- `app/src/features/account/previews/PreviewPage.tsx`
- `app/src/features/account/previews/screens.tsx`
- `qa/contract/.gitignore`
- `qa/contract/README.md`
- `qa/contract/package.json`
- `qa/contract/run.sh`
- `qa/contract/run.ts`
- `qa/contract/lib.ts`
- `qa/contract/common.ts`
- `qa/contract/report-util.ts`
- `qa/contract/gen-fixtures.ts`
- `qa/contract/build-adapter.mjs`
- `qa/contract/adapter-entry.ts`
- `qa/contract/shims.d.ts`
- `qa/contract/tsconfig.adapter.json`
- `qa/contract/tsconfig.fixtures.json`
- `qa/contract/areas/01-public.ts`
- `qa/contract/areas/02-customers.ts`
- `qa/contract/areas/03-instance-settings.ts`
- `qa/contract/areas/04-magic-link.ts`
- `qa/contract/areas/05-admin.ts`
- `qa/contract/areas/06-suspension.ts`
- `qa/contract/areas/065-extra-endpoints.ts`
- `qa/contract/areas/066-new-statuses.ts`
- `qa/contract/areas/07-logout.ts`
- `qa/contract/areas/08-front-adapter.ts`
- `qa/contract/areas/09-leaks.ts`
- `qa/contract/areas/10-spec-declarations.ts`
- `qa/contract/vectors/currency.json`
- `smoke/.gitignore`
- `smoke/package.json`
- `smoke/serve.mjs`
- `smoke/adm.py`
- `smoke/dbg.mjs`
- `smoke/flow.sh`
- `smoke/SMOKE.md`
- `smoke/launcher.ts`
- `smoke/front-smoke.mjs`
- `smoke/front-smoke2.mjs`
- `smoke/front-smoke3.mjs`
- `backend/test/helpers/harness.ts`
- `backend/test/helpers/global-setup.ts`
- `backend/test/helpers/mongo-replset.ts`
- `backend/test/helpers/mongo-nightscout.ts`
- `backend/test/helpers/servers.ts`
- `backend/test/helpers/util.ts`
- `backend/test/helpers/scripted-nightscout.ts`
- `backend/test/helpers/unit-vectors.ts`
- `backend/test/helpers/aaps.ts`
- `backend/src/fakes/failures.ts`
- `backend/src/fakes/fake-cgm-cloud.ts`
- `backend/src/fakes/fake-dumper.ts`
- `backend/src/fakes/fake-mailer.ts`
- `backend/src/fakes/fake-mongo.ts`
- `backend/src/fakes/fake-nightscout.ts`
- `backend/src/fakes/fake-payments.ts`
- `backend/src/fakes/fake-push.ts`
- `backend/src/fakes/fake-routes.ts`
- `backend/src/fakes/fake-runtime.ts`
- `backend/src/fakes/fake-sms.ts`
- `backend/src/fakes/fake-telegram.ts`
- `backend/src/fakes/logging-mailer.ts`
- `backend/src/fakes/memory-storage.ts`
- `backend/src/queue/in-process.ts`
- `backend/src/queue/bullmq.ts`
- `backend/src/infra/mongo-admin.ts`
- `backend/vitest.config.ts`
- `backend/package.json`
- `backend/test/unit/alerts.test.ts`
- `backend/test/integration/smoke.test.ts`
- `backend/test/integration/webhooks.test.ts`
- `backend/test/integration/provisioning.test.ts`
- `backend/test/integration/lifecycle.test.ts`
- `backend/test/integration/admin-account-deletion.test.ts`
- `backend/test/integration/data-retention.test.ts`
- `backend/test/integration/retention.test.ts`
- `backend/test/integration/instance-removal.test.ts`
- `backend/test/integration/alerts.test.ts`
- `backend/test/integration/alert-delivery.test.ts`
- `backend/test/integration/alerts-no-data-24h.test.ts`
- `backend/test/integration/alerts-no-data-sms-daily.test.ts`
- `backend/test/integration/alert-undo-contract.test.ts`
- `backend/test/integration/alert-events.test.ts`
- `backend/test/integration/alert-channels.test.ts`
- `backend/test/integration/telegram-buttons.test.ts`
- `backend/test/integration/push-subscriptions.test.ts`
- `backend/test/integration/glucose-stream.test.ts`
- `backend/test/integration/glucose-stream-hooks.test.ts`
- `backend/test/integration/glucose-fractional-ms.test.ts`
- `backend/test/integration/glucose-note-surrogate.test.ts`
- `.github/workflows/ci.yml`
- `.github/workflows/staging-bundle.yml`
- `.github/scripts/staging-bundle-ci-gate.sh`
- `README.md`
- `UX-PLAN.md`
- `HOSTING-RESEARCH.md`
- `app/README.md`
- `app/DEPLOY.md`
- `backend/README.md`
- `.gitignore`
- `app/.gitignore`
