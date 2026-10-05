# GlucareHub – backend (szkic / szkielet; dawniej GlucoHost)

Backend SaaS do hostowania instancji Nightscout: API klienta i admina, webhooki Stripe, maszyna stanów subskrypcji, orchestrator (provisioning, reconcile, purge, backup).
TypeScript (Node ≥ 20, ESM), Fastify, PostgreSQL, BullMQ/Redis, Docker (przez własny proxy polityk), MongoDB (współdzielony, baza na tenanta).

Dokumentacja: `docs/STATE-MACHINE.md`, `docs/WEBHOOKS.md`, `docs/ORCHESTRATOR.md`, `docs/schema.sql` (wygenerowany ze schematu), `openapi.yaml`, `docs/DEPLOY.md` (sesja/CORS, wdrożenie), `docs/PAYMENT-METHODS.md`, `docs/ALERT-CHANNELS.md` (kanały alarmów: push, SMS, Telegram, e-mail – P15), `ops/backup/README.md`, **`CONTRACT-DIFF.md`** (rozbieżności z warstwą API frontu).

## Uzgodnienia z UI (zaimplementowane)
1. Stany konta w API klienta: `pending | active | past_due | suspended | deleted` (mapowanie z wewnętrznych; żadna akcja klienta nie prowadzi wprost do `deleted`).
2. Błędy: RFC 7807, `Content-Type: application/problem+json`, pole `code`, dla walidacji `errors[{field,code,message}]`.
3. `Idempotency-Key` (UUID): **wymagany** dla `POST /v1/checkout` (zakładanie instancji) i `POST /v1/me/renew` (płatność); opcjonalny dla `POST /v1/me/instance/restart`. `cancel`/`resume` są naturalnie idempotentne (stan docelowy) i klucza nie zapisują. Klucz + wynik zapisane (tabela `idempotency_keys`), powtórka zwraca ten sam wynik (nagłówek odpowiedzi `Idempotent-Replayed: true`), ten sam klucz z innym ciałem ⇒ 422 `idempotency_key_reuse`, równoległe użycie ⇒ 409 `idempotency_in_progress`.
4. `suspended` ⇒ odpowiedź subskrypcji ma `dataRetainedUntil` (= `delete_after`) i `suspensionReason` (`payment`|`admin`; poza `suspended` null). Zawieszenie ręczne (`suspended_by_admin`) jest odporne na płatności (ale nie bezterminowe: ta sama retencja 60+14 dni) – docs/STATE-MACHINE.md.
5. Odpowiedź o płatności ma `blikMode`: `recurring` | `manual_renewal` (dla innych metod `null`).

## Uruchomienie lokalne (bez Dockera)

**Uwaga:** backend **nie wczytuje pliku `.env`** (brak dotenv; `src/api/main.ts` czyta tylko `process.env`). `.env.example` to lista zmiennych dla wdrożenia (`NODE_ENV=production`, hosty z docker-compose) – nie nadaje się do lokalnego uruchomienia bez zmian. Zmienne ustaw w shellu (`export`) albo przez `node --env-file`.

### Tryb A – `npm run dev:api:fake` (zalecany do pracy nad UI; bez Stripe, Redisa, Dockera)
Uruchamia prawdziwe trasy API na **fake'ach** (`src/dev-runtime.ts`): `FakePaymentProvider`, `FakeContainerRuntime`, `FakeMongoAdmin`, `MemoryStorage`, kolejka `InProcessQueue` **z pętlą workera** (co `DEV_WORKER_INTERVAL_MS`, domyślnie 500 ms; zatrzymywana przy SIGINT/SIGTERM) oraz opróżnianie outboxa e-maili (mail nie wychodzi – jest logowany jako `dev mail (not sent)`, z linkiem magic linku). Webhooki zostają więc przetwarzane bez ręcznego `drain()`. Plany są zasiewane automatycznie (`seedPlans`, idempotentnie).

```bash
cd backend
npm install
npm run dev:pg      # PostgreSQL (embedded-postgres) w osobnym terminalu; wypisze DATABASE_URL (domyślnie postgres://glucohost:glucohost@localhost:54329/glucohost)
export DATABASE_URL=postgres://glucohost:glucohost@localhost:54329/glucohost
export JWT_SECRET=$(openssl rand -base64 48)        # >= 32 znaki
export ENCRYPTION_KEY=$(openssl rand -base64 32)    # base64 z 32 bajtów
export NODE_ENV=development CORS_ORIGIN=http://localhost:5173 APP_URL=http://localhost:5173   # CORS_ORIGIN/APP_URL = adres frontu
npm run dev:api:fake            # = tsx src/api/main.ts --fakes  (albo: DEV_FAKES=true npm run dev:api)  → http://localhost:3000
npm run create-admin -- admin@example.com 'haslo-min-10-znakow'   # opcjonalnie; wypisze sekret TOTP (migracje wykonuje start API)
```
- Webhook Stripe (symulacja płatności): podpis `t=<ts>,v1=HMAC_SHA256(secret,"<ts>.<body>")` liczony sekretem z `STRIPE_WEBHOOK_SECRET` albo domyślnym `whsec_fake_test_secret` (`FakePaymentProvider.sign` w `src/fakes/fake-payments.ts`; przykład użycia: `/workspace/smoke/launcher.ts`, endpoint `/pay`).
- **Zabezpieczenie:** tryb fake jest **odrzucany przy `NODE_ENV=production`** (proces kończy się błędem przy starcie). Nie ma w nim prawdziwych płatności ani prawdziwych instancji (kontenery są udawane).
- Tryb fake nie ma Redisa, więc kolejka jest w pamięci procesu: po restarcie niewykonane zadania przepadają (zdarzenia `received` w `webhook_events` odtwarza dopiero `sweepUnprocessedWebhooks` w schedulerze orchestratora, którego w tym trybie nie ma).

### Tryb B – `npm run dev:api` (prawdziwe zależności)
`buildFromEnv` **zawsze** tworzy klienta Redisa (`REDIS_URL`, domyślnie `redis://localhost:6379`) i kolejkę BullMQ oraz `StripePaymentProvider`. Bez działającego Redisa API nie obsłuży kolejki (ioredis próbuje się łączyć w nieskończoność), a bez kluczy Stripe płatności nie zadziałają. Wymagane zmienne:

| Zmienna | Po co |
|---|---|
| `DATABASE_URL`, `JWT_SECRET`, `ENCRYPTION_KEY` | jak wyżej (zawsze wymagane) |
| `REDIS_URL` | działający Redis (BullMQ) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | klucze **testowe** Stripe; bez nich `createCheckout` kończy się błędem, a webhooki nie przejdą weryfikacji podpisu |
| + worker | zadania kolejki (webhooki, provisioning) przetwarza **orchestrator** (`npm run dev:orchestrator`: dodatkowo Docker przez docker-guard, Mongo, S3) – samo API ich nie wykonuje |

```bash
npm run migrate && npm run seed            # seed: plany ze stripe_price_id = NULL – uzupełnić przed płatnościami recurring
npm run create-admin -- admin@example.com 'haslo-min-10-znakow'
npm run dev:api                            # http://localhost:3000  (GET /healthz, GET /readyz, GET /v1/plans)
npm run dev:orchestrator                   # wymaga Redisa, Dockera, Mongo i S3 – patrz niżej
```

Sesja: cookie `gh_session` (httpOnly) + CSRF (`GET /v1/auth/csrf` → cookie `gh_csrf`, nagłówek `X-CSRF-Token` na mutacjach); `Authorization: Bearer` działa tylko przy `SESSION_BEARER_ENABLED=true` (domyślnie `false`; ustaw `true` dla skryptów `curl` z tokenem, np. `smoke/flow.sh`). Tryb `dev:api:fake` też ustawia cookie. CORS z `credentials` wymaga konkretnego `CORS_ORIGIN` – szczegóły i ograniczenie `SameSite=Lax`: `docs/DEPLOY.md`. Staging w sieci domowej (nginx + API na fake'ach, HTTP, `COOKIE_SECURE=false`): `deploy/staging/README-STAGING.md` (nie uruchamiany; lista blokad przed stagingiem z prawdziwą orkiestracją). Metody płatności (`GET /v1/payment-methods`, `PAYMENT_METHODS`): `docs/PAYMENT-METHODS.md`. Proxy i logi: `TRUST_PROXY` (domyślnie `false`; za nginx/Traefikiem lista IP/CIDR podsieci proxy, np. `172.29.28.0/22` – liczba skoków nie działa w Fastify 5 i jest odrzucana), `LOG_LEVEL`, redakcja sekretów w logach pino, zredukowany `webhook_events.payload` – `docs/DEPLOY.md`, `docs/WEBHOOKS.md`. Retencja: zawieszenie przez admina ma ten sam zegar co brak płatności (60 + 14 dni, `RETENTION_DAYS`/`DELETION_WARNING_DAYS`) – `docs/STATE-MACHINE.md`.
Pełny stos (Postgres, Redis, Mongo, docker-guard, Traefik, API, orchestrator): `docker-compose.yml` – **nie był budowany ani uruchamiany**.

## Testy

```bash
npm test               # wszystko (vitest)
npm run test:unit      # czyste funkcje: maszyna stanów, czas, kryptografia, docker-guard
npm run test:int       # integracyjne na prawdziwym PostgreSQL
npm run typecheck
```

- **Testcontainers nie są używane** – na maszynie deweloperskiej nie ma Dockera. Zamiast tego testy integracyjne startują **prawdziwy PostgreSQL (embedded-postgres, PG 18 z npm)** na losowym porcie, osobna baza na plik testowy. Można wskazać własny serwer: `TEST_DATABASE_URL=postgres://…`.
- Stripe, Docker, Mongo, S3, poczta i Redis są za interfejsami (`src/ports.ts`); testy używają implementacji fake (`src/fakes/`, kolejka `InProcessQueue`). Podpis webhooka jest sprawdzany prawdziwym SDK Stripe na wygenerowanym nagłówku.
- Czas sterowany `FakeClock` – testy dat (grace, retencja, koniec miesiąca, zmiana czasu) nie czekają.
- Vitest 5 (wymaga Node ≥ 22.12; repo jest na Node 24); hasła: `@node-rs/argon2` (natywny `argon2` nie zbudował się na tej maszynie).

## Czego nie zweryfikowano (nie uruchamiane na tej maszynie)
- Tryb `dev:api:fake` sprawdzony uruchomieniem procesu (start, `GET /v1/billing/capabilities`, odmowa przy `NODE_ENV=production`) i testem end-to-end na fake'ach; nie był używany z przeglądarką ani z prawdziwym Redisem.
- Stripe: `StripePaymentProvider` (poza weryfikacją podpisu), BLIK `recurring` (API w preview – dostępność na koncie nieznana), PayPal recurring, SEPA Debit i Przelewy24 (tylko `allowed_payment_method_types`, nie uruchamiane na Stripe test), Apple/Google Pay (= `card`, konfiguracja konta poza backendem), przypięta wersja API.
- Pakiet `deploy/staging/`: `docker build`/`docker compose up` NIE były uruchamiane (brak Dockera na maszynie deweloperskiej); sprawdzono `docker compose config`, `nginx -t`, build i start na zależnościach produkcyjnych oraz przebieg w Chromium na Postgresie/nginx poza kontenerami.
- Cookie/CSRF sprawdzone testami na `inject` (nie w przeglądarce, nie przez HTTPS/proxy); działanie `SameSite=Lax` między prawdziwymi domenami frontu i API nie było testowane.
- `DockerContainerRuntime` (prawdziwy Docker), `docker-guard` działa tylko na testach jednostkowych polityki (34), nie na prawdziwym sockecie.
- `MongoAdminImpl`, `mongodump`/`mongorestore`, `S3Storage` (MinIO), BullMQ na prawdziwym Redisie.
- Dockerfile'e, `docker-compose.yml` (składnia YAML sparsowana, nic nie zbudowano), Traefik + Cloudflare DNS-01, flagi `wollomatic/socket-proxy`, `restore-test.sh`.
- Poczta: tylko `FakeMailer`; brak produkcyjnego wysyłania.
- Obciążenie i realne zużycie pamięci (założenie 192 MB/instancja).

## Struktura
```
src/api/            trasy Fastify, schematy zod, RFC 7807
src/services/       logika: konta, checkout, subskrypcje (applyEvent), webhooki, idempotencja, admin
src/domain/         czyste funkcje: maszyna stanów, czas, pojemność, subdomeny, mapowanie statusów klienta, jednostki glikemii (glucose-units.ts, glycemia-defs.ts)
src/orchestrator/   saga provisioning, reconcile, purge, scheduler, handlery jobów
src/i18n/           język i formaty wiadomości odbiorcy: locale (resolveLocale), format (czas, data, liczby, glikemia), zone, msg() (ICU) i katalogi catalog/*.json
src/infra/          implementacje produkcyjne (Stripe, Docker, Mongo, S3, docker-guard)
src/fakes/          implementacje testowe
migrations/         SQL NNN_opis.sql (patrz „Migracje”)   docs/schema.sql – podgląd schematu
test/               unit/ integration/
```

## Migracje
Runner (`src/db.ts`, start API) wykonuje `migrations/*.sql` w kolejności nazw i zapamiętuje **nazwę** pliku w `schema_migrations`. Dlatego:
- nowa migracja = następny wolny numer po najwyższym w `migrations/` (`NNN_opis.sql`, małe litery i `_`); unikalność prefiksu sprawdza `test/unit/migrations-naming.test.ts`;
- dwie gałęzie z tym samym numerem: przed scaleniem drugiej przenumeruj jej plik na kolejny wolny (dopóki nigdzie nie został zastosowany);
- zastosowanego pliku nie wolno przemianować (wykonałby się drugi raz). Stąd historyczne pary `012_aaps_legacy_android`/`012_account_erase_on_last_purge` i `018_alert_resolved`/`018_plan_catalog` zostają – test ma je na liście wyjątków.
