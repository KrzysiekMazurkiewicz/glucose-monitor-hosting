# Odtworzenie środowiska od zera (awaria urządzenia albo inny sprzęt)

Ten dokument stawia całość na pustej maszynie z Dockerem: bazy, instancje Nightscout, aplikację, vault i konfigurację. Nie ma tu haseł, tokenów ani danych z prawdziwego dysku. Wartości z plików `.env` nigdy nie wypisuj na ekran ani do czatu.

Panel (`GET /v1/admin/backups`, pole `disasterRecovery`) mówi, czy kopia jest kompletna: `ready: true` oznacza, że w ostatnim manifeście Postgres, Mongo i config są `ok`, kopia poza urządzeniem (dziś Google Drive) jest `ok` i nie starsza niż 26 h, a test odtworzenia z tej kopii (drill) jest `ok` i nie starszy niż 8 dni. Config jest `error`, gdy w kopiowanym `.env` brakuje `ENCRYPTION_KEY` albo haseł baz. Dysk lokalny (`local_disk`) po awarii urządzenia i tak przepada, więc nie zastępuje kopii zewnętrznej.

Obecna wersja (faza 1) trzyma kopię poza urządzeniem na Google Drive. Konfiguracja Drive: [`backend/docs/OFFSITE-GOOGLE-DRIVE.md`](../../docs/OFFSITE-GOOGLE-DRIVE.md). Skasowanie plików w Drive: §13. Ograniczenia fazy 1: §14. Plany na później (S3 i VPS): §16.

## Karta awaryjna (jedna strona)

Kiedy: urządzenie nie działa i nie wróci w rozsądnym czasie (awaria sprzętu, kradzież, pożar). Cel: środowisko działa na nowej maszynie w ok. 60 minut od chwili, gdy masz wszystko z listy „W ręku”. Czasy są orientacyjne; potwierdza je dopiero próba z §15.

W ręku (bez tego nie zaczynaj):
- hasło restic z menedżera haseł (drugi, papierowy egzemplarz ma zaufana osoba);
- `client_id` i `client_secret` klienta OAuth do Google Drive (menedżer haseł) oraz login i kody odzyskiwania konta Google z kopią;
- komputer z przeglądarką i `rclone` 1.75.x (autoryzacja Drive, §2);
- nowa maszyna: Docker z compose v2, min. 8 GB RAM, internet, dostęp ssh;
- klon repozytorium (albo paczka z CI) z commitem, który działał;
- dostęp do DNS (Cloudflare), Stripe, Resend i bota Telegrama.

Kolejność (minuty od startu, orientacyjnie):
1. Maszyna i Docker (0-15). Równolegle w tle: budowa obrazów, ok. 10 min (§1, §8).
2. Autoryzacja Drive i dostęp do repozytorium (15-25, §2). Z Drive pobieranie bywa wolne (ok. 2 pliki na sekundę).
3. Pliki ze snapshotu: zrzuty, stos, vault (25-35, §3-§5).
4. Ustawienia zależne od sprzętu, pliki sekretów i start samych baz (35-45, §4, §6).
5. Bazy: `pg_restore` i `mongorestore` (45-50, §7).
6. Reszta stosu i instancje: `restore-instances` (50-55, §8).
7. Sieć i DNS (55-60, §9), potem weryfikacja (§11).
8. Po odtworzeniu: kontener kopii na nowym hoście i pierwsza kopia (§10).

Nie rób: nie generuj nowego `ENCRYPTION_KEY` ani hasła restic; nie startuj `api` ani `orchestrator` przed `pg_restore`; nie nadpisuj działającego środowiska; nigdy nie uruchamiaj `rclone cleanup` (opróżnia kosz Drive, czyli ostatnią siatkę bezpieczeństwa); nie wklejaj `.env`, haseł ani tokenów do czatu.

Gdy coś jest nie tak: skasowane pliki w Drive: §13. Ograniczenia kopii poza urządzeniem w fazie 1: §14.

## 0. Co musisz mieć poza urządzeniem (sprawdź PRZED awarią)

- [ ] **Hasło restic** (`secrets/restic.pass`) w menedżerze haseł. To jedyny klucz do wszystkiego: `ENCRYPTION_KEY` i hasła baz są w `.env.staging` wewnątrz snapshotu, ale bez hasła restic snapshot jest nieczytelny. Hasła nie da się odzyskać, więc trzymaj też drugi, papierowy egzemplarz (razem z `ENCRYPTION_KEY`) u zaufanej osoby.
- [ ] **Dostęp do Google Drive** z repozytorium restic: login i kody odzyskiwania konta Google (osobne konto tylko na kopie, z weryfikacją dwuetapową) oraz `client_id` i `client_secret` klienta OAuth (menedżer haseł). Plik `rclone.conf` z tokenem nie jest w kopii (celowo), a token z urządzenia po awarii zwykle jest już nieważny (w trybie Testing wygasa po 7 dniach), więc na nowej maszynie robisz nową autoryzację (§2). Dysk USB zginął razem z urządzeniem.
- [ ] **Kod**: klon repozytorium (albo paczka). Z niego budujesz obrazy `backend/` i narzędzia z `backend/ops/backup/container`.
- [ ] **Dostęp do paneli zewnętrznych**: DNS (Cloudflare), Stripe (adres webhooka), Resend, bot Telegrama. Klucze są w `.env`, ale po zmianie adresu IP musisz móc zmienić ustawienia po stronie usługi.
- [ ] **Nowa maszyna**: Docker z compose v2, minimum 8 GB RAM, internet (obrazy, npm, apt), miejsce na bazy i obrazy.
- [ ] **Raz na kwartał** próba z §15: potwierdza, że hasło z menedżera i klient OAuth działają, i mierzy czas.

Co jest w kopii, a co nie (Redis, obrazy, klucze AAPS z RAM, hasło restic): tabela w [`container/README.md`](container/README.md#co-obejmuje-kopia-całe-środowisko). Czego nie ma w kopii, odtworzysz poniżej.

## 1. Narzędzia: obraz kontenera kopii

Obraz ma `restic`, `rclone`, `pg_restore`, `mongorestore` i skrypt `restore.sh`. Na nowej maszynie budujesz go z repozytorium:

```sh
cd <klon>/backend/ops/backup/container
docker build -t glucohost-backup:restic-0.19.1 .
```

## 2. Dostęp do repozytorium restic (Google Drive)

Najpierw zdobądź `rclone.conf` z remote `gdrive`. Token z urządzenia po awarii zwykle nie działa (wygasł albo nie masz pliku), więc zrób nową autoryzację:

1. Na komputerze z przeglądarką (nie na serwerze) uruchom polecenie z wartościami z menedżera haseł. Zacznij linię od spacji (powłoka z `ignorespace` nie zapisze jej w historii) albo usuń ją potem z historii: `rclone authorize "drive" "<client_id>" "<client_secret>"`.
2. W przeglądarce zaloguj się na konto Google z kopią, przejdź ostrzeżenie „Google nie zweryfikował tej aplikacji” (Zaawansowane, Przejdź do aplikacji) i zezwól. Terminal wypisze jedną linię JSON z tokenem: to sekret, skopiuj całą linię.
3. Wpisz ją w `rclone.conf` na maszynie roboczej (poniżej). Szczegóły i rozwiązywanie problemów: [`backend/docs/OFFSITE-GOOGLE-DRIVE.md`](../../docs/OFFSITE-GOOGLE-DRIVE.md).

```sh
W=/ścieżka/restore-work                       # katalog roboczy, po odtworzeniu do usunięcia
mkdir -p "$W"/secrets "$W"/private "$W"/out
# hasło restic z menedżera haseł (wpisz je w edytorze, nie w poleceniu: trafiłoby do historii powłoki)
vi "$W/secrets/restic.pass"
# rclone.conf: szablon z repozytorium + client_id, client_secret i token (jedna linia JSON); kopia robocza w private/ (rclone odświeża w niej token)
cp <klon>/backend/ops/backup/container/secrets.example/rclone.conf.example "$W/private/rclone.conf"
vi "$W/private/rclone.conf"
chmod 700 "$W/secrets" "$W/private"; chmod 600 "$W/secrets/restic.pass" "$W/private/rclone.conf"
chown -R 1000:100 "$W"                         # w obrazie działa uid 1000

REPO=rclone:gdrive:glucohost-restic           # albo ścieżka do dysku z kopią (zamontuj ją jako /backup i podaj -r /backup/restic)
RX="docker run --rm -v $W/secrets:/run/secrets:ro -v $W/private:/ctl/private -v $W/out:/out \
  -e RESTIC_PASSWORD_FILE=/run/secrets/restic.pass -e RCLONE_CONFIG=/ctl/private/rclone.conf \
  --entrypoint restic glucohost-backup:restic-0.19.1"
# test dostępu do Drive (limit i wolne miejsce; w wyniku nie ma sekretów):
docker run --rm -v $W/private:/ctl/private -e RCLONE_CONFIG=/ctl/private/rclone.conf --entrypoint rclone glucohost-backup:restic-0.19.1 about gdrive: --json
$RX -r $REPO --no-lock snapshots --host glucohost-backup
```

Odczyty robimy z `--no-lock`: niczego nie zapisujemy w repozytorium, z którego odtwarzamy. Weź `ID` ostatniego dobrego snapshotu (panel pokazuje, który zakończył się `ok`). `$RX -r $REPO --no-lock ls $ID | head -20` pokazuje strukturę bez rozpakowywania.

## 3. Odtworzenie plików ze snapshotu

```sh
ID=<id snapshotu>
$RX -r $REPO --no-lock restore $ID:/ctl/work/staging --target /out/dump    # postgres.dump, mongo-ns_*.archive, config/
$RX -r $REPO --no-lock restore $ID:/src/gh --target /out/stack             # cały katalog stosu: .env*, compose, traefik, nginx, web
$RX -r $REPO --no-lock restore $ID:/src/vault --target /out/vault          # vault APK
# opcjonalnie, dodatkowe katalogi z docker-compose.extra.yml (każdy podkatalog /src/extra/*; dawniej NPM, od 6.10.2026 projekt proxy):
$RX -r $REPO --no-lock restore $ID:/src/extra --target /out/extra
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
- `traefik/dynamic/00-only-npm.yml` i `forwardedHeaders.trustedIPs` w `traefik/traefik.yml`: adres proxy krawędzi, które stoi przed Traefikiem instancji – od 6.10.2026 projekt `proxy` w sieci `proxy-edge` (`10.213.66.2`, plik-znacznik `traefik-only.enabled`, `deploy/TRAEFIK-ONLY-QNAP.md`); w starszych kopiach: adres Nginx Proxy Manager w sieci `glucohost-staging-front`.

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

- **Proxy krawędzi** (od 6.10.2026): postaw projekt `proxy` według `backend/deploy/TRAEFIK-ONLY-QNAP.md` i `backend/deploy/edge-proxy` (routery GlucareHub w repo; trasy usług domowych z kopii katalogu projektu, jeśli `docker-compose.extra.yml` go obejmuje, inaczej z prywatnych notatek właściciela). Certyfikaty wystawia sam (DNS-01 przez Cloudflare, token tylko do strefy). Kopia sprzed 6.10.2026: Nginx Proxy Manager z `$W/out/extra/npm` albo według `backend/deploy/staging/npm-glucohost.conf`.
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

Adresy healthchecks (`secrets/hc.copy.url`, `secrets/hc.drill.url`) i wymagany do drilla `secrets/restic.drill.pass` (wpisany ręcznie z menedżera haseł, nie skopiowany z `restic.pass`) ustaw jak w [instrukcji Drive](../../docs/OFFSITE-GOOGLE-DRIVE.md) (sekcje 3 i 4). Kontener `glucohost-drill` (cotygodniowy test odtworzenia z Drive) jest na nowej maszynie opcjonalny, ale bez `restic.drill.pass` krok `10-drill.sh` się zatrzyma; do czasu pierwszego udanego przebiegu panel pokazuje „niegotowe”.

## 11. Weryfikacja

- [ ] `$DC ps`: wszystko `healthy`; `/healthz` i `/readyz` API zwracają 200.
- [ ] Logowanie do panelu działa, a odczyt instancji nie zgłasza błędu odszyfrowania (to dowód, że `ENCRYPTION_KEY` jest właściwy).
- [ ] `restore-instances.js` (podgląd) pokazuje przy każdej instancji `mongoTenant: present` i `container: present`.
- [ ] Każdy `ns-*` odpowiada pod swoim adresem; plik trasy leży w `traefik/dynamic/`.
- [ ] Panel → System → Kopie zapasowe: wiersz „Kopia poza urządzeniem” ma status OK po pierwszej kopii (`docker exec glucohost-backup /app/backup.sh manual`), a po pierwszym udanym teście odtworzenia (drill) `disasterRecovery.ready` jest `true`.
- [ ] `rclone about gdrive: --json` zwraca `total` i `free`: Drive działa (test z kroku 7 [instrukcji Drive](../../docs/OFFSITE-GOOGLE-DRIVE.md)).
- [ ] Oba checki w healthchecks.io dostały pierwszy ping (jeśli je skonfigurowano).
- [ ] W `.env` nie ma placeholderów z `*.example` (`CHANGE_ME`, `ZMIEN_HASLO`).

## 12. Czego nie robić

- Nie generuj nowego `ENCRYPTION_KEY` ani hasła restic: zaszyfrowane dane i snapshoty są pod starymi.
- Nie startuj `api` ani `orchestrator` przed `pg_restore` (migracje utworzą pusty schemat).
- Nie nadpisuj działającego środowiska „na wszelki wypadek”. Procedura jest dla pustej maszyny.
- Nie wklejaj zawartości `.env`, `restic.pass`, `rclone.conf` ani tokena do czatu, logu ani zgłoszenia.
- Nie uruchamiaj `rclone cleanup` (opróżnia kosz Drive, czyli ostatnią siatkę bezpieczeństwa) i nie zmieniaj ręcznie plików w folderze `glucohost-restic` na Drive.

## 13. Skasowanie w magazynie poza urządzeniem (kosz Drive)

Kiedy: ktoś (albo błąd, albo przejęty token) skasował pliki lub cały folder `glucohost-restic` na Drive; kopia przestała się wysyłać z błędem o brakujących plikach albo z kodem `repo_missing` (cały folder zniknął); `restic check` zgłasza brakujące paczki.

1. Zatrzymaj dalsze zapisy w uszkodzonym repozytorium: `docker stop glucohost-backup` (nocny `forget` i `prune` mogłyby usunąć kolejne dane). Nie rób nic więcej na Drive, dopóki nie wiesz, co zniknęło.
2. Kosz Drive trzyma skasowane pliki 30 dni (nadal liczą się do limitu). Zaloguj się na konto z kopiami na drive.google.com, wejdź w „Kosz”, zaznacz folder `glucohost-restic` albo jego pliki i wybierz „Przywróć”. Przez rclone najpierw podgląd (`--dry-run`), potem przywrócenie. Na nowej maszynie, z obrazu z §1 i konfiguracji z §2:
   ```sh
   RC="docker run --rm -v $W/private:/ctl/private -e RCLONE_CONFIG=/ctl/private/rclone.conf --entrypoint rclone glucohost-backup:restic-0.19.1"
   $RC backend untrash gdrive:glucohost-restic --dry-run
   $RC backend untrash gdrive:glucohost-restic
   ```
   W działającym kontenerze kopii: [instrukcja Drive](../../docs/OFFSITE-GOOGLE-DRIVE.md), sekcja 6.
3. Zweryfikuj repozytorium hasłem z menedżera: `$RX -r $REPO --no-lock snapshots --host glucohost-backup`, potem `$RX -r $REPO --no-lock check` (struktura) albo `check --read-data-subset=5%` (próbka danych). Wszystkie snapshoty widoczne i `check` bez błędów: repozytorium jest przywrócone.
4. Jeśli kosz opróżniono albo minęło więcej niż 30 dni, dane na Drive przepadły. Nie naprawiaj ich na własną rękę (`restic repair`, ręczne kasowanie resztek). Źródłem zostaje dysk lokalny, jeśli urządzenie działa: załóż nowy folder na Drive (w `.env` kontenera kopii ustaw `REPO_B=rclone:gdrive:glucohost-restic-2`, potem `docker compose up -d` w katalogu kontenera: to też uruchamia kontener zatrzymany w kroku 1). Kontener stoi od kroku 1, więc przy zostaniu na nazwie `glucohost-restic` najpierw `docker start glucohost-backup` (bez tego `docker exec` zwróci „container is not running”). Zaraz potem **powiedz świadomie, że ma powstać nowe repozytorium**: `docker exec glucohost-backup /app/offsite.sh allow-new-repo` (bez tego kontener zgłasza `repo_missing` i niczego nie zapisuje na Drive, żeby po cichu nie zgubić historii; między startem a poleceniem najwyżej sync znów zgłosi `repo_missing`, nic więcej) i zrób kopię ręczną: wyśle to, co ma dysk (7 dziennych, 4 tygodniowe, 6 miesięcznych); historia z Drive (30 dziennych i 12 miesięcznych) przepada. To samo polecenie obowiązuje, gdy zostajesz przy nazwie `glucohost-restic`. Starego folderu nie kasuj, dopóki nowy nie przejdzie `check`.
5. Ustal, jak do tego doszło. Przy podejrzeniu wycieku tokena: cofnij dostęp aplikacji w koncie Google (Bezpieczeństwo, dostęp aplikacji innych firm), zmień hasło konta, zrób nową autoryzację ([instrukcja Drive](../../docs/OFFSITE-GOOGLE-DRIVE.md), sekcja 5) i przejrzyj aktywność konta. Przy zakresie `drive.file` cofnięcie dostępu osieraca repozytorium (instrukcja Drive, „Zakres”).
6. Kontener kopii musi działać (w kroku 4 został uruchomiony; jeśli odzyskałeś folder z kosza w kroku 2-3 i krok 4 nie był potrzebny: `docker start glucohost-backup`). Zrób kopię ręczną w dzień.

Nigdy: `rclone cleanup`.

## 14. Ograniczenia fazy 1 (Google Drive)

Dziś, do czasu przejścia na hosting produkcyjny i magazyn obiektowy (§16), obowiązują te ograniczenia:

- **Brak Object Lock.** Kto ma token z `secrets/rclone.conf`, może skasować lub nadpisać repozytorium i opróżnić kosz. Siatką jest tylko 30-dniowy kosz Drive, dlatego konto jest dedykowane, z weryfikacją dwuetapową, i nigdy nie służy do niczego innego.
- **Brak testu odtworzenia na obcej maszynie.** Drill (osobny kontener, czyta tylko z Drive, pracuje w pamięci) działa na tym samym urządzeniu. Nie wykryje problemów specyficznych dla nowej maszyny. Zastępuje to kwartalna próba ręczna (§15).
- **Hasło drilla.** Drill czyta wyłącznie z osobnego pliku `secrets/restic.drill.pass` (wymagany: kontener drilla nie dostaje `restic.pass`, a `10-drill.sh` bez niego się zatrzymuje). Udany drill dowodzi więc, że hasło z menedżera otwiera kopię na Drive, a błędne hasło daje `failed/password_wrong`. Dowodu nie ma, gdy plik skopiowano z `restic.pass` zamiast wpisać ręcznie z menedżera (nic tego nie wykryje): wtedy dowodzi tego dopiero próba z §15.
- **Retencja na Drive.** Drive trzyma 30 dziennych i 12 miesięcznych snapshotów (dysk: 7 dziennych, 4 tygodniowe, 6 miesięcznych), więc dane usunięte z produktu mogą zostać w starszym snapshocie do ok. 13 miesięcy (oświadczenie o retencji: decyzja prawnika, instrukcja Drive, sekcja 9). Wartości zmienia `KEEP_B_DAILY` i `KEEP_B_MONTHLY` w `secrets/offsite.env`.
- **Token OAuth.** W trybie Testing wygasa po 7 dniach (odnawianie ręczne, [instrukcja Drive](../../docs/OFFSITE-GOOGLE-DRIVE.md), sekcja 5); po publikacji do Production nie wygasa.
- **Konto Google.** Konto konsumenckie nie ma umowy powierzenia przetwarzania ani wyboru regionu danych (instrukcja Drive, sekcja 9): faza przejściowa, decyzja prawnika.
- **Szybkość Drive** to ok. 2 pliki na sekundę: pierwsze wysyłanie, `prune`, `check` i drill trwają dłużej niż w magazynie obiektowym (limit drilla to 60 minut).
- **Limit miejsca.** Zależy od planu Google (darmowe konto ma 15 GB); wolne miejsce pokazuje `rclone about`. Wiersz „Kopia poza urządzeniem” w panelu ostrzega powyżej 80% zajętości, a od 95% daje alarm (alarm idzie też mailem). Do limitu liczy się kosz Drive.
- **Alarm spoza urządzenia** daje tylko healthchecks.io (brak pingu przez 26 h po kopii i 8 dni po drillu). Gdy urządzenie i jego łącze nie działają, to jedyny sygnał.

## 15. Kwartalna próba generalna (ręcznie, z pomiarem czasu)

Po co: automatyczny drill działa na tym samym urządzeniu co kopia, a jego plik `secrets/restic.drill.pass` mógł zostać skopiowany z `restic.pass` zamiast wpisany z menedżera (nic tego nie wykryje). Nie dowodzi więc, że hasło z menedżera, klient OAuth i procedura działają na obcej maszynie. Tę lukę zamyka próba ręczna raz na kwartał, na komputerze właściciela albo zapasowej maszynie (nie na urządzeniu z kopią).

1. Zapisz godzinę startu. Pracuj w osobnym katalogu `W`; jeśli uruchamiasz cokolwiek przez compose, użyj innego `COMPOSE_PROJECT_NAME`.
2. Hasło restic wpisz **z menedżera haseł**, nie z urządzenia: `vi "$W/secrets/restic.pass"` (§2). To jest właśnie sprawdzenie.
3. Zrób nową autoryzację Drive z `client_id` i `client_secret` z menedżera (§2). To sprawdza, że klient OAuth nadal istnieje (klient nieużywany przez 6 miesięcy bywa kasowany).
4. Zbuduj obraz narzędzi (§1) i wylistuj snapshoty: `$RX -r $REPO --no-lock snapshots --host glucohost-backup`. Sprawdź, że ostatni snapshot jest z dzisiaj albo z wczoraj.
5. Odtwórz pliki (§3). Sprawdź, że `$W/out/dump/config/deploy-staging/.env.staging` istnieje i nie jest pusty (nie wypisuj zawartości).
6. Wczytaj zrzut Postgres do jednorazowego kontenera i porównaj liczności z `pg_row_counts.tsv` (kolumny: tabela, liczba wierszy w chwili zrzutu; w tabelach, które rosły, odtworzona liczba może być większa, ale nie mniejsza):
   ```sh
   docker run -d --name drill-pg -e POSTGRES_PASSWORD=drill postgres:16.14-bookworm && sleep 10
   docker exec drill-pg createdb -U postgres restored
   docker cp "$W/out/dump/postgres.dump" drill-pg:/tmp/postgres.dump
   docker exec drill-pg pg_restore --no-owner --no-privileges --exit-on-error -U postgres -d restored /tmp/postgres.dump
   while IFS=$'\t' read -r t n; do r=$(docker exec drill-pg psql -U postgres -d restored -At -c "SELECT count(*) FROM $t"); [ "$r" -ge "$n" ] || echo "BRAK WIERSZY w $t: zrzut=$n odtworzone=$r"; done < "$W/out/dump/pg_row_counts.tsv"
   docker rm -f drill-pg
   ```
   Brak linii „BRAK WIERSZY” oznacza zgodność.
7. Raz w roku zrób pełne przejście §4-§11 na zapasowej maszynie.
8. Posprzątaj: `rm -rf "$W"` i zatrzymaj tymczasowe kontenery. Zapisz wynik w notatkach właściciela: data, maszyna, czas całkowity i czasy kroków 2-6, wynik (OK albo nie), uwagi i poprawki do tego dokumentu. Nie zapisuj żadnych wartości z `.env`. Pierwsza taka próba zastępuje orientacyjne czasy z karty awaryjnej prawdziwymi.

`restore-test.sh` w kontenerze kopii sprawdza co tydzień zrzuty i klucze w `.env` (wynik w `last_integrity_check`), ale nie stawia aplikacji i nie wpływa na „Gotowe do odtworzenia”; to robi drill z Drive.

## 16. Faza 2: przejście na S3 i VPS

To streszczenie planów odłożonych do czasu przejścia hostingu z urządzenia domowego do zewnętrznego dostawcy i dopuszczenia płatnych kont. Nic z tej sekcji nie jest wdrożone: dziś kopia poza urządzeniem to Google Drive (§14).

- **Magazyn:** restic natywnie po S3 (bez rclone w ścieżce danych), bucket w UE. Rekomendacja z badania (ceny z 5.10.2026, przed decyzją sprawdź ponownie): OVHcloud Object Storage Standard w Warszawie (ok. 0,0081 USD/GiB miesięcznie, ruch i API bez opłat); zapas Backblaze B2 w regionie EU (6,95 USD/TB miesięcznie; region wybiera się przy zakładaniu konta i nie da się go zmienić); Hetzner Object Storage odrzucony (stała opłata 6,49 EUR miesięcznie niezależnie od rozmiaru, zgłoszone incydenty, ten sam dostawca co planowana produkcja). Przy repozytorium rzędu 100 GB: poniżej 1 USD miesięcznie (OVH, B2) wobec 6,49 EUR (Hetzner).
- **Ochrona przed skasowaniem:** bucket zakładany od razu z Object Lock (na OVH i Hetznerze nie da się go włączyć później), domyślna retencja w trybie COMPLIANCE na 14 dni. Lifecycle: wersje nieaktualne wygasają po 15 dniach, markery usuniętych obiektów i porzucone przesyłania wieloczęściowe po 7 dniach (bez tego bucket rośnie bez końca).
- **Klucze (cztery, zakłada człowiek):** `restic-rw` (urządzenie z kopią: zapis i kasowanie), `restic-ro` (maszyna testowa: odczyt, `restic --no-lock`) oraz osobny bucket `reports` (bez Object Lock) z kluczami `reports-w` (maszyna testowa) i `reports-r` (urządzenie z kopią).
- **Konfiguracja:** `OFFSITE_KIND=s3` jest w fazie 1 rozpoznawany i daje czytelny błąd. W fazie 2: `secrets/offsite.env` (adres repozytorium, region, etykieta) i `secrets/offsite.aws` (plik INI wskazywany przez `AWS_SHARED_CREDENTIALS_FILE`: klucze nie trafiają do środowiska ani argumentów).
- **Test odtworzenia na obcej maszynie (VPS):** własne hasło restic i klucz tylko do odczytu; wynik wraca do panelu przez bucket raportów. Prune w magazynie tylko w niedzielę ok. 03:30 z limitem czasu, żeby nie kolidował z testem.
- **Migracja:** to samo hasło restic i ten sam `ENCRYPTION_KEY` (nie zmieniaj). Nowe repozytorium w S3: `restic init --from-repo <repozytorium A> --copy-chunker-params`, potem `restic copy`.
- **Formalności:** umowa powierzenia przetwarzania (art. 28 RODO) z dostawcą magazynu i wpis w polityce prywatności. Ten krok kończy ograniczenia konta konsumenckiego z §14.
