# Drill odtworzenia z kopii poza urządzeniem (`glucohost-drill`)

Panel pokazuje „Gotowe do odtworzenia” dopiero po udanym drillu, który czyta **wyłącznie kopię poza urządzeniem** (faza 1: Google Drive przez rclone), nigdy dysk zewnętrzny. Drill to osobny kontener z własnym obrazem (`Dockerfile.drill`) i własnym compose (`docker-compose.drill.yml`). Kontener kopii (`glucohost-backup`) go nie dotyka i odwrotnie.

## Co robi (raz na kilka dni, bez ludzi)

`scripts/restore-drill-local.sh` odtwarza ostatnią migawkę z Drive do **tmpfs** i sprawdza:

1. Postgres: `pg_restore` do tymczasowej instancji, liczności tabel zgodne z `pg_row_counts.tsv`.
2. Jedną losową **działającą** instancję Nightscout: jej archiwum Mongo do tymczasowego `mongod`, odczyt 10 najnowszych wpisów `entries` (liczy się tylko ich liczba i kształt, wartości nigdy nie są wypisywane). Rotacja: nie powtarza instancji z 8 ostatnich losowań (`state/drill-picked` trzyma tylko 8-znakowe odniesienia z hasha).
3. Konfigurację i vault bez plików APK, oraz obecność katalogu stosu w migawce.
4. Odszyfrowanie próbek sekretów (TOTP adminów, hasło Mongo i sekret API wybranej instancji) kluczem `ENCRYPTION_KEY` z **odtworzonego** `.env` (`scripts/drill-verify.mjs`, tylko `node:crypto`; klucz nie trafia do argv, logu ani manifestu).

Wynik trafia do manifestu (`state/manifest.json`): wpis w `drills[]` (każda próba, do 14), a przy wyniku rozstrzygającym także `last_restore_test` i `components.restore_test`. Ping do healthchecks: `/start` po przejściu bramki piaskownicy, ping sukcesu przy wyniku `ok`, `/fail` przy wyniku `failed`; `inconclusive` nie wysyła `/fail` (`secrets/hc.drill.url`, kontrola 7 dni + 1 dzień tolerancji).

### Wyniki

- `ok`: wszystko się odtworzyło i zgadza.
- `failed`: dowód, że kopia jest zła albo nie da się z niej odtworzyć: `password_wrong`, `no_snapshot`, `restore_error`, `pg_restore_error`, `count_mismatch`, `config_incomplete`, `decrypt_failed`, `mongo_restore_error`, `mongo_read_failed`.
- `inconclusive`: nie dało się sprawdzić (to NIE jest porażka kopii): `auth_expired` (token Drive wygasł), `drive_unreachable`, `tmpfs_required`, `too_large`, `resource`, `timeout`, `not_configured`, `no_running_instance`, `mongo_empty`, `tool_error`, `interrupted`. Wątpliwość zawsze oznacza `inconclusive`. Taka próba trafia tylko do `drills[]`, więc nie kasuje ostatniego dobrego wyniku; dwie z rzędu zapalają pozycję bursztynową w „Wymaga uwagi”.

`last_restore_test` ma `status` `ok|error` (stary enum, który czyta API i healthcheck), `source: "offsite"`, `outcome`, `failure_class`, `duration_s`, `snapshot_id` (8 znaków), `instance_ref` (8 znaków z hasha), `password_source` (zawsze `separate`, zob. „Hasło drilla”) i `checks` (liczniki). Nazwy baz, subdomeny i identyfikatory instancji nie trafiają do logu ani manifestu.

## Piaskownica (dlaczego to jest bezpieczne dla NAS-a i danych)

- Brak dysku kopii (`/backup`), brak `docker.sock`, brak sieci stosu (własna sieć z wyjściem na internet). Skrypt odmawia startu (`not_configured`), gdy `/backup` istnieje.
- Z `secrets/` tylko trzy pliki, tylko do odczytu: `restic.drill.pass`, `rclone.conf`, adres pingu (`hc.drill.url`, a gdy go brak, starsza nazwa `healthchecks.restore.url`; kontener widzi go zawsze jako `hc.drill.url`). `restic.pass` kontenera kopii nigdy tu nie trafia: skrypt drilla, entrypoint i healthcheck odmawiają, gdy go widzą, a `10-drill.sh` sprawdza po wdrożeniu, że go nie ma (ani jako montowania, ani jako źródła pod inną nazwą). `state/` jest jedynym zapisywalnym katalogiem hosta (manifest i dwa drobne pliki stanu).
- Wszystko, co odtworzone (pliki, PGDATA, `mongod`, cache restica, kopia robocza `rclone.conf`, logi narzędzi), leży w tmpfs `/drill` i `/ctl/private`. Skrypt sprawdza `stat -f` i odmawia (`tmpfs_required`), gdy któryś katalog nie jest tmpfs. Maska `/var/lib/postgresql/data` w compose zapobiega powstawaniu pustego anonimowego wolumenu na dysku NAS-a.
- Limity: pamięć `DRILL_MEM` (1536m), tmpfs `DRILL_TMPFS_MB` (1024), 1,5 CPU, `nice`, czas 60 min (`DRILL_TIMEOUT_S`, po nim `inconclusive/timeout`), bramka `MemAvailable` (`DRILL_MIN_MEM_MB`, 1200). Szacunek rozmiaru robi się PRZED pobraniem: gdy dane się nie zmieszczą, wynik to `inconclusive/too_large` (podnieś `DRILL_TMPFS_MB` i `DRILL_MEM` w `.env` drilla i wykonaj deploy).
- Sprzątanie: `trap` po błędzie i po SIGTERM, a po twardym zabiciu (timeout) dodatkowo etap zewnętrzny; w tmpfs nic nie zostaje.

## Hasło drilla

`secrets/restic.drill.pass` jest **wymagany** (tryb 0600, obok `rclone.conf`). Wpisz w nim **ręcznie** hasło restic z menedżera haseł; nie kopiuj `restic.pass` z NAS-a. Kontener drilla dostaje tylko ten plik, nigdy `restic.pass` kopii, więc udany drill dowodzi, że hasło z menedżera naprawdę otwiera kopię na Drive, a nie tylko plik leżący obok niej na NAS-ie. W manifeście `password_source` jest zawsze `separate` (pole zostaje w kontrakcie API).

- Brak pliku albo pusty plik: `10-drill.sh` (deploy) kończy się STOP i niczego nie zmienia. Gdy plik zniknie później, kontener nie startuje, a skrypt drilla kończy się `inconclusive/not_configured`: bez wywołania restic, bez odtwarzania (próba trafia do `drills[]` jak każda inna).
- Hasło z pliku nie otwiera kopii: `failed/password_wrong`. To najcenniejszy wynik drilla: hasło w menedżerze jest inne niż to, którym zaszyfrowano kopię, albo plik wpisano z literówką. Popraw plik, zrestartuj kontener drilla (`docker restart glucohost-drill`: montowany jest pojedynczy plik, zob. „Zmiana plików z secrets/”) i uruchom `MODE=run`.

## Zmiana plików z secrets/ (token `rclone.conf`, `restic.drill.pass`, adres pingu)

Kontener drilla montuje trzy pliki z `secrets/` **pojedynczo** (montowanie pliku, nie katalogu), a Docker wiąże plik po inode. Zmiana, która podmienia plik (`sed -i`, `mv`, wiele edytorów), jest niewidoczna w działającym kontenerze do jego restartu. Bez restartu drill po odnowieniu tokena nadal widzi stary `rclone.conf` i kończy się `inconclusive/auth_expired`. Kontener kopii tego nie potrzebuje: widzi cały katalog `secrets/`.

- Po każdej **zmianie zawartości** `rclone.conf` (odnowienie tokena, instrukcja Drive, sekcja 5), `restic.drill.pass` albo pliku z adresem pingu: `docker restart glucohost-drill`. Kopia robocza `rclone.conf` w tmpfs jest przy starcie odtwarzana ze źródła. Potem `MODE=run` pokazuje, czy drill widzi nową zawartość.
- Po **założeniu** pliku z adresem pingu, którego nie było przy wdrożeniu (kontener ma wtedy pusty plik zastępczy z katalogu drilla), sam restart nie wystarczy: wykonaj ponownie `10-drill.sh` w trybie deploy (te same `SHA` i `COPY`); ten krok zmienia źródło montowania.

## Harmonogram

`crontab.drill`: codziennie 06:00 (Europe/Warsaw) `restore-drill-local.sh --if-due`. Biegnie tylko, gdy ostatni rozstrzygający `ok` jest starszy niż 6 dni albo ostatni rozstrzygający wynik był porażką (ponowienie następnego dnia); po `inconclusive` próbuje nazajutrz; nigdy dwa razy w ciągu 18 h. 06:00 leży poza oknem nocnej kopii (00:50-01:30) i po tygodniowym prune kopii poza urządzeniem (niedziela 03:30, najwyżej 90 min). Drill czyta z `--no-lock`, więc nie bierze blokady `run.lock` kopii i nie blokuje prune.

## Wdrożenie i pierwszy drill

Krok `backend/deploy/release/10-drill.sh` (wzór: 08, tryby `deploy` / `verify` / `run` / `rollback`), tylko za zgodą właściciela i poza oknem 00:50-01:30. Nie rusza kontenera kopii ani jego plików, nie czyta wartości sekretów. Wymaga `secrets/restic.drill.pass` (bez niego STOP). Po `deploy` uruchom pierwszy drill ręcznie: `MODE=run` (czeka na wynik w manifeście). Kolejność całości: najpierw kontener kopii (token i pierwsza kopia na Drive), potem drill.

## Test e2e na prawdziwych narzędziach (narzędzie deweloperskie)

`scripts/drill-e2e-smoke.sh` buduje na danych **syntetycznych** repozytorium restic za „Drive” będącym zwykłym katalogiem (rclone typu `local`), robi migawkę o strukturze z `backup.sh` i uruchamia drill. Scenariusze: `ok`, `wrong_password` (musi być `failed/password_wrong`), `wrong_key` (musi być `failed/decrypt_failed`) i `hardkill` (etap wewnętrzny zabity SIGKILL przy działających Postgresie i mongod: etap zewnętrzny ma zatrzymać oba serwery, opróżnić tmpfs i zapisać `inconclusive/timeout`). Uruchomienie z obrazu drilla (po `docker build -f Dockerfile.drill -t glucohost-drill:test .`):

```sh
docker run --rm --platform linux/amd64 --read-only --user 1000:100 --memory 3g \
  --tmpfs /smoke:size=512m,uid=1000,gid=100,mode=0700 --tmpfs /ctl/work:size=256m,uid=1000,gid=100,mode=0700 \
  --tmpfs /src:size=128m,uid=1000,gid=100,mode=0700 --tmpfs /ctl/state:size=8m,uid=1000,gid=100,mode=0755 \
  --tmpfs /ctl/private:size=16m,uid=1000,gid=100,mode=0700 --tmpfs /drill:size=1024m,uid=1000,gid=100,mode=0700 \
  --tmpfs /run/secrets:size=1m,uid=1000,gid=100,mode=0700 --tmpfs /tmp:size=64m,mode=1777 \
  --entrypoint /app/drill-e2e-smoke.sh glucohost-drill:test ok
```

Testy jednostkowe (atrapy restic, Postgresa i mongod, bez sieci): `backend/test/unit/container-drill.test.ts` (przebieg, wszystkie klasy wyników, rotacja, sprzątanie, `--if-due`, ping, `password_source`, pliki wdrożeniowe), `restore-drill-crypto.test.ts` (`drill-verify.mjs` kontra prawdziwy `SecretBox`) i `drill-deploy-step.test.ts` (krok `10-drill.sh` z atrapą dockera).

## Ograniczenia fazy 1

Drill biegnie na tym samym NAS-ie co produkcja (zużywa jego RAM i CPU przez kilka minut), więc nie dowodzi, że odtworzenie zadziała na obcej maszynie ani przy utracie samego NAS-a: to zadanie fazy 2 (test na osobnym VPS) i ręcznej kwartalnej próby generalnej z runbooka. Nie odtwarza całego stosu (API, orchestrator, Traefik), tylko dane i klucze. Wygasły token Drive (OAuth w trybie Testing wygasa po 7 dniach) daje `inconclusive/auth_expired`.
