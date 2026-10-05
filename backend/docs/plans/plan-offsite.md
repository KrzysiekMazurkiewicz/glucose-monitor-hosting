# plan-offsite: plan P11-GD (części 10–16), start implementacji (17–18) i dalsze wiadomości

Części 1–9 tego raportu (plan S3/VPS, faza 2) oraz raport `plan-restore` są w `archive/plan-offsite-s3-faza2.md` (decyzja właściciela 5.10.2026). Tu zostaje obowiązujący wariant P11-GD: Google Drive przez rclone, test odtworzenia w kontenerze na NAS-ie, retencja zdalnej kopii 30 dziennych + 12 miesięcznych, alarmy kwoty Drive 80/95% (patrz `zbiorczy-kopie-p11-gd.md`). Numeracja „[i/N]” w nagłówkach to numeracja w oryginalnym raporcie.

Źródło: zapis rozmowy sesji d0df3691. Późniejsze korekty mają pierwszeństwo przed wcześniejszymi częściami.

---

## [10/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 1/7: streszczenie i odkrycia

Część 1/7 planu P11-GD (Google Drive + drill bez VPS): streszczenie i 6 odkryć, które zmieniają założenia. Faza 1: tylko plan, niczego nie zmieniłem (drzewo wt-int, main 798d527; ścieżki względne). Plan złożyłem z 4 równoległych forków (Drive/OAuth, wysyłanie i alarmy, drill, kontrakt i front) i uzgodniłem rozbieżności między nimi.

ZAKRES. Z planów S3/VPS zostaje wszystko, co nie wymaga płatnego konta: kontrakt `offsite` z zapasem na `google_drive`, `runs[]`, `alerts[]`, wykrywanie wygasłego tokena, kwota z `rclone about`, ponowienia co godzinę, ping healthchecks, drill z Drive w osobnym kontenerze. Faza 2 (tylko dokumentacja): backend S3, Object Lock, bucket raportów, test na obcej maszynie/VPS, umowa powierzenia z magazynem UE. `OFFSITE_KIND=rclone` domyślnie; `s3` jest rozpoznawany i daje czytelny błąd (`unsupported_kind`) bez wywołań restica. Nowy kod i komentarze po angielsku (kierunek właściciela).

ODKRYCIA (każde to decyzja właściciela; pytania w części 7):
1) `restic copy` nie filtruje zawartości, więc „wyklucz APK z kopii zdalnej" wymaga porzucenia `copy` na rzecz drugiego `restic backup` do B (inne migawki, dosyłanie po awarii bez dumpów, bo `$WORK` znika po przebiegu, start historii od zera). Limity w kodzie (500 MB i 5 plików na konto) dają APK najwyżej ok. 2,5-5 GB, typowo poniżej 1 GB, jednorazowo (dedup). Rekomendacja: zostawić `copy` (istniejąca ścieżka); wykluczanie APK dopiero gdy `du -sh <vault>/apk` > ok. 3 GB albo repo po pierwszym sync > 10 GB (osobny krok).
2) Retencja B (14d/4w/3m) jest węższa niż A (7/4/6): zwykły `copy` wskrzeszałby miesięczne 4-6 z A przy każdym przebiegu (wysyłka, forget, kosz Drive). Plan: kopiować selektywnie tylko migawki, które zachowałaby polityka B (ID z `restic forget --dry-run --json` z parametrami B liczonym na A); migawki spoza polityki B nie dostają klucza `targets.offsite`, żeby panel nie pokazał fałszywego `partial`.
3) Kosz Drive liczy się do 15 GB do 30 dni: każdy forget/prune i pliki `locks/` zajmują kwotę dłużej, a restic 0.19 domyślnie agresywnie przepakowuje małe paczki. Stąd: kwota z `total - free` (`rclone about`), `forget` co noc, prune B miesięczny (pierwsza niedziela 03:30, limit 90 min, `--max-unused` ok. 25%; wartości niepotwierdzone), odczyty z `--no-lock`; `rclone cleanup` i `--drive-use-trash=false` zakazane (test statyczny).
4) PILNY hotfix: `restore-test.sh` w niedzielę 11.10 o 05:30 sam wpisze `components.restore_test` i `last_restore_test` (bez `source`): nadpisze wynik drilla i zapali „Gotowe", gdy tylko Drive zadziała. Wdrożyć krokiem 08 przed tą godziną, z commita zawierającego tylko hotfix (08 wgrywa cały `scripts/`), poza oknem 00:50-01:30 i za zgodą właściciela. Do tego czasu nie wgrywać `rclone.conf` (offsite = disabled blokuje „Gotowe").
5) Kolejność ma znaczenie: tryb deploy kroku 08 zleca ręczną kopię; z `rclone.conf` byłby to seeding i 08 skończyłby kodem 3 po 15 min. Najpierw kontener, potem token, pierwszy sync w dzień.
6) Zmiany zachowania do zatwierdzenia: znika mail `copy_b_failed` przy każdym `partial` (pierwszy błąd naprawia godzinowe ponowienie; mail po 26 h); jedyną ścieżką maili o kopii poza urządzeniem i drillu ma być API (`BACKUP_ALERT_EMAIL`, szablony EN/PL), bo mail z kontenera jest tylko po polsku i dublowałby alarm; „Usuń" nie rusza B; dochodzi alert `backup_stale` (kopia lokalna nieaktualna), którego spec nie wymienia.

---

---

## [11/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 2/7: kontrakt API i front

Część 2/7 planu P11-GD: kontrakt (K1a API/openapi, K1b front) z dokładnymi nazwami.

MANIFEST (pisze kontener; wersja 1, tylko addytywnie):
- `components.offsite {status ok|error|disabled|never_run, last_ok_utc, detail}`, `storage.offsite` (ok|error|not_configured), `backups[].targets.offsite` (ok|missing|error; klucz pomijany dla migawek spoza polityki B). API czyta `offsite ?? google_drive`, więc stary kontener i stary skrypt hosta działają.
- Nowy obiekt `offsite {kind rclone|s3, label, snapshots, last_attempt_utc, last_duration_s, quota_used_bytes (= total - free, z koszem), quota_total_bytes, quota_trashed_bytes?, repo_bytes?, failure_class?, retention ok|error}`. `failure_class` = auth_expired|quota_exceeded|rate_limited|network|timeout|unsupported_kind|policy_eval_failed|repo_password|unknown; front lokalizuje znane, nieznane toleruje (^[a-z0-9_]{1,40}$).
- `runs[]` (<=14, najnowszy na końcu) {kind, started_utc, finished_utc, status ok|partial|error, offsite ok|error|disabled}; `drills[]` (<=14) {started_utc, finished_utc, outcome ok|failed|inconclusive, failure_class, duration_s, source}.
- `last_restore_test` = ostatni ROZSTRZYGAJĄCY wynik drilla (ok|failed): {status ok|error (stary enum), time_utc, message, started_utc, finished_utc, duration_s, source "offsite", outcome, failure_class, snapshot_id (8 zn.), instance_ref (8 hex), checks{...}}. Inconclusive trafia tylko do `drills[]`, więc nie kasuje ostatniego dobrego wyniku (uzgodniłem rozbieżność forków; przy `source` wybrałem `offsite`, nie `drive`, bo faza 2 czyta z S3).
- Semantyka: `components.offsite.last_ok_utc` = koniec ostatniego w pełni udanego copy (B ma najnowszą migawkę A); błąd forget/prune daje tylko `offsite.retention=error`; błąd copy zachowuje poprzednie last_ok. `components.restore_test`: ok -> ok, failed -> error (zachowuje last_ok), inconclusive bez zmian.

PANEL (`HostBackupPanel`, additionalProperties:false): enumy `google_drive` -> `offsite` (components[].code, storage, targets[].name; 6 komponentów, kolejność bez zmian), nowe `offsite` (nullable), `alerts[]`, rozszerzone `last_restore_test` (+ `last_attempt` z `drills[]` dla kafelka). Nowe mappery nie rzucają: zły wpis w nowym polu nie może dać 502 dla całego manifestu.

GOTOWOŚĆ: `ready` tylko gdy postgres/mongo/config ok, offsite ok i do 26 h, `restore_test` ok, do 8 dni i `source=offsite`. Nowe luki: `offsite_auth_expired` (zamiast `offsite_failed` przy tej klasie), `restore_test_not_offsite` (stary wpis bez source, także sprzed hotfixu), `offsite_quota`. `restoreTestFailed()` i mail liczą po `outcome`.

ALERTS[] {code, severity critical|warning, title_key `host_backup.alert.<code>`, params (tylko liczby i zamknięte stringi), href `/admin/backups`, since_utc} liczy czysta funkcja `assessHostAlerts` (nowy host-attention.ts):
- critical: `backup_stale` (dodatkowy), `no_offsite_26h`, `offsite_auth_expired`, `restore_drill_failed`.
- warning: `offsite_partial_2n` (dwa ostatnie wpisy runs[] z kind != manual mają partial), `offsite_quota` (> 80%; critical od 95%, progi do zatwierdzenia), `offsite_repo_large` (> 10 GB), `restore_drill_stale` (> 8 dni), `restore_drill_inconclusive` (dwa ostatnie wpisy drills[]). Critical pierwsze.

MAIL (host-alert.ts, szablon host_backup_alert): przy stale, nieudanym drillu albo alercie critical; payload tylko kody; cooldown 24 h, ale nowy kod critical go omija (`admin_settings.host_backup_alert.lastCodes`, bez migracji); warning nie mailuje.

FRONT: `AdminPage` pobiera `GET /v1/admin/backups` raz, przy `reloadAll` i co 5 min (503 backup_not_configured = brak alertów); `useAttention` (Overview.tsx) dokłada alerty (critical na początku, lista do 8; licznik w topbarze liczy sam); teksty `att.backup[code]` EN+PL (+DE z EN) w consoleText.ts; kafelek „Test odtworzenia · OK · 5 paź · 14 min · z {label}" w 5 stanach (OK, Nieudany, Niejednoznaczny/bursztyn, Nieaktualny/bursztyn, Jeszcze nie było); wiersz „Kopia poza urządzeniem ({label})" z linią „Zajęte 4,1 GB z 15 GB (27%)" i lokalizowaną instrukcją dla znanego `failure_class`; teksty bez „rclone.conf" i „NAS-a"; „Usuń": „usunie z dysku zewnętrznego; kopia poza urządzeniem wygasa sama".

---

---

## [12/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 3/7: kontener kopii i hotfix

Część 3/7 planu P11-GD: kontener kopii (K2) i hotfix (H0).

KONTENER. Dockerfile i docker-compose.yml kontenera kopii BEZ zmian (08 przejdzie jako wymiana skryptów; nowe pliki w scripts/ i secrets.example/ są kopiowane).
- `scripts/offsite.sh` (biblioteka i CLI: `sync`, `prune`, `check`); backup.sh woła ją inline: A backup, offsite_sync, retencja A (7/4/6, bez zmian), forget B tylko w przebiegu `scheduled`. Cron: `35 2-23 * * *` (poza 00:15-01:40) i prune B miesięczny (pierwsza niedziela 03:30, `timeout -s INT 90m`).
- `sync` (flock -n na run.lock, idempotentny): sprawdza kind i `gate`; porównuje ID polityki B z B (`rb snapshots --no-lock --json`, po `.original`); bez braków robi tylko `rclone about` (wygasły token wykryty w godzinę); z brakami: `rb unlock`, `timeout -s INT -k 5m min(10800 s, czas do 00:15) rb copy --limit-upload <ID...>`; po sukcesie sprawdza, że B ma najnowszą migawkę A i dopiero wtedy `component_set offsite ok` (last_ok_utc), `offsite{...}` i ping. Seeding wznawia się w kolejnych godzinach.
- `--limit-upload` domyślnie 2048 KiB/s (ok. 16 Mbit/s, `OFFSITE_LIMIT_UPLOAD_KIB`; przy łączu poniżej 20 Mbit/s 1024): nocna delta to MB, seeding 5-10 GB ok. 40-85 min. `rb()`: odczyty (`snapshots|cat|ls|stats`) z `--no-lock`; env `RCLONE_TPSLIMIT=8`, `RCLONE_DRIVE_CHUNK_SIZE=32M`, `RCLONE_FAST_LIST=true`, `RCLONE_DRIVE_USE_TRASH=true`, `RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT=true` (do strojenia na teście, niepotwierdzone).
- `runs[]` pisane w backup.sh przy sukcesie, w `fail()` (offsite = disabled gdy B wyłączone, inaczej error) i w `heal_stale_running`; dosyłanie ich nie zmienia. Licznik „2 noce" liczy API.
- `offsite_classify` (grep po ogonie last.err, nic nie wypisuje): invalid_grant / „Token has been expired or revoked" / „oauth2: cannot fetch token" / 401 -> auth_expired; storageQuotaExceeded -> quota_exceeded; rateLimitExceeded/429 -> rate_limited; dial tcp / i/o timeout / no such host -> network; kod 124 -> timeout. `components.offsite.detail` = stały krótki tekst EN („Drive token expired or revoked; renew it, see backend/docs/OFFSITE-GOOGLE-DRIVE.md"), front lokalizuje po `failure_class`. Wzorce niepotwierdzone na prawdziwym rclone.
- Kwota: `rclone about --json` po sync i co godzinę; `quota_total_bytes = total`, `quota_used_bytes = total - free`; brak total = null i brak alarmu. Po pierwszym udanym sync i co niedzielę `rb stats --mode raw-data` -> `offsite.repo_bytes`; > 10 GB (`OFFSITE_REPO_WARN_GB`) daje alert `offsite_repo_large`, retencji nie zmieniam.
- healthchecks: `hc_ping copy` (common.sh) po udanym copy (check: 24 h + 2 h = 26 h); URL z `secrets/hc.copy.url` przez `curl -K` (plik w private/ 0600, kasowany), nigdy w argv, logu ani manifeście; brak pliku = nic; błąd sieci nie psuje kopii; bez ciała i bez danych.
- requests.sh: „Usuń" tylko A. alarm.sh: tylko nazwy w alarms[] (maile idą z API). `OFFSITE_KIND` z opcjonalnego `secrets/offsite.env` albo z prefiksu REPO_B; `s3` -> `components.offsite=error`, `unsupported_kind`, „S3 offsite is not supported yet (phase 2)". Brak rclone.conf = `disabled`.

HOTFIX H0 (osobny, mały, pierwszy PR): w `restore-test.sh` `finish()` usunąć `component_set restore_test`, zamienić `.last_restore_test` na `.last_integrity_check` (klucz ignorowany przez API), mail na `integrity_check_failed`, domyślnie `SRC=A` (stary test nie ściąga z Drive na dysk NAS-a; `check` na B bez `--read-data-subset`). Testy w container-backup.test.ts (linie 513 i 946-979) czytają nowy klucz, a `components.restore_test` ma zostać `never_run`. `healthcheck.sh` traci warunek `last_restore_test.status != error` (porażka drilla nie ma robić kontenera niezdrowym i blokować 08): to idzie z PR drilla.

---

---

## [13/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 4/7: drill bez VPS

Część 4/7 planu P11-GD: drill bez VPS (K3).

GDZIE: OSOBNY kontener `glucohost-drill` (bez dysku kopii, bez restic.pass, bez sieci stosu, bez docker.sock). Powód: wymaga mongod i Node (zmiana Dockerfile kontenera kopii zatrzymałaby krok 08), a „czyta tylko Drive" dowodzi konstrukcją, nie dyscypliną skryptu. Nowe: `container/Dockerfile.drill` (baza i piny jak w Dockerfile kopii; mongod 7.0.43 = wersja Mongo stosu wg compose stagingu; Node z obrazu node przypiętego digestem; SHA-256 sprawdza sha256sum -c), `docker-compose.drill.yml` (projekt `glucohost-drill`), `scripts/restore-drill-local.sh`, `scripts/drill-verify.mjs` (ok. 40 linii, tylko node:crypto; odszyfrowanie AES-256-GCM `v1:iv:tag:ct` z AAD; klucz z odtworzonego .env, nigdy argv ani log), `crontab.drill`, `entrypoint.drill.sh`, `healthcheck.drill.sh`, `backend/deploy/release/10-drill.sh` (wzór: 08; deploy/verify/rollback, poza oknem 00:50-01:30).

IZOLACJA: z secrets/ tylko pliki read-only `restic.drill.pass` (wpisane RĘCZNIE z menedżera; wzoru w repo celowo brak), `rclone.conf`, `hc.drill.url`; `state/` rw (manifest przez flock manifest.lock). tmpfs `/drill` 2048m (cache restica, robocza kopia rclone.conf, PGDATA, dbpath mongod, logi, odtworzone pliki). Fail closed: `stat -f -c %T /drill` musi dać tmpfs, inaczej `inconclusive/tmpfs_required` i zero zapisów; odmowa też gdy istnieje `/backup`. mem_limit 2560m, cpus 1.5, nice, `timeout -k 120 3600`, trap sprząta po błędzie i SIGTERM. Logi Dockera tylko fazy, czasy, liczby (nazwa bazy Mongo zawiera subdomenę: nigdy do logu ani manifestu).

ALGORYTM: bramka (tmpfs, pliki, MemAvailable) -> `restic --no-lock snapshots --host glucohost-backup` z B (kod 12 = password_wrong; brak migawek = no_snapshot) -> ostatnia migawka, szacunek rozmiaru z `restic ls --long` (powyżej 2048 MB = inconclusive/too_large) -> restore tylko postgres.dump, pg_row_counts.tsv, config/** i vault z `--exclude '*.apk'` (semantyka --include z <id>:/podkatalog niepotwierdzona, sprawdzić na prawdziwym resticu) -> tymczasowy Postgres w tmpfs, `pg_restore --exit-on-error`, liczności vs pg_row_counts.tsv -> losowa DZIAŁAJĄCA instancja z rotacją (bez powtórek z 8 ostatnich, stan w `state/drill-picked`, instance_ref = sha256(id)[0:8]) -> mongod 127.0.0.1 (cache 0,25 GB), mongorestore, 10 najnowszych `entries` po date (drukowane tylko liczby, nigdy wartości glikemii; pusta kolekcja = następna instancja, do 3 prób) -> odszyfrowanie TOTP adminów i hasła Mongo wybranej instancji odtworzonym ENCRYPTION_KEY (zły klucz dla wszystkich kandydatów = decrypt_failed).

KLASY: `failed` tylko przy dowodzie złej kopii (password_wrong, no_snapshot, restore_error, pg_restore_error, count_mismatch, config_incomplete, decrypt_failed, mongo_restore_error, mongo_read_failed). `inconclusive` = nie dało się sprawdzić (auth_expired, drive_unreachable, tmpfs_required, too_large, resource, timeout, not_configured, no_running_instance, mongo_empty, tool_error, interrupted); wątpliwość = inconclusive. Zapis: ok -> `last_restore_test` + components.restore_test ok + `hc_ping drill` (check: 7 dni + 1 dzień); failed -> `last_restore_test` + components error (zachowuje last_ok), bez pingu (bez /fail, YAGNI); inconclusive -> tylko `drills[]`. Dwa inconclusive z rzędu = alert bursztynowy.

HARMONOGRAM: codziennie 06:00 (Europe/Warsaw) `restore-drill-local.sh --if-due` (biegnie, gdy ostatni rozstrzygający wynik starszy niż 6 dni; po inconclusive ponawia nazajutrz, więc chwilowa awaria nie robi luki dłuższej niż 8 dni). Poza oknem 00:50-01:30 i po prune B; czyta `--no-lock`, więc nie bierze run.lock. Obciążenie niepotwierdzone: 1-2 rdzenie przez 5-20 min, RAM do ok. 2,5 GB, pobranie z Drive 0,2-2 GB, zapis na dysk NAS-a ok. 0.

RYZYKA: pamięć NAS (nieznana), obraz +200-300 MB i internet przy budowie na NAS-ie, wersja mongod musi iść za Mongo stosu, `--nojournal` niepotwierdzone (zostaw journal, +300 MB), Drive ok. 2 pliki/s wydłuża restore, skopiowanie restic.pass jako restic.drill.pass unieważnia dowód (skrypt tego nie wykryje: runbook), rozjazd scripts/ między obrazami (wersja skryptu w drills[]).

---

---

## [14/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 5/7: pliki, schemat, testy

Część 5/7 planu P11-GD: lista plików (ścieżki względne do wt-int), schemat, testy.

SCHEMAT: brak zmian bazy i brak migracji (ostatnia 036_onboarding.sql; brakuje 034; inne agenty mogą dodać 037+). Zmienia się kontrakt HTTP (openapi addytywnie + rename z zapasem) i manifest (addytywnie). Rollback: kontener 08 MODE=rollback, 10-drill.sh rollback, API skrypt 09; stare manifesty nadal przechodzą Ajv.

NOWE:
- backend/docs/OFFSITE-GOOGLE-DRIVE.md (instrukcja EN+PL; jedyny katalog docs w repo).
- backend/ops/backup/container/scripts/{offsite.sh, restore-drill-local.sh, drill-verify.mjs, crontab.drill, entrypoint.drill.sh, healthcheck.drill.sh}; container/{Dockerfile.drill, docker-compose.drill.yml}; container/secrets.example/{offsite.env.example, hc.copy.url.example, hc.drill.url.example}.
- backend/deploy/release/10-drill.sh; backend/src/backup/host-attention.ts.
- backend/test/helpers/backup-container.ts (atrapy wyciągnięte z istniejącego testu; pierwszy mały PR) i backend/test/unit/{container-offsite, container-drill, restore-drill-crypto, host-backup-attention, offsite-docs}.test.ts.

ZMIENIANE:
- Kontener: scripts/{common.sh (rb, kind, KEEP_B_*, hc_ping, offsite_classify, szkielet manifestu: components.offsite, runs, drills, offsite), backup.sh (kroki 6-8, runs[], forget B tylko scheduled, bez maila copy_b_failed), requests.sh, alarm.sh, crontab, entrypoint.sh, healthcheck.sh, restore-test.sh (H0)}; container/{README.md, manifest.json, backup.env.example}; secrets.example/rclone.conf.example (scope drive, use_trash true, puste client_secret i token, komentarze w osobnych liniach); backend/ops/backup/RUNBOOK-ODTWARZANIE.md.
- Wdrożenie i dokumenty: backend/deploy/release/{08-kopie-zapasowe.sh (odczyt offsite z zapasem google_drive, linie 93, 366, 370; znacznik scripts/offsite.sh), README.md}, backend/deploy/staging/README-STAGING.md, backend/CONTRACT-DIFF.md.
- API: backend/src/backup/{host-manifest.ts, host-requests.ts, host-alert.ts}, backend/src/infra/mail-templates.ts, backend/openapi.yaml.
- Front: app/src/api/{types.ts, mock/mockApi.ts}, app/src/features/admin/console/{BackupReadiness.tsx, backupReadinessText.ts, Backups.tsx, Overview.tsx, shared.tsx}, app/src/features/admin/{AdminPage.tsx, consoleText.ts}.
- Bez zmian: Dockerfile i docker-compose.yml kontenera kopii, glucohost-backup.sh (starszy skrypt hosta, nadal czytelny przez zapas).

TESTY (nazwy skrótowo):
- Kontener: selektywny copy bez miesięcznych 4-6; sync idempotentny, okno 00:15-01:40, zajęta blokada, timeout; invalid_grant/quota/rate/net bez treści w manifeście (kanarek); last_ok tylko po copy, forget/prune go nie cofa; retencje B 14/4/3 tylko scheduled; runs[] (sukces, fail, heal, <=14); about -> quota; > 10 GB; OFFSITE_KIND=s3; „Usuń" tylko A; hc_ping (URL poza argv, env i logiem); brak `rclone cleanup` i `use-trash=false` w skryptach (test statyczny).
- Drill: tylko B i `--no-lock`, hasło z restic.drill.pass, bez /backup, tmpfs fail closed, password_wrong, auth_expired, no_snapshot, too_large, count_mismatch, rotacja i instance_ref, TOTP i zły klucz, 10 entries bez wartości, sprzątanie po błędzie i SIGTERM, zapisy ok/failed/inconclusive, --if-due, ping poza argv; zgodność drill-verify.mjs z SecretBox.
- API: odczyt offsite i legacy, mappery odporne na śmieci, gotowość tylko z source=offsite, assessHostAlerts (każdy kod, granice 26 h, 80/95%, 8 dni), mail na critical z omijaniem cooldownu.
- Front: BackupReadiness (offsite, GAP_CODES + 2 luki), kafelek (5 stanów), alerty w „Wymaga uwagi" (kolejność, licznik, 503 = nic, nieznany kod).
- Uruchomienie: backend przez Docker: `GHTEST_PREFIX=ghlocal-p11 SRC=<git archive>/backend bash backend/ops/test/qnap-integration.sh <pliki testów>`, potem `ALL=1`; front: `cd app && TZ=UTC npx vitest run src/features/admin`, `npx tsc -b --noEmit`, `npm run lint`; skrypty: `bash -n` i shellcheck, jeśli dostępny.

---

---

## [15/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 6/7: Drive, runbook, ryzyka

Część 6/7 planu P11-GD: zakres OAuth, instrukcja Drive, runbook, RODO, ryzyka.

ZAKRES OAUTH (rekomendacja: pełny `drive`, osobne konto tylko na kopie): przy `drive.file` plik widzi tylko ten sam klient OAuth, a utrata client_id osierociłaby repo (sekret widać tylko przy tworzeniu; klient nieużywany 6 miesięcy jest kasowany). Koszt `drive`: zakres restricted = ekran „niezweryfikowana aplikacja" przy każdej autoryzacji i limit 100 użytkowników projektu (my: 1). Testing = refresh token wygasa po 7 dniach (nie wolno); Production („Publish app") to znosi. RYZYKO niepotwierdzone: Google może żądać strony głównej, polityki prywatności i zgodnej nazwy aplikacji (weryfikacja marki) przy publikacji; plan: nazwa = marka, linki na domenie produktu. Własny client_id jest obowiązkowy (rclone zapowiada wyłączenie wspólnego). Limit 100 refresh tokenów na klienta: drill używa tego samego tokena (osobny plik, bez dodatkowego `authorize`).

INSTRUKCJA backend/docs/OFFSITE-GOOGLE-DRIVE.md (EN baza + PL): (0) ostrzeżenia: nigdy `rclone cleanup`, nie cofać dostępu aplikacji, nie wklejać sekretów; (1) nowe konto Google tylko na kopie, 2FA, kody zapasowe do menedżera; (2) projekt w Cloud Console + Drive API; (3) ekran zgody: nazwa, linki, External, „Publish app" (Production, NIE Testing), zakres `drive`; (4) klient OAuth Desktop, id i sekret od razu do menedżera; (5) na komputerze z przeglądarką rclone 1.75.x (ta sama wersja co w obrazie): `rclone authorize "drive" "<id>" "<secret>"`, ostrzeżenie „unverified" -> Advanced -> Go to app, token to jedna linia JSON (sekret); (6) na NAS-ie secrets/rclone.conf z szablonu, chmod 600, chown 1000:100; (7) test: `docker exec glucohost-backup rclone about gdrive: --json`; (8) odnowienie tokena = krok 5 i podmiana `token =` (plik musi być nowszy niż kopia robocza w private/); (9) wyciek: Konto Google -> Bezpieczeństwo -> Aplikacje innych firm -> usuń dostęp, potem krok 5; (10) kosz: UI albo `rclone backend untrash gdrive:glucohost-restic` (najpierw --dry-run); (11) poza NAS-em: login, 2FA i kody konta, client_id, client_secret, hasło restic; (12) ograniczenia fazy 1.

RUNBOOK (K4): wariant Drive (rclone authorize na nowej maszynie, hasło z menedżera, kolejność jak w restore.sh); karta awaryjna na jedną stronę; scenariusz „skasowanie w magazynie" przez kosz Drive (30 dni); ograniczenia fazy 1 wprost (brak Object Lock, brak testu na obcej maszynie; kwartalna próba generalna ręcznie na komputerze właściciela z pomiarem czasu); sekcja „Faza 2: S3 i VPS" (backend S3 OVH/B2/Hetzner, Object Lock, bucket raportów i 4 klucze, test na VPS, DPA) jako streszczenie odłożonych planów.

RODO: restic szyfruje po stronie klienta, Google widzi szyfrogram i metadane; konto konsumenckie nie ma z nami umowy powierzenia art. 28 ani wyboru regionu (niepotwierdzone wprost): zapis w dokumentacji jako faza przejściowa, do decyzji prawnika.

RYZYKA: weryfikacja marki przy „Publish app" może zablokować konfigurację; kosz i prune (alarm z total - free); Drive ok. 2 pliki/s wydłuża seeding, check i drill; wzorce błędów auth/quota niepotwierdzone na prawdziwym rclone (stąd `offsite.sh check` i ręczna symulacja wygasłego tokena); pamięć NAS dla drilla nieznana; odnowienie tokena wymaga właściciela (nowy rclone.conf jest podchwytywany bez restartu); „Zrób kopię teraz" czeka na run.lock podczas sync (najwyżej do 00:15); skopiowanie restic.pass jako restic.drill.pass unieważnia dowód; teksty DE tłumaczone maszynowo (do przeglądu); między 05 a 07 stary front z nowym API pokaże gorszy wiersz offsite; wariant z wykluczaniem APK to znacznie więcej kodu, jeśli właściciel go wybierze.

---

---

## [16/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 7/7: pytania i podział na agentów

Część 7/7 planu P11-GD: pytania do właściciela (przed startem), podział na agentów, dowody do kryteriów.

PYTANIA (7, z rekomendacjami):
1) Dane z NAS-a: `du -sh <vault>/apk`, `du -sh <dysk>/restic`, `free -m`, prędkość wysyłania łącza. Decyzja: `copy` bez wykluczania APK (rekomendacja, jeśli APK do ok. 2 GB; wykluczenie to osobny krok z drugim `restic backup`).
2) Zakres `drive` (rekomendacja) czy `drive.file`; czy domena produktu ma stronę główną i politykę prywatności do wpisania na ekranie zgody (rekomendacja: tak, nazwa aplikacji = marka).
3) RODO: akceptujesz konto konsumenckie Google dla zaszyfrowanej kopii w fazie 1 (bez umowy powierzenia i wyboru regionu)? Rekomendacja: tak, z wpisem w dokumentacji i konsultacją z prawnikiem.
4) Zmiany zachowania: retencja B 14/4/3 z kopiowaniem selektywnym; znika mail copy_b_failed; maile o offsite i drillu tylko z API (sprawdź ręcznie, że `BACKUP_ALERT_EMAIL` jest ustawione; nie czytam .env); progi kwoty 80% warning i 95% critical (mail dopiero od critical); dodatkowy alert backup_stale; prune B miesięczny; „Usuń" nie rusza B. Rekomendacja: tak na wszystko.
5) Drill jako osobny kontener `glucohost-drill` (limit 2,5 GB RAM, tmpfs 2 GB, krok 10-drill.sh) i harmonogram 06:00 z `--if-due`? Rekomendacja: tak.
6) Zgoda na wymiany kontenerów: krok 08 dwa razy (hotfix przed niedzielą 11.10 05:30 z commita tylko-hotfix; potem pełny K2+K3 w jednym 08) i `10-drill.sh`, zawsze poza 00:50-01:30 (rekomendacja: dzień roboczy 10:00-15:00); `rclone.conf` dopiero po hotfixie i po wdrożeniu kontenera.
7) Po stronie właściciela: konto Google (2FA) i projekt Cloud; healthchecks.io z dwoma checkami (copy: 24 h + 2 h; drill: 7 dni + 1 dzień) i URL-e do `secrets/hc.copy.url` i `hc.drill.url`; `restic.drill.pass` wpisane RĘCZNIE z menedżera (nie kopiować restic.pass); `rclone.conf` 0600. Potwierdź.

PODZIAŁ NA AGENTÓW (po „ok"; każdy składa raport w strukturze A-G z promptu):
- H0-hotfix: restore-test.sh + testy; wdrożenie 08 z commita tylko-hotfix przed 11.10 05:30. Pierwszy.
- K1a-api (kontrakt, assessHostAlerts, mail, openapi, CONTRACT-DIFF) i K1b-front (kafelek, wiersz, Wymaga uwagi, teksty EN/PL/DE) równolegle, według kształtów z części 2; scalić po H0; wdrożyć 05/07 przed zmianami kontenera.
- K2-container: najpierw mały PR z helperami testów, potem common.sh, backup.sh, offsite.sh, requests.sh, alarm.sh, crontab, entrypoint.sh, szablony, 08 (tekst), README; scalić po K1.
- K3-drill: po K2 (hc_ping, offsite_classify, szkielet manifestu) i K1 (kształty): Dockerfile.drill, compose, skrypty, 10-drill.sh, testy.
- K4-docs: OFFSITE-GOOGLE-DRIVE.md, rclone.conf.example, RUNBOOK, test offsite-docs; równolegle od początku, polecenia domknąć po K2/K3.
- Wdrożenie i weryfikacja (człowiek + agent backup-step, za zgodą): H0 (08) -> K1 (05/07) -> K2+K3 (08, bez rclone.conf) -> 10-drill.sh -> rclone.conf + `offsite.sh check` -> pierwszy sync w dzień -> restic.drill.pass i pierwszy drill ręcznie -> healthchecks.
- Kolejność scalania: H0, K1a+K1b, K2, K3; K4 w dowolnym momencie.

DOWODY DO KRYTERIÓW: (a) po wgraniu rclone.conf nocna kopia na Drive i wiersz „Kopia poza urządzeniem (Google Drive) · OK" (JSON panelu + zrzut); (b) symulacja wygasłego tokena (zepsuty token w kopii roboczej w private/) = `offsite_auth_expired` w „Wymaga uwagi" + mail z API; (c) drill z logiem faz (tylko Drive, --no-lock), `last_restore_test.source=offsite`, „Gotowe" dopiero po nim; (d) brak pingu healthchecks 26 h = mail spoza NAS-a; (e) `rclone about` w wierszu („Zajęte x z y"); (f) test „Usuń": migawka znika z A, zostaje w B.

---

---

## [17/18] 2026-10-05T07:13:21.354Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Plan P11-GD jest gotowy, ale implementacji nie zaczynałem: czekam na Twoje „ok" i odpowiedzi na 7 pytań niżej. Niczego w repo nie zmieniłem. Plan złożyłem z 4 równoległych forków (Drive/OAuth, wysyłanie i alarmy, drill, kontrakt i front), uzgodniłem rozbieżności między nimi i wysłałem w 7 częściach do team-lead.

## Co wymaga Twojej decyzji

1. **APK:** `restic copy` nie filtruje zawartości, więc „wyklucz APK z kopii zdalnej" oznaczałoby porzucenie `copy` na rzecz drugiego `restic backup` do B. Limity w kodzie (500 MB i 5 plików na konto) dają APK typowo poniżej 1 GB, najwyżej 2,5-5 GB. Rekomenduję zostawić `copy` i wykluczać APK dopiero, gdy `du -sh <vault>/apk` przekroczy ok. 3 GB albo repo po pierwszym sync przekroczy 10 GB.
2. **Retencja B (14/4/3) jest węższa niż A (7/4/6)** w miesięcznych. Zwykły `copy` wskrzeszałby migawki miesięczne 4-6 przy każdym przebiegu, więc kopiuję selektywnie, tylko to, co zachowałaby polityka B.
3. **Kosz Drive** liczy się do 15 GB przez 30 dni. Kwotę liczę z `total - free` (`rclone about`), prune B proponuję miesięczny, a `rclone cleanup` i `--drive-use-trash=false` zakazuję testem.
4. **Pilny hotfix:** `restore-test.sh` w niedzielę 11.10 o 05:30 sam wpisze `components.restore_test` (bez `source`) i zapali „Gotowe" po uruchomieniu Drive. Trzeba go wdrożyć krokiem 08 przed tą godziną, z commita tylko-hotfix, poza oknem 00:50-01:30. Do tego czasu nie wgrywaj `rclone.conf`.
5. **Zakres OAuth:** rekomenduję pełny `drive` (przy `drive.file` utrata client_id osierocałaby repo). Ryzyko niepotwierdzone: Google może żądać weryfikacji marki (strona główna, polityka prywatności) przy „Publish app".
6. **Zmiany zachowania:**
   - znika mail `copy_b_failed`, zostaje mail po 26 h;
   - maile o kopii poza urządzeniem i drillu idą tylko z API (`BACKUP_ALERT_EMAIL`);
   - „Usuń" nie rusza B;
   - dochodzi alert `backup_stale`, którego spec nie wymienia.
7. **Drill** w osobnym kontenerze `glucohost-drill` (limit 2,5 GB RAM, tmpfs 2 GB), bo wymaga `mongod` i Node. Zmiana Dockerfile kontenera kopii zatrzymałaby krok 08.

## Pytania przed startem

1. Podaj z NAS-a: `du -sh <vault>/apk`, `du -sh <dysk>/restic`, `free -m` i prędkość wysyłania łącza.
2. Zakres `drive` (rekomendacja) czy `drive.file`? Czy domena produktu ma stronę główną i politykę prywatności do wpisania na ekranie zgody?
3. RODO: akceptujesz konto konsumenckie Google dla zaszyfrowanej kopii w fazie 1 (bez umowy powierzenia i wyboru regionu)?
4. Zatwierdzasz zmiany z pkt 6, plus progi kwoty 80% warning i 95% critical? Sprawdź też ręcznie, że `BACKUP_ALERT_EMAIL` jest ustawione (nie czytam `.env`).
5. Zgoda na osobny kontener drilla i harmonogram codziennie 06:00 z `--if-due` (biegnie, gdy ostatni rozstrzygający wynik jest starszy niż 6 dni)?
6. Zgoda na wymiany kontenerów: 08 dwa razy (hotfix przed 11.10 05:30, potem pełna zmiana skryptów) i `10-drill.sh`, zawsze poza 00:50-01:30 (rekomendacja: 10:00-15:00)?
7. Po Twojej stronie: konto Google z 2FA i projekt Cloud, healthchecks.io z dwoma checkami (kopia: 24 h + 2 h; drill: 7 dni + 1 dzień), `restic.drill.pass` wpisane ręcznie z menedżera, `rclone.conf` z uprawnieniami 0600.

## Podział na agentów (po „ok")

- **H0-hotfix:** pierwszy; sam `restore-test.sh` plus testy.
- **K1a-api i K1b-front:** równolegle; kontrakt `offsite`, `runs[]`, `alerts[]`, kafelek testu, „Wymaga uwagi". Scalić po H0 i wdrożyć (skrypty 05/07) przed zmianami kontenera.
- **K2-container:** wysyłanie na Drive, retencja B, kwota, wykrywanie wygasłego tokena, ping healthchecks. Zaczyna od małego PR z helperami testów. Scalić po K1.
- **K3-drill:** po K2 i K1.
- **K4-docs:** `backend/docs/OFFSITE-GOOGLE-DRIVE.md`, szablon `rclone.conf.example`, runbook z wariantem Drive i sekcją fazy 2. Równolegle od początku, polecenia domknąć po K2/K3.
- **Kolejność scalania:** H0, K1a+K1b, K2, K3; K4 w dowolnym momencie.
- **Wdrożenie:** człowiek razem z agentem backup-step: H0 (08), K1 (05/07), K2+K3 (08, bez `rclone.conf`), `10-drill.sh`, pote
[result truncated — ask the agent for the rest via SendMessage]

---

---

## [18/18] 2026-10-05T07:29:12.667Z | P11-GD: właściciel dał ok, start implementacji fala 1

P11-GD: właściciel odpisał „OK" (z danymi: restic.drill.pass pomijamy, repo 287 MB, Drive ok. 5 TB wolnego, rclone.conf i healthchecks w secrets/ gotowe, OAuth zostaje w Testing). Startuję implementację 4 agentami, w osobnych worktree z origin/main (6dc6de3), bez pushów i wdrożeń. Gałęzie: claude/p11-gd-h0-hotfix, claude/p11-gd-k1a-api, claude/p11-gd-k2a-helpers, claude/p11-gd-k4-docs; worktree: scratchpad/wt-p11-<nazwa>. Fala 2 po K1a i K2a: K1b-front, K2b-sync, K3-drill. Proszę nie duplikować tych gałęzi ani nie uruchamiać drugiego runnera testów Dockera równolegle (Mac: 8 GB RAM dla Dockera, dysk prawie pełny: ok. 8 GB wolnego). Wdrożenia (08, 10-drill.sh), pierwsza kopia i drill dopiero po zgodzie właściciela; hotfix H0 trzeba wdrożyć przed niedzielą 11.10 05:30, bo stary restore-test czyta już z Drive i sam wpisze restore_test.

---

---

