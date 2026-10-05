# Odtworzenie środowiska od zera (awaria urządzenia albo inny sprzęt)

Ten dokument stawia całość na pustej maszynie z Dockerem: bazy, instancje Nightscout, aplikację, vault i konfigurację. Nie ma tu haseł, tokenów ani danych z prawdziwego dysku. Wartości z plików `.env` nigdy nie wypisuj na ekran ani do czatu.

Panel (`GET /v1/admin/backups`, pole `disasterRecovery`) mówi, czy kopia jest kompletna: `ready: true` oznacza, że w ostatnim manifeście Postgres, Mongo i config są `ok`, kopia na Google Drive jest `ok` i nie starsza niż 26 h, a test odtworzenia jest `ok` i nie starszy niż 8 dni. Config jest `error`, gdy w kopiowanym `.env` brakuje `ENCRYPTION_KEY` albo haseł baz. Dysk lokalny (`local_disk`) po awarii urządzenia i tak przepada, więc nie zastępuje kopii zewnętrznej.

## 0. Co musisz mieć poza urządzeniem (sprawdź PRZED awarią)

- [ ] **Hasło restic** (`secrets/restic.pass`) w menedżerze haseł. To jedyny klucz do wszystkiego: `ENCRYPTION_KEY` i hasła baz są w `.env.staging` wewnątrz snapshotu, ale bez hasła restic snapshot jest nieczytelny.
- [ ] **Dostęp do Google Drive** z repozytorium restic: konto i plik `rclone.conf` (remote `gdrive`) albo możliwość ponownej autoryzacji (`rclone config`). Dysk USB zginął razem z urządzeniem.
- [ ] **Kod**: klon repozytorium (albo paczka). Z niego budujesz obrazy `backend/` i narzędzia z `backend/ops/backup/container`.
- [ ] **Dostęp do paneli zewnętrznych**: DNS (Cloudflare), Stripe (adres webhooka), Resend, bot Telegrama. Klucze są w `.env`, ale po zmianie adresu IP musisz móc zmienić ustawienia po stronie usługi.
- [ ] **Nowa maszyna**: Docker z compose v2, minimum 8 GB RAM, internet (obrazy, npm, apt), miejsce na bazy i obrazy.

Co jest w kopii, a co nie (Redis, obrazy, klucze AAPS z RAM, hasło restic): tabela w [`container/README.md`](container/README.md#co-obejmuje-kopia-całe-środowisko). Czego nie ma w kopii, odtworzysz poniżej.

## 1. Narzędzia: obraz kontenera kopii

Obraz ma `restic`, `rclone`, `pg_restore`, `mongorestore` i skrypt `restore.sh`. Na nowej maszynie budujesz go z repozytorium:

```sh
cd <klon>/backend/ops/backup/container
docker build -t glucohost-backup:restic-0.19.1 .
```

## 2. Dostęp do repozytorium restic

```sh
W=/ścieżka/restore-work                       # katalog roboczy, po odtworzeniu do usunięcia
mkdir -p "$W"/secrets "$W"/private "$W"/out
# hasło restic z menedżera haseł (wpisz je w edytorze, nie w poleceniu: trafiłoby do historii powłoki)
vi "$W/secrets/restic.pass"
# rclone.conf z kopii poza urządzeniem, albo `rclone config` (remote gdrive); kopia robocza w private/ (rclone odświeża w niej token)
cp /ścieżka/rclone.conf "$W/private/rclone.conf"
chmod 700 "$W/secrets" "$W/private"; chmod 600 "$W/secrets/restic.pass" "$W/private/rclone.conf"
chown -R 1000:100 "$W"                         # w obrazie działa uid 1000

REPO=rclone:gdrive:glucohost-restic           # albo ścieżka do dysku z kopią (zamontuj ją jako /backup i podaj -r /backup/restic)
RX="docker run --rm -v $W/secrets:/run/secrets:ro -v $W/private:/ctl/private -v $W/out:/out \
  -e RESTIC_PASSWORD_FILE=/run/secrets/restic.pass -e RCLONE_CONFIG=/ctl/private/rclone.conf \
  --entrypoint restic glucohost-backup:restic-0.19.1"
$RX -r $REPO snapshots --host glucohost-backup
```

Weź `ID` ostatniego dobrego snapshotu (panel pokazuje, który zakończył się `ok`). `$RX -r $REPO ls $ID | head -20` pokazuje strukturę bez rozpakowywania.

## 3. Odtworzenie plików ze snapshotu

```sh
ID=<id snapshotu>
$RX -r $REPO restore $ID:/ctl/work/staging --target /out/dump    # postgres.dump, mongo-ns_*.archive, config/
$RX -r $REPO restore $ID:/src/gh --target /out/stack             # cały katalog stosu: .env*, compose, traefik, nginx, web
$RX -r $REPO restore $ID:/src/vault --target /out/vault          # vault APK
# opcjonalnie, jeśli kopia obejmowała Nginx Proxy Manager (docker-compose.extra.yml):
$RX -r $REPO restore $ID:/src/extra/npm --target /out/npm
```

Starsze snapshoty (sprzed kopii katalogu stosu) nie mają `/src/gh`. Wtedy pliki konfiguracyjne są w `dump/config/` (`deploy-staging/.env.staging`, `.env.testmode`, pliki compose, `glucohost-staging/docker-compose.aaps.yml`), a resztę stosu (traefik, nginx, `web/`) bierzesz z repozytorium (`backend/deploy/staging`) i budujesz front skryptem `build-front.sh`.

## 4. Katalog stosu i ustawienia zależne od sprzętu

```sh
STACK=/ścieżka/glucohost-staging              # katalog główny stosu na nowej maszynie
mkdir -p "$STACK" && cp -a "$W/out/stack/." "$STACK/"
chmod 600 "$STACK"/backend/deploy/staging/.env.staging "$STACK"/backend/deploy/staging/.env.testmode
mkdir -p "$STACK"/backend/deploy/staging/traefik/dynamic
chown -R 1000 "$STACK"/backend/deploy/staging/traefik/dynamic   # orchestrator (uid 1000) zapisuje tu trasy
```

Przejrzyj w edytorze (bez wypisywania na ekran) to, co zależy od starego sprzętu. Zmienne domeny (`BASE_DOMAIN`, `INSTANCE_HOST_SUFFIX`, `APP_URL`, `CORS_ORIGIN`, `MAIL_FROM`) zostaw jak w kopii, chyba że świadomie przenosisz domenę.

- `.env.staging`: `STAGING_BIND` (adres IP LAN nowej maszyny; w kopii jest adres starej), `TRUST_PROXY` (podsieć sieci `glucohost-staging-back`: po starcie `docker network inspect glucohost-staging-back`), `BACKUP_HOST_DIR`.
- `docker-compose.aaps.yml`: ścieżka vaulta (zobacz krok 5) i katalog kluczy w `/dev/shm` (`mkdir -p /dev/shm/glucohost-aaps-keys && chown 1000:100 /dev/shm/glucohost-aaps-keys`; po restarcie maszyny katalog znika, to założenie, klucze AAPS są ulotne).
- `docker-compose.test-mode.yml`: ścieżka socketu Dockera dla `docker-guard` (domyślnie `/var/run/docker.sock`).
- `traefik/dynamic/00-only-npm.yml` i `forwardedHeaders.trustedIPs` w `traefik/traefik.yml`: adres Nginx Proxy Manager w sieci `glucohost-staging-front` (`docker network inspect glucohost-staging-front` po starcie).

## 5. Vault

```sh
VAULT=/ścieżka/glucohost-vault                 # ta sama, którą wskazuje docker-compose.aaps.yml (zmień w pliku, jeśli inna)
mkdir -p "$VAULT" && cp -a "$W/out/vault/." "$VAULT/" && chown -R 1000:100 "$VAULT"
```

## 6. Pliki sekretów dla narzędzi i start baz

Pliki `pgpass`, `mongo.pass`, `pg.env`, `mongo.env` powstają z odtworzonego `.env.staging`; haseł nie wpisujesz ręcznie i nie widać ich na ekranie:

```sh
IMG=glucohost-backup:restic-0.19.1
docker run --rm -v "$STACK/backend/deploy/staging:/env:ro" -v "$W/secrets:/out" --entrypoint /app/restore.sh $IMG secrets /env/.env.staging /out
```

Start samych baz (kolejność ma znaczenie: **nie startuj `api` ani `orchestrator` przed `pg_restore`**, bo migracje utworzą pusty schemat):

```sh
cd "$STACK/backend/deploy/staging"
DC="docker compose -f docker-compose.yml -f docker-compose.test-mode.yml -f docker-compose.stripe.yml -f ../../../docker-compose.aaps.yml --env-file .env.staging --profile real-deps"
$DC up -d postgres mongo redis
$DC ps          # czekaj na healthy
```

To jest ta sama lista plików compose, z którą działał stos (bez nakładki Stripe `api` straciłby sieć do internetu i checkout nie zadziała; bez AAPS zniknęłyby zmienne i wolumeny buildera). Na QNAP-ie z Container Station dopisz przed poleceniami `compose` własny `DOCKER_CONFIG` (`export DOCKER_CONFIG=<zapisywalny katalog>`), inaczej `compose up` kończy się `permission denied`.

## 7. Bazy: Postgres i Mongo

```sh
TOOL="docker run --rm --network glucohost-staging-back -v $W/secrets:/run/secrets:ro -v $W/out/dump:/dump:ro -e RESTORE_CONFIRM=TAK --entrypoint /app/restore.sh $IMG"
$TOOL postgres /dump/postgres.dump      # pg_restore do pustej bazy (niepusta = błąd; RESTORE_CLEAN=1 czyści obiekty, używaj świadomie)
$TOOL mongo /dump                       # mongorestore każdego mongo-ns_*.archive (bez --drop)
```

Hasła idą wyłącznie przez pliki (`PGPASSFILE`, plik konfiguracyjny mongo). Użytkowników Mongo instancji kopia nie niesie: odtworzy ich krok 8 z Postgresa i `ENCRYPTION_KEY`.

## 8. Reszta stosu i instancje Nightscout

```sh
# obraz Nightscouta z .env.testmode (przypięty tag), pobierz ręcznie, docker-guard obrazów nie pobiera:
docker pull "$(sed -n 's/^NS_IMAGE=//p' "$STACK/backend/deploy/staging/.env.testmode" | tail -n 1)"
# obrazy aplikacji budujesz z repozytorium, z tego samego commita, który działał:
cd <klon>/backend
docker build -f deploy/staging/Dockerfile -t glucohost-backend:staging .
docker build -f Dockerfile.orchestrator -t glucohost-orchestrator:testmode .
cd "$STACK/backend/deploy/staging"
$DC up -d
$DC ps          # czekaj na healthy (orchestrator do ok. minuty)
# instancje: użytkownicy Mongo, brakujące kontenery ns-<sub>, trasy Traefika. Najpierw podgląd, potem zapis:
$DC exec orchestrator node dist/scripts/restore-instances.js
$DC exec orchestrator node dist/scripts/restore-instances.js --apply
```

`restore-instances` nic nie kasuje i nie rusza istniejących kontenerów. Zawieszona instancja dostaje kontener od razu zatrzymany i bez trasy, działająca startuje z trasą. Zły `ENCRYPTION_KEY` objawia się komunikatem „nie odszyfrowano sekretu instancji” przy każdej instancji. Wtedy nie generuj nowego klucza: odtwórz właściwy z kopii.

## 9. Sieć zewnętrzna

- **Nginx Proxy Manager**: odtwórz hosty proxy (panel → `web`, adresy instancji → `traefik`), z `$W/out/npm` jeśli kopia go obejmowała, albo według `backend/deploy/staging/npm-glucohost.conf`. Certyfikat wildcard wystaw ponownie (DNS-01 przez Cloudflare).
- **DNS (Cloudflare)**: rekordy wskazują na nowy adres lub tunel.
- **Stripe, Resend, Telegram**: sprawdź adres webhooka i dozwolone adresy; Telegram działa przez long polling, bez publicznego adresu.

## 10. Kontener kopii na nowej maszynie

```sh
cd <klon>/backend/ops/backup/container
D=/ścieżka/host-backup; DISK=/ścieżka/dysk-kopii
mkdir -p "$D"/state "$D"/requests "$D"/work "$D"/private "$D"/secrets "$DISK" && touch "$DISK/.glucobackup-marker"
cp "$W"/secrets/{restic.pass,pgpass,mongo.pass,pg.env,mongo.env} "$D/secrets/"
cp "$W/private/rclone.conf" "$D/secrets/rclone.conf"
cp "$W/private/rclone.conf" "$D/private/rclone.conf"     # kopia robocza tylko na czas poniższych poleceń (kontener sam robi swoją)
chown -R 1000:100 "$D" "$DISK" && chmod 700 "$D"/secrets "$D"/private "$D"/work && chmod 600 "$D"/secrets/* "$D"/private/rclone.conf
RXD="docker run --rm -v $D/secrets:/run/secrets:ro -v $D/private:/ctl/private -v $DISK:/backup \
  -e RESTIC_PASSWORD_FILE=/run/secrets/restic.pass -e RCLONE_CONFIG=/ctl/private/rclone.conf --entrypoint restic $IMG"
# nowe repozytorium na nowym dysku z TYM SAMYM hasłem i parametrami chunkera (dzięki nim kopie się deduplikują):
$RXD -r /backup/restic init --from-repo rclone:gdrive:glucohost-restic --from-password-file /run/secrets/restic.pass --copy-chunker-params
# opcjonalnie: historia snapshotów z Google Drive na nowy dysk (init sam niczego nie kopiuje; nocna kopia robi tylko A -> Google Drive)
$RXD -r /backup/restic copy --from-repo rclone:gdrive:glucohost-restic --from-password-file /run/secrets/restic.pass
export BACKUP_HOST_DIR=$D BACKUP_DISK_DIR=$DISK STAGING_DIR=$STACK VAULT_DIR=$VAULT
docker compose up -d --build
docker exec glucohost-backup /app/backup.sh manual
```

Nowe hasło restic **nie** zastępuje starego. Własne hasło ustawiasz dopiero przy świadomie założonym nowym repozytorium.

## 11. Weryfikacja

- [ ] `$DC ps`: wszystko `healthy`; `/healthz` i `/readyz` API zwracają 200.
- [ ] Logowanie do panelu działa, a odczyt instancji nie zgłasza błędu odszyfrowania (to dowód, że `ENCRYPTION_KEY` jest właściwy).
- [ ] `restore-instances.js` (podgląd) pokazuje przy każdej instancji `mongoTenant: present` i `container: present`.
- [ ] Każdy `ns-*` odpowiada pod swoim adresem; plik trasy leży w `traefik/dynamic/`.
- [ ] Panel → System → Kopie zapasowe: po pierwszej kopii i teście odtworzenia (`docker exec glucohost-backup /app/restore-test.sh`) `disasterRecovery.ready` jest `true`.
- [ ] W `.env` nie ma placeholderów z `*.example` (`CHANGE_ME`, `ZMIEN_HASLO`).

## 12. Czego nie robić

- Nie generuj nowego `ENCRYPTION_KEY` ani hasła restic: zaszyfrowane dane i snapshoty są pod starymi.
- Nie startuj `api` ani `orchestrator` przed `pg_restore` (migracje utworzą pusty schemat).
- Nie nadpisuj działającego środowiska „na wszelki wypadek”. Procedura jest dla pustej maszyny.
- Nie wklejaj zawartości `.env`, `restic.pass`, `rclone.conf` do czatu, logu ani zgłoszenia.

## Ćwiczenie

Raz na kwartał przejdź kroki 1–3 i 7 na zapasowej maszynie albo w osobnym katalogu z innym `COMPOSE_PROJECT_NAME`, żeby sprawdzić, że hasło restic, dostęp do Google Drive i snapshot działają. `restore-test.sh` w kontenerze sprawdza zrzuty i klucze w `.env` co tydzień, ale nie stawia aplikacji.
