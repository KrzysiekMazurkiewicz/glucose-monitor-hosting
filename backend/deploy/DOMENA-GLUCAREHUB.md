# Przejście na glucarehub.com (QNAP)

Jedno wdrożenie: nowe instancje od razu na `glucarehub.com`, istniejące Nightscouty dostają nowy adres i **zostawiają stary** na czas przejściowy. Kontenery i dane Mongo nie są ruszane. Ten plik nie przełącza ruchu i nie zawiera sekretów.

Domena jest kupiona w Cloudflare. Dzisiejszy staging, który migracja zostawia jako drugi Host, to `xyz-365.com` (instancje `<sub>-gh.xyz-365.com`, panel `glucohost.xyz-365.com`). Pliki w `deploy/staging/` opisują ten układ i ten dokument ich nie przepisuje.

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
   - `send` (poczta; nie musi iść na QNAP, jeśli Resend/Email Routing tak mówi)
   - wildcard `*.glucarehub.com` (instancje `<sub>.glucarehub.com`)
2. Certyfikat origin na NPM: wildcard `*.glucarehub.com` **oraz osobno** apex `glucarehub.com`. Wildcard nie pokrywa apexu. Wyzwanie DNS-01 (token Cloudflare tylko do tej strefy, nie do repo). `app`, `api`, `send` i `<sub>` są pierwszym poziomem, więc łapie je `*.glucarehub.com`.
3. NPM, **zanim** włączysz wildcard: osobny vhost `app.glucarehub.com` i osobny vhost `api.glucarehub.com` (dokładne nazwy, nie łapane dopiero przez `*`). Oba wskazują na istniejący `web`. Dopiero potem vhost `*.glucarehub.com`. Ruch `<sub>.glucarehub.com` ma iść tą samą drogą co dziś `<sub>-gh.xyz-365.com`: NPM → Traefik → `ns-<sub>:1337`. Middleware w pliku Traefika zostaje `only-npm@file`.
4. HSTS na tych vhostach **bez** `includeSubDomains`, dopóki wildcard TLS (`*.glucarehub.com` i apex) nie działa w przeglądarce. Z `includeSubDomains` przeglądarka zapamięta HTTPS także dla hostów, które jeszcze nie mają certyfikatu.
5. Sprawdź w przeglądarce, że `https://app.glucarehub.com` i `https://api.glucarehub.com/healthz` mają certyfikat, zanim ruszysz bazę. Sam DNS bez certyfikatu zostawia uploadery na błędzie TLS.

Poczta, zanim pójdzie mail do właścicieli: w Resend zweryfikuj `send.glucarehub.com` (SPF i DKIM). From: `noreply@send.glucarehub.com`. Reply-To: `support@glucarehub.com`. Skrzynki `support@`, `hello@`, `billing@`, `privacy@`, `security@` zostają na apexie (Email Routing).

## 2. Zmienne w `.env.staging`

Procesy, które już działają, trzymają stary env do czasu odtworzenia kontenera. Skrypt czyta env **kontenera, w którym go uruchomisz**, nie plik na dysku sam z siebie.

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
| `CUTOVER_EXCLUDE` | puste albo lista po przecinku (subdomena lub etykieta legacy); skrypt i tak je pomija |

`BASE_DOMAIN` musi różnić się od `LEGACY_BASE_DOMAIN`. Skrypt to sprawdza i przy równych albo pustym `LEGACY_BASE_DOMAIN` kończy się błędem, zanim cokolwiek zapisze. `LEGACY_*` jest zapasem, gdy plik Traefika nie ma reguły `Host()`. Przy istniejącym `ns-<sub>.yml` skrypt bierze stary host z pliku (`<sub>-gh.xyz-365.com`). Dopasowanie etykiety legacy jest ścisłe: gdy ustawione jest `LEGACY_INSTANCE_HOST_SUFFIX` albo `INSTANCE_HOST_SUFFIX`, przyjmowany jest tylko ten sufiks, nie dowolny. Puste szablony URL (`MAGIC_LINK_URL_TEMPLATE` i checkout) składają się z `APP_URL`.

Na czas przejścia, gdy panel na starej domenie woła API na nowej, `CORS_ORIGIN` ma **oba** originy (po przecinku, bez spacji w środku originu): `https://glucohost.xyz-365.com,https://app.glucarehub.com`. Gdy panel jest już na `app.glucarehub.com`, zostaw sam nowy origin.

Front budowany na ten staging: `VITE_API_MODE=http`. Adres istniejącej instancji przychodzi z API (`url`). Podgląd nazwy w kreatorze bierze domenę z env builda: `VITE_INSTANCE_BASE_DOMAIN=glucarehub.com` i pusty `VITE_INSTANCE_HOST_SUFFIX`.

## 3. Kolejność na QNAP

Nie używaj `docker exec` w starym API. Ten proces ma `BASE_DOMAIN=xyz-365.com` i sufiks `-gh`. Cutover w nim kończy się błędem i **nie** zapisuje starego hosta jako `canonical_host`.

1. DNS i certyfikat z sekcji 1. Stary `*.xyz-365.com` zostaje.
2. Wpisz zmienne z sekcji 2 do `.env.staging`. **Nie** odtwarzaj jeszcze API i orchestratora.
3. Uruchom **jednorazowy** kontener z już podstawionym nowym env i pełnym env stagingu: `BASE_DOMAIN=glucarehub.com`, pusty `INSTANCE_HOST_SUFFIX`, `LEGACY_BASE_DOMAIN=xyz-365.com`, `LEGACY_INSTANCE_HOST_SUFFIX=-gh`, `TRAEFIK_MODE=file`. Kontener widzi bazę i katalog `traefik/dynamic` (ten sam, co orchestrator).
4. W tym kontenerze, najpierw migracja schematu, potem podgląd, potem zapis:

   ```bash
   npm run migrate
   npm run domain:cutover -- --except zosiam,mama
   npm run domain:cutover -- --all-confirmed --except zosiam,mama --apply
   ```

   `npm run migrate` nakłada też `029_instance_host_unique.sql` (po `028`, której nie zmieniamy): częściowe unikalne indeksy na `canonical_host` i `legacy_host`, tylko `WHERE NOT NULL`. NULL może się powtarzać (dwa NULL zostają). Powtórne odpalenie jest idempotentne.

   Samo `npm run domain:cutover` to dry-run (nic nie zapisuje). Log to linie JSON (subdomena, stary host, nowy host, data końca, listy `excluded` i `held`, licznik `errors`). Nie ma tam adresów e-mail. Skrypt nie woła Nightscouta po HTTP i nie rusza kontenerów. Dry-run bez `--only` i bez `--all-confirmed` nadal działa i wypisuje `excluded` oraz `held`.

   `--apply` bez `--only a,b,c` albo bez `--all-confirmed` razem z denylistą (`--except` / `CUTOVER_EXCLUDE` / `RESERVED_SUBDOMAINS_EXTRA`) kończy kodem 2 i nic nie zapisuje. Sprawdzenie jest przed otwarciem puli bazy. Dwie drogi zapisu: `--only a,b` (lista dopuszczonych: tylko te subdomeny albo etykiety legacy) albo `--all-confirmed` razem z denylistą (wystarczy jedna niepusta pozycja). Samo `--all-confirmed` bez denylisty też kończy kodem 2. Denylista wygrywa z `--only`: nazwa na obu listach jest pomijana.

   `--except zosiam,mama` to domyślne wyłączenie na stagingu: subdomena albo etykieta legacy (`zosiam-gh` też pasuje). Tych dwóch nazw nie zgaduj dalej. Pełnej listy Nightscoutów rodziny nie ma w tym pliku. Poproś na QNAP-ie o `docker ps` (nazwy kontenerów i hosty) i dopisz brakujące do `--except` albo do `CUTOVER_EXCLUDE` / `RESERVED_SUBDOMAINS_EXTRA`. Te dwie zmienne skrypt pomija zawsze, także bez flagi. Pominięte subdomeny są w raporcie dry-run i `--apply` (`excluded`). Nie ruszaj ich plików.

   Subskrypcja `suspended` albo `scheduled_deletion` jest pomijana nawet gdy `instances.status` to `running`, w dry-run i przy `--apply`. W raporcie pole `held` ma powód (`{subdomain, reason}`). Nie ma zmiany pliku, bazy ani maila `domain_moved`.

   Błąd `writeRoute` jednej instancji nie przerywa pozostałych. Raport JSON ma `errors`. Na końcu, gdy `errors` jest większe od zera, kod wyjścia jest różny od 0. Odmowa, gdy jedyny Host w pliku jest w domenie `BASE_DOMAIN`, nadal przerywa całość przed zapisem.

5. Dla każdej instancji `running`, która nie jest wyłączona: plik `ns-<sub>.yml` dostaje router `Host(\`<sub>.glucarehub.com\`)` i **zostawia** router `Host(\`<sub>-gh.xyz-365.com\`)` (`ns-<sub>-legacy`) na tym samym serwisie `http://ns-<sub>:1337`, z tymi samymi middleware. To nie jest 301. POST i API-secret działają na obu hostach. W bazie `canonical_host` = nowy host, `legacy_host` + `legacy_until` = stary host i teraz + `LEGACY_HOST_DAYS`. Drugi `--apply` nie przedłuża daty.

   Instancja `stopped` dostaje te same trzy kolumny w bazie i **nie** dostaje pliku. Po wznowieniu `publishRoute` składa oba routery. Kontener i Mongo zostają.
6. Dopiero teraz odtwórz API i orchestrator, żeby wstały z nowym env. `publishRoute` czyta `canonical_host` i otwarte `legacy_host`, więc restart nie ściera drugiego routera. Uzgadnianie tras porównuje treść pliku z bazą i przepisuje go, gdy się rozjechał (nie tylko gdy pliku brakuje).
7. Mail do właściciela, raz na instancję (także `stopped`), świadomie (nie przy starcie procesu):

   ```bash
   npm run domain:cutover -- --except zosiam,mama --notify --dry-run
   npm run domain:cutover -- --all-confirmed --except zosiam,mama --notify --apply
   ```

   `--apply` tylko kolejkuje szablon `domain_moved` (PL/EN: nowy URL i data końca starego). Wysyła go najbliższe opróżnienie outboxu orchestratora. Drugi `--notify --apply` nie dokłada wiersza. Gdy wysyłka w outboxie jest `failed`, ponowienie czyści znacznik i klucz deduplikacji:

   ```bash
   npm run domain:cutover -- --all-confirmed --except zosiam,mama --notify --renotify --apply
   ```

   Wiersz `sent` zostaje. Drugi mail sam nie wyjdzie.
8. Po `legacy_until` orchestrator w zadaniu `legacyHosts` (przed uzgadnianiem tras) zdejmuje stary router pod blokadą wiersza i czyści kolumny. Równoległy `--expire` nie wpisuje starego routera z powrotem. Ręcznie, też z podglądem, z nowego env:

   ```bash
   npm run domain:cutover -- --expire --dry-run
   npm run domain:cutover -- --all-confirmed --except zosiam,mama --expire --apply
   ```

   Tick orchestratora (`legacyHosts`) wygasza sam, z `maintenance: true`, więc nie wpada w bramkę `--only` / `--all-confirmed`. Ręczne `--expire --apply` tę bramkę ma.

## 4. Cofnięcie

Dopóki `legacy_until` nie minął:

```bash
npm run domain:cutover -- --rollback --dry-run
npm run domain:cutover -- --all-confirmed --except zosiam,mama --rollback --apply
```

W pliku zostaje tylko stary host, `canonical_host` wraca na niego, kolumny legacy są puste. Znacznik „mail już poszedł” zostaje (drugi mail sam nie wyjdzie). Potem, w tej kolejności:

1. W `.env.staging` przywróć `BASE_DOMAIN=xyz-365.com`, `INSTANCE_HOST_SUFFIX=-gh`, `APP_URL` / `CORS_ORIGIN` (`https://glucohost.xyz-365.com`), `MAIL_FROM`.
2. Odbuduj front ze starym podglądem nazwy: `VITE_INSTANCE_BASE_DOMAIN` i `VITE_INSTANCE_HOST_SUFFIX` takie jak przed przełączeniem (`VITE_API_MODE=http`).
3. Cofnij vhosty NPM (`app` / `api` / wildcard `glucarehub.com`), jeśli ruch panelu ma z powrotem iść starą domeną.
4. URL webhooka Stripe, jeśli był przestawiony na `https://api.glucarehub.com/v1/webhooks/stripe`, wróć na dotychczasowy URL panelu.
5. Odtwórz procesy. DNS `glucarehub.com` można zostawić; ruch instancji z powrotem idzie starym hostem.

Gdy nowe pliki są już na dysku, a procesy jeszcze nie wstają: nie kasuj katalogu `traefik/dynamic`. `--rollback --apply` składa poprzedni pojedynczy Host z wartości `legacy_host` w bazie.
