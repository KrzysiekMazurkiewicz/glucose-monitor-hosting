# Przejście na glucarehub.com (QNAP)

> **Stan na 6.10.2026:** instancje przeniesione (`CUTOVER-KROK-PO-KROKU.md`, nagłówek). Fragmenty o NPM (certyfikat i vhosty w sekcji 1, cofnięcie vhostów w sekcji 4) są nieaktualne: ruch obsługuje projekt `proxy` (`deploy/TRAEFIK-ONLY-QNAP.md`).


Jedno wdrożenie: nowe instancje od razu na `glucarehub.com`, istniejące Nightscouty dostają nowy adres i **zostawiają stary** na czas przejściowy. Kontenery i dane Mongo nie są ruszane. Ten plik nie przełącza ruchu i nie zawiera sekretów.

Domena jest kupiona w Cloudflare. Dzisiejszy staging, który migracja zostawia jako drugi Host, to `xyz-365.com` (instancje `<sub>-gh.xyz-365.com`, panel `glucohost.xyz-365.com`). Pliki w `deploy/staging/` opisują ten układ i ten dokument ich nie przepisuje.

**Komendy na QNAP-ie (staging, konto `krzymaz`).** Działający stos jest uruchomiony czterema plikami compose: `docker-compose.yml`, `docker-compose.test-mode.yml`, `docker-compose.stripe.yml` i `/share/Container/glucohost-staging/docker-compose.aaps.yml`. Do tego `docker compose build`, `run` i `up` wymagają własnego `DOCKER_CONFIG` (Container Station nie pozwala temu kontu zapisać konfiguracji dockera, inaczej kończą się błędem `permission denied`). Wszędzie niżej, gdzie występuje `$DC`, chodzi o pełne polecenie z czterema plikami, `--env-file .env.staging` i `--profile real-deps`, zdefiniowane w kroku B0 pliku `CUTOVER-KROK-PO-KROKU.md`. Ten dokument jest źródłem prawdy o mechanizmie, a `CUTOVER-KROK-PO-KROKU.md` zawiera te same kroki jako gotowe komendy dla QNAP-a.

## Docelowe hosty

| Host | Rola |
|---|---|
| `glucarehub.com` | apex (strona, Email Routing) |
| `app.glucarehub.com` | panel |
| `api.glucarehub.com` | API, w tym `POST /v1/webhooks/stripe` |
| `<sub>.glucarehub.com` | Nightscout; `BASE_DOMAIN=glucarehub.com`, `INSTANCE_HOST_SUFFIX` pusty |
| `send.glucarehub.com` | nadawca poczty (`MAIL_FROM`) |

`gh_session` i `gh_csrf` zostają host-only (bez atrybutu `Domain`). Cookie z `api.glucarehub.com` nie idzie na `app.` ani na `<sub>.`.

## 1. DNS i certyfikat (zanim cokolwiek w aplikacji)

1. W Cloudflare, strefa `glucarehub.com`, rekordy proxied na ten sam adres co dzisiejszy staging:
   - `A` albo `CNAME` apex `glucarehub.com`
   - `app`
   - `api`
   - wildcard `*.glucarehub.com` (instancje `<sub>.glucarehub.com`)
2. Certyfikat origin na NPM: wildcard `*.glucarehub.com` **oraz osobno** apex `glucarehub.com`. Wildcard nie pokrywa apexu. Wyzwanie DNS-01 (token Cloudflare tylko do tej strefy, nie do repo). `app`, `api`, `send` i `<sub>` są pierwszym poziomem, więc łapie je `*.glucarehub.com`.
3. NPM, **zanim** włączysz wildcard: osobny vhost `app.glucarehub.com`, osobny `api.glucarehub.com` i osobny dla apexu `glucarehub.com` (wildcard apexu nie obejmuje; dokładne nazwy, nie łapane dopiero przez `*`). Wszystkie wskazują na istniejący `web`. Dopiero potem vhost `*.glucarehub.com`. Ruch `<sub>.glucarehub.com` ma iść tą samą drogą co dziś `<sub>-gh.xyz-365.com`: NPM → Traefik → `ns-<sub>:1337`. Middleware w pliku Traefika zostaje `only-npm@file`. Vhosty kopiuj z `deploy/staging/npm-glucohost.conf`: bloki `set_real_ip_from` Cloudflare, `real_ip_header CF-Connecting-IP`, `X-Forwarded-Proto https`. Bez nich limity żądań widzą adres Cloudflare. Wildcard dla instancji to ręczny wpis z regexem `server_name` (panel NPM go nie przyjmie, patrz komentarz w `nginx.conf` i `TEST-MODE-QNAP.md` 4.2), z `Host $host` do Traefika. Adres NPM w sieci musi zostać ten z `00-only-npm.yml` (`sourceRange`). Kolejność vhostów nie ma znaczenia (dokładny `server_name` wygrywa z wildcardem), ale `app`, `api` i apex muszą istnieć. Stary vhost `glucohost.xyz-365.com` zostaje na czas okna: maile z magic linkiem wysłane przed cutoverem prowadzą na stary `APP_URL`, a sesje (cookie host-only) nie przechodzą na nowy host, więc klienci logują się ponownie.
4. HSTS na tych vhostach **bez** `includeSubDomains`, dopóki wildcard TLS (`*.glucarehub.com` i apex) nie działa w przeglądarce. Z `includeSubDomains` przeglądarka zapamięta HTTPS także dla hostów, które jeszcze nie mają certyfikatu.
5. Sprawdź w przeglądarce, że `https://app.glucarehub.com` i `https://api.glucarehub.com/healthz` mają certyfikat, zanim ruszysz bazę. Sam DNS bez certyfikatu zostawia uploadery na błędzie TLS.

Rekordów dla `send` **nie** dodawaj jako proxied A/CNAME: Resend podaje tam MX i TXT (SPF) oraz `resend._domainkey` (DKIM), a CNAME z nimi się wyklucza. Wildcard `*` ich nie przesłania, bo rekord dokładny wygrywa.

Stripe, tylko gdy płatności są włączone (przy `FREE_PLAN_ONLY_TEST_MODE=true` pomiń cały ten blok), zanim ruszysz bazę (backend przyjmuje jeden `STRIPE_WEBHOOK_SECRET`, więc dwa endpointy naraz nie zadziałają):

1. W Stripe dodaj endpoint `https://api.glucarehub.com/v1/webhooks/stripe` (zapisany na **te same** zdarzenia co dotychczasowy: każdy endpoint dostaje własną kopię zdarzenia, a obsługa dedupuje po `event_id`, więc dwa naraz nie szkodzą). Ma on własny sekret `whsec_…`.
2. Nowy sekret wpisz do `.env.staging` (`STRIPE_WEBHOOK_SECRET`) w kroku 2 sekcji 3, razem z resztą zmiennych. Stary endpoint zostaw do końca kroku 7 sekcji 3.
3. Po restarcie API (krok 7 sekcji 3) wyślij z panelu Stripe testowe zdarzenie na nowy endpoint (200) i dopiero wtedy usuń stary. Adresy zwrotne checkoutu i portalu składają się z `APP_URL`, więc zmieniają się same.

Poczta, zanim pójdzie mail do właścicieli: w Resend zweryfikuj `send.glucarehub.com` (SPF i DKIM). From: `noreply@send.glucarehub.com`. Reply-To: `support@glucarehub.com`. Skrzynki `support@`, `hello@`, `billing@`, `privacy@`, `security@` zostają na apexie (Email Routing).

## 2. Zmienne w `.env.staging`

Procesy, które już działają, trzymają stary env do czasu odtworzenia kontenera. Skrypt czyta env **kontenera, w którym go uruchomisz**, nie plik na dysku sam z siebie.

**Dwa pliki env.** `api` i `orchestrator` ładują `[.env.staging, .env.testmode]`, a późniejszy wygrywa. `.env.testmode` ma `BASE_DOMAIN`, `INSTANCE_HOST_SUFFIX`, `MAIL_FROM` i `TRAEFIK_*`. Te zmienne zmieniasz **w `.env.testmode`** (wpis tylko w `.env.staging` jest cicho nadpisywany starą wartością). Do `.env.staging` idą `APP_URL`, `CORS_ORIGIN`, `COOKIE_SECURE`, `CONTACT_EMAIL_DOMAIN`, `STRIPE_WEBHOOK_SECRET`, `LEGACY_*`, `CUTOVER_EXCLUDE` i `AAPS_DOWNLOAD_BASE_URL`. Compose do interpolacji bierze tylko `--env-file .env.staging`: `docker-guard` czyta `BASE_DOMAIN` i `INSTANCE_HOST_SUFFIX` stamtąd, więc ustaw je też tam i odtwórz guarda razem z resztą.

**Warunek wstępny:** `TRAEFIK_MODE=file`. Inna wartość: skrypt kończy kodem 2 i wypisuje `domain:cutover writes Traefik files; set TRAEFIK_MODE=file`. Nie idź dalej.

| Zmienna | Wartość |
|---|---|
| `BASE_DOMAIN` | `glucarehub.com` |
| `INSTANCE_HOST_SUFFIX` | puste |
| `APP_URL` | `https://app.glucarehub.com` |
| `CORS_ORIGIN` | `https://app.glucarehub.com` |
| `COOKIE_SECURE` | `true` |
| `MAIL_FROM` | `noreply@send.glucarehub.com` |
| `CONTACT_EMAIL_DOMAIN` | `glucarehub.com` |
| `LEGACY_HOST_DAYS` | `60` |
| `LEGACY_BASE_DOMAIN` | `xyz-365.com` |
| `LEGACY_INSTANCE_HOST_SUFFIX` | `-gh` |
| `TRAEFIK_MODE` | `file` |
| `TRAEFIK_DYNAMIC_DIR` | katalog, w którym leżą `ns-<sub>.yml` |
| `TRAEFIK_TLS` | `false` |
| `TRAEFIK_ENTRYPOINT` | `web` |
| `TRAEFIK_ROUTER_MIDDLEWARES` | `only-npm@file` |
| `AAPS_DOWNLOAD_BASE_URL` | puste albo `https://app.glucarehub.com` (linki do APK i QR; ustawione na starą domenę zostają stare) |
| `STRIPE_WEBHOOK_SECRET` | `whsec_…` nowego endpointu (sekcja 1) |
| `CUTOVER_EXCLUDE` | puste albo lista po przecinku (subdomena lub etykieta legacy); skrypt i tak je pomija |

`BASE_DOMAIN` musi różnić się od `LEGACY_BASE_DOMAIN`. Skrypt to sprawdza i przy równych albo pustym `LEGACY_BASE_DOMAIN` kończy się błędem, zanim cokolwiek zapisze. `LEGACY_*` jest zapasem, gdy plik Traefika nie ma reguły `Host()`. Przy istniejącym `ns-<sub>.yml` skrypt bierze stary host z pliku (`<sub>-gh.xyz-365.com`). Dopasowanie etykiety legacy jest ścisłe: gdy ustawione jest `LEGACY_INSTANCE_HOST_SUFFIX` albo `INSTANCE_HOST_SUFFIX`, przyjmowany jest tylko ten sufiks, nie dowolny. Puste szablony URL (`MAGIC_LINK_URL_TEMPLATE` i checkout) składają się z `APP_URL`.

Opcjonalnie (front z `build-front.sh` woła `/v1` na własnym originie, więc zwykle niepotrzebne): gdy panel na starej domenie woła API na nowej, `CORS_ORIGIN` ma **oba** originy (po przecinku, bez spacji w środku originu): `https://glucohost.xyz-365.com,https://app.glucarehub.com`. Gdy panel jest już na `app.glucarehub.com`, zostaw sam nowy origin.

Front budujesz skryptem `deploy/staging/build-front.sh` (sam ustawia `VITE_API_MODE=http`). Adres istniejącej instancji przychodzi z API (`url`). Podgląd nazwy w kreatorze bierze domenę ze zmiennych **skryptu**, nie `VITE_*`: `INSTANCE_BASE_DOMAIN=glucarehub.com INSTANCE_HOST_SUFFIX= ./build-front.sh` (ustawiona, ale pusta zmienna zostaje pusta; bez niej skrypt przyjmie `-gh` i `xyz-365.com`). `VITE_*` podane z zewnątrz skrypt nadpisuje. Na QNAP-ie front z nową domeną wgrywa `release/07-front.sh cutover` (z klonu repo na wydaniu: buduje lokalnie, robi kopię `web.bak-front-<znacznik>` i wgrywa do ISTNIEJĄCEGO katalogu `web/`, bo kontener `web` trzyma jego inode), jak w kroku B6 pliku `CUTOVER-KROK-PO-KROKU.md`.

## 3. Kolejność na QNAP

Nie używaj `docker exec` w starym API. Ten proces ma `BASE_DOMAIN=xyz-365.com` i sufiks `-gh`. Cutover w nim kończy się błędem i **nie** zapisuje starego hosta jako `canonical_host`.

1. DNS, certyfikat i Stripe z sekcji 1. Stary `*.xyz-365.com` zostaje.
2. Wpisz zmienne z sekcji 2 do właściwych plików (`.env.testmode`, `.env.staging`). **Nie** odtwarzaj jeszcze procesów. Każde `docker compose up -d` odtworzy kontenery z nowym env przed krokiem 6, więc w tym czasie używaj tylko `build` i `run`.
3. Zbuduj obrazy z kodem tego PR-a, bez restartu: `$DC build api orchestrator` (przy wdrożeniu kodu robi to Backend, a cutover zaczyna się, gdy obrazy już są). Skrypt, migracja 029 i nowy routing są tylko w nowym obrazie.
4. Uruchom **jednorazowy** kontener z usługi `orchestrator` (tylko ona ma zamontowane `traefik/dynamic`; `api` jest `read_only` i katalogu nie widzi). `run` czyta oba pliki env w chwili startu, więc nowe wartości już obowiązują. Wzór: `$DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js <flagi>`. Env kontenera to zmienne z sekcji 2 (w szczególności `BASE_DOMAIN`, pusty `INSTANCE_HOST_SUFFIX`, `LEGACY_*`, `TRAEFIK_MODE=file`). Kontener widzi bazę i katalog `traefik/dynamic` (ten sam, co orchestrator).
5. W tym kontenerze (ta sama komenda `run`, inne polecenie), najpierw migracja schematu, potem podgląd, potem zapis:

   ```bash
   node dist/scripts/migrate.js
   node dist/scripts/domain-cutover.js --except zosiam,mama
   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --apply
   ```

   `node dist/scripts/migrate.js` nakłada też `029_instance_host_unique.sql` (po `028`, której nie zmieniamy): częściowe unikalne indeksy na `canonical_host` i `legacy_host`, tylko `WHERE NOT NULL`. NULL może się powtarzać (dwa NULL zostają). Powtórne odpalenie jest idempotentne.

   Samo `node dist/scripts/domain-cutover.js` to dry-run (nic nie zapisuje). Log to linie JSON (subdomena, stary host, nowy host, data końca, listy `excluded` i `held`, licznik `errors`). Nie ma tam adresów e-mail. Skrypt nie woła Nightscouta po HTTP i nie rusza kontenerów. Dry-run bez `--only` i bez `--all-confirmed` nadal działa i wypisuje `excluded` oraz `held`.

   `--apply` bez `--only a,b,c` albo bez `--all-confirmed` razem z denylistą (`--except` / `CUTOVER_EXCLUDE` / `RESERVED_SUBDOMAINS_EXTRA`) kończy kodem 2 i nic nie zapisuje. Sprawdzenie jest przed otwarciem puli bazy. Dwie drogi zapisu: `--only a,b` (lista dopuszczonych: tylko te subdomeny albo etykiety legacy) albo `--all-confirmed` razem z denylistą (wystarczy jedna niepusta pozycja). Samo `--all-confirmed` bez denylisty też kończy kodem 2. Denylista wygrywa z `--only`: nazwa na obu listach jest pomijana.

   `--except zosiam,mama` to domyślne wyłączenie na stagingu: subdomena albo etykieta legacy (`zosiam-gh` też pasuje). Tych dwóch nazw nie zgaduj dalej. Pełnej listy Nightscoutów rodziny nie ma w tym pliku. Poproś na QNAP-ie o `docker ps` (nazwy kontenerów i hosty) i dopisz brakujące do `--except` albo do `CUTOVER_EXCLUDE` / `RESERVED_SUBDOMAINS_EXTRA`. Te dwie zmienne skrypt pomija zawsze, także bez flagi. Pominięte subdomeny są w raporcie dry-run i `--apply` (`excluded`). Nie ruszaj ich plików.

   Subskrypcja `suspended` albo `scheduled_deletion` jest pomijana nawet gdy `instances.status` to `running`, w dry-run i przy `--apply`. W raporcie pole `held` ma powód (`{subdomain, reason}`). Nie ma zmiany pliku, bazy ani maila `domain_moved`.

   Błąd `writeRoute` jednej instancji nie przerywa pozostałych. Raport JSON ma `errors`. Na końcu, gdy `errors` jest większe od zera, kod wyjścia jest różny od 0. Odmowa, gdy jedyny Host w pliku jest w domenie `BASE_DOMAIN`, nadal przerywa całość przed zapisem.

6. Dla każdej instancji `running`, która nie jest wyłączona: plik `ns-<sub>.yml` dostaje router `Host(\`<sub>.glucarehub.com\`)` i **zostawia** router `Host(\`<sub>-gh.xyz-365.com\`)` (`ns-<sub>-legacy`) na tym samym serwisie `http://ns-<sub>:1337`, z tymi samymi middleware. To nie jest 301. POST i API-secret działają na obu hostach. W bazie `canonical_host` = nowy host, `legacy_host` + `legacy_until` = stary host i teraz + `LEGACY_HOST_DAYS`. Drugi `--apply` nie przedłuża daty.

   Instancja `stopped` dostaje te same trzy kolumny w bazie i **nie** dostaje pliku. Po wznowieniu `publishRoute` składa oba routery. Kontener i Mongo zostają.
7. Dopiero teraz odtwórz API, orchestrator i `docker-guard` (`up -d`), żeby wstały z nowym env. `publishRoute` czyta `canonical_host` i otwarte `legacy_host`, więc restart nie ściera drugiego routera. Uzgadnianie tras porównuje treść pliku z bazą i przepisuje go, gdy się rozjechał (nie tylko gdy pliku brakuje).
8. Mail do właściciela, raz na instancję (także `stopped`), świadomie (nie przy starcie procesu):

   ```bash
   node dist/scripts/domain-cutover.js --except zosiam,mama --notify --dry-run
   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --notify --apply
   ```

   `--apply` tylko kolejkuje szablon `domain_moved` (PL/EN: nowy URL i data końca starego). Wysyła go najbliższe opróżnienie outboxu orchestratora. Drugi `--notify --apply` nie dokłada wiersza. Gdy wysyłka w outboxie jest `failed`, ponowienie czyści znacznik i klucz deduplikacji:

   ```bash
   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --notify --renotify --apply
   ```

   Wiersz `sent` zostaje. Drugi mail sam nie wyjdzie.
9. Po `legacy_until` orchestrator w zadaniu `legacyHosts` (przed uzgadnianiem tras) zdejmuje stary router pod blokadą wiersza i czyści kolumny. Równoległy `--expire` nie wpisuje starego routera z powrotem. Ręcznie, też z podglądem, z nowego env:

   ```bash
   node dist/scripts/domain-cutover.js --expire --dry-run
   node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --expire --apply
   ```

   **Przed 60. dniem** (np. T-14 dni) sprawdź dwie rzeczy, bo wygaszenie ticka nie pyta o nic i po nim uploader ze starym adresem traci dane po cichu: (1) czy ktoś jeszcze pisze na `*-gh.xyz-365.com` (logi dostępu Traefika, po hostach z `legacy_host`); (2) czy każdy właściciel dostał mail: `SELECT status, count(*) FROM email_outbox WHERE template='domain_moved' GROUP BY 1` ma nie zawierać `failed` ani `pending` (`failed` ponów przez `--notify --renotify --apply`). Jeśli ktoś nadal pisze na stary adres, przedłuż okno albo dopisz go do `CUTOVER_EXCLUDE`.

Tick orchestratora (`legacyHosts`) wygasza sam, z `maintenance: true`, więc nie wpada w bramkę `--only` / `--all-confirmed`. Ręczne `--expire --apply` tę bramkę ma.

## 4. Cofnięcie

Rollback jest bezpieczny tylko dopóki nie powstały nowe instancje: nowa instancja dostaje `canonical_host` na nowej domenie i nie ma `legacy_host`, więc rollback jej nie cofnie, a po powrocie do starego env jej adres z panelu przestanie działać. Na czas okna ustaw `MAX_INSTANCES=0` (albo zamroź rejestrację) i przed rollbackiem sprawdź, czy dry-run nie loguje `no-legacy-host`. Każda taka linia to instancja do ręcznego rozstrzygnięcia przed cofnięciem.

Dopóki `legacy_until` nie minął:

```bash
node dist/scripts/domain-cutover.js --rollback --dry-run
node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --rollback --apply
```

W pliku zostaje tylko stary host, `canonical_host` wraca na niego, kolumny legacy są puste. Znacznik „mail już poszedł” zostaje (drugi mail sam nie wyjdzie). Potem, w tej kolejności:

1. W `.env.testmode` przywróć `BASE_DOMAIN=xyz-365.com`, `INSTANCE_HOST_SUFFIX=-gh`, `MAIL_FROM`; w `.env.staging` `APP_URL` / `CORS_ORIGIN` (`https://glucohost.xyz-365.com`), `STRIPE_WEBHOOK_SECRET` starego endpointu i `AAPS_DOWNLOAD_BASE_URL`. Rollback `--apply` obejmuje też instancje `stopped` (tylko baza, plik zostaje).
2. Odbuduj front ze starym podglądem nazwy: `INSTANCE_BASE_DOMAIN=xyz-365.com INSTANCE_HOST_SUFFIX=-gh ./build-front.sh`.
3. Cofnij vhosty NPM (`app` / `api` / wildcard `glucarehub.com`), jeśli ruch panelu ma z powrotem iść starą domeną.
4. Webhook Stripe: stary endpoint dalej istnieje (zostawiasz go do końca przejścia), więc wystarczy sekret z punktu 1. Nowy endpoint usuń dopiero po udanym powrocie.
5. Odtwórz procesy. DNS `glucarehub.com` można zostawić; ruch instancji z powrotem idzie starym hostem.

Gdy nowe pliki są już na dysku, a procesy jeszcze nie wstają: nie kasuj katalogu `traefik/dynamic`. `--rollback --apply` składa poprzedni pojedynczy Host z wartości `legacy_host` w bazie.
