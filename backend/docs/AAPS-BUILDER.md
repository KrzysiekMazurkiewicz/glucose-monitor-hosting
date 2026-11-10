# Budowanie APK AAPS dla klientów – backend i wymagania hosta (QNAP)

Funkcja jest domyślnie **wyłączona** (`AAPS_BUILDER_ENABLED=false`). Backend nie buduje niczego sam: kolejkuje zlecenia, pilnuje okna i limitów, szyfruje klucze podpisu i rozmawia z hostem budowania przez katalog współdzielony („spool”). Ten dokument opisuje to, co trzeba zaimplementować i skonfigurować po stronie hosta. **Nic z tego nie zostało uruchomione na prawdziwym QNAP-ie ani z prawdziwym buildem AAPS** – protokół jest zweryfikowany tylko atrapą (`FakeHost`, `src/services/aaps/fake-host.ts`).

## 1. Przepływ

1. Klient tworzy klucz podpisu (`POST /v1/me/aaps/keys` lub `…/keys/upload`). Klucz (PKCS#12 + hasło) trafia do bazy **tylko zaszyfrowany kopertowo** (DEK per klucz opakowany kluczem głównym `SecretBox`; AAD = `aaps_keys:<id>`). Usunięcie wiersza niszczy DEK.
2. Klient zleca budowanie (`POST /v1/me/aaps/builds`, nagłówek `Idempotency-Key` wymagany). Zlecenie czeka w kolejce FIFO (`queue_seq`).
3. Dyspozytor (tik schedulera orchestratora, co ~60 s) startuje najstarsze zlecenie, gdy: builder włączony, **teraz jest w oknie budowania**, nic innego nie buduje (unikalny indeks + advisory lock), host dostępny, jest ≥ `AAPS_MIN_FREE_GB` wolnego miejsca.
4. Host buduje niepodpisany APK, zgłasza `signing`; dopiero wtedy API odszyfrowuje klucz i zapisuje go w katalogu na tmpfs; host podpisuje i **kasuje katalog klucza**.
5. API weryfikuje wynik (rozmiar, magia `PK\x03\x04`), liczy SHA-256, zapisuje `app.apk` + `app.apk.sha256`, wysyła opcjonalny mail (bez linku do pobrania).
6. Pobranie: `POST /v1/me/aaps/builds/:id/download` → jednorazowy link `GET /v1/aaps/downloads/:token` (ważny `AAPS_DOWNLOAD_TTL_MINUTES`, token w bazie tylko jako SHA-256).

Okno budowania (dni tygodnia, godziny, strefa) ustawia admin: `GET/PUT /v1/admin/aaps/build-window`. Okno jest sprawdzane **tylko w chwili startu** zlecenia; zmiana okna nie przerywa trwającego budowania. DST i dni tygodnia są liczone w strefie okna.

## 2. Katalogi i uprawnienia

```
$APK_VAULT_DIR/            (0750, właściciel = UID hosta budowania; API i orchestrator mają ten sam UID albo wspólną grupę z zapisem)
  jobs/<build_id>.json     zlecenie (zapisuje API)
  jobs/<build_id>.status   status (zapisuje HOST)
  jobs/<build_id>.cancel   prośba o przerwanie (zapisuje API)
  work/<build_id>/         katalog roboczy hosta (host sprząta; API sprząta resztki po zakończeniu)
  apk/<account_id>/<build_id>/   wyniki (zapisuje host, potem API dopisuje app.apk + app.apk.sha256)
$AAPS_KEY_DIR/<build_id>/  (0700) NA TMPFS (np. /run/gh-aaps-keys): jednorazowy klucz podpisu
```

* Wszystkie identyfikatory to UUID (v4, małe litery). API odrzuca wszystko inne i nie podąża za symlinkami wychodzącymi z vaultu.
* **Montowania:** kontener `api` – vault (zapis/odczyt: odczyt APK do pobrania, zapis zleceń); kontener `orchestrator` (dyspozytor) – vault **i** `AAPS_KEY_DIR` (zapis); host budowania – vault i `AAPS_KEY_DIR` (odczyt + kasowanie).  Dyspozytor działa w orchestratorze, więc to on potrzebuje `AAPS_KEY_DIR`; API (pobieranie, anulowanie) potrzebuje vaultu i – do kasowania klucza po anulowaniu – także `AAPS_KEY_DIR`.
* `AAPS_KEY_DIR` **musi być tmpfs** (nic nie ląduje na dysku/w snapshotach QNAP). `AAPS_RUNNER=spool` bez `AAPS_KEY_DIR` nie startuje.
* Vault nie może być współdzielony przez sieć w trybie, w którym `rename()` nie jest atomowe (NFS ze starym cache); wszystkie zapisy statusu są `tmp + rename`.

## 3. Plik zlecenia `jobs/<id>.json`

```json
{"build_id":"<uuid>","account_id":"<uuid>","tag":"3.4.2.0","repo":"nightscout/AndroidAPS","image":"glucohost-apk-builder:aaps-3.4"}
```

Pięć pól najwyższego poziomu. `image` to pełna nazwa obrazu Dockera razem z tagiem (np. `glucohost-apk-builder:aaps-4.0`). Dyspozytor wpisuje ją tą samą funkcją, która przy `POST /v1/me/aaps/builds` mapuje wersję na obraz (`AAPS_BUILDER_IMAGES`, `builderImageFor`). Bez rozwiązanego obrazu plik **nie powstaje**, a zlecenie przechodzi w `error` z `error.code=builder_image_missing` (`errorReason` zostaje null, bo to nie jest kod 78). `tag` jest walidowany (`^\d+\.\d+\.\d+(\.\d+)?([-.][0-9A-Za-z.]+)?$`) i pochodzi z naszej listy wersji, nigdy od klienta wprost. Lista to tagi `>= AAPS_MIN_VERSION` (domyślnie 3.4.2.0, Android 12+) oraz cztery przypięte tagi ze [release notes AAPS](https://androidaps.readthedocs.io/en/latest/Maintenance/ReleaseNotes.html), także gdy nie ma ich w ostatnich 100 tagach GitHuba: Android 11 → `3.3.2.1`, Android 9 i 10 → `3.2.0.4`, Android 8 → `2.8.2.1`, Android 7 → `2.6.2`. Host dostaje sam tag i nie zna telefonu. **Obraz buildera** jest w `AAPS_BUILDER_IMAGES` (lista `prefiks=obraz`, domyślnie `3.4=glucohost-apk-builder:aaps-3.4`). Prefiks `3.4` obejmuje `3.4.2.0` i `3.4.3.0-rc1`. Wersja z listy bez pasującego prefiksu nie wchodzi do kolejki: `POST /v1/me/aaps/builds` zwraca 409 `aaps-version-unavailable`. Żeby budować 4.0, dopisz wpis w tej zmiennej (np. `4.0=glucohost-apk-builder:aaps-4.0`); kod nie ma osobnej gałęzi dla 4.0.0. **Zlecenie nie niesie wariantu** (`full`/`client`) – host buduje wariant pełny. Wariant `client` jest za flagą `AAPS_ALLOW_CLIENT_VARIANT=false`; włączaj go dopiero, gdy host go obsługuje (do zlecenia trzeba będzie dopisać pole).

W repozytorium nie ma `queue-build.sh` ani `aaps-hostd.sh`. Na hoście skrypt, który czyta `jobs/<id>.json` i uruchamia kontener, ma wziąć obraz z pola `image` (patrz niżej).

## 4. Status `jobs/<id>.status` (zapisuje host)

Pierwsza linia: `<stan> [kod]`, stany: `queued`, `building`, `signing`, `done`, `failed`. Zapis atomowy (`tmp + rename`). Znaczenie:

| stan | co robi API |
|---|---|
| brak pliku | host jeszcze nie podjął zlecenia; po `AAPS_PICKUP_TIMEOUT_MINUTES` zlecenie przechodzi w `error` z `error.code` i `errorReason` = `dispatch_timeout` (bez powrotu do kolejki) |
| `queued` | etap „pobieranie źródeł” |
| `building` | etap „kompilacja”; po `AAPS_BUILD_TIMEOUT_MINUTES` API prosi o przerwanie i kończy błędem `aaps_build_timeout` |
| `signing` | API **raz** zapisuje katalog klucza (patrz niżej); po `AAPS_KEY_WAIT_MINUTES` bez `done` → `aaps_sign_timeout` |
| `done` | API kończy: weryfikacja i publikacja pliku |
| `failed 75` | **„spróbuj za chwilę” (za mało RAM)** – to NIE jest błąd: zlecenie wraca do kolejki z backoffem `AAPS_RETRY_BASE_MINUTES × 2^(próba−1)` (maks. 60 min), do `AAPS_RETRY_MAX` prób; po wyczerpaniu błąd `aaps_builder_busy` (nie liczy się do limitu klienta). `attemptCount` obejmuje także próbę, która limit wyczerpała. W bazie status zostaje `queued` (plus `wait_reason=insufficient_memory`, `attempts`, `not_before`). Odpowiedź (`GET /v1/me/aaps`, `GET /v1/me/aaps/builds/{id}`) pokazuje `status=waiting_resources`, `waitReason=insufficient_memory`, `nextAttemptAt`, `attemptCount`. Przy włączonym oknie `nextAttemptAt` = max(`not_before`, najbliższe otwarcie okna), gdy `not_before` wypada poza oknem |
| `failed 78` | obraz z `image` nie jest na liście dozwolonej hosta (`AAPS_ALLOWED_IMAGES`). API kończy zlecenie statusem `error`, `error.code` i `errorReason` = `builder_image_not_allowed`, bez ponawiania |
| `failed <inny>` | błąd budowania `aaps_build_failed` (nie liczy się do limitu klienta). `errorReason` zostaje null |

Host zwraca kod 75 z `queue-build.sh` także wtedy, gdy odmawia startu z powodu braku pamięci, i **nie zostawia** wtedy niczego w `apk/…` ani `work/…` (API i tak je sprząta). Format pliku się nie zmienia: pierwsza linia to dokładnie `failed 75` (zapis atomowy, `tmp` + `rename`). Brak podjęcia zlecenia (timeout, bez pliku statusu) jest błędem `dispatch_timeout`, nie powrotem do kolejki. Poza oknem budowania API samo pokazuje `waiting_resources` / `outside_build_window`; host nic wtedy nie zapisuje.

### Obraz w skrypcie hosta

Skryptu hosta (`queue-build.sh` / `aaps-hostd.sh`) nie ma w tym repozytorium. Na QNAP-ie, w miejscu gdzie skrypt czyta `jobs/<id>.json` i wybiera obraz `docker run`, trzeba zastosować poniższą zmianę. Lista dozwolonych obrazów to zmienna `AAPS_ALLOWED_IMAGES` (przecinki, bez spacji albo ze spacjami — skrypt je obcina). Domyślnie jeden obraz: `glucohost-apk-builder:aaps-3.4`. Brak pola `image` (zlecenie sprzed tej zmiany) oznacza ten sam obraz 3.4. Obraz spoza listy: plik statusu `failed 78` i kod wyjścia 78 (`EX_CONFIG`).

```sh
# było: obraz na sztywno, np.
# image=glucohost-apk-builder:aaps-3.4

AAPS_ALLOWED_IMAGES="${AAPS_ALLOWED_IMAGES:-glucohost-apk-builder:aaps-3.4}"
image=$(jq -r 'if (.image | type) == "string" and .image != "" then .image else "glucohost-apk-builder:aaps-3.4" end' "$jobjson")
allowed=0
oldifs=$IFS
IFS=','
for raw in $AAPS_ALLOWED_IMAGES; do
  cand=$(printf '%s' "$raw" | tr -d '[:space:]')
  if [ -n "$cand" ] && [ "$cand" = "$image" ]; then allowed=1; break; fi
done
IFS=$oldifs
if [ "$allowed" -ne 1 ]; then
  tmp=$(mktemp "${status}.tmp.XXXXXX")
  printf 'failed 78\n' > "$tmp"
  mv -f "$tmp" "$status"
  exit 78
fi
# dalej: docker run ... "$image"
```

## 5. Przekazanie klucza (jedyne miejsce, gdzie klucz istnieje jawnie)

Gdy host ustawi `signing`, API zapisuje w `$AAPS_KEY_DIR/<build_id>/` (katalog 0700, pliki 0600):

| plik | zawartość |
|---|---|
| `keystore.p12` | PKCS#12 (PBES2/AES, jedna para klucz+certyfikat) |
| `alias` | alias klucza (UTF‑8, bez końca linii) |
| `storepass` | hasło magazynu (UTF‑8, bez końca linii) |
| `keypass` | hasło klucza (to samo co `storepass`) |
| `READY` | pusty plik – **zapisywany ostatni**; host zaczyna dopiero po jego pojawieniu się |

Host podpisuje (apksigner / `--ks-pass file:`/`env:`, **nigdy** hasło w argumentach procesu ani w logu), a po zakończeniu **kasuje cały katalog** (`--wipe-key-dir`), także przy błędzie. Jeśli katalog zostanie, API go wyciera, zapisuje `aaps.key_dir_left_behind` w audycie, a zlecenie zostaje `done`. Dodatkowa siatka: tik sprzątający wyciera katalogi kluczy starsze niż 2 min, dla których nie ma trwającego budowania.

## 6. Pliki wynikowe w `apk/<account_id>/<build_id>/`

* `signed.apk` (lub `app-signed.apk`) – podpisany APK (musi zaczynać się od `PK\x03\x04`, ≤ `AAPS_MAX_APK_MB`);
* `unsigned.apk` – niepodpisany (API usuwa po publikacji);
* `build-info.txt` – linia `commit=<sha 7–40 hex>` (API zapisuje ją jako `source_commit` i pokazuje klientowi link do źródeł);
* `build.log` – log hosta; API czyta tylko ostatnie 64 KB, bierze ≤ 25 linii, wycina ścieżki vaultu/klucza i każde hasło.
* API dopisuje `app.apk` i `app.apk.sha256` i to z `app.apk` serwuje plik.

Zabezpieczenia vaultu (odczyt `build-info.txt`, `build.log`, `signed.apk`, `app.apk`): `apk/`, katalog konta i katalog buildu nie mogą być dowiązaniami symbolicznymi; plik musi być zwykłym plikiem z `nlink = 1` (twarde dowiązanie odrzucone) i leżeć wprost w katalogu buildu po `realpath`. Naruszenie = `aaps_result_invalid` (przy publikacji) albo 404 przy pobraniu – nigdy 500 ani odczyt pliku spoza vaultu. Tag wersji i repo (`AAPS_REPO`, `repo` w zleceniu) są walidowane ściśle (`TAG_RE`, `REPO_RE`).

## 7. Anulowanie

API zapisuje `jobs/<id>.cancel`. Host powinien przerwać build, ustawić `failed 143`, skasować katalog klucza i `work/<id>`. API samo wyciera katalog klucza po anulowaniu.

Plik `.cancel` (i `job`, `work/`, `apk/`) **zostaje**, dopóki host nie potwierdzi zakończenia (`failed`/`done`/brak statusu) albo nie minie `AAPS_KEY_WAIT_MINUTES` – dotyczy to anulowania oraz timeoutów budowania/podpisu (host mógł jeszcze działać). Tik dyspozytora sprząta takie zlecenia (`sweepStoppedJobs`): `runner.cleanup` + usunięcie katalogu build w vaultcie, więc po anulowaniu w trakcie budowy nie zostają `work/` ani `apk/`.

## 8. Wymagania operacyjne QNAP

* Jeden build naraz (API też to wymusza) i tylko w oknie ustawionym przez admina; domyślnie 02:00–05:00 Europe/Warsaw.
* RAM: host powinien zwracać 75, gdy brakuje pamięci na Gradle (zamiast OOM-killera).
* Miejsce: API nie startuje zleceń przy < `AAPS_MIN_FREE_GB` wolnego w vaultcie; limity per konto: `AAPS_FILES_MAX`, `AAPS_STORAGE_LIMIT_MB`.
* Sieć hosta: dostęp do GitHub (klon źródeł) i repozytoriów Gradle/Maven; zero dostępu do bazy ani do API.
* Backup: vault zawiera podpisane APK (nie klucze). Katalog kluczy (tmpfs) **nie jest** backupowany.
* Atrapa (`AAPS_RUNNER=fake`) wytwarza fałszywe pliki – w `NODE_ENV=production` backend nie startuje z włączonym builderem i atrapą (wyjątek: `ALLOW_FAKES_IN_PRODUCTION=true`, tylko staging).

## 8a. Klucze, pobieranie, logi

* Wgrywany keystore: limit iteracji KDF (`MAX_ITERATIONS` = 100 000) i budżet pracy na plik (300 000 jednostek); przekroczenie = 422 `aaps_key_invalid` (cause `unsupported`). Generowanie/wgrywanie kluczy ma limit na konto: `AAPS_KEY_RATE_MAX` (domyślnie 15 na 10 min; 429 `rate_limited` z `Retry-After`). KDF nadal jest synchroniczny (bez `worker_threads`), więc ograniczamy jego koszt, a nie przenosimy go poza pętlę zdarzeń.
* Link pobrania: token jest redagowany w dzienniku dostępu i błędów (`/v1/aaps/downloads/<token>` → `/v1/aaps/downloads/:token`). `HEAD` nie zużywa tokenu. Token jest zużywany atomowo dopiero po otwarciu pliku; uszkodzony/niedostępny plik nie spala tokenu. Wygasły link otwarty w przeglądarce (`Accept: text/html`) → 303 na `{APP_URL}/aaps?download=expired` (front musi obsłużyć ten parametr); klient API dostaje 404 `download_expired` (problem+json).
* `aaps_builds.logs`: redakcja haseł klucza zlecenia (z odszyfrowanego klucza), `Bearer`/`Basic` oraz ścieżek vaultu. `build.log` pochodzi z hosta (tekst niezaufany), więc redakcja jest „best effort”.
* `POST /v1/me/aaps/versions/refresh`: atomowe zajęcie okna (`INSERT … ON CONFLICT … WHERE`); nieudane odświeżenie też zużywa okno `AAPS_REFRESH_MIN_INTERVAL_MINUTES`.

## 8b. Osoby (instancje) jednego konta

Brak osobnego użytkownika w schemacie: „osoba” = subskrypcja (instancja Nightscout), a sesja jest na konto. Klucze, zlecenia, pliki, logi i linki są przypisane do osoby (`subscription_id`). Trasy po ID zasobu (`/builds/{id}`, `/builds/{id}/download`, `/keys/{id}`, `/keys/{id}/backup`, `/files/{buildId}`) przyjmują opcjonalne `?subscriptionId=`: zasób innej osoby tego samego konta → 404 z kodem zasobu, nieodróżnialny od nieistniejącego. Bez parametru zasób jest szukany w obrębie konta (zgodność z obecnym frontem, który go nie wysyła). Prawdziwa izolacja wymaga więc, by klient wysyłał `subscriptionId` (albo osobnych logowań) – bez tego granicą bezpieczeństwa jest konto. Publiczny token pobrania jest „capability” (kto go ma, pobierze plik, jeden raz).

## 8c. Znane ograniczenia

* **Rotacja `ENCRYPTION_KEY`:** `enc_version` jest zapisywane przy kluczach, ale `decryptKey` go nie czyta – rotacja wymaga ręcznego ponownego zaszyfrowania wszystkich `aaps_keys` (poza zakresem tej zmiany).
* Brak limitu pracy KDF poza budżetem/limitem iteracji (patrz wyżej); nic nie zostało sprawdzone na prawdziwym QNAP/Dockerze.

## 9. Różnice względem `PRZEGLAD-APLIKACJI.md`

* Okno budowania jest **zmienne i ustawiane przez admina w panelu** (godziny, dni tygodnia, strefa, wyłączenie = cała doba), a nie stałe nocne; w przeglądzie opisano stałe okno nocne.
* Kod 75 z hosta to „spróbuj za chwilę” (kolejka z backoffem), nie błąd. Strona widzi to jako `waiting_resources` / `insufficient_memory`.
* `POST /v1/me/aaps/builds` przy wyłączonym albo niedostępnym builderze zwraca 409 `aaps-builder-unavailable` (problem+json, `detail` po polsku). Tworzenie klucza zostaje przy 503 `builder_unavailable`. Poza oknem zlecenie normalnie czeka w kolejce (ETA „Start o 02:00”).
