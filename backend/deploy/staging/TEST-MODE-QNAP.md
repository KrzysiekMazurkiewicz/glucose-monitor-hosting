# GlucoHost – TRYB TESTOWY na QNAP (prawdziwe Nightscouty tylko dla planu darmowego)

> **Stan na 6.10.2026:** Nginx Proxy Manager już nie obsługuje ruchu. Router (443/80) kieruje go do osobnego projektu `proxy` (Traefik, `deploy/edge-proxy`, instrukcja `deploy/TRAEFIK-ONLY-QNAP.md`); stos działa z plikiem-znacznikiem `traefik-only.enabled`. Instancje Nightscout mają adresy `<nazwa>.glucarehub.com` (stare `<nazwa>-gh.xyz-365.com` działają do 5.12.2026). Ten dokument jest historyczny tam, gdzie mówi o NPM i o statusie „nie wdrożone”.


**Status: kod i pakiet przygotowane lokalnie (gałąź `feat/test-mode-free-plan`), NIE wdrożone, NIE uruchomione na QNAP-ie, NIE sprawdzone z prawdziwym Dockerem, Mongo, Traefikiem ani Resend.**
Nic z tego dokumentu nie wolno wykonać na QNAP-ie bez zgody Krzysztofa. **Nightscouty Zosi są nietykalne** – patrz rozdział 5.

## 1. Co to jest
- Plan darmowy (`trial-14d`, cena 0) zakłada **prawdziwą** instancję Nightscout (kontener + baza w Mongo + adres `https://<sub>-gh.xyz-365.com`, przy `INSTANCE_HOST_SUFFIX=-gh`; bez sufiksu: `https://<sub>.<BASE_DOMAIN>`), bez żadnej płatności.
- Plany płatne są **wyłączone**: `GET /v1/plans` pokazuje tylko darmowe, `GET /v1/payment-methods` i `capabilities.methods` są puste, checkout płatnego planu → `404 plan_not_found`.
- Liczba instancji jest ograniczona (`MAX_INSTANCES`, domyślnie **3**). Czwarty checkout → `409 capacity_full`. To tylko wartość startowa: właściciel zmienia limit w panelu (Ustawienia → Miejsca w becie, 0–1000, także powyżej `MAX_INSTANCES` i budżetu pamięci, z ostrzeżeniem), a liczba z panelu ją zastępuje.
- Maile (magic link, „instancja gotowa”) wysyła Resend z `noreply@xyz-365.com`. Bez klucza maile tylko trafiają do logu.
- Routing przez **Traefik file provider**: orchestrator zapisuje pliki konfiguracji, Traefik **nie ma dostępu do Dockera** i nie widzi zmiennych środowiskowych kontenerów klientów (`API_SECRET`, `MONGODB_URI`).

```
Internet ─► Cloudflare ─► NPM :443 (cert origin *.xyz-365.com; host *-gh.xyz-365.com) ─► traefik :80 ─► ns-<sub>:1337   (Nightscout klienta)
                          │                                          (file provider, sieć glucohost-ns)
                          └─► web (nginx) ─► api ─► postgres/redis     (panel i API: glucohost.xyz-365.com)
orchestrator ─► docker-guard ─► /var/run/docker.sock   (tylko kontenery saas=true, nazwy ns-<sub>, sieć glucohost-ns)
orchestrator ─► mongo (admin) ;  Nightscout ─► mongo (własna baza, użytkownik readWrite tylko na nią)
```

## 2. Uczciwy przegląd: co działa, a co jest atrapą (ścieżka: brak płatności → provisioning → instancja → adres)

| Element | Stan | Uwagi |
|---|---|---|
| Checkout planu za 0, maszyna stanów, kolejka zadania `instance.provision`, saga (capacity → mongo → container → probe → route → finalize), rollback, purge | **kod + testy na fake'ach** (564 testy w 28 plikach) | Sprawdzone z `FakeContainerRuntime`/`FakeMongoAdmin`, nie z prawdziwym Dockerem |
| `DockerContainerRuntime` (dockerode) | **nigdy nie uruchomiony** | Create/start/stop/remove/inspect to prawdziwy kod; przetestowany tylko na atrapie dockerode (kolizje nazw, zgodność ciała `create` z polityką guarda). Nie pobiera obrazów (robi to operator) |
| `MongoAdminImpl` | **nigdy nie uruchomiony** z mongod | Wymaga admina Mongo (konto `MONGO_INITDB_ROOT_*` ma rolę `root`, wystarcza); `ensureTenant` tworzy użytkownika `readWrite` tylko na własnej bazie |
| Sonda `GET http://ns-<sub>:1337/api/v1/status` | **nigdy nie uruchomiona** | Wymaga, by orchestrator był w tej samej sieci Dockera co instancje. Sukces = HTTP 200 **lub 401** (Nightscout z `AUTH_DEFAULT_ROLES=denied` odpowiada 401 na status bez klucza, co oznacza, że żyje; treść odpowiedzi nie jest sprawdzana), 20 prób z narastającą przerwą do 5 s (~90 s łącznie; przy dłuższym zimnym starcie zwiększ `PROBE_ATTEMPTS` w `src/orchestrator/provisioning.ts`). Healthcheck kontenera stosuje tę samą regułę |
| `docker-guard` | **polityka przetestowana** (34 testy jednostkowe), **na prawdziwym sockecie nigdy** | Deny by default; patrz rozdział 5 |
| Wybór subdomeny | **działa** (walidacja + unikalność w bazie + lista zarezerwowanych) | Brak sprawdzenia DNS ani istniejących kontenerów/hostów spoza GlucoHost → dlatego `RESERVED_SUBDOMAINS_EXTRA` (rozdział 5) |
| Traefik file provider (`FileRouteWriter`) | **kod + testy na katalogu tymczasowym** | Nie sprawdzony z prawdziwym Traefikiem (przeładowanie przy zmianie pliku, składnia `ipAllowList`) |
| `ResendMailer` | **kod + testy z podstawionym `fetch`** | Nigdy nie wysłał prawdziwego maila; domena `xyz-365.com` musi być zweryfikowana w Resend (SPF/DKIM) |
| Szablony maili | **PL/EN, treść robocza** | Do przeglądu przez Krzysztofa; bez linku „wypisz się” (maile są transakcyjne) |
| Backup nocny (`mongodump` → S3/lokalnie) | **nie dotyczy trybu testowego, niesprawdzony** | Bez `S3_BUCKET` zapisuje do `./.backups` w kontenerze (brak wolumenu = niezapisywalne dla usera `node`; błąd tylko w logu). Instancje testowe **nie mają kopii zapasowej** |
| Stripe | **nieużywany** w trybie testowym | `StripePaymentProvider` jest tworzony z kluczem-atrapą i nie jest wołany dla planu 0 |
| Obraz API w trybie rzeczywistym | **niesprawdzony** | Tryb `DEV_FAKES=false` wymaga Redisa (BullMQ) – tryb fake go nie używał |

## 3. Nowe zmienne środowiskowe (do przekazania QNAP-owi)

Wzór pliku: `.env.testmode.example` (ładowany po `.env.staging`). Wszystkie mają bezpieczne wartości domyślne (tryb testowy **wyłączony**).

| Zmienna | Wartość testowa | Znaczenie |
|---|---|---|
| `FREE_PLAN_ONLY_TEST_MODE` | `true` | Tylko plan darmowy; płatne = 404; limit domyślnie 3 |
| `MAX_INSTANCES_PER_ACCOUNT` | `3` | Ile instancji Nightscout może założyć jedno konto (przycisk „Dodaj kolejnego Nightscouta” w panelu); każda zajmuje slot z `MAX_INSTANCES` |
| `MAX_INSTANCES` | `3` | Wartość STARTOWA limitu instancji węzła (suma `provisioning`+`running`+`stopped`): bez zapisu z panelu efektywnie `min(budżet pamięci, MAX_INSTANCES)`. Liczba zapisana w panelu (Ustawienia → Miejsca w becie) ją zastępuje i może ją przekroczyć. `MAX_INSTANCES=0` to zamrożenie: nowe instancje nie powstają, panel tego nie obchodzi |
| `INSTANCE_RUNTIME` | `docker` | `docker` = prawdziwe kontenery i Mongo; `fake` = w pamięci procesu (orchestrator bez Dockera; nic nie powstaje) |
| `RESERVED_SUBDOMAINS_EXTRA` | lista po przecinku | Dodatkowe zarezerwowane subdomeny (np. hosty Zosi) – klient dostanie `422 subdomain_invalid` |
| `INSTANCE_CPUS` | `0.5` | Limit CPU kontenera instancji (rdzenie); puste = bez limitu |
| `INSTANCE_MEM_LIMIT_MB` | `192` | (istniejąca) limit pamięci kontenera; guard odrzuca > 512 MB |
| `NODE_MEMORY_MB`, `NODE_RESERVE_MB` | `1024`, `0` | (istniejące) budżet pamięci dla instancji = różnica; przy 3 × 192 MB wystarczy 1024/0 |
| `TRAEFIK_MODE` | `file` | `labels` (domyślnie, etykiety `traefik.*`) albo `file` (pliki dynamicznej konfiguracji) |
| `TRAEFIK_DYNAMIC_DIR` | `/etc/traefik/dynamic` | Katalog zapisu plików `ns-<sub>.yml` (orchestrator: zapis; Traefik: odczyt, `watch: true`) |
| `TRAEFIK_ENTRYPOINT` | `web` | Entrypoint routera (`web`, gdy TLS kończy NPM) |
| `TRAEFIK_TLS` | `false` | `false` = router bez sekcji `tls` (TLS kończy NPM) |
| `TRAEFIK_ROUTER_MIDDLEWARES` | `only-npm@file` | Middleware dopisywane do routerów (definicja: `traefik/dynamic/00-only-npm.yml`) |
| `RESEND_API_KEY` | **sekret, tylko na QNAP-ie** | Klucz API Resend. Brak = maile tylko w logu. Nigdy w repo/logach (jest redagowany) |
| `MAIL_FROM` | `noreply@xyz-365.com` | Nadawca (`adres` albo `Nazwa <adres>`); domena zweryfikowana w Resend |
| `BASE_DOMAIN` | `xyz-365.com` | (istniejąca) domena instancji: host = `<sub><INSTANCE_HOST_SUFFIX>.<BASE_DOMAIN>`. Panel/API NIE leżą pod `BASE_DOMAIN` (to `APP_URL`/`CORS_ORIGIN`, tu `glucohost.xyz-365.com`) |
| `INSTANCE_HOST_SUFFIX` | `-gh` | Sufiks etykiety hosta instancji; `-gh` + `BASE_DOMAIN=xyz-365.com` daje `nazwa-gh.xyz-365.com`. Puste (domyślnie) = `nazwa.<BASE_DOMAIN>`. Walidacja przy starcie API, orchestratora i docker-guarda: pusty albo `-` + `[a-z0-9-]`, bez kropki, bez `-` na końcu, bez `--`, max 16 znaków (inaczej odmowa startu). Ten sam sufiks musi być we **wszystkich** trzech procesach (compose przekazuje go także guardowi). Sufiks wlicza się do limitu etykiety DNS (63 znaki): `422 subdomain_invalid` (`too_long`), gdy `nazwa+sufiks` > 63; zwykły limit nazwy to 40 |
| `DOCKER_NETWORK` | `glucohost-ns` | (istniejąca) sieć instancji; **musi** równać się `DOCKER_NETWORK` guarda |
| `DOCKER_HOST_URL` | `http://docker-guard:2375` | (istniejąca) orchestrator rozmawia **wyłącznie** z guardem |
| `NS_IMAGE` | `nightscout/cgm-remote-monitor:<tag>` | (istniejąca) **przypięty tag**, obraz pobrany ręcznie |
| `NS_IMAGE_ALLOWLIST` (guard) | `nightscout/cgm-remote-monitor` | (istniejąca) prefiks obrazów, które guard pozwoli utworzyć |
| `MONGO_ADMIN_URI`, `MONGO_INTERNAL_HOST` | w compose | (istniejące) admin Mongo dla orchestratora; host Mongo widoczny z instancji |
| `REDIS_URL` | w compose | (istniejąca) Redis z hasłem |
| `HOST_ID` | `qnap-test-1` | (istniejąca) identyfikator węzła – zapisany przy każdej instancji (`instances.host_id`); **nie zmieniaj go na działającym serwerze** |
| `CGM_CHECK_FROM_API` | `false` | Źródła danych: logowanie LibreLinkUp / Dexcom sprawdza orchestrator w tle (API w sieci internal nie ma internetu). `true` tylko, gdy API ma wyjście na internet |
| `HOST_LABEL`, `HOST_LOCATION` | `QNAP · Dom`, `Polska` | Nazwa i miejsce węzła w panelu admina (Zasoby serwera, szuflada klienta). Puste = pokazuje `HOST_ID` |
| `APP_COMMIT`, `APP_BUILT_AT` | puste w `.env.staging` | **QNAP ustawia je przy każdym wdrożeniu** (skrót git i czas zbudowania obrazu, ISO 8601). Puste = `unknown` / `null` w `GET /v1/version`. Bez sekretów, hostów i ścieżek. Wzór: `.env.staging.example` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | token z @BotFather, `GlucoHostBot` | Powiadomienia przez Telegram. Token potrzebny **orchestratorowi** (wysyła i odbiera przez long polling – bez webhooka i publicznego adresu), nazwa bota **API** (link `t.me/<bot>?start=…`). Puste = w panelu tylko e-mail |
| `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT` | para z `npx web-push generate-vapid-keys`, `mailto:…` | Powiadomienia push w przeglądarce (P3, wysyłka alarmów P15). Klucz publiczny trafia do frontu, prywatny tylko do orchestratora; potrzebne wszystkie trzy, każda w swoim formacie (zestaw niepełny albo błędny nie zatrzymuje startu: push jest wyłączony, w logu błąd z samymi nazwami zmiennych, panel: „Kanał push: niepełna konfiguracja serwera”). Puste = brak push, krok „Zainstaluj aplikację” liczy tryb standalone. Zmiana pary unieważnia subskrypcje. Wymaga `location = /sw.js` w nginx |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `TWILIO_SENDERS`, `SMS_MONTHLY_LIMITS`, `PUBLIC_API_URL` | z konsoli Twilio, numer E.164, `trial=100,standard=30,plus=100`, publiczny origin API | SMS jako kanał odbiorców alarmów (P15, `docs/ALERT-CHANNELS.md`). SID i token: API (podpis webhooków) i orchestrator (wysyłka); `PUBLIC_API_URL` = adres, który woła Twilio (bez końcowego `/`, puste = `APP_URL`); w konsoli Twilio webhook numeru: `POST <PUBLIC_API_URL>/v1/webhooks/twilio/sms`. nginx przepuszcza tylko dokładne `/v1/webhooks/twilio/sms` i `/status`. Puste SID = bez SMS; niepełny albo błędny zestaw (też `PUBLIC_API_URL` bez `http(s)://`) wyłącza SMS bez zatrzymania startu (log z nazwami zmiennych, panel: „Kanał SMS: niepełna konfiguracja serwera”). Przed włączeniem Twilio ustaw `SMS_MONTHLY_LIMITS` (domyślnie trial 100 SMS miesięcznie na koszt firmy; rekomendacja trial 10–20) |

## 4. Kroki dla QNAP-a (kolejność; **żaden nie jest jeszcze wykonany**)

### 4.1 Cloudflare: DNS i certyfikat
Adres instancji to `<nazwa>-gh.xyz-365.com`, czyli **pierwszy poziom** pod `xyz-365.com` (nie `*.glucohost.xyz-365.com`, drugi poziom).
1. DNS: wildcard `*.xyz-365.com` już istnieje (QNAP) i obejmuje `nazwa-gh.xyz-365.com`, więc **osobny rekord `*-gh` nie jest potrzebny** (DNS i tak nie umie wildcardu z prefiksem w środku etykiety: `*` działa tylko jako cała etykieta). Rekord musi być **proxied** i wskazywać na ten sam adres co reszta.
2. Certyfikat brzegowy Cloudflare: Universal SSL pokrywa apex i *pierwszy* poziom subdomen, więc `nazwa-gh.xyz-365.com` jest objęta (bez Advanced Certificate Managera). Dopiero drugi poziom (`*.glucohost.xyz-365.com`) wymagałby płatnego ACM. **Nie sprawdzone na koncie Cloudflare Krzysztofa** – to wynika z dokumentacji Cloudflare; potwierdź w przeglądarce (`https://test-gh.xyz-365.com` nie daje błędu certyfikatu).
3. **Nie włączaj Cloudflare Access na hostach instancji**: klienci Nightscout (xDrip, Loop, AAPS, zegarki) łączą się bez przeglądarki i Access by ich zablokował. Ochrona instancji = `API_SECRET` + ograniczenie źródła do Cloudflare (4.3).
4. Tryb SSL zone: **Full (strict)**.

### 4.2 NPM / nginx: host `*-gh.xyz-365.com` i certyfikat origin
Co jest potwierdzone, a co nie:
- **Potwierdzone (dokumentacja nginx, nginx.org „Server names”):** wildcard w `server_name` może mieć `*` tylko na początku lub końcu nazwy i tylko na granicy kropki. `*-gh.xyz-365.com` jest więc **nieprawidłowe**; odpowiednik to wyrażenie regularne `server_name ~^[a-z0-9-]+-gh\.xyz-365\.com$;`. Kolejność dopasowania: nazwa dokładna, najdłuższy wildcard z `*` na początku, wildcard z `*` na końcu, dopiero potem pierwszy pasujący regex.
- **Niepotwierdzone w praktyce:** czy panel NPM przyjmie taką nazwę w polu „Domain Names”. Z dokumentacji NPM i zgłoszeń (m.in. NginxProxyManager#749) wynika, że obsługiwane są nazwy dokładne i `*.domena`; wzorców w środku etykiety (`*-gh`) i regexów **nie znalazłem w dokumentacji**, a panel może je odrzucić. Zakładamy, że **NPM tego nie przyjmie** – ręcznego wpisu nie testowałem.
- **Plan (QNAP, ręcznie):** osobny plik w `proxy_host` (kopia istniejącego wpisu) z `server_name ~^[a-z0-9-]+-gh\.xyz-365\.com$;`, `proxy_pass http://glucohost-staging-traefik-1:80` (nazwę kontenera sprawdź: `docker ps`), `proxy_set_header Host $host;`, WebSockets (`Upgrade`/`Connection`, Nightscout używa socket.io), `set_real_ip_from`/`real_ip_header CF-Connecting-IP` jak w `npm-glucohost.conf`. Wpis ręczny w NPM bywa nadpisywany przy zapisie hosta w panelu – zachowaj kopię (patrz też 4.3).
- **Uwaga o priorytecie nginx (potwierdzone w dokumentacji nginx):** regex jest oceniany jako ostatni. Jeśli w NPM istnieje już host z `server_name *.xyz-365.com` albo z nazwą dokładną pasującą do `nazwa-gh.xyz-365.com`, to on wygra z regexem i ruch nie trafi do Traefika. QNAP powinien sprawdzić w `proxy_host`, czy taki wpis istnieje (sam rekord DNS i certyfikat nie zmieniają routingu nginx). Jeśli istnieje, trzeba rozstrzygnąć to po stronie QNAP-a (np. dokładne nazwy hostów albo przeniesienie wildcardu); **nie weryfikowane**.
- **Certyfikat origin:** potrzebny certyfikat obejmujący `*.xyz-365.com` (Let's Encrypt wildcard przez **DNS-01 z Cloudflare** w NPM; token API z uprawnieniem Zone:DNS:Edit tylko dla tej strefy, wpisany w NPM, nie w repo). Wildcard `*.xyz-365.com` obejmuje `nazwa-gh.xyz-365.com` (pierwszy poziom). Wpis ręczny w `nginx` musi wskazać ten certyfikat (`ssl_certificate`/`ssl_certificate_key` z katalogu `letsencrypt` NPM).
- **Nazwy Zosi:** host Zosi pod `xyz-365.com` o dokładnej nazwie ma pierwszeństwo przed regexem. Zosia nie ma wpisu `*-gh`, więc kolizji z nazwą dokładną nie ma; a jeśli ma host `x-gh.xyz-365.com`, dopisz `x` **albo** `x-gh` do `RESERVED_SUBDOMAINS_EXTRA` (API sprawdza obie postacie).

### 4.3 Dostęp tylko z Cloudflare
- W NPM dla hosta wildcard: `allow` wyłącznie zakresów Cloudflare (https://www.cloudflare.com/ips/, IPv4 + IPv6) + `deny all`, **albo** Authenticated Origin Pulls (mTLS). Zakresy trzeba okresowo aktualizować.
- Traefik słucha tylko w sieci Dockera i przyjmuje ruch wyłącznie od NPM (`only-npm`, adres NPM w `00-only-npm.yml` i `forwardedHeaders.trustedIPs`: **wpisz prawdziwy** – `docker network inspect glucohost-staging-front`).
- Żaden kontener testowy nie publikuje portu na hoście (guard odrzuca `PortBindings`).

### 4.4 Sieci Dockera
| Sieć | Kto | Uwagi |
|---|---|---|
| `glucohost-staging-front` (istniejąca) | NPM, web, **traefik** | Traefik musi być osiągalny z NPM |
| `glucohost-staging-back` (istniejąca, `internal`) | postgres, redis, mongo, api, orchestrator, docker-guard | Bez wyjścia na internet |
| `glucohost-ns` (**nowa**, NIE `internal`) | instancje `ns-<sub>`, mongo, traefik, orchestrator | Instancje muszą łączyć się z Dexcom/LibreLink; orchestrator z API Resend. **Zosia nie może być w tej sieci** |
- Sprawdź przed startem: `docker network ls` – nazwy `glucohost-ns` i `glucohost-staging-*` muszą być wolne; podsieć nie może kolidować z istniejącymi (`docker network inspect`). `TRUST_PROXY` w `.env.staging` = podsieć `glucohost-staging-back`.
- Orchestrator **musi** być w `glucohost-ns`, inaczej sonda `ns-<sub>:1337` nie zadziała.

### 4.5 docker-guard
- Nakładka `docker-compose.test-mode.yml` uruchamia guarda (profil `real-deps`) jako **jedyny** komponent z `/var/run/docker.sock` (ścieżka gniazda na QNAP/Container Station może być inna – sprawdź). Orchestrator: `DOCKER_HOST_URL=http://docker-guard:2375`.
- Zawsze `NS_IMAGE` z przypiętym tagiem i `docker pull` wykonany ręcznie (guard nie przepuszcza `images`).
- Guard działa jako root w kontenerze (dostęp do socketu): to znacząca powierzchnia ataku, ale polityka jest wąska (rozdział 5). Rozważ osobnego demona Dockera (rootless / osobny host) – zalecane przez dokumentację stagingu.

### 4.6 Limity zasobów
- Kontener instancji: pamięć `INSTANCE_MEM_LIMIT_MB` (bez swapu), CPU `INSTANCE_CPUS`, `PidsLimit 256`, `CapDrop ALL`, `no-new-privileges`, rotacja logów 10 MB × 3. Razem przy `MAX_INSTANCES=3`: 3 × 192 MB ≈ 576 MB + Mongo (`0.25 GB` cache, limit 768 MB) + orchestrator 384 MB + traefik 128 MB.
- Przed startem sprawdź wolną pamięć QNAP-a (`free -m`) i że wyłączone `restart: unless-stopped` nie przywróci instancji po restarcie w nieoczekiwanej chwili.

### 4.7 Start (po zgodzie Krzysztofa i po 4.1–4.6)
```bash
cd backend/deploy/staging
cp .env.testmode.example .env.testmode && chmod 600 .env.testmode      # uzupełnij NS_IMAGE (tag), RESERVED_SUBDOMAINS_EXTRA, adresy; RESEND_API_KEY wpisz ręcznie
docker network ls ; docker ps --format '{{.Names}}'                    # tylko odczyt: upewnij się, że nazwy się nie biją z kontenerami Zosi
docker pull nightscout/cgm-remote-monitor:<TAG>
mkdir -p traefik/dynamic && sudo chown 1000 traefik/dynamic           # orchestrator (user node) zapisuje tu pliki routingu
docker compose -f docker-compose.yml -f docker-compose.test-mode.yml --env-file .env.staging --profile real-deps config   # walidacja
docker compose -f docker-compose.yml -f docker-compose.test-mode.yml --env-file .env.staging --profile real-deps up -d --build
```
Test dymny (jedno konto testowe, plan `trial-14d`): rejestracja → checkout z subdomeną testową → w ciągu ~1–2 min `GET /v1/me` pokazuje `active`, plik `traefik/dynamic/ns-<sub>.yml` istnieje, `https://<sub>-gh.xyz-365.com/api/v1/status` → 200, mail „instancja gotowa” w skrzynce.

### 4.8 Wycofanie (rollback)
1. Zatrzymaj tworzenie instancji: `FREE_PLAN_ONLY_TEST_MODE=true` + `MAX_INSTANCES=0` i restart `api`/`orchestrator` (nowe checkouty → `409 capacity_full`), albo `docker compose … stop orchestrator`.
2. Usunięcie instancji testowych: **wyłącznie** kontenery z etykietą `saas=true`: `docker ps -a --filter label=saas=true` → po sprawdzeniu listy `docker rm -f <ns-...>`. Baza: `ns_<sub>` i użytkownik `u_<sub>` w Mongo stagingu (mongosh jako admin). Pliki: `rm traefik/dynamic/ns-*.yml`.
3. `docker compose -f docker-compose.yml -f docker-compose.test-mode.yml --env-file .env.staging --profile real-deps down` (wolumeny zostają); sieć `glucohost-ns` usuń, gdy pusta: `docker network rm glucohost-ns`.
4. Ręczny wpis `server_name ~^[a-z0-9-]+-gh\.xyz-365\.com$` w NPM/nginx – usuń lub wyłącz (rekord DNS `*.xyz-365.com` należy do QNAP-a, nie ruszać). Wróć do trybu fake: `DEV_FAKES=true`, `ALLOW_FAKES_IN_PRODUCTION=true`, bez `.env.testmode`.
5. Jeśli orchestrator zdążył zrobić cokolwiek przy awarii: scheduler sam uzgadnia pliki routingu (usuwa tylko pliki ze znacznikiem `# managed-by: glucohost-orchestrator` i tylko instancji zatrzymanych, nieudanych albo usuniętych na tym hoście), a nieudany provisioning wykonuje rollback kontenera i bazy.

## 5. Ochrona kontenerów i Nightscoutów Zosi

**Które kontenery może ruszać orchestrator:** wyłącznie te, które **sam utworzył**: etykieta `saas=true`, nazwa `ns-<subdomena>` (regex w guardzie), sieć `glucohost-ns`, obraz z `NS_IMAGE_ALLOWLIST`. Wszystko inne guard zwraca jako `403`.

Warstwy ochrony (każda niezależna):
1. **docker-guard** (deny by default): `GET /containers/json` ma wymuszony filtr `label=saas=true` (kontenery Zosi nie są na liście); `inspect/start/stop/restart/DELETE` tylko dla `saas=true`; `rename` tylko dla `saas=true` i tylko `ns-<sub>` ↔ `ns-<sub>.old` (recreate); `create` tylko z nazwą `ns-…`, etykietą, obrazem z allowlisty, siecią `glucohost-ns`, limitem pamięci ≤ 512 MB i bez privileged/bind-mountów/portów/cap_add. Exec, attach, logs, images, volumes, networks, build – 403.
2. **`DockerContainerRuntime`** (nowa, druga linia): odmawia `ensure/start/stop/restart` na kontenerze o tej samej nazwie **bez** `saas=true` (albo z `saas=true` innej instancji), a `remove` takiego kontenera to no-op. Dzięki temu kolizja nazwy `ns-<sub>` z cudzym kontenerem nie kończy się „adopcją” ani usunięciem.
3. **`RESERVED_SUBDOMAINS_EXTRA`**: klient nie może zająć subdomeny o nazwie hosta/kontenera Zosi. **Potrzebna lista nazw kontenerów i hostów Zosi od Krzysztofa** (np. `zosia`, `zosia-cgm`, nazwy z `docker ps`).
4. **Osobne sieci i wolumeny**: `glucohost-ns` i `glucohost-staging-*`; kontenery Zosi nie mogą być w tych sieciach, instancje GlucoHost nie widzą sieci Zosi. Mongo testowy jest **osobny** od Mongo Zosi (inny kontener, wolumen, brak opublikowanych portów).
5. **Brak etykiet `traefik.*`** na kontenerach klientów i brak providera Docker w Traefiku: Traefik nie czyta Dockera, więc nie dotyka Nightscoutów Zosi ani ich routingu. Ważne: **nie dodawaj** instancji Traefika z providerem Docker, który widzi kontenery Zosi.

Pozostałe ryzyka (nie zamknięte kodem):
- Guard to nadal proxy do **socketu Dockera całego hosta** i bywa uruchamiany jako root; błąd w guardzie = dostęp do Dockera hosta (w tym kontenerów Zosi). Nigdy nie wypróbowany na prawdziwym sockecie. Mitygacja docelowa: osobny demon Dockera / osobny host.
- Przed pierwszym uruchomieniem: `docker ps -a --format '{{.Names}} {{.Labels}}'` – upewnić się, że **żaden** kontener Zosi nie ma etykiety `saas=true` i żaden nie nazywa się `ns-*`.
- Cloudflare / NPM: regex `~^[a-z0-9-]+-gh\.xyz-365\.com$` łapie tylko hosty z końcówką `-gh`. Jeśli Zosia ma host `<coś>-gh.xyz-365.com`, dodaj `<coś>` (lub `<coś>-gh`) do `RESERVED_SUBDOMAINS_EXTRA` i zostaw jej dokładny wpis (nazwa dokładna wygrywa z regexem).

## 6. Czego nie da się sprawdzić bez prawdziwego Dockera (i co sprawdzić przy pierwszym uruchomieniu)
1. Że `docker-guard` poprawnie łączy się z socketem na QNAP-ie i przepuszcza dokładnie to, co wysyła dockerode (nagłówki, wersje API, `HEAD`, strumienie) – testy obejmują tylko politykę.
2. Że nazwa kontenera `ns-<sub>` jest rozwiązywalna w sieci `glucohost-ns` z orchestratora i Traefika (DNS Dockera) oraz że sonda dostaje 200.
3. Że Nightscout startuje z wygenerowanymi zmiennymi (`MONGODB_URI`, `API_SECRET`, `INSECURE_USE_HTTP`, `PORT`) w 192 MB (heap 126 MB) – kluczowy test pamięci; OOM = restart w pętli.
4. Że `MongoAdminImpl` ma uprawnienia do `createUser`/`dropDatabase` na koncie `MONGO_INITDB_ROOT_*` i że użytkownik instancji nie widzi innych baz.
5. Że Traefik przeładowuje pliki z `watch: true` na wolumenie bind (inotify bywa zawodne na niektórych systemach plików QNAP) – inaczej restart Traefika po utworzeniu instancji.
6. Że `ipAllowList` w `00-only-npm.yml` pasuje do adresu NPM na QNAP-ie (inaczej każda instancja zwraca 403). Składnię (`traefik.yml`, `00-only-npm.yml`, plik z `FileRouteWriter`) sprawdzono w kontenerze `traefik:v3.7.13` poza QNAP-em: 200 z adresu NPM, 403 z innego adresu, 404 dla nieznanego hosta.
7. Że Resend: domena `xyz-365.com` zweryfikowana (SPF/DKIM), klucz z uprawnieniem „Sending access”, limity darmowego planu, dostarczalność (SPF/DKIM/DMARC).
8. Że API w trybie `DEV_FAKES=false` działa z Redisem i BullMQ (wcześniej tylko `InProcessQueue`).
9. Że `nazwa-gh.xyz-365.com` ma certyfikat brzegowy Cloudflare (Universal SSL, pkt 4.1) i że ręczny `server_name` regex w nginx faktycznie dostaje ruch (pkt 4.2: priorytet względem istniejącego `*.xyz-365.com`).
10. Backup: brak – instancje testowe są efemeryczne.

## 7. Czego potrzeba
**Od Krzysztofa:** zgoda na push/PR i na uruchomienie na QNAP-ie; `RESEND_API_KEY` (bezpieczne pole w prywatnym czacie, nigdy w repo/czacie ogólnym) i weryfikacja domeny `xyz-365.com` w Resend; decyzja o certyfikacie wildcard w Cloudflare (4.1); lista nazw kontenerów i hostów Zosi; potwierdzenie limitu (domyślnie 3) i treści maili.
**Od QNAP-a:** adres/IP i podsieć NPM w `glucohost-staging-front`; podsieć `glucohost-staging-back`; ścieżka socketu Dockera; wolna pamięć/CPU; potwierdzenie, że nazwy `glucohost-ns`, `ns-*` są wolne; czy da się osobny demon Dockera.


## Źródła danych (LibreLinkUp, Dexcom Share) – wymagania

- **Obraz Nightscouta ≥ 15.0** (`NS_IMAGE`): pobieranie z chmury robi wbudowana wtyczka `connect` (nightscout-connect). Starszy obraz zignoruje `CONNECT_*` i odczyty nie przyjdą – status w panelu pokaże „Brak danych”.
- **Wyjście na internet z sieci `glucohost-ns`** (Nightscout łączy się z `api-*.libreview.io` / `share*.dexcom.com`, orchestrator sprawdza tam logowanie). Sieć nie jest `internal` – tak zostaje.
- Zmiana źródła w panelu = orchestrator usuwa kontener `ns-<sub>` i tworzy go od nowa z nowym ENV (dane w Mongo zostają, adres się nie zmienia, przerwa ok. minuty).
- Hasła do LibreLinkUp / Dexcom: szyfrowane (`ENCRYPTION_KEY`), w ENV tylko kontenera tej osoby; nie trafiają do logów ani audytu.
