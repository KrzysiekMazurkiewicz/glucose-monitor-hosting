# Kontener kopii zapasowych (zalecany na QNAP)

Obraz `glucohost-backup` (restic + rclone + supercronic, uid 1000, bez docker.sock, bez portów). Kopia jest poza aplikacją. Panel tylko czyta `state/manifest.json` i zapisuje zlecenia w `requests/`.

Wersje przypięte w `Dockerfile`: Postgres `16.14-bookworm` (digest manifestu amd64), restic 0.19.1, rclone 1.75.1, supercronic 0.2.49, mongodb-database-tools 100.19.1, mongosh 2.12.0. Sumy SHA-256 są sprawdzane przy budowaniu obrazu.

## Układ `BACKUP_HOST_DIR`

Domyślnie `./host-backup` **względem tego pliku compose**. W stagingu domyślne `./host-backup` jest względem `deploy/staging`. Na hoście ustaw tę samą ścieżkę absolutną w obu miejscach (wzorzec zmiennych: `backup.env.example`).

| Ścieżka na hoście | W kontenerze | Kto czyta |
|---|---|---|
| `$BACKUP_HOST_DIR/state/` | `/ctl/state` | API tylko `manifest.json` (`:ro` w compose stagingu) |
| `$BACKUP_HOST_DIR/requests/` | `/ctl/requests` | API zapisuje `run-now.json` i `delete-<id>.json` |
| `$BACKUP_HOST_DIR/work/` | `/ctl/work` | tylko kontener (zrzuty; kasowane po przebiegu) |
| `$BACKUP_HOST_DIR/private/` | `/ctl/private` | tylko kontener (kopia robocza `rclone.conf`, log narzędzi) |
| `$BACKUP_HOST_DIR/secrets/` | `/run/secrets` (`:ro`) | tylko kontener |
| `$BACKUP_DISK_DIR` (domyślnie `./host-backup/disk`) | `/backup` | repozytorium restic na dysku |
| `$STAGING_DIR` | `/src/gh` (`:ro`) | katalog główny stosu (z `backend/deploy/staging` i `docker-compose.aaps.yml`): pliki `.env*`, compose, traefik, nginx, front — tylko odczyt, w snapshocie w całości |
| `$VAULT_DIR` | `/src/vault` (`:ro`) | vault — tylko odczyt |
| `$EXTRA_NPM_DIR` (opcjonalnie, `docker-compose.extra.yml`) | `/src/extra/npm` (`:ro`) | dodatkowy katalog do kopii (dawniej dane Nginx Proxy Manager; od 6.10.2026 sensowny jest katalog projektu `proxy`) — każdy podkatalog `/src/extra/*` trafia do snapshotu |

## Co obejmuje kopia (całe środowisko)

Jeden snapshot restic (`--host glucohost-backup`) zawiera wszystko, czego trzeba do postawienia środowiska na nowym sprzęcie:

| Element środowiska | W kopii | Ścieżka w snapshocie |
|---|---|---|
| Postgres (cała baza aplikacji, także zaszyfrowane sekrety instancji) | tak, `pg_dump -Fc` | `/ctl/work/staging/postgres.dump` |
| Mongo, bazy Nightscoutów `ns_*` | tak, jedno archiwum na bazę | `/ctl/work/staging/mongo-ns_*.archive` |
| Użytkownicy Mongo instancji | **nie** (odtwarza je `restore:instances` z Postgresa i `ENCRYPTION_KEY`) | — |
| `.env.staging`, `.env.testmode` (m.in. `ENCRYPTION_KEY`, hasła baz) | tak, szyfrowane z resztą repozytorium; `components.config` = `error`, gdy w `.env` brakuje klucza | `/ctl/work/staging/config/deploy-staging/` i `/src/gh/...` |
| Pliki compose (base, test-mode, stripe, `docker-compose.aaps.yml`) | tak | `/ctl/work/staging/config/` i `/src/gh/...` |
| Traefik (konfiguracja statyczna, `00-only-npm.yml` z adresem NPM, pliki tras instancji), nginx, front `web/`, skrypty stosu | tak, cały katalog stosu | `/src/gh/...` |
| Vault APK i klucze AAPS zapisane w vaulcie | tak | `/src/vault/...` |
| Klucze AAPS w `/dev/shm` (pamięć RAM) | **nie**, ulotne z założenia | — |
| Redis (kolejki BullMQ) | **nie**: stan jest w Postgresie, osierocone zadania nadrabia sweeper | — |
| Obrazy Docker (api, orchestrator, Nightscout) | **nie**: budujesz z repo i `docker pull $NS_IMAGE` | — |
| Proxy krawędzi (od 6.10.2026 projekt `proxy`; dawniej Nginx Proxy Manager) | opcjonalnie (`docker-compose.extra.yml`) | `/src/extra/...` |
| Hasło restic, `rclone.conf` (token Google Drive) | **nie, celowo**: trzymaj poza NAS-em | — |

Katalog stosu wraca jednym poleceniem: `restic restore <id>:/src/gh --target <nowy katalog stosu>`. Wykluczenia stosu są zakotwiczone w `$SRC_GH` (nie dotykają zrzutów ani vaultu): `node_modules`, `.git`, `dist`, `coverage`, `backups`, `host-backup`, `backup-ctl` (katalog kontenera kopii: u operatora na QNAP-ie nazywa się `backup-ctl`, a nie `host-backup`; w nim leżą `work`, `private` z kopią `rclone.conf`, `state` i logi), `secrets`, `*.log`, `web.step*`, a globalnie `*.bak-*`. `BACKUP_STACK_TREE=0` wyłącza kopię katalogu stosu. Test odtworzenia sprawdza, że katalog stosu jest w snapshocie (`stack_tree` w `last_restore_test`) i że odtworzony `.env` ma `ENCRYPTION_KEY` oraz hasła baz. Snapshot sprzed tej zmiany nie ma katalogu stosu, więc po aktualizacji obrazu (skrypty są kopiowane do obrazu: `docker compose up -d --build`) pierwszy test odtworzenia przejdzie dopiero po nowej kopii (`docker exec glucohost-backup /app/backup.sh manual`).

Pełna procedura po utracie sprzętu: [`../RUNBOOK-ODTWARZANIE.md`](../RUNBOOK-ODTWARZANIE.md). Narzędzia z tego obrazu (`restic`, `pg_restore`, `mongorestore`) służą do odtworzenia; `scripts/restore.sh` tworzy pliki sekretów z odtworzonego `.env` i wczytuje bazy bez wpisywania haseł w argumenty.

W repozytorium jest `manifest.json` jako **przykład kształtu** (szkielet). Żywy plik powstaje w `state/manifest.json`. `state/` nie może zawierać sekretów: panel montuje go do API.

Na dysku (`BACKUP_DISK_DIR`) musi leżeć pusty plik `.glucobackup-marker`. Bez niego kontener nie robi kopii (żeby nie pisać w przypadkowy katalog).

## Sekrety

Kontener czyta prawdziwe pliki tylko z `$BACKUP_HOST_DIR/secrets/` (montowanie `:ro` na `/run/secrets`). Ta ścieżka na hoście się nie zmienia.

W repozytorium szablony leżą w `secrets.example/`, nie w katalogu o nazwie `secrets`. Paczka stagingu odrzuca każdy katalog `secrets`, także gdy w środku są same wzory. Kopiujesz szablony na hosta i zdejmujesz sufiks `.example`, potem `chmod 600`:

```sh
mkdir -p "$BACKUP_HOST_DIR/secrets"
cp backend/ops/backup/container/secrets.example/* "$BACKUP_HOST_DIR/secrets/"
(
  cd "$BACKUP_HOST_DIR/secrets"
  for f in *.example; do mv "$f" "${f%.example}"; done
  chmod 600 *
)
```

`restic.pass` nie ma wzoru w repo. Wygeneruj go na hoście (`head -c 32 /dev/urandom | base64 > "$BACKUP_HOST_DIR/secrets/restic.pass" && chmod 600 "$BACKUP_HOST_DIR/secrets/restic.pass"`) i trzymaj kopię poza NAS-em.

Hasła baz nie są w `pg.env` ani w `mongo.env`. Te dwa pliki to parametry połączenia bez hasła. Hasła są osobno:

| Plik na hoście `$BACKUP_HOST_DIR/secrets/` (chmod 600) | Wzór w repo (`secrets.example/`) | Rola |
|---|---|---|
| `pgpass` | `pgpass.example` | hasło Postgresa, format libpq (`host:port:baza:użytkownik:hasło`). Kontener ustawia `PGPASSFILE` na ten plik. Nie ustawiaj `PGPASSWORD` i nie wkładaj hasła do `pg.env`. |
| `mongo.pass` | `mongo.pass.example` | jedna linia: hasło Mongo. Nie wkładaj go do `mongo.env`. |
| `restic.pass` | — (wygeneruj lokalnie, nie trzymaj wzoru z hasłem) | hasło repozytoriów restic. Kontener czyta je jako `RESTIC_PASSWORD_FILE`. Nie ustawiaj `RESTIC_PASSWORD`. |
| `pg.env` | `pg.env.example` | `PGHOST=postgres`, port, użytkownik, baza, ścieżka `PGPASSFILE`. Bez hasła. |
| `mongo.env` | `mongo.env.example` | `MONGO_HOST=mongo` i reszta bez hasła. |
| `rclone.conf` | `rclone.conf.example` | remote `gdrive` (Google Drive; instrukcja: [`../../../docs/OFFSITE-GOOGLE-DRIVE.md`](../../../docs/OFFSITE-GOOGLE-DRIVE.md)). Bez tego pliku kopia poza urządzeniem jest wyłączona (`offsite` = `disabled`, `storage.offsite` = `not_configured`); kopia na dysk i tak powstaje. |
| `offsite.env` | `offsite.env.example` | opcjonalne ustawienia kopii poza urządzeniem BEZ sekretów (rodzaj, etykieta, retencja B, limit wysyłania, limit czasu). Czytany przez `sed`, nigdy nie `source`. Plik wygrywa ze zmienną środowiska o tej samej nazwie. |
| `hc.copy.url`, `hc.drill.url` | `hc.copy.url.example`, `hc.drill.url.example` | opcjonalny adres pingu (healthchecks.io): po udanej kopii poza urządzeniem (okres 24 h + 2 h) i po udanym teście odtworzenia (7 dni + 1 dzień). Te same kontrole dostają też `/start`, gdy to zadanie się zaczyna, i `/fail`, gdy się nie uda (wyłączona kopia poza urządzeniem oraz wynik drilla `inconclusive` nie wysyłają `/fail`). Adres to sekret: trafia tylko do pliku konfiguracyjnego `curl -K` (0600, kasowanego od razu), nigdy do argv, logu ani manifestu. Brak pliku = brak pingu. Starsze nazwy `healthchecks.daily.url` (kopia) i `healthchecks.restore.url` (drill) są czytane, gdy nowej nazwy nie ma albo plik nie ma linii z adresem; przy obu wygrywa `hc.*.url`. Nic nie trzeba przemianowywać w `secrets/`. |
| `alert.to`, `resend.key` | — | opcjonalny mail z kontenera. Brak plików = alarm tylko w `alarms` manifestu i w panelu (`BACKUP_ALERT_EMAIL`). |

`pg_dump` i `mongodump` łączą się po sieci compose (`postgres` / `mongo` na `glucohost-staging-back`). Hasło nie wchodzi do argumentów tych programów: Postgres przez `PGPASSFILE`, Mongo przez plik konfiguracyjny pisany z `mongo.pass`.

Żadna wartość sekretu nie powinna trafić do logu kontenera ani do `manifest.json`.

## Harmonogram (Europe/Warsaw)

- 01:00 codziennie: kopia. Tagi: `daily`, w niedzielę także `weekly`, 1. dnia miesiąca także `monthly`. Potem, w tym samym przebiegu, kopia poza urządzeniem (`offsite.sh`: wybrane migawki `restic copy` A -> B, szczegóły niżej) i retencja dysku **7 dziennych / 4 tygodniowe / 6 miesięcznych** (`prune` dysku w niedzielę). Retencja kopii poza urządzeniem (**14 dziennych / 4 tygodniowe / 3 miesięczne**, `forget` bez `--prune`) biegnie tylko w tym nocnym przebiegu i tylko po udanym `copy`.
- co godzinę o :15, w godzinach 2-23: `backup.sh catchup`, nadrabianie. Gdy ostatnia udana kopia jest starsza niż `CATCHUP_AGE_S` (domyślnie 90000 s = 25 h; także gdy jeszcze żadnej nie było), robi kopię jak nocna (te same tagi, kopia poza urządzeniem i retencja); inaczej kończy od razu („nadrabianie niepotrzebne”). Sprawdza to dopiero pod blokadą, więc nie powtarza kopii, którą nocny przebieg właśnie skończył. Nieudana albo pominięta noc jest nadrobiona w ciągu godziny, a nie dopiero następnej nocy (AUD-019).
- co minutę: zlecenia panelu. „Zrób kopię teraz” startuje w tej minucie.
- co godzinę o :05: alarm (nazwy trafiają do `alarms` w manifeście; mail o braku udanej kopii dłużej niż 26 h, braku znacznika dysku i o nieudanej kontroli integralności wysyła kontener, a o kopii poza urządzeniem wyłącznie API).
- co godzinę o :35, w godzinach 2-23: `offsite.sh sync`, dosyłanie. Gdy kopia poza urządzeniem czegoś nie dostała (nieudana noc, brak łącza, wygasły token), próbuje jeszcze raz; gdy niczego nie brakuje, sprawdza tylko konto (`rclone about`), więc wygasły token widać w ciągu godziny, nie dopiero następnej nocy. W oknie 00:15-01:40 nic nie robi, a wysyłanie poza nocnym przebiegiem kończy się przed 00:15 (nocna kopia o 01:00 musi zastać wolną blokadę).
- niedziela 03:30: `offsite.sh prune` (limit 90 min): usuwa z kopii poza urządzeniem dane, do których nie odwołuje się żadna migawka, i zapisuje rozmiar repozytorium oraz kwotę konta.
- niedziela 05:30: kontrola integralności lokalnej kopii (`restic check --read-data-subset=10%` na dysku, odtworzenie do tymczasowego Postgresa + `mongorestore --dryRun`); wynik trafia do `last_integrity_check` i nie zapisuje `components.restore_test` ani `last_restore_test` (te należą do testu odtworzenia z kopii poza urządzeniem).

„Usuń” nie skasuje ostatniej kopii, która została na dysku.

**Blokada i limit czasu (AUD-019, AUD-124).** Nocna kopia i nadrabianie CZEKAJĄ na `run.lock` do `BACKUP_LOCK_WAIT_S` (domyślnie 900 s): `requests.sh` bierze ją co minutę (przy odświeżaniu manifestu do 300 s), a `offsite.sh sync` na czas dosyłania. Dawniej `flock -n` przy zajętej blokadzie pomijał całą noc („inny job w toku - pomijam”); ten komunikat zostaje tylko, gdy blokada jest zajęta dłużej niż `BACKUP_LOCK_WAIT_S`. Każdy przebieg kopii (nocny, nadrabianie i „Zrób kopię teraz”) ma limit `BACKUP_TIMEOUT_S` (domyślnie 14400 s = 4 h): po nim `timeout` wysyła TERM całej grupie procesów (pg_dump, mongodump, restic), a po kolejnych `BACKUP_TIMEOUT_KILL_S` (domyślnie 300 s) KILL. Przekroczenie zapisuje `last_run.status=error` z `stage=timeout` i wpis w `runs`, czyści `work/`, wysyła mail `backup_timeout` (ten sam limit wysyłki co inne alarmy, `ALARM_THROTTLE_S`) i zwalnia blokadę, więc kolejna noc idzie normalnie. Wszystkie cztery zmienne są opcjonalne (zmienne środowiskowe kontenera); domyślne wartości wystarczają.

## Manifest a panel

Plik jest zgodny ze schematem `HostBackupManifest` (Ajv w API). Zapis jest atomowy (plik tymczasowy w `state/` + `mv`).

Po kopii zakończonej błędem `last_run.status` = `error`, a `generated_at` = `null`. Parser panelu traktuje `generated_at: null` jako kopię nieaktualną, także gdy w `backups` została wcześniejsza kopia z celem `ok`. Pigułka nie pokazuje wtedy „Aktualna”. Udany następny przebieg ustawia `generated_at` i status `ok` albo `partial` (dysk udał się, kopia poza urządzeniem nie). Każdy przebieg (także nieudany i przerwany) dopisuje wpis do `runs[]` (`kind`, `started_utc`, `finished_utc`, `status`, `offsite`; najwyżej 14, najnowszy na końcu): z niego API liczy „kopia częściowa dwie noce z rzędu”. Późniejsze dosyłanie nie zmienia wpisów: wpis mówi, jak skończyła się tamta noc.

`components` opisuje `postgres`, `mongo`, `config`, `local_disk`, `offsite` (dawniej `google_drive`; API czyta obie nazwy) i `restore_test` (`ok`, `error`, `disabled`, `never_run`). Bez `rclone.conf` kopia poza urządzeniem jest `disabled`, nie `ok`; obiekt `offsite` ma wtedy tylko `kind` i `label` (reszta `null`), żeby panel mógł napisać, czego brakuje („Google Drive nie jest jeszcze połączony”). `restore_test` zostaje `never_run`, dopóki nie skończy się test odtworzenia z kopii poza urządzeniem (drill); niedzielny `restore-test.sh` pisze tylko `last_integrity_check`. Skrypt nie wpisuje `ready` — to liczy API. Procedura po utracie NAS-a: [`../RUNBOOK-ODTWARZANIE.md`](../RUNBOOK-ODTWARZANIE.md).

Po stronie API (AUD-123): manifest, którego panel nie może odczytać (brak pliku, złe montowanie `state/`, uprawnienia, uszkodzony JSON), to krytyczny alarm `manifest_unreadable` – mail na `BACKUP_ALERT_EMAIL` z tym samym limitem 24 h co inne alarmy kopii (dawniej tylko ostrzeżenie w logu). Przy `NODE_ENV=production` API i orchestrator nie startują, gdy `BACKUP_MANIFEST_PATH` jest ustawione, a `BACKUP_ALERT_EMAIL` puste (alarm o kopii nie trafiłby do nikogo). Osobny nocny backup per instancja do S3 w procesie orchestratora (`runBackups`) startuje tylko z `S3_BUCKET` i `BACKUP_PASSPHRASE`; bez nich jedno ostrzeżenie przy starcie i nic nie jest zrzucane (AUD-120) – dane obejmuje ten kontener.

HEALTHCHECK jest czerwony, gdy `manifest.json` jest starszy niż 26 h albo stan awarii jest oznaczony (`last_run.status=error`, nieudany test odtworzenia, `storage.external_disk=error`).

## Kopia poza urządzeniem (Google Drive)

Skrypt `scripts/offsite.sh` (biblioteka dla `backup.sh` i polecenia `sync`, `prune`, `check`). Konfiguracja: `secrets/rclone.conf` (remote `gdrive`), opcjonalnie `secrets/offsite.env` (wzór: `offsite.env.example`), opcjonalnie `secrets/hc.copy.url`. Nic nie zmienia `Dockerfile` ani `docker-compose.yml`, więc krok 08 wymienia tylko skrypty. Repozytorium B (`REPO_B`, domyślnie `rclone:gdrive:glucohost-restic`) ma to samo hasło co dysk (`restic.pass`).

- **Kopiowane jest wszystko, czego B jeszcze nie ma**: zwykły `restic copy` migawek z A, których `id` nie ma w B ani jako `id`, ani jako `original`. Retencja B (`KEEP_B_*`, domyślnie 30 dziennych i 12 miesięcznych, bez tygodniowych; można ją zmienić w `secrets/offsite.env`) jest SZERSZA niż dysku (7/4/6), więc `forget` na B nigdy nie kasuje migawki, którą dysk jeszcze trzyma, i nic nie jest wysyłane dwa razy. Każda migawka A ma w manifeście `targets.offsite`: `ok`, `missing` albo `error`.
- **Retencja B węższa niż A** (mniej dziennych niż A, mniej miesięcznych niż A, albo dzienne i tygodniowe B nie sięgają tak daleko wstecz jak tygodniowe A: przy domyślnym A `KEEP_B_DAILY` poniżej 28 bez tygodniowych) nie jest błędem. Przy każdym kopiowaniu (nocnym, ręcznym i godzinnym dosyłaniu) kontener zapisuje wtedy w logu jedną linię `WARNING offsite: the off-site retention (KEEP_B_*) is narrower than the local one ...`. Powód: `copy` wysyłałby ponownie migawki, które `forget` na B zdążył usunąć (ruch, kosz Drive liczony do kwoty). Ostrzeżenie nie zmienia statusu kopii.
- **Sukces** to `copy`, po którym B ma najnowszą migawkę A. Dopiero wtedy `components.offsite` = `ok` i `last_ok_utc` = teraz. Ping `hc.copy.url`: `/start` przed kopiowaniem, `/fail` gdy kopiowanie się nie uda, a ping sukcesu zostaje tylko wtedy, gdy migawka naprawdę poszła (`OFFSITE_COPIED`). Błąd samego `forget` albo `prune` na B nie cofa `last_ok_utc` (jest tylko `offsite.retention` = `error`).
- **Błąd** nie psuje kopii lokalnej: przebieg kończy się `partial`, `components.offsite` = `error` (z poprzednim `last_ok_utc`), a `offsite.failure_class` mówi dlaczego: `auth_expired` (token wygasł albo cofnięto dostęp: instrukcja odnowienia w `backend/docs/OFFSITE-GOOGLE-DRIVE.md`), `quota_exceeded`, `rate_limited`, `network`, `timeout`, `repo_password`, `repo_missing` (B istniało i zniknęło: kontener niczego nie zakłada ani nie wysyła, patrz niżej), `unsupported_kind`, `unknown`. Klasa pochodzi z dopasowania wzorców w logu narzędzia; sam tekst błędu nigdy nie trafia do manifestu. Dosyłanie ponawia się co godzinę.
- `OFFSITE_KIND`: `rclone` (domyślnie, z prefiksu `REPO_B`) albo `s3`. `s3` jest rozpoznawany, ale jeszcze nieobsługiwany: `components.offsite` = `error`, klasa `unsupported_kind`, żadne wywołanie restica na B.
- **Kwota** z `rclone about --json`: `quota_total_bytes` = `total`, `quota_used_bytes` = `total - free` (z koszem i innymi usługami konta; brak `total` = `null`, bez alarmu). Rozmiar repozytorium (`repo_bytes`, bajty) po pierwszym udanym `copy` i co niedzielę.
- **Wysyłanie** jest dławione (`OFFSITE_LIMIT_UPLOAD_KIB`, domyślnie 2048 KiB/s), bo NAS obsługuje też produkcję; ustawienia rclone pod limity API Drive (`RCLONE_TPSLIMIT=8`, `RCLONE_DRIVE_CHUNK_SIZE=32M`, `RCLONE_FAST_LIST=true`) i kosz Drive włączony (`RCLONE_DRIVE_USE_TRASH=true`). **Nigdy `rclone cleanup`** (kasuje kosz, jedyną siatkę bezpieczeństwa): test statyczny pilnuje, że żaden skrypt go nie woła. Odczyty z B bez blokady (`--no-lock`). Pakiety restic powstają w plikach tymczasowych w `private/tmp` na dysku (nie w 64 MB tmpfs `/tmp`: pierwsze kopiowanie kilkuset MB kończyło się tam `no space left on device`; pliki starsze niż 2 h, które zostały po zabitym przebiegu, są kasowane przy starcie sync i prune), a restic łączy się z rclone dwoma połączeniami (`OFFSITE_CONNECTIONS`, domyślnie 2; każde to jeden pakiet tymczasowy więcej i jeden kawałek wysyłania Drive w pamięci rclone).
- „Usuń” w panelu dotyka tylko dysku. Kopii poza urządzeniem kasuje wyłącznie jej retencja.
- Alarmy: kontener zapisuje w `alarms` tylko nazwy (`no_offsite_26h`, `offsite_auth_expired`, `offsite_quota`, `offsite_repo_large`); mail i pozycja w „Wymaga uwagi” idą z API. Dead-man's switch (healthchecks.io) łapie to, czego alarm z NAS-a nie złapie (NAS albo łącze padły).
- **Kolejność wdrożenia:** najpierw API i front (zapas na starą nazwę `google_drive`), potem ten kontener (krok 08, poza oknem 00:50-01:30), dopiero potem token (`rclone.conf`) i pierwsze `offsite.sh check` oraz `sync` w ciągu dnia. Tryb deploy kroku 08 zleca ręczną kopię: z gotowym `rclone.conf` byłaby to pierwsza wysyłka na Drive.
- Ręcznie: `docker exec glucohost-backup /app/offsite.sh check` (rodzaj, etykieta, odpowiedź konta, repozytorium; bez sekretów).
- **Limity czasu odczytów B.** Wywołania restica na B, które tylko czytają albo ruszają kilka małych plików (`cat`, `snapshots`, `unlock`, `init`, `forget`), mają własny limit `OFFSITE_CALL_TIMEOUT_S` (domyślnie 300 s, `0` = bez limitu). Zawieszone łącze kończyło się dotąd dopiero po godzinach i trzymało `run.lock` aż do 01:00, a nocny `backup.sh` (`flock -n`) pomijał wtedy noc; kopia A jest ważniejsza niż B. Teraz wynik to klasa `timeout` (bez zapisu na Drive, ponowienie za godzinę); Pierwszy `init` B (przez rclone zakłada ok. 260 katalogów po kolei, minuty, niezmierzone) ma dłuższy, własny limit `OFFSITE_INIT_TIMEOUT_S` (domyślnie 900 s, `0` = bez limitu); `copy` i `prune` mają swoje limity jak dotąd.
- **B jest zakładane tylko za pierwszym razem**: `init` tylko gdy `components.offsite.last_ok_utc` jest puste (żadna kopia jeszcze się nie udała). Gdy po udanej kopii B zniknie (skasowany folder, przejęty token, inne konto Google), `sync` kończy się klasą `repo_missing`, niczego nie zapisuje na Drive i nie zakłada pustego repozytorium pod tą samą nazwą (wysłałby tylko bieżące 7/4/6 i po cichu zgubił historię 30+12). Wyjście: przywrócić folder z kosza (instrukcja Drive, sekcja 6) albo świadomie `docker exec glucohost-backup /app/offsite.sh allow-new-repo` (zeruje `last_ok_utc`, komponent wraca do `never_run`, zegar 26 h startuje od nowa; niczego nie kasuje). Ten sam krok po świadomej zmianie `REPO_B` na nowy folder.
- **Test e2e na prawdziwych narzędziach** (narzędzie deweloperskie, nie cron): `scripts/offsite-e2e-smoke.sh` robi na danych **syntetycznych** pełny obieg kopii poza urządzeniem z prawdziwym restic i rclone, a „Drive” jest zwykłym katalogiem za zdalnym typu `local`. Sprawdza: założenie B z parametrami chunkera A, kopiowanie tylko brakujących migawek (pole `original`), przebieg bez niczego do skopiowania (kwota konta), klasę `repo_password` i powrót po błędzie, `forget` z retencją B, `prune` i `repo_bytes`, polecenie `check`, `restic check` i odtworzenie z B oraz brak hasła w manifeście. Atrapy z testów jednostkowych tego nie dowodzą. Uruchomienie z obrazu drilla (po `docker build -f Dockerfile.drill -t glucohost-drill:test .`):

  ```sh
  docker run --rm --platform linux/amd64 --read-only --user 1000:100 --memory 2g \
    --tmpfs /ctl:size=64m,uid=1000,gid=100,mode=0755 --tmpfs /backup:size=256m,uid=1000,gid=100,mode=0755 \
    --tmpfs /run/secrets:size=1m,uid=1000,gid=100,mode=0700 --tmpfs /smoke:size=256m,uid=1000,gid=100,mode=0700 \
    --tmpfs /tmp:size=64m,mode=1777 --entrypoint /app/offsite-e2e-smoke.sh glucohost-drill:test
  ```

## Przygotowanie katalogów

```sh
cd backend/ops/backup/container
D=/absolutna/sciezka/host-backup          # ta sama wartość co BACKUP_HOST_DIR w .env.staging
DISK=/absolutna/sciezka/dysk-kopii        # np. punkt montowania USB
mkdir -p "$D/state" "$D/requests" "$D/work" "$D/private" "$D/secrets" "$DISK"
touch "$DISK/.glucobackup-marker"
chown -R 1000:100 "$D" "$DISK"
chmod 700 "$D/secrets" "$D/private" "$D/work"
# Szablony z repo (secrets.example/), na hoście bez sufiksu .example. Ścieżka hosta zostaje $D/secrets.
cp secrets.example/* "$D/secrets/"
(
  cd "$D/secrets"
  for f in *.example; do mv "$f" "${f%.example}"; done
  chmod 600 *
)
# restic.pass nie ma wzoru: head -c 32 /dev/urandom | base64 > "$D/secrets/restic.pass" && chmod 600 "$D/secrets/restic.pass"
# init repozytorium (hasło tylko z pliku):
#   restic -r "$DISK/restic" --password-file "$D/secrets/restic.pass" init
export BACKUP_HOST_DIR=$D BACKUP_DISK_DIR=$DISK STAGING_DIR=/absolutna/sciezka/staging VAULT_DIR=/absolutna/sciezka/vault
docker compose up -d --build
```

Sieć `glucohost-staging-back` musi już istnieć (compose stagingu). Kontener dostaje drugą sieć z wyjściem na internet, bo rclone i opcjonalny Resend nie przejdą przez sieć `internal`.

## Przejście z ręcznego eksportu backup-ctl

Na hoście stagingu (QNAP) działa kontener `glucohost-backup` z obrazu `glucohost-backup:restic-0.19.1` zbudowanego z ręcznego eksportu poza repozytorium. Katalog eksportu nazywa się `backup-ctl`; są w nim skrypty `backup.sh`, `restore-test.sh`, `requests.sh`, `common.sh`, `alarm.sh`, a `/tmp` to tmpfs 64 MB. W repozytorium ten kontener jest w `backend/ops/backup/container`. Poniżej jest przejście tego hosta na obraz budowany stąd.

Ręczny eksport nie jest aktualizowany przez git. Zastępuje go obraz z tego katalogu. Sekrety zostają na hoście w `$BACKUP_HOST_DIR/secrets` (`chmod 600`). Nic z tego katalogu nie trafia do commita.

| plik na hoście | jak czyta obraz z repo | uwaga |
|---|---|---|
| `healthchecks.daily.url` | nadal czytany jako zapas adresu pingu kopii, gdy nie ma `hc.copy.url` (albo `hc.copy.url` ma same komentarze) | Można skopiować treść do `hc.copy.url`; nie trzeba przemianowywać. |
| `healthchecks.restore.url` | zapas dla drilla, gdy nie ma `hc.drill.url` | Docelowa nazwa: `hc.drill.url`. |
| `hc.copy.url`, `hc.drill.url` | właściwe nazwy | Ping: `/start` na początku kopiowania poza urządzeniem albo drilla, sam adres po sukcesie, `/fail` po porażce. Adres nie trafia do logu. |
| `alert.to` | jedna linia, adres odbiorcy alarmu | Bez pliku mail nie wyjdzie. |
| `resend.key` | jedna linia, klucz API Resend | Bez pliku mail nie wyjdzie. |
| `mail.from` | opcjonalny; jedna linia, nadawca | Gdy plik jest niepusty, wygrywa z `MAIL_FROM` ze środowiska. |
| `rclone.conf` | bez zmian nazwy; remote `gdrive` | Bez tego pliku kopia poza urządzeniem jest wyłączona, kopia na dysk i tak powstaje. |
| `restic.pass` | bez zmian | Nie ma wzoru w repo. |

`MAIL_FROM` kontener czyta tak jak compose test-mode (`env_file: [.env.staging, .env.testmode]`, późniejszy wygrywa), ze ścieżek w kontenerze `/src/gh/backend/deploy/staging/.env.staging` i `.env.testmode` (na hoście to `$STAGING_DIR/backend/deploy/staging/...`). Potem opcjonalny `secrets/mail.from`, jeśli plik jest niepusty. Na QNAP-ie `MAIL_FROM` często jest tylko w `.env.testmode`. Log alarmu wymienia z nazwy dokładnie to, czego brakuje (`alert.to`, `resend.key`, `MAIL_FROM`), bez wartości.

Stary kontener z ręcznego eksportu nie montował `.env.staging`. Obraz z repo w `docker-compose.yml` montuje `$STAGING_DIR` tylko do odczytu jako `/src/gh` (katalog główny stosu, nie sam plik env). `MAIL_FROM` jest widoczny w kontenerze tylko wtedy, gdy `STAGING_DIR` to absolutna ścieżka tego katalogu, w którym leży `backend/deploy/staging/` z `.env.staging` i `.env.testmode`. Domyślne `./staging` obok tego compose nie wystarczy, jeśli tam nie ma całego stosu: w logu będzie brak `MAIL_FROM`, choć linie są na dysku NAS-a.

Bez pliku `secrets/alert.to` maile nie wyjdą, nawet gdy `resend.key` jest i `MAIL_FROM` da się odczytać. Adres odbiorcy poda Krzysiek (jedna linia, `chmod 600`). Sam `resend.key` nie wystarcza.

Z katalogu `backend/ops/backup/container`, przy zmiennych, które ten README już opisuje (`BACKUP_HOST_DIR`, `BACKUP_DISK_DIR`, `STAGING_DIR`, `VAULT_DIR`):

```sh
cd backend/ops/backup/container
docker compose build
docker compose up -d
```

Obraz nazywa się `glucohost-backup:restic-0.19.1` (jak w `docker-compose.yml`). Stary kontener z ręcznego eksportu trzeba zatrzymać przed `up`, jeśli zajmuje tę samą nazwę `glucohost-backup` (`docker stop glucohost-backup && docker rm glucohost-backup`). Tylko gdy operator świadomie wymienia obraz. Nie kasować wolumenów ani `$BACKUP_HOST_DIR`.

Po wdrożeniu:

- Ręczny przebieg kopii: `docker exec glucohost-backup /app/backup.sh manual`. W healthchecks.io check kopii powinien dostać ping `/start`, a po udanym kopiowaniu poza urządzeniem ping sukcesu. Gdy nic nie trzeba było kopiować, pingu sukcesu nie ma — to nie jest awaria.
- Suchy przebieg alarmu, bez wysyłania maila i bez treści sekretów: `docker exec -e ALARM_DRY_RUN=1 glucohost-backup bash -lc '. /app/common.sh; send_alarm probe "[test]" "probe"'`. W logu ma być albo `dry-run`, albo linia `brak` z nazwą brakującego pliku, nigdy z adresem ani kluczem. Ten sam suchy przebieg przez skrypt alarmu: `docker exec -e ALARM_DRY_RUN=1 glucohost-backup /app/alarm.sh`. Gdy pliki są kompletne i operator chce realny mail, jednorazowo `docker exec glucohost-backup bash -lc 'ALARM_THROTTLE_S=0 /app/alarm.sh'`, tylko jeśli znacznik dysku albo wiek kopii naprawdę wywoła alarm.

Czego brakuje na hoście, bez wypisywania wartości:

```sh
test -s "$BACKUP_HOST_DIR/secrets/alert.to" && echo 'alert.to: jest' || echo 'alert.to: brak'
test -s "$BACKUP_HOST_DIR/secrets/resend.key" && echo 'resend.key: jest' || echo 'resend.key: brak'
test -s "$BACKUP_HOST_DIR/secrets/mail.from" && echo 'mail.from: jest' || echo 'mail.from: brak (opcjonalny)'
test -s "$BACKUP_HOST_DIR/secrets/rclone.conf" && echo 'rclone.conf: jest' || echo 'rclone.conf: brak'
test -s "$BACKUP_HOST_DIR/secrets/hc.copy.url" && echo 'hc.copy.url: jest' || echo 'hc.copy.url: brak (zostaje healthchecks.daily.url)'
test -s "$BACKUP_HOST_DIR/secrets/healthchecks.daily.url" && echo 'healthchecks.daily.url: jest' || echo 'healthchecks.daily.url: brak'
grep -c '^MAIL_FROM=' "$STAGING_DIR/backend/deploy/staging/.env.staging" || true
grep -c '^MAIL_FROM=' "$STAGING_DIR/backend/deploy/staging/.env.testmode" || true
```

`grep -c` wypisuje liczbę linii, nie wartość: zero albo błąd braku pliku znaczy, że w tym pliku nie ma klucza, a późniejszy plik (`.env.testmode`) wygrywa, gdy licznik jest większy od zera; `test -s` mówi tylko, czy plik istnieje i nie jest pusty.

## Odtworzenie

Hasło repozytorium trzymaj też poza NAS-em. Bez niego snapshoty są nieczytelne.

```sh
export RESTIC_PASSWORD_FILE=/sciezka/restic.pass
restic -r /sciezka/do/dysku/restic snapshots --host glucohost-backup
restic -r /sciezka/do/dysku/restic restore <id> --target /sciezka/odtworzone
```

Z Google Drive: remote `gdrive` i `restic -r rclone:gdrive:glucohost-restic`. Części snapshotu odtwarzasz osobno, każdą jednym poleceniem (`<id>` z `restic snapshots`):

```sh
restic -r <repo> restore <id>:/ctl/work/staging --target /out/dump    # postgres.dump, mongo-ns_*.archive, config/
restic -r <repo> restore <id>:/src/gh --target /out/stack             # katalog stosu (compose, .env*, traefik, nginx, web)
restic -r <repo> restore <id>:/src/vault --target /out/vault          # vault
```

Bazy wczytuje `scripts/restore.sh` z tego obrazu (`secrets`, `postgres`, `mongo`), a instancje Nightscout (użytkownicy Mongo, kontenery, trasy) `restore:instances` w orchestratorze. Pełna kolejność po utracie NAS-a, z listą rzeczy trzymanych poza urządzeniem: [`../RUNBOOK-ODTWARZANIE.md`](../RUNBOOK-ODTWARZANIE.md).

## Drill odtworzenia z kopii poza urządzeniem

Test odtworzenia z Drive robi osobny kontener `glucohost-drill` (własny obraz i compose, krok wdrożenia `backend/deploy/release/10-drill.sh`), a nie ten kontener. Wymaga `secrets/restic.drill.pass`: hasło restic wpisane ręcznie z menedżera haseł (0600); kontener drilla nigdy nie dostaje `restic.pass`, więc udany drill dowodzi, że hasło z menedżera otwiera kopię. Opis działania, wyników, piaskownicy i ograniczeń: [`DRILL.md`](DRILL.md).
