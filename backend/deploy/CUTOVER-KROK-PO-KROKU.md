# Cutover na glucarehub.com: instrukcja krok po kroku (QNAP)

Ściągawka dla osoby, która robi przejście sama. Opis mechanizmu, zmiennych i cofnięcia jest w `DOMENA-GLUCAREHUB.md`; tu jest kolejność i gotowe komendy dla stagingu na QNAP-ie. Ten plik nie zawiera sekretów, a Ty nie wklejaj ich do czatu ani do repo.

**Zanim zaczniesz**
- Wdrożenie kodu z tego wydania jest już zrobione (`api` i `orchestrator` ze świeżych obrazów, migracje 028 i 029 w bazie). Skrypt `domain-cutover` istnieje tylko w nowych obrazach.
- Cutover robisz osobno, w spokojnej chwili. Nie łącz go z wdrożeniem kodu.
- Domena nie przełącza niczego sama: do kroku 6 stare adresy `*-gh.xyz-365.com` działają jak dotąd.

## Część A. Panele (nie dotykają kontenerów)

1. **Cloudflare (strefa `glucarehub.com`)**: rekordy *proxied* na ten sam adres co dzisiejszy staging: `@` (apex), `app`, `api` i wildcard `*`. Rekordów dla `send` **nie** dodawaj jako proxied A/CNAME (patrz punkt 2).
2. **Resend**: dodaj domenę `send.glucarehub.com`, wpisz w Cloudflare rekordy, które Resend poda (MX, TXT SPF, `resend._domainkey` DKIM, **bez** proxy) i poczekaj na status *Verified*. Nadawca to `noreply@send.glucarehub.com`.
3. **Cloudflare Email Routing (apex)**: skrzynki `support@`, `hello@`, `billing@`, `privacy@`, `security@` przekierowane na Twój adres (adres docelowy trzeba potwierdzić mailem). Reply-To maili systemowych to `support@glucarehub.com`.
4. **NPM**:
   - Certyfikat Let's Encrypt z wyzwaniem DNS-01 (token Cloudflare tylko do tej strefy, uprawnienie Zone:DNS:Edit, wpisany w NPM, nie do repo): wildcard `*.glucarehub.com` **oraz osobno** apex `glucarehub.com`.
   - Vhosty `app.glucarehub.com`, `api.glucarehub.com` i apex `glucarehub.com`, każdy na ten sam upstream co dziś `glucohost.xyz-365.com` (kontener `glucohost-staging-web-1`, port 80). Skopiuj bloki Cloudflare real-ip z `npm-glucohost.conf`. HSTS **bez** `includeSubDomains`, dopóki wildcard TLS nie działa.
   - Wildcard dla instancji to ręczny wpis jak istniejący dla `-gh` (panel NPM go nie przyjmie): `server_name ~^[a-z0-9-]+\.glucarehub\.com$;`, `proxy_pass http://glucohost-staging-traefik-1:80`, `Host $host`, WebSockets. Dokładne vhosty (`app`, `api`, apex) wygrywają z regexem, ale muszą istnieć.
   - Stary vhost `glucohost.xyz-365.com` **zostaje** na czas okna przejściowego.
   - Sprawdź w przeglądarce: `https://app.glucarehub.com` i `https://api.glucarehub.com/healthz` (certyfikat poprawny).
5. **Stripe** (tylko jeśli płatności są włączone): dodaj endpoint `https://api.glucarehub.com/v1/webhooks/stripe` na te same zdarzenia co obecny i zapisz jego nowy `whsec_…`. Stary endpoint zostaw do końca.
6. **Telegram (BotFather)**: `/setname` zmienia nazwę wyświetlaną. Czy da się zmienić sam @handle, nie jestem pewien. Jeśli nie, nowy bot znaczy nowe połączenia odbiorców. `TELEGRAM_BOT_USERNAME` zmieniasz tylko wtedy, gdy zakładasz nowego bota.

## Część B. QNAP (po sprawdzeniu HTTPS z punktu 4)

Zaloguj się jako `krzymaz` i ustaw środowisko pracy (to samo w każdej sesji):

```bash
export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH
export DOCKER_CONFIG=$HOME/.docker-cutover; mkdir -p "$DOCKER_CONFIG"   # obejście: Container Station nie pozwala temu kontu zapisać konfiguracji dockera
cd /share/Container/glucohost-staging/backend/deploy/staging
# TA SAMA lista plików co działający stos (cztery pliki, w tym stripe i aaps), inaczej odtworzone kontenery zgubią część konfiguracji:
DC="docker compose -f docker-compose.yml -f docker-compose.test-mode.yml -f docker-compose.stripe.yml -f /share/Container/glucohost-staging/docker-compose.aaps.yml --env-file .env.staging --profile real-deps"
```

1. **Kopie bezpieczeństwa:**
   ```bash
   ./backup-db.sh
   cp -p .env.testmode  .env.testmode.bak-cutover-$(date +%m%d-%H%M)
   cp -p .env.staging   .env.staging.bak-cutover-$(date +%m%d-%H%M)
   ```
2. **Zmienne** (edytuj w File Station albo `vi`, bez wklejania sekretów):

   | Plik | Zmienna | Wartość |
   |---|---|---|
   | `.env.testmode` | `BASE_DOMAIN` | `glucarehub.com` |
   | `.env.testmode` | `INSTANCE_HOST_SUFFIX` | puste |
   | `.env.testmode` | `MAIL_FROM` | `noreply@send.glucarehub.com` |
   | `.env.staging` | `BASE_DOMAIN` i `INSTANCE_HOST_SUFFIX` | te same wartości (stąd `docker-guard` bierze interpolację; dziś jest tam ostrzeżenie „BASE_DOMAIN is not set”) |
   | `.env.staging` | `APP_URL`, `CORS_ORIGIN` | `https://app.glucarehub.com` |
   | `.env.staging` | `COOKIE_SECURE` | `true` |
   | `.env.staging` | `CONTACT_EMAIL_DOMAIN` | `glucarehub.com` |
   | `.env.staging` | `LEGACY_HOST_DAYS` | `60` |
   | `.env.staging` | `LEGACY_BASE_DOMAIN`, `LEGACY_INSTANCE_HOST_SUFFIX` | `xyz-365.com`, `-gh` |
   | `.env.staging` | `STRIPE_WEBHOOK_SECRET` | nowy `whsec_…` (jeśli płatności włączone) |
   | `.env.staging` | `AAPS_DOWNLOAD_BASE_URL` | puste albo `https://app.glucarehub.com` |
   | `.env.staging` | `CUTOVER_EXCLUDE` | opcjonalnie lista po przecinku |

   `TRAEFIK_MODE` musi być `file` (inaczej skrypt kończy się kodem 2). **Nie** uruchamiaj jeszcze `up -d` dla `api` i `orchestrator`: do kroku 6 używaj wyłącznie `run`.
3. **Podgląd (nic nie zapisuje).** W `--except` wpisz subdomeny instancji rodziny, których nie wolno ruszać (domyślnie `zosiam,mama`; pełną listę sprawdź w `docker ps`):
   ```bash
   $DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --except zosiam,mama
   ```
   Raport to linie JSON: sprawdź listy `excluded` i `held` oraz `errors` równe 0.
4. **Zapis** (dopiero po zadowalającym podglądzie):
   ```bash
   $DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --apply
   grep -h 'Host(' traefik/dynamic/ns-*.yml     # tylko reguły hostów: każdy plik powinien mieć nowy host i router -legacy ze starym
   ```
5. **Odtworzenie procesów z nowym env** (to jest chwila przestoju API na kilkadziesiąt sekund):
   ```bash
   $DC up -d --no-deps api orchestrator docker-guard
   docker ps --filter label=com.docker.compose.project=glucohost-staging --format '{{.Names}} {{.Status}}'
   curl -s -o /dev/null -w '%{http_code}\n' https://api.glucarehub.com/healthz     # 200
   curl -s -o /dev/null -w '%{http_code}\n' https://api.glucarehub.com/readyz      # 200
   ```
6. **Front** z nową domeną w podglądzie nazwy instancji (na komputerze z Node 24, w `backend/deploy/staging`):
   ```bash
   INSTANCE_BASE_DOMAIN=glucarehub.com INSTANCE_HOST_SUFFIX= ./build-front.sh
   ```
   Skrypt buduje do `deploy/staging/web` (w repo na tym komputerze). Na QNAP-ie zrób najpierw kopię `cp -a web web.bak-cutover-$(date +%m%d-%H%M)`, potem wgraj zawartość **do istniejącego** katalogu `web/` (nie podmieniaj samego katalogu, bo kontener `web` trzyma jego inode), np. `rsync -a --delete web/ krzymaz@192.168.68.140:/share/Container/glucohost-staging/backend/deploy/staging/web/`.
7. **Maile do właścicieli (raz na instancję), świadomie:**
   ```bash
   $DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --except zosiam,mama --notify --dry-run
   $DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --notify --apply
   ```
   Wysyła je najbliższe opróżnienie outboxu orchestratora. `failed` ponów przez `--notify --renotify --apply`.
8. **Test od początku do końca:** konto testowe, plan darmowy, nowa instancja. Adres ma być `<sub>.glucarehub.com`, `https://<sub>.glucarehub.com/api/v1/status` ma dać 200 albo 401, a stary `<sub>-gh.xyz-365.com` istniejących instancji nadal ma działać.
9. **Po ok. 46 dniach (T-14 do wygaszenia, 60 dni to `LEGACY_HOST_DAYS`)** sprawdź, czy ktoś jeszcze pisze na `*-gh.xyz-365.com` (logi dostępu Traefika) i czy każdy właściciel dostał mail: `SELECT status, count(*) FROM email_outbox WHERE template='domain_moved' GROUP BY 1` bez `failed` i `pending`. Wygaszenie robi orchestrator sam; ręcznie: `--expire --dry-run`, potem `--all-confirmed --except … --expire --apply`.

## Cofnięcie

Bezpieczne tylko dopóki nie powstały nowe instancje na nowej domenie (jej `--rollback` nie cofnie). Na czas okna ustaw `MAX_INSTANCES=0`. Dopóki `legacy_until` nie minął:

```bash
$DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --rollback --dry-run
$DC run --rm --no-deps orchestrator node dist/scripts/domain-cutover.js --all-confirmed --except zosiam,mama --rollback --apply
```

Potem: przywróć z kopii `.env.testmode.bak-cutover-*` i `.env.staging.bak-cutover-*` (`cp -p`), zbuduj front ze starym podglądem (`INSTANCE_BASE_DOMAIN=xyz-365.com INSTANCE_HOST_SUFFIX=-gh ./build-front.sh`, wgraj jak w kroku 6), odtwórz procesy tym samym `$DC up -d --no-deps api orchestrator docker-guard`, a vhosty NPM `app`/`api`/wildcard `glucarehub.com` wyłącz, jeśli panel ma wrócić na starą domenę. Katalogu `traefik/dynamic` nie kasuj.
