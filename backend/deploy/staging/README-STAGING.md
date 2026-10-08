# GlucoHost – pakiet stagingu (QNAP 192.168.68.140; w LAN po HTTP albo za Nginx Proxy Manager na HTTPS)

> **Stan na 6.10.2026:** Nginx Proxy Manager już nie obsługuje ruchu. Router (443/80) kieruje go do osobnego projektu `proxy` (Traefik, `deploy/edge-proxy`, instrukcja `deploy/TRAEFIK-ONLY-QNAP.md`); stos działa z plikiem-znacznikiem `traefik-only.enabled`. Instancje Nightscout mają adresy `<nazwa>.glucarehub.com` (stare `<nazwa>-gh.xyz-365.com` działają do 5.12.2026). Ten dokument opisuje pierwotny pakiet stagingu i jest historyczny tam, gdzie mówi o NPM.


**Status: pakiet przygotowany, NIE uruchomiony na QNAP-ie i NIE wdrożony.** Start dopiero po zgodzie Krzysztofa. Nic z tego katalogu nie wysyła niczego poza maszynę, na której go uruchomisz.

## Gdzie to leży i dlaczego
`backend/deploy/staging/` – obok kodu backendu, bo Dockerfile buduje z kontekstu `backend/` (kod, `package-lock.json`, `migrations/`), a pakiet wersjonuje się razem z backendem. Front jest budowany z `../app` skryptem `build-front.sh` (bez zmian w `app/`).

| Plik | Co to |
|---|---|
| `Dockerfile` | multi-stage (`deps` → `build` → `runtime`): `npm ci`, `npm run build`, bez dev deps, użytkownik `node` (nie-root), obraz bazowy przypięty tagiem **i digestem** |
| `docker-compose.yml` | `postgres`, `api`, `web` (nginx) + opcjonalnie `redis`, `mongo` (profil `real-deps`, patrz „Blokady”); osobne sieci i wolumeny, healthchecki, przypięte obrazy (brak `latest`) |
| `nginx.conf` | front statyczny (fallback SPA) + proxy `/v1` → `api:3000`, nagłówki `X-Forwarded-*`, cookie przechodzą bez zmian; z `/v1/webhooks*` przechodzi tylko `POST /v1/webhooks/stripe` i (P15, SMS) `POST /v1/webhooks/twilio/sms` oraz `/status` (podpis sprawdza API), reszta 404; `location = /alerts/act` (P15, strona potwierdzenia z e-maila alarmu: bez access-loga i z `no-referrer`, bo token alarmu nie może trafić do logów ani Referera); `set_real_ip_from` ufa tylko adresowi NPM; nagłówki bezpieczeństwa (patrz „Nagłówki bezpieczeństwa” niżej) |
| `docker-compose.stripe.yml` | nakładka tylko dla planów płatnych: `api` dostaje sieć `egress` (ruch wychodzący do api.stripe.com). Patrz „Plany płatne (Stripe, tryb testowy)” |
| `npm-glucohost.conf` | wpis Nginx Proxy Manager (HTTPS, zakresy Cloudflare) skopiowany z QNAP-a; **bez sekretów**, certyfikat tylko jako ścieżka. Patrz „HTTPS za Nginx Proxy Manager” |
| `docker-compose.traefik-only.yml`, `traefik/traefik.behind-proxy.yml`, `nginx.traefik-only.conf` | wariant **opt-in** bez NPM: stos za osobnym proxy serwera (`../edge-proxy`): `api` i Traefik instancji w jego sieci `proxy-edge`, nginx bez `/v1` dla VPS. Dziś nieużywane; patrz „Traefik jako jedyne proxy” i `../TRAEFIK-ONLY-QNAP.md` |
| `.env.staging.example` | wszystkie zmienne; sekrety jako `CHANGE_ME` |
| `init-env.sh` | tworzy `.env.staging` i wstawia sekrety z `openssl rand` (nie wypisuje ich) |
| `build-front.sh` | buduje front do `./web` (tryb http, ten sam origin, cookie CSRF `gh_csrf`) |
| `build-bundle.sh` | paczka dla NAS-a bez git i node: `backend/` + front z `build-front.sh` + `BUILD_INFO.json` + `SHA256SUMS`; uruchamia ją workflow `staging-bundle.yml` po bramce CI (patrz „Paczka z GitHub Actions”) |
| `backup-db.sh`, `restore-db.sh` | kopia i odtworzenie Postgresa stagingu |
| `.gitignore` | `.env.staging`, `web/`, `backups/` |

Dodatkowo w backendzie: `scripts/staging-pay.ts` (symulacja płatności), `src/dev-pay.ts`, zmienne `COOKIE_SECURE` i `ALLOW_FAKES_IN_PRODUCTION` (patrz niżej).

## Architektura i izolacja
```
LAN ──► 192.168.68.140:8088 ──► [web: nginx] ──/v1──► [api] ──► [postgres]
              (jedyny port)        sieć front+back      sieć back (internal)
```
- **Jeden origin** (`http://192.168.68.140:8088`): nginx serwuje front i proxuje `/v1`, więc `SameSite=Lax` wystarcza, a CORS nie jest faktycznie używany (`CORS_ORIGIN` jest mimo to wymagany i walidowany przez backend).
- Dwie sieci Dockera, **osobne od wszystkiego innego** (`glucohost-staging-back`, `glucohost-staging-front`; nie ma tu `ns-saas`, `edge` ani sieci z głównego `docker-compose.yml`). `back` jest `internal` – `api` i `postgres` nie mają trasy do internetu i nie są widoczne z LAN.
- Jedyny opublikowany port to `web`, domyślnie wiązany do `STAGING_BIND` (adres QNAP-a w LAN), **nie** `0.0.0.0`. Sam `web` mówi po HTTP; TLS kończy Nginx Proxy Manager przed nim (sekcja „HTTPS za Nginx Proxy Manager”). Bez Traefika.
- Wolumeny z prefiksem `glucohost-staging-*` (osobne od produkcyjnych). Brak montowania `/var/run/docker.sock` – żaden kontener stagingu nie ma dostępu do Dockera hosta, więc **nie może dotknąć żadnego innego kontenera, w tym Nightscoutów Zosi**. Nie ma też żadnego połączenia z ich bazami Mongo.
- Przed uruchomieniem sprawdź na QNAP-ie, że port (`STAGING_PORT`, domyślnie 8088) jest wolny oraz że nazwy `glucohost-staging-*` nie kolidują z istniejącymi zasobami.

## Co REALNIE działa, a co UDAJE (tryb fake)
Staging działa na `DEV_FAKES=true` + `ALLOW_FAKES_IN_PRODUCTION=true`: proces `api` składa się z prawdziwych tras i prawdziwego Postgresa, a **wszystko na zewnątrz jest atrapą w pamięci procesu**. Backend loguje przy starcie ostrzeżenie `FAKE MODE`, a bez własnego `STRIPE_WEBHOOK_SECRET` odmawia startu.

| Obszar | Stan | Szczegóły |
|---|---|---|
| nginx, fallback SPA, proxy `/v1`, nagłówki | **realnie** | zweryfikowane w kontenerze nginx 1.31.6 (obraz i digest z `docker-compose.yml`) |
| API: trasy, walidacja, błędy RFC 7807, rate limiting | **realnie** | te same trasy co produkcja |
| Sesja cookie `gh_session` + CSRF `gh_csrf`/`X-CSRF-Token` po HTTP | **realnie** | `COOKIE_SECURE=false`; sprawdzone w Chromium przez nginx |
| Postgres, migracje, maszyna stanów, `GET /v1/me`, retencja jako *dane* (`suspendedAt`, `dataDeletionAt`) | **realnie** | migracje wykonują się przy starcie API |
| Konto admina (hasło + TOTP) | **realnie** | tworzone ręcznie, patrz „Pierwsze uruchomienie” |
| **Stripe** | **UDAJE** | `FakePaymentProvider`: `checkoutUrl` to `https://checkout.fake.invalid/...` (nie da się zapłacić). Płatność symulujesz skryptem `staging-pay`. Webhooki są podpisywane prawdziwym algorytmem Stripe, ale kluczem stagingu; PayPal/SEPA/P24/BLIK nigdy nie dotykają Stripe |
| **Docker (kontenery klientów)** | **UDAJE** | `FakeContainerRuntime`: „utworzenie” instancji to wpis w pamięci. **Nie powstaje żaden kontener Nightscout**, instancja `https://<sub>.ns.example.test` nie istnieje. Restart API gubi stan „kontenerów”, a baza dalej pamięta instancje jako `running` |
| **Mongo (bazy klientów)** | **UDAJE** | `FakeMongoAdmin`: nie powstają bazy ani użytkownicy. W trybie fake **nie używa się Mongo** (usługi `mongo`/`redis` nie startują) |
| **Poczta** | **UDAJE** | wiadomości (w tym **link magic linku**) nie wychodzą – trafiają do logu kontenera `api` jako `dev mail (not sent)`. Logowanie magic linkiem: weź link z `docker compose logs api` |
| **Kolejka (Redis/BullMQ)** | **UDAJE** | `InProcessQueue` w pamięci procesu: po restarcie niewykonane zadania przepadają |
| **Backupy (S3/mongodump)** | **BRAK** | `MemoryStorage`; backup bazy Postgres robi `backup-db.sh` |
| **Scheduler (dunning, grace, retencja 60+14 dni, przypomnienia, purge, wygaszanie porzuconych checkoutów, health check, sweepery)** | **NIE DZIAŁA** | to część *orchestratora*, którego w trybie fake nie ma. `past_due`→`suspended`→`scheduled_deletion`→`deleted` **nie przejdzie samo**; da się to testować tylko ręcznie (admin suspend/unsuspend) lub w testach automatycznych. Retencja jest więc na stagingu zweryfikowana wyłącznie testami jednostkowymi/integracyjnymi |
| Pojemność (`/v1/status`) | częściowo | liczy sloty z `NODE_*`/`INSTANCE_MEM_LIMIT_MB`, ale nic nie zużywa pamięci |

**Wniosek:** ten staging nadaje się do przeglądu UX, przepływu rejestracja → zamówienie → „płatność” → panel → panel admina i do sprawdzania sesji/CSRF. **Nie jest dowodem**, że prawdziwa orkiestracja, płatności, poczta ani retencja w czasie działają.

> **Tryb testowy (prawdziwe instancje tylko dla planu darmowego, limit 3, Resend, Traefik file provider):** `TEST-MODE-QNAP.md`, nakładka `docker-compose.test-mode.yml`, wzór `.env.testmode.example`. Nieuruchomione.

## Blokady przed stagingiem z PRAWDZIWĄ orkiestracją (nie uruchamiać, dopóki nie rozwiązane)
1. **Traefik czyta ENV kontenerów klientów.** Traefik z `providers.docker` przez `docker-socket-proxy-ro` widzi `GET /containers/{id}/json`, a tam są zmienne środowiskowe każdej instancji: `API_SECRET` i `MONGODB_URI` (z hasłem) każdego klienta. Wymagana zmiana: **file provider** – orchestrator generuje pliki routerów (np. `/etc/traefik/dynamic/ns-<sub>.yml`), Traefik nie dotyka socketu Dockera, a kontenery klientów nie niosą etykiet `traefik.*`. Dziś (`src/services/instance-spec.ts`) etykiety `traefik.*` są w specyfikacji kontenera, a `docker-compose.yml` w katalogu głównym używa providera docker. Opisane też w `docs/ORCHESTRATOR.md` → „Znane ryzyka” 1. **Do zrobienia przed jakimkolwiek stagingiem z prawdziwym Dockerem.**
2. **Kroki provisioningu, które nigdy nie były uruchomione naprawdę** (testy używają fake'ów): `DockerContainerRuntime` (tworzenie/start/stop/usuwanie kontenerów, healthcheck), `MongoAdminImpl` (baza + użytkownik `readWrite`), sonda `GET /api/v1/status` po sieci `ns-saas`, `docker-guard` na prawdziwym sockecie (tylko 34 testy jednostkowe polityki), `mongodump`/`mongorestore` w backupach, S3, BullMQ na prawdziwym Redisie. Kroki sagi: capacity ✓(kod+testy), mongo ✗, container ✗, probe ✗, finalize ✓.
3. **Poczta**: jest `ResendMailer` (`RESEND_API_KEY`, `MAIL_FROM`), ale nigdy nie wysłał prawdziwego maila; bez klucza maile trafiają tylko do logu. Szczegóły: `TEST-MODE-QNAP.md`.
4. **Stripe**: tryb testowy jest przygotowany (sekcja „Plany płatne (Stripe, tryb testowy)”): wszystkie żądania `StripePaymentProvider` przechodzą walidację schematu `stripe-mock` dla API `2026-09-30.endive`, a webhooki obsługują kształt tej wersji i starszy. Przepływy karty, BLIK, P24, SEPA i PayPal sprawdzone na koncie testowym Stripe 2026-10-03 (lokalnie, `stripe listen`); na stagingu sprawdza się je po wdrożeniu (punkt 7 tej sekcji).
5. **Ochrona Nightscoutów Zosi** przy prawdziwej orkiestracji: orchestrator potrzebuje dostępu do Dockera. Nawet przez `docker-guard` (dozwolone tylko `saas=true`) to dostęp do Dockera tego hosta. Przed uruchomieniem prawdziwej orkiestracji: osobny host/daemon (nie ten sam Docker co Zosia) albo zweryfikowane, że `docker-guard` nie widzi i nie dotyka kontenerów bez etykiety `saas=true`, oraz osobny `NS_IMAGE` przypięty do digestu.
6. Katalog `ops/backup/` i `restore-test.sh` – nie sprawdzone.

Profil `real-deps` w `docker-compose.yml` (osobny Redis i Mongo stagingu) jest tylko przygotowaniem pod to; **w trybie fake nie jest potrzebny i nie należy go włączać**. Prawdziwy orchestrator i `docker-socket-proxy` celowo **nie są** w tym pliku.

## Uruchomienie (po zgodzie Krzysztofa)
Wymagania: Docker + Compose v2, `openssl`; do zbudowania frontu Node 24+. Wszystkie polecenia z `backend/deploy/staging/`.
```bash
./init-env.sh 192.168.68.140 8088        # tworzy .env.staging z wygenerowanymi sekretami (chmod 600); nie nadpisuje istniejącego
# zrób kopię ENCRYPTION_KEY POZA QNAP-em (menedżer haseł). Bez niego zaszyfrowane pola w bazie są nie do odczytania.
./build-front.sh                          # buduje ../../../app → ./web (albo skopiuj gotowy dist/ do ./web)
docker compose --env-file .env.staging config >/dev/null && echo OK   # walidacja
docker compose --env-file .env.staging up -d --build
docker compose --env-file .env.staging ps          # postgres/api/web powinny być healthy
curl -s http://192.168.68.140:8088/healthz         # {"ok":true}
curl -s http://192.168.68.140:8088/v1/payment-methods
```
Front: **http://192.168.68.140:8088/** . `docker compose up` wymaga `./web/index.html` (inaczej nginx serwuje 404 na `/`).

### Pierwsze uruchomienie: plany i admin
Plany tworzą się przy starcie (tryb fake robi `seedPlans`). Konto admina (hasło + TOTP; TOTP pokazany **raz**):
```bash
docker compose --env-file .env.staging exec api node dist/scripts/create-admin.js admin@example.test 'WYMYSL-HASLO-min-10'
```
Dodaj wypisany sekret TOTP do aplikacji uwierzytelniającej. Panel: `/admin/login`.

### Symulacja płatności (zamiast Stripe)
Po złożeniu zamówienia (stan `pending`) weź `subscriptionId` (np. z odpowiedzi `POST /v1/checkout` w narzędziach przeglądarki albo z bazy) i wyślij podpisane zdarzenia przez trasę webhooka **z wnętrza kontenera api**:
```bash
docker compose --env-file .env.staging exec api node dist/scripts/staging-pay.js <subscriptionId>
# → checkout.session.completed 200 / invoice.paid 200; po kilku sekundach subskrypcja jest `active`
```
`nginx.conf` przepuszcza z sieci tylko `POST /v1/webhooks/stripe`, a API odrzuca (400) każde zdarzenie bez podpisu `STRIPE_WEBHOOK_SECRET`, więc nikt bez sekretu nie wyśle fałszywego zdarzenia. Skrypt łączy się z `127.0.0.1:3000` wewnątrz kontenera, a sekret bierze z `STRIPE_WEBHOOK_SECRET` kontenera. Przy planach płatnych na prawdziwym Stripe tego skryptu nie używaj.

## Plany płatne (Stripe, tryb testowy)

Dotyczy trybu testowego QNAP (`docker-compose.test-mode.yml`, `DEV_FAKES=false`) z `FREE_PLAN_ONLY_TEST_MODE=false`. Wyłącznie klucze **testowe** Stripe (`sk_test_…`); kluczy `sk_live_…` nie wpisuj na stagingu.

### 1. Zmienne
| Zmienna | Plik | Wartość |
|---|---|---|
| `FREE_PLAN_ONLY_TEST_MODE` | `.env.testmode` | `false` |
| `STRIPE_SECRET_KEY` | `.env.staging` | `<sk_test_…>` z Dashboardu Stripe (Developers → API keys, tryb testowy). Sekret: tylko na QNAP-ie, `chmod 600` |
| `STRIPE_WEBHOOK_SECRET` | `.env.staging` | `<whsec_…>` **endpointu** z punktu 3 (albo z `stripe listen`). Wartość z `init-env.sh` jest lokalna i Stripe jej nie zna: każde zdarzenie dostałoby 400 |
| `PAYMENT_METHODS` | `.env.staging` | `card,blik,p24` (zalecane). `sepa_debit` tylko po włączeniu SEPA w Dashboardzie (tylko EUR) |
| `BLIK_RECURRING_ENABLED` | `.env.staging` | `false` (BLIK = płatność jednorazowa + przypomnienia; BLIK cykliczny wymaga wersji preview API i zgody Stripe) |
| `PAYPAL_ENABLED` | `.env.staging` | `false` (PayPal w Stripe wymaga osobnej aktywacji na koncie) |
| `MAX_INSTANCES_PER_ACCOUNT` | `.env.testmode` | np. `5`. Bez wpisu: 5, gdy plany płatne są włączone (3 tylko w trybie „tylko darmowy”) |
| `MAX_INSTANCES` | `.env.testmode` | `3` jak dziś: wartość startowa limitu węzła, którą zastępuje liczba zapisana w panelu (Ustawienia → Miejsca w becie). Bez wpisu przy planach płatnych liczy się tylko budżet pamięci. `0` to zamrożenie niezależne od panelu |
| `CHECKOUT_SUCCESS_URL_TEMPLATE`, `CHECKOUT_CANCEL_URL_TEMPLATE` | – | zostaw puste: domyślnie `${APP_URL}/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}` i `…&canceled=1` |
| `APP_URL`, `CORS_ORIGIN`, `COOKIE_SECURE` | bez zmian | `https://glucohost.xyz-365.com`, `true` |
| `NS_IMAGE`, `DEV_FAKES=false`, `ALLOW_FAKES_IN_PRODUCTION=false` | bez zmian | przypięty tag; strażnik produkcji wymaga niepustych `STRIPE_SECRET_KEY` i `STRIPE_WEBHOOK_SECRET` przy planach płatnych |

W Dashboardzie Stripe (tryb testowy, Settings → Payment methods) włącz metody z `PAYMENT_METHODS`: Cards, BLIK, Przelewy24. Metoda wyłączona w Dashboardzie = Stripe odrzuca sesję Checkout, a API odpowiada `502 payment_provider_error`.

### 2. Wyjście API do Stripe (`docker-compose.stripe.yml`)
`api` jest wyłącznie w sieci `back` (`internal: true`), a przy planach płatnych samo woła `api.stripe.com` (klient, sesja Checkout, kupon, anulowanie). Nakładka dokłada sieć `egress` z samym ruchem wychodzącym (bez portów). Dopisz ją do **każdego** polecenia compose:
```bash
C="-f docker-compose.yml -f docker-compose.test-mode.yml -f docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file .env.staging --profile real-deps"
```
Bez nakładki checkout kończy się `502 payment_provider_error` (`StripeConnectionError` w logu `api`).

### 3. Webhook: jak Stripe dociera do stagingu
`nginx.conf` przepuszcza wyłącznie `POST /v1/webhooks/stripe` oraz (P15, kanał SMS) `POST /v1/webhooks/twilio/sms` i `/v1/webhooks/twilio/status` (inne metody 403, inne ścieżki pod `/v1/webhooks` 404; Twilio: podpis `X-Twilio-Signature` sprawdza API, `PUBLIC_API_URL` musi być adresem, który woła Twilio). API sprawdza podpis przed zapisem. Dwie drogi, wybierz jedną:

**A. Endpoint w Dashboardzie Stripe (zalecane, działa bez Maca).** `glucohost.xyz-365.com` nie jest za Cloudflare Access (stan 2026-10-03), więc Stripe dochodzi przez Cloudflare → NPM → `web` bez dodatkowych reguł.
- Developers → Webhooks → Add endpoint: URL `https://glucohost.xyz-365.com/v1/webhooks/stripe`, wersja API `2026-09-30.endive` (handlery obsługują też starsze), zdarzenia: `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed`, `customer.subscription.updated`, `customer.subscription.deleted`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.closed`.
- „Signing secret” (`whsec_…`) wpisz jako `STRIPE_WEBHOOK_SECRET`.
- Gdyby kiedyś włączyć Cloudflare Access na tej domenie: reguła **Bypass** tylko dla ścieżki `glucohost.xyz-365.com/v1/webhooks/stripe` (Stripe nie przejdzie logowania Access). Reguły WAF / Bot Fight Mode nie mogą blokować `POST` od Stripe (adresy: https://docs.stripe.com/ips).

**B. `stripe listen` z Maca (na czas testu, bez endpointu w Dashboardzie).**
```bash
stripe login        # konto testowe
stripe listen --forward-to https://glucohost.xyz-365.com/v1/webhooks/stripe \
  --events checkout.session.completed,invoice.paid,invoice.payment_failed,customer.subscription.updated,customer.subscription.deleted,payment_intent.succeeded,payment_intent.payment_failed,charge.refunded,refund.updated,refund.failed,charge.dispute.created,charge.dispute.closed
```
CLI wypisuje swój `whsec_…`: wpisz go jako `STRIPE_WEBHOOK_SECRET` i odtwórz `api`. Zdarzenia docierają tylko wtedy, gdy `stripe listen` działa. Po teście przywróć sekret endpointu z A.

### 4. Ceny Stripe dla płatnych komórek cennika
Po migracjach (`018_plan_catalog` przenosi ceny do `plan_prices`) w działającym kontenerze `api`:
```bash
docker compose $C exec api node dist/scripts/stripe-sync-prices.js --dry-run   # co zrobi; nic nie zmienia
docker compose $C exec api node dist/scripts/stripe-sync-prices.js             # tworzy brakujące, zapisuje plan_prices.stripe_price_id
```
- Każda płatna komórka (`plan_prices.price_minor > 0`) dostaje cenę z `lookup_key` = `<plan>-<interval>-<waluta>` (np. `standard-month-eur`), w produkcie `glucohost-<plan>`. Drugie uruchomienie niczego nie tworzy.
- Istniejące ceny z Dashboardu zamiast nowych: `--adopt standard-month-eur=price_… --adopt standard-year-eur=price_… --adopt standard-month-pln=price_…` (sprawdza kwotę, walutę i okres; niepasująca jest odrzucona z powodem).
- Klucze `sk_live_`/`rk_live_` są odrzucane (kod 2). Klucz nie jest wypisywany.
- Zmiana ceny w panelu admina zeruje `stripe_price_id` tej komórki (do czasu synchronizacji checkout używa `price_data`, więc sprzedaż działa). Po zmianie uruchom skrypt ponownie.

### 5. Kolejność wdrożenia
1. Zmienne z punktu 1 (sekrety wpisuje Krzysztof) i `envcheck`.
2. Build obrazów, potem `up -d --no-deps --force-recreate api` z `$C` z punktu 2 (migracje).
3. `stripe-sync-prices.js --dry-run`, potem bez `--dry-run`.
4. `orchestrator`, `docker-guard`, `web` (`--force-recreate`, nowy `nginx.conf`).
5. Webhook (A albo B), test w punkcie 7.

### 6. Wycofanie
`FREE_PLAN_ONLY_TEST_MODE=true` w `.env.testmode` i `up -d --no-deps --force-recreate api orchestrator`: plany płatne znikają z `GET /v1/plans`, checkout płatny → 404. Trwające subskrypcje Stripe anuluj w Dashboardzie (tryb testowy). Endpoint webhooka może zostać.

### 7. Test na koncie testowym (po wdrożeniu)
- Karta: zamówienie Standard, w Checkout `4242 4242 4242 4242`, dowolna przyszła data, CVC. W ciągu kilku sekund subskrypcja `active` i instancja startuje. W `webhook_events` statusy `processed`.
- Nieudana płatność: karta `4000 0000 0000 0341` (zapisuje się, obciążenie pada) albo Dashboard → subskrypcja → „Update payment method” na nią i ręczne wystawienie faktury → `invoice.payment_failed` → `past_due`.
- BLIK (PLN): Checkout testowy BLIK (kod `777123`), P24: przycisk „Authorize” na stronie testowej → `payment_intent.succeeded` → `active`.
- Zwrot: Dashboard → płatność → Refund → `charge.refunded` → wpłata `refunded` (stan subskrypcji bez zmian).
- Standard → Plus: po wpłacie Plus stara subskrypcja Standard jest anulowana w Stripe (jedna aktywna subskrypcja na klienta w Dashboardzie).

## Paczka z GitHub Actions (NAS bez git i node)
Workflow `.github/workflows/staging-bundle.yml` buduje skryptem `build-bundle.sh` paczkę `glucohost-staging-<sha12>.tgz` i wystawia ją jako artefakt `glucohost-staging-bundle` (30 dni). Uruchamia się po każdym zakończonym CI pusha na `main` (`workflow_run`, commit z tego przebiegu CI) i ręcznie (`workflow_dispatch` z polem `sha`). Paczkę do wdrożenia buduje dopiero po bramce `.github/scripts/staging-bundle-ci-gate.sh`. Bramka wymaga, żeby przebieg `ci.yml` z pusha na `main` dla tego SHA miał teraz stan `completed/success`. Czerwone, anulowane albo niedokończone CI kończy przebieg błędem i paczka nie powstaje. Nazwa przebiegu zawiera pełny SHA, a `BUILD_INFO.json` → `ci` wskazuje sprawdzony przebieg CI.

W PR-ach zmieniających workflow, `.github/scripts/staging-bundle-*`, `build-bundle.sh`, `build-front.sh`, `app/vite.config.ts` albo `app/src/lib/buildGuard.ts` powstaje paczka tylko do sprawdzenia: bez bramki, z `ci` = `null` i bez SHA w nazwie przebiegu (`Staging bundle PR #N …`). Job `ci-gate-test` uruchamia test negatywny bramki (`staging-bundle-ci-gate-test.sh`): czerwone, anulowane, obce i niedokończone CI muszą dać brak paczki.

| W paczce | Co to |
|---|---|
| `backend/` | bajt w bajt `git archive <sha> backend`: konteksty obrazów (`deploy/staging/Dockerfile`, `Dockerfile.orchestrator`), compose, `nginx.conf`, migracje |
| `backend/deploy/staging/web/` | front z `build-front.sh` tego commita (`VITE_API_MODE=http`, ten sam origin, domyślne `-gh` i `xyz-365.com`); stąd montuje go `web` |
| `BUILD_INFO.json` | `commit`, `commitShort`, `builtAt` (UTC), `node`, `appEnv.APP_COMMIT` i `appEnv.APP_BUILT_AT` do `.env.staging`, `front.entry`, `ci` (przebieg CI z bramki albo `null`) |
| `SHA256SUMS` | sumy wszystkich pozostałych plików paczki |

W artefakcie obok paczki leży `<paczka>.sha256` do kontroli po skopiowaniu. Job kończy się błędem, gdy strażnik mock API (`app/src/lib/buildGuard.ts`) nie zatrzymuje buildu bez `VITE_API_MODE=http`, gdy front zawiera kod mock API, gdy w paczce jest plik `.env*` (poza `*.example`), `node_modules`, klucz albo coś, co wygląda na sekret, i gdy `backend/` (poza `web/`) różni się od `git archive`. Polecenia pobrania tokenem fine-grained (Contents i Actions: read) są w podsumowaniu przebiegu. Rozpakowanie w nowym, pustym katalogu: `tar xzf glucohost-staging-<sha12>.tgz && sha256sum -c --quiet SHA256SUMS`.

## Zmienne (`.env.staging`)
| Zmienna | Wartość w stagingu | Uwagi |
|---|---|---|
| `STAGING_BIND`, `STAGING_PORT` | `192.168.68.140`, `8088` | adres/port publikowany przez nginx |
| `APP_URL`, `CORS_ORIGIN` | `http://192.168.68.140:8088` | spójne z powyższym; bez końcowego `/`; `init-env.sh` ustawia je za Ciebie |
| `NODE_ENV` | `production` | w `GET /v1/version` pole `env` tylko dla `development`, `staging`, `production`, `test`; inna wartość (np. `localhost`) to `unknown`. Na stagingu zostaje `production` |
| `APP_COMMIT`, `APP_BUILT_AT` | puste | **QNAP ustawia je przy każdym wdrożeniu** (w `.env.staging`, które `env_file` podaje kontenerowi `api`): skrót git (hex) i czas zbudowania obrazu, ścisły ISO 8601 date-time (np. `2026-10-03T07:00:00Z`; niemożliwa data w rodzaju `2026-02-31T07:00:00Z` nie przechodzi). Puste albo nieprawidłowe = `commit` `unknown` i `builtAt` `null`, plus jedno ostrzeżenie w logu z samą nazwą zmiennej (bez wartości). Nie zatrzymuje startu API. Nie wpisuj tu sekretów, hostów ani ścieżek. |
| `DEV_FAKES`, `ALLOW_FAKES_IN_PRODUCTION` | `true`, `true` | tryb fake; bez drugiej flagi backend odmawia startu przy `production` |
| `TRUST_PROXY` | `172.29.28.0/22` (przykład) | komu API wierzy w `X-Forwarded-For`: **podsieć sieci `back`** (lista IP/CIDR; backend akceptuje też `false` i `true`; **liczba skoków, np. `1`, nie działa** i zatrzymuje start). Wartość zależy od sieci Dockera na hoście – sprawdź i wpisz własną. **Nie ustawiaj `true`**. Szczegóły w „HTTPS za Nginx Proxy Manager” |
| `LOG_LEVEL` | `info` | logi JSON (`docker compose logs api`): access-log (metoda, ścieżka bez query, status, czas, `requestId`) i błędy 500; sekrety redagowane |
| `BACKUP_MANIFEST_PATH`, `BACKUP_REQUESTS_DIR` | puste | panel backupów hosta; puste = wyłączony (`503 backup_not_configured`). Patrz niżej |
| `BACKUP_ALERT_EMAIL` | puste | jeden adres alarmu o backupie hosta; puste = alarm wyłączony (warn w logu, start bez błędu). Nie trzymaj tu prawdziwego adresu |
| `OPS_ALERT_EMAIL`, `GLUCOSE_OUTAGE_MIN_FAILED` | puste, `3` | alarm operatora o masowej awarii pobierania z Nightscoutów (AUD-030, `docs/ORCHESTRATOR.md` › Skróty glukozy): jeden adres; puste = `BACKUP_ALERT_EMAIL`, oba puste = bez maila (log `error` i heartbeat zostają). Próg instancji z błędem w jednym ticku, najmniej 2. Ten sam adres dostaje dzienny mail o sprawach płatniczych czekających na człowieka (PR-19: `manual_review`, nieudane webhooki, tworzenie usługi, zlecenia do dostawcy; raz na dobę, tylko liczby). Nie trzymaj tu prawdziwego adresu |
| `COOKIE_SECURE` | `false` | staging po HTTP; **nigdy `false` na publicznym HTTPS** |
| `SESSION_BEARER_ENABLED` | `false` | front używa wyłącznie cookie; `true` dodaje Bearer (np. do skryptów curl) |
| `RETENTION_DAYS`, `DELETION_WARNING_DAYS` | `60`, `14` | konfigurowalne; na stagingu **bez efektu** (brak schedulera), widoczne tylko w `GET /v1/me` |
| `PAYMENT_METHODS`, `BLIK_RECURRING_ENABLED`, `PAYPAL_ENABLED` | `card,blik,p24,sepa_debit`, `false`, `false` | wszystko fake |
| `POSTGRES_PASSWORD`, `JWT_SECRET`, `ENCRYPTION_KEY`, `STRIPE_WEBHOOK_SECRET` | `CHANGE_ME` → `init-env.sh` | `openssl rand -hex 24` / `-base64 48` / `-base64 32` / `-hex 32` |
| `STRIPE_SECRET_KEY` | puste | klucze `sk_test_…` wolno wpisać **wyłącznie** w `.env.staging` na QNAP-ie i tylko przy prawdziwej orkiestracji (bez fake) |
| `REDIS_PASSWORD`, `MONGO_INITDB_ROOT_PASSWORD` | `CHANGE_ME` → `init-env.sh` | tylko profil `real-deps` |

### `TRUST_PROXY` i logi API
- Limit żądań liczy się per IP z `req.ip`. Gdyby API wierzyło każdemu `X-Forwarded-For` (`TRUST_PROXY=true`), klient zmieniałby nagłówek i omijał limit logowań (QA N1). Dlatego domyślnie w backendzie `TRUST_PROXY=false`, a na stagingu wpisujemy **podsieć sieci `back`** (w `.env.staging.example`: `172.29.28.0/22` jako przykład z QNAP-a). Nginx `web` **nadpisuje** `X-Forwarded-For` adresem klienta, a API siedzi tylko w sieci `internal`, więc nikt poza nginx nie może do niego dotrzeć z własnym nagłówkiem.
- Podsieć zależy od Dockera na hoście i **nie jest przypięta w `docker-compose.yml`** – po odtworzeniu sieci może się zmienić. Sprawdź: `docker network inspect glucohost-staging-back --format '{{(index .IPAM.Config 0).Subnet}}'`. Zła podsieć = backend nie ufa nginx-owi i wszyscy klienci dzielą jeden licznik (limit po adresie nginx). `docker-compose.yml` bierze wartość z `.env.staging` (`${TRUST_PROXY:-172.29.28.0/22}`; domyślna to tylko przykład z QNAP-a).
- **Liczba skoków (np. `1`) nie działa:** Fastify 5.12.5 traktuje liczbę fail-closed (nie ufa nikomu), więc `req.ip` byłby zawsze adresem nginx i wszyscy klienci dzieliliby jeden licznik limitu. Dlatego backend odrzuca liczbę przy starcie z czytelnym komunikatem – użyj listy IP/CIDR.
- **Podsieć jako `TRUST_PROXY` jest bezpieczna tylko dopóki w sieci `back` są wyłącznie `web`, `api` i `postgres`.** Każdy inny kontener dołączony do `back` (albo profil `real-deps`: redis/mongo) mógłby wysłać do API własny `X-Forwarded-For` i podszyć się pod dowolny adres.
- Wartość spoza `false | true | IP/CIDR,…` (w tym liczba) zatrzymuje start API z błędem.
- Sprawdzenie: 15 logowań z różnymi `X-Forwarded-For` wprost do API (z kontenera) musi dać `429` od 11. próby. Test automatyczny: `test/integration/qa-v3.test.ts`.
- Logi: `docker compose logs api` (JSON, rotacja z `logging: *logging`). Zredagowane: `Authorization`, `Cookie`, `Set-Cookie`, `X-CSRF-Token`, hasła, `API_SECRET`, tokeny, dane karty, e-maile; ciał żądań i query nie ma w logach. **Wyjątek stagingu:** w trybie fake `LoggingFakeMailer` zapisuje całą wiadomość, w tym link magic-linku (z tokenem) – to celowe (brak skrzynki), ale znaczy, że logi stagingu są wrażliwe jak hasło; nie wysyłaj ich nikomu.

## Traefik jako jedyne proxy (wariant opt-in, jeszcze nie włączony)
Produkcja na QNAP-ie **nadal** idzie przez Nginx Proxy Managera (sekcja niżej). Wariant docelowy, także dla VPS: Cloudflare → router → **osobny projekt proxy serwera** (`../edge-proxy`, jak dziś NPM: własny katalog, compose i restart) → hosty przeniesione z NPM (eksport `/data/nginx`, konwerter `../../ops/traefik/npm-to-traefik.mjs` → `dynamic/20-npm-migrated.yml` z raportem TODO) oraz GlucareHub jako zwykły backend: `web` (pliki SPA, sieć `front`), `api` (`/v1/…` i `api.<domena>`, sieć `proxy-edge`, adres `.3`), Traefik instancji stosu (`.4`, nadal czyta `ns-<sub>.yml`). API bierze adres klienta z `CF-Connecting-IP` tylko od proxy (`CLIENT_IP_HEADER`, `CLIENT_IP_HEADER_FROM` = stały adres proxy w `proxy-edge`, `/32`). Potem NPM można zatrzymać. Przełączenie to zmiana dwóch reguł na routerze (adres docelowy NPM → adres proxy albo porty 18443/18081), cofnięcie to przywrócenie zanotowanych wartości; gdy stos przeniesie się na inny serwer, z proxy znikają tylko trasy GlucareHub. Skrypty `../release/01`, `05` i `09` dokładają nakładkę dopiero, gdy obok stosu leży plik `traefik-only.enabled` (tworzy go runbook) – samo wdrożenie kodu niczego nie przełącza. Runbook z kolejnością, sprawdzeniem adresu źródłowego przed przełączeniem i cofnięciem: `../TRAEFIK-ONLY-QNAP.md`; test w Dockerze: `../../ops/traefik/smoke.sh`.

## HTTPS za Nginx Proxy Manager (stan na QNAP-ie do przełączenia na Traefika)
Staging na QNAP-ie nie jest wystawiony po samym HTTP z LAN: przed nim stoi **Nginx Proxy Manager (NPM)** z HTTPS i Cloudflare Access (domena stagingu, np. `glucohost.xyz-365.com`).
```
Internet ─► Cloudflare (Access) ─► NPM :443 (TLS) ─► [web: nginx] ─► [api] ─► [postgres]
                                    sieć front          sieć front+back    sieć back (internal)
```
- **Cookie i adres.** W `.env.staging` ustaw `APP_URL` i `CORS_ORIGIN` na `https://<domena>` oraz **`COOKIE_SECURE=true`**. Przy `COOKIE_SECURE=true` cookie `gh_session`/`gh_csrf` ma atrybut `Secure`, więc **działa tylko adres HTTPS**: wejście przez `http://192.168.68.140:8088` nie utrzyma sesji (przeglądarka nie zapisze cookie). `.env.staging.example` zostawia `COOKIE_SECURE=false` (wariant LAN po HTTP); `false` jest dopuszczalne tylko tam, nigdy na publicznym HTTPS.
- **Wpis NPM.** `npm-glucohost.conf` to **ręczny wpis**, nie wygenerowany z panelu NPM: ponowny zapis hosta w panelu NPM **nadpisze plik** i trzeba go przywrócić. Zawiera: przekierowanie 80 → 443, certyfikat (tylko ścieżki do `fullchain.pem`/`privkey.pem` w `/etc/letsencrypt`; **sekretów w pliku nie ma**), `set_real_ip_from` dla zakresów Cloudflare + `real_ip_header CF-Connecting-IP`, HSTS, `X-Robots-Tag: noindex` i `proxy_pass` do kontenera `web`. Upstream jest rozwiązywany przez resolver Dockera (`127.0.0.11`), nazwa kontenera `glucohost-staging-web-1` wynika z `name: glucohost-staging` w `docker-compose.yml`.
- **Skąd backend zna adres klienta.** NPM wyciąga adres z `CF-Connecting-IP` (tylko gdy żądanie przyszło z zakresu Cloudflare) i wysyła go w `X-Real-IP`; `nginx.conf` (`set_real_ip_from 172.29.32.4; real_ip_header X-Real-IP;`) ufa **wyłącznie** adresowi kontenera NPM w sieci `front`, nadpisuje `X-Forwarded-For`, a API ufa podsieci `back` (`TRUST_PROXY`). Adres `172.29.32.4` to wartość z QNAP-a – po odtworzeniu sieci `front`/kontenera NPM może się zmienić (`docker network inspect glucohost-staging-front`).
- **Zakresy Cloudflare są wpisane ręcznie i bez IPv6.** Lista `set_real_ip_from` w `npm-glucohost.conf` (IPv4) wymaga **okresowej aktualizacji** (źródło: https://www.cloudflare.com/ips/). Jeśli się zdezaktualizuje, NPM przestaje brać `CF-Connecting-IP` z nowych adresów Cloudflare i **limit logowań liczy po adresie Cloudflare**, czyli wszyscy klienci dzielą liczniki. Połączenia przez IPv6 Cloudflare nie są objęte listą.
- **Port 443 tylko dla Cloudflare.** Access działa wyłącznie przez Cloudflare, więc bezpośrednie wejście na IP/port 443 powinno być zablokowane: `allow` tylko dla zakresów Cloudflare + `deny all` (NPM → Access List / `allow`/`deny` w konfiguracji) **albo** Authenticated Origin Pulls (mTLS z Cloudflare). To wymóg, nie ozdoba: staging ma **fałszywe płatności** (każdy zalogowany może „opłacić” zamówienie symulacją) i **linki magic-link w logach** (`dev mail (not sent)`), więc otwarty origin omija Cloudflare Access. Bez takiej blokady każdy, kto trafi wprost w origin, ominie Cloudflare Access; `set_real_ip_from` (zakresy Cloudflare) ufa `CF-Connecting-IP` tylko z adresów Cloudflare, ale nie zamyka dostępu dla pozostałych.
- **Co nie zostało zweryfikowane z repozytorium:** konfiguracja Cloudflare Access, reguły `allow`/`deny` na porcie 443, Authenticated Origin Pulls, faktyczna podsieć `back` i adres NPM – to stan QNAP-a, który tu tylko opisano.

## Wyłączanie
```bash
docker compose --env-file .env.staging stop               # zatrzymanie (dane zostają)
docker compose --env-file .env.staging down               # usunięcie kontenerów i sieci; WOLUMENY ZOSTAJĄ
docker compose --env-file .env.staging down -v            # + usunięcie wolumenów (kasuje bazę stagingu – bezpowrotnie)
docker rmi glucohost-backend:staging                      # opcjonalnie: obraz
```
Nic poza zasobami `glucohost-staging-*` i obrazem `glucohost-backend:staging` nie jest tworzone ani usuwane.

## Panel backupów hosta (manifest skryptu na QNAP)

Nocny backup (pg_dump, zrzuty Mongo, konfiguracja z `ENCRYPTION_KEY`, szyfrowanie resticiem na dysk zewnętrzny i do kopii poza urządzeniem (Google Drive przez rclone)) robi **osobny skrypt na hoście**, nie ta aplikacja: `backend/ops/backup/glucohost-backup.sh` (instalacja, cron i podłączenie panelu: `backend/ops/backup/README.md`). Katalog skryptu wskazuje `BACKUP_HOST_DIR` w `.env.staging` – compose montuje `state/` (tylko odczyt) i `requests/` do API. Po przebiegu zapisuje `manifest.json`. API tylko go czyta (`BACKUP_MANIFEST_PATH`). Zlecenia „zrób teraz” i „usuń” zapisuje jako `run-now.json` albo `delete-<id>.json` w `BACKUP_REQUESTS_DIR` (atomowo, tryb `0600`). Skrypt zagląda tam co minutę.

Oba puste = panel wyłączony. Kontener nie dostaje roota, `docker.sock` ani katalogu z archiwami. Wolumen manifestu montuj tylko do odczytu, katalog zleceń tylko do zapisu. Odtwarzanie jest na QNAP-ie; w API nie ma pobierania ani restore.

Orchestrator w istniejącej pętli (co 30 minut) sprawdza manifest. Gdy kopia jest nieaktualna (`stale`) albo ostatni test odtworzenia ma `ok: false`, idzie jeden mail na `BACKUP_ALERT_EMAIL` (ten sam mailer: Resend / outbox), najwyżej raz na 24 godziny. Pusty adres wyłącza alarm: w logu jest `warn`, proces wstaje normalnie. Treść maila nie zawiera błędów ze skryptu ani ścieżek.

Manifest ze skryptu może mieć pola `storage`, `last_run`, `last_request`, `alarms`, `errors`, `generated_at` oraz inne nieznane — parser ich nie odrzuca. Najwyżej 60 wpisów. Status całości `ok` / `partial` / `error`. Cel `offsite` (kopia poza urządzeniem; dawniej `google_drive`, API czyta obie nazwy) bywa `ok` / `missing` / `error`, a migawka spoza retencji kopii poza urządzeniem nie ma tego klucza wcale. Gdy `storage.offsite` = `not_configured`, `missing` na tym celu jest stanem oczekiwanym (w API widać go jako `unverified`, nie jako błąd) i sam nie wysyła alarmu. `stale` liczy tylko cele `ok`. Dochodzą pola `components.offsite`, `offsite`, `runs[]` i `drills[]` (kształty: `backend/openapi.yaml`, `HostBackupManifest`).

## Backup i restore bazy
```bash
./backup-db.sh                                  # → backups/glucohost-<data>.sql.gz dopiero po udanym pg_dump|gzip
docker compose --env-file .env.staging stop api
./restore-db.sh backups/glucohost-<data>.sql.gz # najpierw kopia bieżącej bazy, potem transakcja; wymaga wpisania TAK. Cofnięcie: ./restore-db.sh backups/pre-restore-<data>.sql.gz
docker compose --env-file .env.staging start api
```
`backup-db.sh` to ręczna, doraźna kopia samej bazy Postgres (np. przed wdrożeniem). **Kopią całego środowiska** (Postgres, Mongo, `.env`, katalog stosu, vault, w tym `ENCRYPTION_KEY` w zaszyfrowanym repozytorium) jest kontener `ops/backup/container`; odtworzenie od zera, także na innym sprzęcie: [`ops/backup/RUNBOOK-ODTWARZANIE.md`](../../ops/backup/RUNBOOK-ODTWARZANIE.md).
Kopia z `backup-db.sh` **nie zawiera `ENCRYPTION_KEY`** – trzymaj go osobno. Skrypty `backup-db.sh`/`restore-db.sh` sprawdzono tylko składniowo (`bash -n`); **pg_dump/restore nie były uruchomione** (brak Dockera na maszynie, na której przygotowano pakiet). Wolumen Postgresa można też skopiować na zatrzymanym kontenerze.

## Co zostało zweryfikowane, a co NIE
**Zweryfikowane (maszyna deweloperska, bez Dockera):**
- `npx tsc --noEmit`, pełny `npm test` (patrz raport), `npm run build`.
- Etap `build` Dockerfile'a odtworzony ręcznie: `npm ci` → `npm run build` → `npm ci --omit=dev` w katalogu zawierającym wyłącznie pliki kopiowane do obrazu; wynik uruchomiony Node 20.19 na zależnościach produkcyjnych (bez dev deps). Po przejściu na Node 24 zastąpione budową obrazu (niżej).
- Migracje działają na takim układzie (`dist/migrations`, 4 pliki) – to **poprawka istniejących `Dockerfile`/`Dockerfile.orchestrator`**, które kopiowały je do `/app/migrations`, a `src/db.ts` szuka w `dist/migrations` (API wywaliłoby się przy starcie).
- `docker compose config` (Compose v2.29.7) – plik i `.env.staging` z `init-env.sh` parsują się; profil `real-deps` dodaje `redis` i `mongo`; brak `latest`; brak wymaganego sekretu daje czytelny błąd.
- `nginx -t` na `nginx.conf` (nginx 1.26.3 z pakietu systemowego, z podmienionym upstreamem); proxy, fallback SPA, 404 dla brakującego asset-u i dla `/v1/webhooks/*`.
- Przebieg end-to-end bez Dockera: Postgres (embedded) + API w trybie fake z zestawem zmiennych jak w stagingu + nginx + front zbudowany z `build-front.sh`, w Chromium: rejestracja, `GET /v1/auth/csrf`, POST bez/z `X-CSRF-Token` (403/OK), cookie `gh_session` httpOnly bez `Secure`, logowanie z UI, przeżycie przeładowania, wylogowanie czyszczące oba cookie, zamówienie i symulowana płatność (`staging-pay` → `active`).
- Digesty obrazów odczytane z rejestra Docker Hub (indeksy multi-arch).

**Zweryfikowane w Dockerze (Docker Engine 29.1, amd64, `docker run` bez Compose i bez QNAP-a):**
- `docker build -f deploy/staging/Dockerfile` (Node 24.21.0, zależności produkcyjne); kontener `api` z `read_only` + `tmpfs` + `cap_drop: ALL` jak w `docker-compose.yml`: migracje na `postgres:16.14` z compose, `/healthz` 200.
- `web` na obrazie z compose (nginx 1.31.6) z `nginx.conf` i frontem z `build-front.sh`: `nginx -t`, start z `read_only` + `tmpfs` + `cap_drop: ALL` i czterema `cap_add`, healthcheck `wget`; statusy i nagłówki (SPA, fallback, 404 dla asset-u i `/v1/webhooks/*`, proxy `/v1`) takie same jak na wcześniejszym nginx 1.27.5.

**Plany płatne (Docker Engine 29.8, Compose v5.6, 2026-10-03, bez prawdziwego klucza Stripe):**
- `nginx.conf` na nginx 1.31.6 (digest z compose): `POST /v1/webhooks/stripe` dochodzi do upstreamu z nienaruszonym ciałem (podpis Stripe SDK się zgadza), inne metody 403, `/v1/webhooks`, `/v1/webhooks/`, `…/stripe/`, `…/stripex`, `…/paypal` 404; warianty zapisu (`//`, `%73`, `x/../`) trafiają do API jako dokładnie `/v1/webhooks/stripe`.
- `docker compose config` z `docker-compose.stripe.yml`: `api` w sieciach `back` + `egress`, bez portów; reszta usług bez zmian. Kontener tylko w sieci internal nie rozwiązuje `api.stripe.com`; z siecią `egress` dostaje odpowiedź Stripe.
- `docker compose up` (postgres, redis, api, web, orchestrator z `INSTANCE_RUNTIME=fake`) z `FREE_PLAN_ONLY_TEST_MODE=false` i kluczem-atrapą `sk_test_…`: strażnik produkcji przepuszcza, migracje do `021`, `stripe-sync-prices.js` działa w kontenerze `api` (`read_only`, `cap_drop: ALL`), dochodzi do Stripe (401 za atrapę, klucz zamaskowany), `sk_live_` odrzucony kodem 2. Checkout z kluczem-atrapą → `502 payment_provider_error`, sesja klienta zostaje. Podpisane zdarzenia `endive` przez nginx → API → Redis → orchestrator: `active` → odnowienie → `past_due` → `active`, wszystkie `processed`.

**NIE zweryfikowane:**
- `docker compose up` (Compose na QNAP-ie / Container Station). Możliwe niespodzianki: kolejność startu, natywny moduł `@node-rs/argon2` na architekturze QNAP-a (x86_64 vs ARM – `package-lock.json` zawiera warianty, ale nie testowano na tym sprzęcie).
- Architektura CPU QNAP-a: digesty to indeksy multi-arch (pasują do amd64/arm64), reszta nie sprawdzona.
- Healthchecki kontenerów, limity pamięci (`mem_limit`) i zachowanie na Container Station (QNAP) – część składni Compose bywa tam ograniczona.
- Działanie `SameSite=Lax` w innych przeglądarkach niż Chromium; dostęp z innego urządzenia w LAN.
- `backup-db.sh` / `restore-db.sh` (tylko `bash -n`).
- Czy port 8088 jest wolny na QNAP-ie i czy `192.168.68.140` jest adresem, który ma ten host.

## Nagłówki bezpieczeństwa (nginx.conf)
Wersja z QNAP-a (wdrożona na stagingu): `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `Permissions-Policy` i `Content-Security-Policy`, wszystkie z `always`, w `location /assets/`, `= /index.html` i `/`. **Nie sprawdzone tu w prawdziwym nginx** (na tej maszynie nie ma nginx); test `test/integration/nginx-security-headers.test.ts` sprawdza tylko tekst pliku.
- **`add_header` w `location` kasuje nagłówki z poziomu `server`.** Dlatego pełny zestaw jest powtórzony w każdym `location` frontu. Nowy `location` z własnym `add_header` musi dostać cały zestaw.
- **Hash CSP.** `script-src 'self' 'sha256-…'` pozwala na jedyny inline `<script>` w `app/index.html` (skrypt motywu). Po każdej zmianie jego treści przelicz hash (sha256 bajtów między `<script>` a `</script>`, base64) i podmień go we wszystkich trzech `location`. Polecenie jest w komentarzu w `nginx.conf`; test porównuje hash z `app/index.html`, więc rozjazd wyjdzie w CI. Zły hash = przeglądarka zablokuje skrypt motywu (błysk jasnego motywu), reszta aplikacji działa.
- **HSTS** ustawia NPM (tu jest HTTP z LAN) i **celowo bez `includeSubDomains`**: pod `xyz-365.com` są poddomeny innych usług (m.in. Nightscouty Zosi). Nie dodawaj HSTS ani `includeSubDomains` w tym pliku.
- **Hosty instancji `*-gh.xyz-365.com`** (`INSTANCE_HOST_SUFFIX=-gh`) nie przechodzą przez ten nginx. NPM-owy nginx potrzebuje dla nich wpisu `server_name ~^[a-z0-9-]+-gh\.xyz-365\.com$;` (panel NPM go nie przyjmie, QNAP robi ręczny wpis w `proxy_host`) i certyfikatu origin obejmującego `*.xyz-365.com`; patrz `TEST-MODE-QNAP.md` 4.2.
