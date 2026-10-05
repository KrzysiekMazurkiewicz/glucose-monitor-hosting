# Kopie zapasowe hosta

## Wariant w kontenerze (zalecany na QNAP)

Na QNAP-ie nie ma roota, więc domyślny wariant to kontener: [`container/`](container/README.md) (`Dockerfile`, `docker-compose.yml`, `scripts/`).

Panel admina jest ten sam co przy skrypcie hostowym. Ustaw **jedną** ścieżkę absolutną `BACKUP_HOST_DIR` (domyślnie w compose `./host-backup`, względem katalogu danego pliku — na hoście podaj absolutną, tę samą w obu compose):

- manifest: `<BACKUP_HOST_DIR>/state/manifest.json` → w API `BACKUP_MANIFEST_PATH=/backup/state/manifest.json`
- zlecenia: `<BACKUP_HOST_DIR>/requests` → `BACKUP_REQUESTS_DIR=/backup/requests`

„Zrób kopię teraz” i „Usuń” zostają plikami w `requests/`. Kontener wykonuje je co minutę. Retencja 7/4/6, kopia o 01:00 czasu Europe/Warsaw, dysk zewnętrzny i Google Drive, niedzielny `restic check` i test odtworzenia.

Skrypt hostowy poniżej zostaje dla maszyny z rootem. Na QNAP-ie go nie używaj.

# Kopie zapasowe hosta (QNAP) – `glucohost-backup.sh`

Skrypt robi kopię **całego stagingu**:
- bazę Postgres (`pg_dump`),
- bazy Mongo Nightscoutów (`mongodump`, gdy działa kontener `mongo`),
- konfigurację (`.env.staging` z `ENCRYPTION_KEY`, `traefik/`, `nginx.conf`).

Całość szyfruje **resticiem** na **dysk zewnętrzny** i (opcjonalnie) **Google Drive** przez rclone. Pilnuje retencji (7 dziennych, 4 tygodniowe, 6 miesięcznych), raz w tygodniu robi test odtworzenia. Po każdej akcji zapisuje `state/manifest.json`, który pokazuje panel admina (**System › Kopie zapasowe**). Przyciski „Zrób kopię teraz” i „Usuń” w panelu zostawiają pliki w `requests/`, a skrypt wykonuje je co minutę.

Kontener API nie ma dostępu do archiwów ani do Dockera – widzi tylko manifest (tylko odczyt) i katalog zleceń.

> Skrypt sprawdzono na sucho (składnia, manifest z atrapą resticu waliduje parser API, obsługa zleceń). Na QNAP-ie uruchom najpierw `check`, potem jedną kopię ręcznie i obejrzyj panel.

## Instalacja (jednorazowo, po SSH na QNAP)

```sh
# 1. katalog skryptu (poza katalogiem stagingu)
mkdir -p /share/Container/glucohost-backup && cd /share/Container/glucohost-backup
cp /share/Container/glucohost-staging/<repo>/backend/ops/backup/glucohost-backup.sh .   # albo z paczki stagingu
cp .../backup.env.example backup.env && chmod 600 backup.env && vi backup.env

# 2. narzędzia (statyczne binarki do /usr/local/bin albo /share/.../bin w PATH): restic, jq, rclone (dla Google Drive)
restic version && jq --version && rclone version

# 3. hasło repozytorium (zapisz je też w menedżerze haseł!)
head -c 32 /dev/urandom | base64 > restic-password && chmod 600 restic-password

# 4. repozytoria
export RESTIC_PASSWORD_FILE=$PWD/restic-password
restic -r /share/external/DEV3301_1/glucohost-restic init
rclone config                                  # remote „gdrive” (Google Drive), potem:
restic -r rclone:gdrive:glucohost-restic init

# 5. sprawdzenie i pierwsza kopia
./glucohost-backup.sh check
./glucohost-backup.sh nightly && ./glucohost-backup.sh restore-test
cat state/manifest.json

# 6. uprawnienia ustawia sam skrypt przy każdym przebiegu: requests/ = uid 1000 (API), 700; state/ = root:1000, 750 (manifest 640).
#    Zlecenia innego właściciela niż uid API są odrzucane, a ostatniej kopii na dysku skrypt nie usunie (jak API).
#    Inny uid/gid użytkownika node w kontenerze: API_UID / API_GID w backup.env.
```

## Podłączenie panelu

W `.env.staging`:

```
BACKUP_HOST_DIR=/share/Container/glucohost-backup
BACKUP_MANIFEST_PATH=/backup/state/manifest.json
BACKUP_REQUESTS_DIR=/backup/requests
BACKUP_ALERT_EMAIL=          # opcjonalnie: mail, gdy kopia nieaktualna (>26 h) albo test odtworzenia nieudany
```

`docker compose --env-file .env.staging up -d` montuje `state/` (tylko odczyt) i `requests/` do API (i `state/` do orchestratora w trybie testowym).

## Cron (QNAP: `/etc/config/crontab`, potem `crontab /etc/config/crontab && /etc/init.d/crond.sh restart`)

```
30 2 * * * /share/Container/glucohost-backup/glucohost-backup.sh nightly >/dev/null 2>&1
* * * * *  /share/Container/glucohost-backup/glucohost-backup.sh tick >/dev/null 2>&1
15 4 * * 0 /share/Container/glucohost-backup/glucohost-backup.sh restore-test >/dev/null 2>&1
```

Log: `backup.log` w katalogu skryptu.

## Odtworzenie (ręcznie, świadomie)

> Poniższe komendy dotyczą tylko starszego skryptu hostowego (zrzut `dump/postgres.sql.gz`). Kontener kopii (zalecany wariant) robi `postgres.dump` w formacie custom i wymaga `pg_restore`.
> Odtworzenie całego środowiska od zera, także na innym sprzęcie: [`RUNBOOK-ODTWARZANIE.md`](RUNBOOK-ODTWARZANIE.md).

```sh
export RESTIC_PASSWORD_FILE=/share/Container/glucohost-backup/restic-password
restic -r /share/external/DEV3301_1/glucohost-restic snapshots --tag gh
restic -r /share/external/DEV3301_1/glucohost-restic restore <id> --target /share/tmp/restore
# Postgres (DESTRUKCYJNE – nadpisuje bazę):  gunzip -c dump/postgres.sql.gz | docker compose --env-file .env.staging exec -T postgres psql -U glucohost -d glucohost
# Mongo: plik konfiguracyjny 0600 z polem `uri` i `mongorestore --config=<plik> --archive --gzip --drop`; potem skasować plik. Hasła nie podawać w argv.
```

## Starsze elementy

`restore-test.sh` dotyczy dawnego backupu instancji przez orchestrator (S3); kopie hosta testuje `glucohost-backup.sh restore-test`.
