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
3. NPM: hosty `app.glucarehub.com` i `api.glucarehub.com` (albo jeden vhost panelu, jeśli API jest na tym samym originie co dziś) wskazują na istniejący `web`. Ruch `<sub>.glucarehub.com` ma iść tą samą drogą co dziś `<sub>-gh.xyz-365.com`: NPM → Traefik → `ns-<sub>:1337`. Middleware w pliku Traefika zostaje `only-npm@file` (albo to, co jest w `TRAEFIK_MIDDLEWARES`).
4. Sprawdź w przeglądarce, że `https://app.glucarehub.com` i `https://api.glucarehub.com/healthz` mają certyfikat, zanim ruszysz bazę. Sam DNS bez certyfikatu zostawia uploadery na błędzie TLS.

Poczta, zanim pójdzie mail do właścicieli: w Resend zweryfikuj `send.glucarehub.com` (SPF i DKIM). From: `noreply@send.glucarehub.com`. Reply-To: `support@glucarehub.com`. Skrzynki `support@`, `hello@`, `billing@`, `privacy@`, `security@` zostają na apexie (Email Routing).

## 2. Zmienne w `.env.staging`

Procesy, które już działają, trzymają stary env do czasu odtworzenia kontenera. Skrypt migracji czyta **nowy** env z tego pliku i istniejące pliki Traefika. Nie ustawiaj nowego `BASE_DOMAIN` w działającym API przed migracją plików.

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

`LEGACY_BASE_DOMAIN` i `LEGACY_INSTANCE_HOST_SUFFIX` są zapasem, gdy plik Traefika nie ma reguły `Host()`. Przy istniejącym `ns-<sub>.yml` skrypt bierze stary host z pliku (`<sub>-gh.xyz-365.com`). Puste szablony URL (`MAGIC_LINK_URL_TEMPLATE` i checkout) składają się z `APP_URL`.

Front budowany na ten staging: `VITE_API_MODE=http`, `VITE_DOMAIN` / `VITE_INSTANCE_BASE_DOMAIN` mogą zostać puste w runtime — adres istniejącej instancji przychodzi z API (`url`), nie ze stałej. Podgląd nazwy w kreatorze (zanim instancja istnieje) bierze domenę z env builda; ustaw `VITE_INSTANCE_BASE_DOMAIN=glucarehub.com` i pusty `VITE_INSTANCE_HOST_SUFFIX`.

## 3. Kolejność na QNAP

1. DNS i certyfikat z sekcji 1. Stary `*.xyz-365.com` zostaje.
2. Wpisz zmienne z sekcji 2 do `.env.staging`. **Nie** odtwarzaj jeszcze API i orchestratora.
3. Wejdź do katalogu backendu w kontenerze, który widzi bazę i katalog `traefik/dynamic` (ten sam, co orchestrator).
4. Podgląd, nic nie zapisuje:

   ```bash
   npm run domain:cutover
   ```

   To samo co `npm run domain:cutover -- --dry-run`. Log to linie JSON (subdomena, stary host, nowy host, data końca). Nie ma tam adresów e-mail. Skrypt nie woła Nightscouta po HTTP i nie rusza kontenerów. Nie ma w nim domyślnej listy nazw Zosi ani rodziny — bierze wiersze `running` tego `HOST_ID`.
5. Gdy podgląd pokazuje oczekiwane pary hostów:

   ```bash
   npm run domain:cutover -- --apply
   ```

   Dla każdej instancji `running`: plik `ns-<sub>.yml` dostaje router `Host(\`<sub>.glucarehub.com\`)` i **zostawia** router `Host(\`<sub>-gh.xyz-365.com\`)` (`ns-<sub>-legacy`) na tym samym serwisie `http://ns-<sub>:1337`, z tymi samymi middleware. To nie jest 301. POST i API-secret działają na obu hostach. W bazie `canonical_host` = nowy host, `legacy_host` + `legacy_until` = stary host i teraz + `LEGACY_HOST_DAYS`. Drugi `--apply` nie przedłuża daty.
6. Dopiero teraz odtwórz API i orchestrator, żeby wstały z nowym env. `publishRoute` czyta `canonical_host` i otwarte `legacy_host`, więc restart nie ściera drugiego routera.
7. Mail do właściciela, raz na instancję, świadomie (nie przy starcie procesu):

   ```bash
   npm run domain:cutover -- --notify --dry-run
   npm run domain:cutover -- --notify --apply
   ```

   `--apply` tylko kolejkuje szablon `domain_moved` (PL/EN: nowy URL i data końca starego). Wysyła go najbliższe opróżnienie outboxu orchestratora. Drugi `--notify --apply` nie dokłada wiersza.
8. Po `legacy_until` orchestrator w zadaniu `legacyHosts` (przed uzgadnianiem tras) zdejmuje stary router i czyści kolumny. Ręcznie, też z podglądem:

   ```bash
   npm run domain:cutover -- --expire --dry-run
   npm run domain:cutover -- --expire --apply
   ```

   Wygaszanie uruchamiaj z `BASE_DOMAIN=glucarehub.com`. Proces ze starym `BASE_DOMAIN` nie powinien wołać `--expire`.

Instancja, która nie jest `running`, nie dostaje pliku. Kontener `ns-<sub>` i baza Mongo zostają.

## 4. Cofnięcie

Dopóki `legacy_until` nie minął:

```bash
npm run domain:cutover -- --rollback --dry-run
npm run domain:cutover -- --rollback --apply
```

W pliku zostaje tylko stary host, `canonical_host` wraca na niego, kolumny legacy są puste. Znacznik „mail już poszedł” zostaje (drugi mail sam nie wyjdzie). Potem przywróć w `.env.staging` poprzednie `BASE_DOMAIN=xyz-365.com`, `INSTANCE_HOST_SUFFIX=-gh`, `APP_URL` / `CORS_ORIGIN` (`https://glucohost.xyz-365.com`), `MAIL_FROM` i odtwórz procesy. DNS `glucarehub.com` można zostawić; ruch instancji z powrotem idzie starym hostem. Stripe webhook, jeśli był przestawiony na `api.glucarehub.com`, wróć na dotychczasowy URL panelu.

Gdy nowe pliki są już na dysku, a procesy jeszcze nie wstają: nie kasuj katalogu `traefik/dynamic`. `--rollback --apply` składa poprzedni pojedynczy Host z wartości `legacy_host` w bazie.
