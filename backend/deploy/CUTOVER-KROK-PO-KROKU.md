# Cutover na glucarehub.com: instrukcja dla osoby wykonującej (QNAP)

> **Stan na 6.10.2026:** przeniesienie **instancji** zrobione (wszystkie aktywne mają `<nazwa>.glucarehub.com` i stary adres do 5.12.2026, maile `domain_moved` wysłane). Panel, poczta i Stripe nadal na dawnych adresach (`APP_URL`, `MAIL_FROM`, webhook) – to osobny krok. **Kroki NPM (A4, cofnięcie vhostów) są nieaktualne:** TLS i hosty `glucarehub.com` obsługuje projekt `proxy` (`deploy/edge-proxy`, `deploy/TRAEFIK-ONLY-QNAP.md`). Polecenia `$DC` uzupełnij o `-f $ST/docker-compose.traefik-only.yml`, gdy istnieje plik `traefik-only.enabled`.


Kolejność i komendy dla stagingu na QNAP-ie. Źródłem prawdy o mechanizmie, zmiennych i cofnięciu jest `DOMENA-GLUCAREHUB.md` z tego samego commita. Ta ściągawka zawiera te same kroki jako gotowe komendy i jest z nim zgodna. Ten plik nie zawiera sekretów. Format jest celowo prosty (bez tabel, komendy w krótkich liniach), żeby przeżył kopiowanie z terminala i czatu. Ta sama treść jest w wersji z przyciskami „Kopiuj" na stronie przygotowanej przez zespół.

## Kto co robi

- Backend (sesja pracująca w repo): kod, testy i przekazanie sha wydania (komunikat „GOTOWE DO WDROŻENIA"). Nie wdraża kodu na staging.
- Wykonawca (agent QNAP): wdrożenie kodu z gita według `release/README.md`, a potem cutover: panele z Części A i polecenia z Części B.
- Właściciel (Krzysztof): konta Stripe, BotFather i Resend, lista instancji rodziny, wyraźne „tak" przed mailami do właścicieli.

## Warunki startu Części B

Część A można robić wcześniej. Część B zaczynasz dopiero, gdy wszystkie trzy punkty są prawdziwe:

1. Kod wydania jest wdrożony według `release/README.md` (kroki 1 do 7) i spełnia kryteria „dobrze" z jego kroku 6, razem z frontem w trybie staging.
2. HTTPS działa dla app.glucarehub.com i api.glucarehub.com (koniec Części A).
3. Masz od Krzysztofa listę instancji rodziny, które nie wchodzą w przenosiny.

Sekretów (klucz Resend, `whsec_…`) nie wklejasz do czatu ani do repo. Wpisujesz je wyłącznie do plików env na QNAP-ie.

## Część A. Panele (kolejność ma znaczenie, żaden krok nie dotyka kontenerów)

**A1. Cloudflare, strefa glucarehub.com.** Rekordy proxied na ten sam adres co dzisiejszy staging: `@` (apex), `app`, `api` i wildcard `*`. Rekordów dla `send` nie dodawaj jako proxied A ani CNAME.

**A2. Resend.** Dodaj domenę `send.glucarehub.com` i wpisz w Cloudflare rekordy, które poda Resend (MX, TXT SPF, `resend._domainkey` DKIM, bez proxy). Poczekaj na status Verified. Nadawca maili to `noreply@send.glucarehub.com`. Klucz API: jeśli obecny klucz jest ograniczony do domeny xyz-365.com, wystaw nowy z dostępem do `send.glucarehub.com` i wpisz go jako `RESEND_API_KEY` w pliku env, w którym już jest, bezpośrednio na QNAP-ie. Skrypt cutoveru go nie używa, korzysta z niego orchestrator przy wysyłce maili.

**A3. Cloudflare Email Routing (apex).** Skrzynki `support@`, `hello@`, `billing@`, `privacy@` i `security@` przekieruj na wskazany adres (potwierdź go mailem). Reply-To maili systemowych to `support@glucarehub.com`.

**A4. Nginx Proxy Manager.**

- Certyfikat Let's Encrypt z wyzwaniem DNS-01 (token Cloudflare tylko do tej strefy, uprawnienie Zone:DNS:Edit, wpisany w NPM): wildcard `*.glucarehub.com` i osobno apex `glucarehub.com`.
- Vhosty `app.glucarehub.com`, `api.glucarehub.com` i `glucarehub.com`, każdy na ten sam upstream co dziś `glucohost.xyz-365.com` (kontener `glucohost-staging-web-1`, port 80). Bloki Cloudflare real-ip skopiuj z `npm-glucohost.conf`. HSTS bez `includeSubDomains`, dopóki wildcard TLS nie działa.
- Wildcard dla instancji to ręczny wpis (panel NPM go nie przyjmie). Sklonuj istniejący wpis dla `-gh` i zmień tylko certyfikat oraz `server_name` na poniższy regex. Dokładne vhosty (app, api, apex) wygrywają z regexem, ale muszą istnieć.
- Stary vhost `glucohost.xyz-365.com` zostaje na czas okna przejściowego.
- Test w przeglądarce: `https://app.glucarehub.com` i `https://api.glucarehub.com/healthz` z poprawnym certyfikatem.

```
server_name ~^[a-z0-9-]+\.glucarehub\.com$;
```

**A5. Stripe (tylko jeśli płatności są włączone).** Dodaj endpoint `https://api.glucarehub.com/v1/webhooks/stripe` na te same zdarzenia co dotychczasowy. Zapisz jego nowy sekret `whsec_…`, wpiszesz go w kroku B2. Starego endpointu nie usuwaj.

**A6. Telegram (BotFather).** `/setname` zmienia nazwę wyświetlaną na GlucareHub. Czy da się zmienić sam @handle bota, nie jestem pewien. Jeśli nie, nowy bot oznacza nowe połączenia odbiorców, a `TELEGRAM_BOT_USERNAME` zmieniasz tylko przy nowym bocie.

## Część B. QNAP

**B0. Przygotowanie sesji.** Zaloguj się przez ssh jako `krzymaz`. Ten blok wklejasz na początku każdej nowej sesji, bo zmienne powłoki nie przechodzą między sesjami. Dopisz do `EXCL` pozostałe instancje rodziny po przecinku, bez spacji.

```
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=$HOME/.docker-cutover
mkdir -p "$DOCKER_CONFIG"
cd /share/Container/glucohost-staging/backend/deploy/staging
ST=$PWD
DC="docker compose"
DC="$DC -f $ST/docker-compose.yml"
DC="$DC -f $ST/docker-compose.test-mode.yml"
DC="$DC -f $ST/docker-compose.stripe.yml"
DC="$DC -f /share/Container/glucohost-staging/docker-compose.aaps.yml"
DC="$DC --env-file $ST/.env.staging --profile real-deps"
EXCL=zosiam,mama
TS=$(date +%m%d-%H%M)
```

`DOCKER_CONFIG` to obejście: Container Station nie pozwala temu kontu zapisać konfiguracji dockera, bez tego `compose run` i `up` kończą się błędem „permission denied". Cztery pliki compose to dokładnie ta lista, z którą działa stos. Z mniejszą listą odtworzone kontenery zgubiłyby część konfiguracji (sieć Stripe, ustawienia AAPS).

**B1. Kopie bezpieczeństwa.**

```
./backup-db.sh
cp -p .env.testmode .env.testmode.bak-cutover-$TS
cp -p .env.staging .env.staging.bak-cutover-$TS
```

**B2. Zmienne w plikach env.** Edytuj w File Station albo w `vi`. Nie wklejaj tych plików do czatu.

Plik `.env.testmode`:

```
BASE_DOMAIN=glucarehub.com
INSTANCE_HOST_SUFFIX=
MAIL_FROM=noreply@send.glucarehub.com
```

Plik `.env.staging`:

```
BASE_DOMAIN=glucarehub.com
INSTANCE_HOST_SUFFIX=
APP_URL=https://app.glucarehub.com
CORS_ORIGIN=https://app.glucarehub.com
COOKIE_SECURE=true
CONTACT_EMAIL_DOMAIN=glucarehub.com
LEGACY_HOST_DAYS=60
LEGACY_BASE_DOMAIN=xyz-365.com
LEGACY_INSTANCE_HOST_SUFFIX=-gh
AAPS_DOWNLOAD_BASE_URL=
STRIPE_WEBHOOK_SECRET=whsec_NOWY_SEKRET
```

- `BASE_DOMAIN` i `INSTANCE_HOST_SUFFIX` muszą być w obu plikach. Z `.env.staging` korzysta interpolacja docker-guarda (dziś compose ostrzega tam o braku BASE_DOMAIN).
- `AAPS_DOWNLOAD_BASE_URL` zostaw puste albo wpisz `https://app.glucarehub.com`. `STRIPE_WEBHOOK_SECRET` ustaw tylko, gdy płatności są włączone.
- `TRAEFIK_MODE` musi być `file` (inaczej skrypt kończy się kodem 2).
- Do kroku B5 nie rób `up -d` dla api i orchestratora. Do tego czasu używaj wyłącznie `run`.

**B3. Podgląd (nic nie zapisuje).**

```
$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js --except $EXCL
```

Raport to linie JSON. Sprawdź, że `errors` wynosi 0, a instancje rodziny są na liście `excluded`. Przejrzyj też `held` (pominięte z powodem). Nie idź dalej, jeśli cokolwiek się nie zgadza.

**B4. Zapis.**

```
$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js \
  --all-confirmed --except $EXCL --apply
grep -h 'Host(' traefik/dynamic/ns-*.yml
```

Każdy plik instancji spoza wyłączeń ma teraz nowy host i router `-legacy` ze starym. Pliki instancji wyłączonych zostają bez zmian.

**B5. Odtworzenie procesów z nowym env** (API jest niedostępne przez kilkadziesiąt sekund).

```
$DC up -d --no-deps api orchestrator docker-guard
docker ps --filter label=com.docker.compose.project=glucohost-staging \
  --format '{{.Names}} {{.Status}}'
curl -s -o /dev/null -w '%{http_code}\n' https://api.glucarehub.com/healthz
curl -s -o /dev/null -w '%{http_code}\n' https://api.glucarehub.com/readyz
```

Oczekiwane: kontenery `healthy` i dwa razy 200. Jeśli nie, przejdź do sekcji Cofnięcie.

**B6. Front z nową domeną.** Z komputera z klonem repo na tej samej wersji wydania i z Node 24. Skrypt buduje front z domeną glucarehub.com w podglądzie nazw instancji, robi kopię `web.bak-front-<znacznik>` i wgrywa nowe pliki do ISTNIEJĄCEGO katalogu `web/` (nie podmienia samego katalogu, bo kontener `web` trzyma jego inode).

Strona publiczna ma dwie flagi budowy, obie domyślnie wyłączone (to bezpieczny stan staging i podglądu). Budowa na cutover MUSI je ustawić, inaczej publiczna domena wyjdzie „zamknięta”: bez `VITE_SITE_INDEXABLE=true` plik `robots.txt` ma `Disallow: /` i strony mają `noindex` (Google ich nie zaindeksuje), a bez `VITE_LAUNCHED=true` strona cennika dopisuje „ceny testowe do czasu startu”. Skrypt 07 przekazuje zmienne środowiska do `vite build`, więc wystarczy ustawić je w poleceniu (skryptu nie zmieniamy). Jeśli cutover ma iść przed startem sprzedaży, `VITE_LAUNCHED=true` pomiń (decyduje właściciel), `VITE_SITE_INDEXABLE=true` zostaje.

```
VITE_SITE_INDEXABLE=true VITE_LAUNCHED=true QNAP=krzymaz@192.168.68.140 backend/deploy/release/07-front.sh cutover
```

Odśwież `https://app.glucarehub.com` z wyczyszczonym cache. Tytuł karty to GlucareHub, a kreator nowej instancji pokazuje adres `nazwa.glucarehub.com`. Sprawdź jeszcze `https://glucarehub.com/robots.txt`: ma zawierać `Allow: /` i linię `Sitemap: https://glucarehub.com/sitemap.xml` (nie `Disallow: /`), a strona główna nie ma w `<head>` znacznika `meta name="robots"` z `noindex` (narzędzia przeglądarki).

**B7. Maile do właścicieli o nowym adresie.** Wysyłkę (drugie polecenie) wykonujesz dopiero po wyraźnym „tak" od Krzysztofa. Najpierw podgląd.

```
# 1) podgląd, bez wysyłki
$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js \
  --except $EXCL --notify --dry-run

# 2) po wyraźnym "tak" Krzysztofa
$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js \
  --all-confirmed --except $EXCL --notify --apply
```

Maile wysyła najbliższe opróżnienie outboxu orchestratora. Wiersze ze statusem `failed` ponów, dodając `--renotify` do polecenia z `--apply`.

**B8. Test od początku do końca.** Konto testowe, plan darmowy, nowa instancja. Adres ma być `nazwa.glucarehub.com`, a `https://nazwa.glucarehub.com/api/v1/status` ma odpowiedzieć 200 albo 401. Stary adres `nazwa-gh.xyz-365.com` istniejących instancji nadal ma działać.

**B9. Po około 46 dniach (14 dni przed wygaszeniem).** Okno starego hosta trwa 60 dni (`LEGACY_HOST_DAYS`). Sprawdź w logach dostępu Traefika, czy ktoś jeszcze pisze na `*-gh.xyz-365.com`, oraz status maili. Wynik nie powinien zawierać `failed` ani `pending`. Wygaszenie robi orchestrator sam.

```
docker exec glucohost-staging-postgres-1 psql -U glucohost -d glucohost \
  -c "SELECT status, count(*) FROM email_outbox
      WHERE template='domain_moved' GROUP BY 1"
```

## Cofnięcie

Bezpieczne tylko dopóki nie powstały nowe instancje na nowej domenie, bo ich cofnięcie nie obejmie. Na czas okna ustaw `MAX_INSTANCES=0`. Działa dopóki `legacy_until` nie minął.

```
$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js --rollback --dry-run

$DC run --rm --no-deps orchestrator \
  node dist/scripts/domain-cutover.js \
  --all-confirmed --except $EXCL --rollback --apply
```

- Przywróć pliki env z kopii z kroku B1: `cp -p .env.testmode.bak-cutover-RRRR .env.testmode` i to samo dla `.env.staging` (RRRR to znacznik czasu z nazwy kopii).
- Przywróć front: skopiuj zawartość `web.bak-front-RRRR/` (kopia z kroku B6) z powrotem do `web/`.
- Odtwórz procesy poleceniem z kroku B5 (pierwszy wiersz).
- Jeśli panel ma wrócić na starą domenę, wyłącz vhosty NPM `app`, `api` i wildcard glucarehub.com.
- Katalogu `traefik/dynamic` nie kasuj.
