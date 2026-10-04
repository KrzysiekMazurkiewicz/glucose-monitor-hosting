# Odtworzenie od zera po utracie NAS-a

Ten dokument jest na wypadek, gdy urządzenie z danymi (NAS) nie wraca. Kopia ma wystarczyć do postawienia całości na innej maszynie. Nie ma tu haseł, tokenów ani ścieżek z prawdziwego dysku.

Panel (`GET /v1/admin/backups`, pole `disasterRecovery`) mówi, czy taka kopia jest kompletna. `ready: true` oznacza, że w ostatnim manifeście Postgres, Mongo i config są `ok`, kopia na Google Drive jest `ok` i nie starsza niż 26 h, a test odtworzenia jest `ok` i nie starszy niż 8 dni. Dysk lokalny (`local_disk`) po awarii NAS-a i tak przepada — nie zastępuje kopii zewnętrznej.

## Co musisz mieć poza NAS-em

- [ ] **Hasło restic** zapisane poza NAS-em (menedżer haseł albo kartka w sejfie). Kontener czyta je z pliku `RESTIC_PASSWORD_FILE` (`secrets/restic.pass`). Jedyna kopia tego hasła na NAS-ie jest bezużyteczna, gdy NAS zginie: snapshoty są nim zaszyfrowane i nie da się ich odczytać.
- [ ] **Dostęp do Google Drive**, na którym leży repozytorium restic (remote rclone `gdrive`, katalog `glucohost-restic`, albo inne konto, które ten remote dostał). Dysk USB podpięty do NAS-a zginął razem z nim.
- [ ] **Obraz kontenera albo to repozytorium**, żeby na nowej maszynie mieć te same narzędzia (`restic`, `pg_restore`, `mongorestore`) i pliki compose. Obraz kopii w repozytorium nazywa się `glucohost-backup`. Aplikację stawiasz z `backend/deploy/staging`, nie z pamięci.
- [ ] **Nowa maszyna z Dockerem** (nie musi być ten sam model QNAP). Pusty katalog na odtworzone pliki.

Czego ta lista nie wymaga jako osobnego sekretu trzymanego obok: `ENCRYPTION_KEY` jest w `.env.staging` wewnątrz snapshotu. Odzyskasz go po `restic restore`. Nie generuj nowego klucza — zaszyfrowane dane Nightscouta i haseł w Postgresie są pod starym.

Pliki `secrets/pgpass` i `secrets/mongo.pass` **nie** są w snapshocie (to hasła dostępu do baz na żywym hoście, nie zrzut). Po odtworzeniu utworzysz je na nowo z wartości, które wrócą w `.env.staging` (`POSTGRES_PASSWORD`, `MONGO_INITDB_ROOT_PASSWORD`). Format `pgpass` to libpq: `host:port:baza:użytkownik:hasło`. `mongo.pass` to jedna linia.

## Kolejność

Pracuj na pustej maszynie. Nie nadpisuj żywego środowiska „na wszelki wypadek”.

### 1. `restic restore` z Google Drive

Hasło tylko z pliku, nigdy jako `RESTIC_PASSWORD` w poleceniu, które ląduje w historii.

```sh
export RESTIC_PASSWORD_FILE=/poza/nas/restic.pass
rclone config   # remote gdrive, jeśli na tej maszynie go nie ma; token zostaje lokalnie, nie w repozytorium
restic -r rclone:gdrive:glucohost-restic snapshots --host glucohost-backup
restic -r rclone:gdrive:glucohost-restic restore <id> --target /odtworzone
```

`<id>` weź z ostatniego snapshotu, który panel uznawał za dobry (albo z `restic snapshots`). W drzewie szukaj:

- `postgres.dump` — format custom (`pg_dump -Fc`), nie surowy SQL,
- `mongo-ns_*.archive` — po jednym archiwum na bazę Nightscouta,
- `config/deploy-staging/.env.staging` — tu jest `ENCRYPTION_KEY`,
- `config/deploy-staging/.env.testmode` i pliki compose,
- katalog vault (restic dostał go jako drugą ścieżkę, obok katalogu zrzutów).

`restic ls <id>` przed restore pokazuje te ścieżki bez rozpakowywania całości. Jeśli snapshotu nie ma na Google Drive, odtworzenie po utracie NAS-a się nie uda — dysk lokalny został na urządzeniu.

### 2. `pg_restore`

Postaw pusty Postgres tej samej głównej wersji co zrzut (w obrazie kopii jest 16). Potem:

```sh
createdb glucohost
pg_restore --no-owner --no-privileges -d glucohost /odtworzone/.../postgres.dump
```

To jest destrukcyjne dla bazy, do której wlewasz zrzut. Na pustej maszynie baza dopiero powstała. Hasło roli ustaw tak, jak w odtworzonym `.env.staging`, i zapisz je do `secrets/pgpass`. Nie wpisuj hasła w argumentach `pg_restore`.

### 3. `mongorestore`

Dla każdego pliku `mongo-ns_*.archive`:

```sh
mongorestore --archive=/odtworzone/.../mongo-ns_PRZYKLAD.archive
```

Nazwa bazy jest w archiwum. Użytkownik administracyjny Mongo ma się zgadzać z `MONGO_INITDB_ROOT_USERNAME` / `MONGO_INITDB_ROOT_PASSWORD` z odtworzonego `.env`. Hasło zapisz do `secrets/mongo.pass` (jedna linia). Nie przekazuj go w argv, jeśli używasz kontenera kopii — tam jest plik konfiguracyjny budowany z `mongo.pass`.

### 4. Pliki `.env` i `ENCRYPTION_KEY`

Skopiuj odtworzone `config/deploy-staging/.env.staging` i `.env.testmode` w miejsce, z którego wstanie compose stagingu. `ENCRYPTION_KEY` zostaw taki, jaki był w kopii.

Vault wróć na ścieżkę, którą compose montuje jako vault. Sprawdź, że plik `.env` nie jest przypadkiem z przykładu `CHANGE_ME` — przykład z repozytorium nie otworzy starych danych.

### 5. Uruchomienie compose

Z katalogu stagingu, na plikach z punktu 4:

```sh
docker compose --env-file .env.staging up -d
```

Sieć i nazwy usług (`postgres`, `mongo`) mają być takie, jak w tym compose. Kontener kopii (`backend/ops/backup/container`) dokładaj dopiero, gdy bazy żyją i masz nowe pliki w `secrets/` (w tym hasło restic skopiowane z powrotem z menedżera haseł, nie wymyślone na nowo — inaczej nie doczytasz starego repozytorium).

### 6. Weryfikacja

- Postgres odpowiada, a liczba wierszy w tabelach aplikacji nie jest zerem, jeśli przed awarią konto istniało.
- `mongosh` listuje bazy `ns_*`, które były w nazwach archiwów.
- Aplikacja wstaje na odtworzonym `ENCRYPTION_KEY` (logowanie do panelu, odczyt instancji).
- W `.env` nie ma placeholderów z `*.example`.
- Nowe hasło restic **nie** zostało wygenerowane w miejsce starego, dopóki nie zrobisz świadomie nowego repozytorium.

Test odtworzenia w kontenerze (`restore-test.sh`) sprawdza zrzut na sucho i nie stawia produkcji. Po prawdziwej awarii przejście tej listy jest osobną czynnością.
