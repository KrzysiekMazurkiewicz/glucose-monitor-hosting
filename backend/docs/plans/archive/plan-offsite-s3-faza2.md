# Plan S3/VPS (faza 2): kopia poza urządzeniem w object storage UE i test odtworzenia na VPS

**Status: ODŁOŻONY jako faza 2.** Decyzja właściciela (5.10.2026): do czasu hostingu produkcyjnego żadnych płatnych kont; obowiązuje wariant P11-GD (Google Drive, test odtworzenia w kontenerze na NAS-ie, bez VPS), patrz `../plan-offsite.md` i `../zbiorczy-kopie-p11-gd.md`. Plan S3/OVH z Object Lock i plan testowego VPS wrócą przy przeprowadzce na hosting zewnętrzny (hosting i kopie u różnych dostawców).

Zawartość, w całości jak przyszła od agentów: część I = raport agenta `plan-restore` (test odtworzenia na VPS, 9 wiadomości); część II = części 1–9 raportu agenta `plan-offsite` (S3, Object Lock, runbook). Starsza specyfikacja zbiorcza: `zbiorczy-kopie-s3-vps-spec.md` w tym katalogu.

---

## Część I: plan-restore (cały raport)

### [1/9] 2026-10-05T06:21:17.629Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

# Plan: test odtworzenia poza NAS-em i alarmy (plan-restore, faza 1)

Niczego nie zmieniałem. Ścieżki są względem korzenia repo `/Users/krzysztof.mazurkiewicz/GLUKO`, a czytałem kopię `wt-int` (sha 798d527). Plików `.env*` nie czytałem, zmienne znam z `backend/src/config.ts`.

## 1. Co już jest i czego brakuje
- **Test odtworzenia już istnieje, ale na NAS-ie.** `backend/ops/backup/container/scripts/restore-test.sh` biega w niedzielę o 5:30 (`crontab:4`). Robi:
  - `restic check` na 10% danych;
  - restore ostatniego snapshotu (z repo B, gdy `REPO_B` to `rclone:*`, linia 59);
  - `pg_restore` do tymczasowego Postgresa w tym samym kontenerze i porównanie liczności z `pg_row_counts.tsv`;
  - `mongorestore --dryRun` wszystkich archiwów;
  - kontrolę kluczy w `.env` i katalogu stosu.
- Nie stawia aplikacji, nie loguje admina i nie czyta Nightscouta. Wynik trafia do `last_restore_test` i `components.restore_test` w `state/manifest.json`. Na produkcji jeszcze nie biegł (`never_run`), pierwszy raz w niedzielę 11 paź o 5:30.
- **Kryterium 8 dni już działa.** `RESTORE_TEST_MAX_AGE_MS` (`backend/src/backup/host-manifest.ts:130`) i `assessDisasterRecovery` (:325) czytają `components.restore_test.last_ok_utc`. Karta „Gotowość odtworzenia” (`app/src/features/admin/console/BackupReadiness.tsx`, teksty PL/EN/DE w `backupReadinessText.ts`) to pokazuje.
- **Kafelek „Test odtwarzania” (`Backups.tsx`) jest za ubogi.** Pokazuje tylko ok, datę i komunikat, bez czasu trwania i bez miejsca wykonania. DTO ma tylko `{at, ok, detail}` (`openapi.yaml:4868`).
- **Ryzyko nr 1.** Bez zmian lokalny test na NAS-ie ustawi `restore_test=ok` po 11 paź. Po skonfigurowaniu kopii poza urządzeniem panel pokaże „Gotowe” bez testu na innej maszynie.
- **Odtworzenie krok po kroku już jest.** To `RUNBOOK-ODTWARZANIE.md` (kroki 1-8), `scripts/restore.sh` (secrets, postgres, mongo) i `restore-instances.js` (`--only`, podgląd albo `--apply`). Nowy test ma wykonywać dokładnie te polecenia.
- `backend/scripts/restore-test.ts` i `src/backup/service.ts` to osobny, starszy test kopii per instancja (tabela `backups`, `restore_tested_at`). Panel go nie czyta.
- **Alarmy dziś (trzy niezależne mechanizmy):**
  - kontener `alarm.sh` co godzinę, mail przez Resend: kopia starsza niż 26 h liczona z dysku, znacznik dysku, nieudany test lokalny;
  - orchestrator `backup/host-alert.ts` co 30 min, mail `host_backup_alert` najwyżej raz na dobę, tylko dla `stale` (dowolny cel w 26 h) i `restoreFailed`;
  - lista „Wymaga uwagi” to hook `useAttention` (`Overview.tsx:13`, ta sama pigułka „N do sprawdzenia” w `AdminPage.tsx:233`). Liczy się wyłącznie po stronie przeglądarki z płatności, zwrotów, instancji, webhooków i węzłów, bez żadnych danych o kopiach.
- **„P9” nie występuje w repo ani w historii git.** Są tylko „P1-7” i „P1-9” w nazwach testów. Przyjmuję, że chodzi o listę „Wymaga uwagi”.
- **Gdzie zapisują się wyniki:**
  - `state/manifest.json`: `last_restore_test`, `components`, `alarms`, `errors` (do 20), `backups` (do 60), `last_run`;
  - `state/last_success` i `state/alarm-*.ts` (throttle);
  - w Postgresie tylko `admin_settings` (klucz `host_backup_alert`), `audit_log` i `outbox`.
- **Czego brakuje:**
  - testu na innej maszynie z uruchomieniem stosu i trzema sprawdzeniami;
  - drogi wyniku do manifestu;
  - czasu trwania i miejsca wykonania w DTO i UI;
  - historii przebiegów (`last_run` trzyma tylko ostatni, więc „2 noce z rzędu” nie da się dziś policzyć);
  - trzech warunków alarmu.

## 2. Propozycja
**(a) Gdzie biegnie test.** Rekomenduję stały mały VPS w UE, np. Hetzner CX23 (2 vCPU, 4 GB, 40 GB).
- Koszt: ok. 5,5 EUR/mies. (ok. 66 EUR/rok) po podwyżce z 15.06.2026, według serwisów cenowych z 5 paź, do sprawdzenia w konsoli. Wyłączony serwer nadal się rozlicza. OVH VPS-1 wychodzi podobnie, 5-6,5 EUR (źródła niespójne). Instalacja ok. 1,5 h, potem prawie zero pracy.
- Przy danych rzędu setek MB 4 GB RAM wystarczy. Przy większych bazach trzeba będzie CX33 (8 GB, ok. 8,5 EUR).
- Odr
[result truncated — ask the agent for the rest via SendMessage]

---

### [2/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 1/7: 2(a)-2(c)

Plan-restore, część 1/7: dokończenie 2(a) oraz 2(b) i 2(c). Poprawka do wcześniejszej części: wpis restore-test w `backend/ops/backup/container/scripts/crontab` to linia 5, nie 4. Całość idzie w 7 krótkich wiadomościach, bo poprzednia została obcięta.

2(a) odrzucone alternatywy dla stałego VPS:
- Mac właściciela: 0 EUR, ale dysk prawie pełny, usypia (tygodniowy bieg niepewny), arm64 zamiast amd64 (narzędzia obrazu kopii są przypięte do amd64), dane zdrowotne klientów na prywatnym laptopie. Zostaje jako ręczny zapas.
- VPS tworzony na czas testu: ok. 0,005 EUR za bieg (30 min po 0,0088 EUR/h), ale token do tworzenia serwerów musi gdzieś leżeć na stałe, trzeba pilnować porzuconych maszyn z danymi, ok. 2 dni pracy więcej. Wracamy do tego, jeśli właściciel woli centy od 66 EUR/rok.
- Runner GitHub: dane zdrowotne i sekrety w GitHubie, brak kontroli nad RAM-dyskiem.
- Mini-PC w domu: 150-250 EUR jednorazowo, to samo łącze i lokalizacja co NAS, praca przy sprzęcie.

2(b) Skąd kopia i jakie poświadczenia:
- Tylko z repozytorium poza urządzeniem (projektuje je plan-offsite), nigdy z dysku NAS-a, bo test ma sprawdzać właśnie je. Restic z `--no-lock`.
- Na VPS w `/etc/glucohost-drill` (0600), szablony w `backend/ops/backup/drill/secrets.example/`, nigdy w repo ani na NAS-ie: (1) hasło restic wpisane ręcznie z menedżera haseł (sprawdza to samo hasło, którego użyjemy w awarii), (2) klucz magazynu tylko do odczytu repo (Hetzner: polityka bucketu dla klucza z innego projektu; B2: natywny klucz read-only), (3) klucz tylko do zapisu raportów w osobnym buckecie.
- Brak tokenu GitHub (źródła aplikacji są w snapshocie: `backend/` w `/src/gh`) i brak tokenu chmury.
- Odrzucone: osobny klucz restic dla VPS (nie testuje hasła z menedżera), klucz do zapisu repo (przejęcie VPS nie może kasować kopii).

2(c) Droga wyniku do panelu: NAS czyta raport z magazynu.
- VPS zapisuje raport JSON (do 64 KB) do osobnego bucketu. Nowy `drill-sync.sh` w kontenerze kopii (cron `20 * * * *`) pobiera go rclone'em, waliduje `jq` i wpisuje do manifestu. Kontener jako jedyny ma egress, API zostaje bez internetu, panel nadal czyta tylko manifest, zero nowych portów.
- Zabezpieczenia na NAS-ie: osobny bucket i klucz tylko do odczytu, biała lista pól, limit rozmiaru, czas nie z przyszłości, `snapshot.sha256` musi być w `backups[]`. Podpisu w v1 nie ma (kto ma klucz zapisu raportów, ten ma i maszynę). Bonus: raporty są historią testów po utracie NAS-a.
- Odrzucone: punkt końcowy w API (nowa publiczna powierzchnia, a API nie ma egressu), SSH lub WireGuard do NAS-a (nowy ruch przychodzący), mail lub Telegram do sparsowania (kruche). Opcjonalnie poza v1: ping do zewnętrznego monitora.

---

### [3/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 2/7: kształt danych, 2(d)

Plan-restore, część 2/7: kształt raportu i manifestu, 2(d) co odtwarzamy i jak losujemy instancję, początek 2(e).

Kształt danych:
- Raport (`schema:1`): `run_id`, `outcome` (ok|failed|inconclusive), `failure_class` (backup|access|rebuild|harness|null), `started_utc`, `finished_utc`, `duration_s`, `machine`, `snapshot{sha256,time_utc,age_h}`, `app_commit`, `steps[{name,status,ms}]`, `checks{}`, `sample{instance_ref,entries_read}`, `error` (do 200 znaków po sanitize).
- Manifest dostaje `last_restore_drill` (raport + `received_utc`, `snapshot_known`) i `components.restore_test` z `last_ok_utc` = `finished_utc` ostatniego ok. Pułapka: `component_set` (`common.sh:164`) ustawia `last_ok_utc` na „teraz”, więc potrzebny wariant z jawnym czasem, inaczej godzinna synchronizacja zerowałaby licznik 8 dni. NAS czyta do 12 ostatnich raportów, żeby odzyskać ostatni ok.
- `restore-test.sh` na NAS-ie przestaje pisać `components.restore_test` (zostaje dodatkową kontrolą w `last_restore_test`). DTO panelu addytywnie: `source` (external|nas), `duration_s`, `outcome`, `failure_class`, `machine`, `alerts[]`, `last_local_check`.

2(d) Co odtwarzamy i losowanie:
- Ostatni snapshot hosta `glucohost-backup` z repo poza urządzeniem: cały `postgres.dump` z `pg_row_counts.tsv`, config, katalog stosu bez vaulta (vault tylko `restic ls`) i jedno archiwum `mongo-ns_*.archive`. Stos: postgres, redis, mongo, api, docker-guard, jednorazowy orchestrator, jeden `ns-<sub>` (bez nginx i traefika).
- Instancję wybieramy po odtworzeniu Postgresa spośród `running`, losowo, z pominięciem ostatnich 8 wyborów (lokalny plik z opaque id), więc wszystkie przejdą w ok. 10 tygodni. Instancję bez wpisów zastępuje kolejna (do 3 prób). Wszystkie archiwa Mongo i tak sprawdza co tydzień NAS (`mongorestore --dryRun`).
- Obrazy budujemy z `backend/` ze snapshotu (ten sam kod, który działał). Kolejność jak w runbooku: bazy przez `restore.sh`, potem `api`, potem `restore-instances --only <sub> --apply`.
- Sprawdzenia (nowy `backend/scripts/restore-drill-check.ts`, w kontenerze orchestratora): liczności tabel; sekrety TOTP prawdziwych adminów odszyfrowują się odtworzonym `ENCRYPTION_KEY`; logowanie tymczasowego admina (wiersz w odtworzonej bazie, hasło i TOTP na chwilę) przez prawdziwe `/v1/admin/login`; `GET /v1/admin/accounts` zgodne z SQL; `HttpNightscoutReader` czyta `entries.json?count=10` z `ns-<sub>` i zgadza się z Mongo.

2(e) Dane zdrowotne na maszynie testowej, początek:
- Restore wyłącznie do RAM-u: `/run/drill`, wolumeny Postgres/Mongo/Redis i `/tmp` na tmpfs, swap wyłączony; skrypt odmawia startu, gdy to nie tmpfs (fail closed). Sprzątanie: `trap`, limit 90 min w systemd, sprzątanie przy starcie (`compose down -v`, `rm`, `builder prune`). Reszta 2(e) w części 3/7.

---

### [4/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 3/7: 2(e), 2(f), harmonogram

Plan-restore, część 3/7: dokończenie 2(e), 2(f) kopia zła czy test źle ustawiony, harmonogram.

2(e) dalej:
- Raport tylko z liczbami, czasami i `instance_ref` (8 znaków UUID), bez e-maili, subdomen i wartości glikemii.
- Poświadczenia źródeł CGM klienta nie trafiają do kontenera Nightscouta (nowa opcja `restore-instances --no-source-env`), sieć instancji `internal`, API bez internetu.
- Env stosu to allowlista zbudowana z odtworzonego `.env`: Stripe, Resend, Telegram, S3 puste lub atrapy (atrapy Stripe, bo `production-config.ts` wymaga niepustych kluczy). Test pilnuje, żeby nowa zmienna z `config.ts` musiała zostać sklasyfikowana.
- Pełny orchestrator nie startuje (tylko `run --rm`), więc nie ma maili do klientów ani konfliktu `getUpdates` z produkcyjnym botem Telegrama.
- Sekrety w konfiguracji kontenerów zostają na dysku do `docker rm`; nie zwiększa to zasięgu, bo VPS i tak czyta cały snapshot. Chronimy dane zdrowotne, więc RAM-only. SSH tylko kluczem, brak usług nasłuchujących, automatyczne aktualizacje.

2(f) „Kopia zła” czy „test źle ustawiony”:
- Każdy krok ma z góry przypisaną klasę winy; poza restikiem nie zgadujemy jej z treści błędu. `backup`: restic restore/check, `pg_restore`, `mongorestore`, odszyfrowanie, start na odtworzonej bazie, trzy sprawdzenia. `access`: kody restic 10 i 12 (brak repo, złe hasło). `rebuild`: pull lub build po jednej powtórce po 60 s (realny problem odtwarzalności, ale nie kopii). `harness`: preflight, kod 11, sieć, RAM, miejsce, zegar, błąd skryptu.
- Preflight przed dotknięciem kopii: Docker, RAM co najmniej 3 GB, tmpfs, brak swapu, miejsce, zegar, osiągalność magazynu, Docker Hub, npm i apt, `restic cat config`.
- `outcome`: ok | failed (backup, access, rebuild) | inconclusive (harness). `inconclusive` nie czerwieni panelu i nie zeruje ostatniego ok; po 8 dniach zadziała alarm, a szczegół powie, że zawiódł test. Po porażce powtórka następnego dnia.
- Klasyfikator testujemy na przykładowych komunikatach. W v2 kontrola pozytywna na danych z seeda, uruchamiana tylko po porażce.
- Harmonogram: timer systemd codziennie o 8:00 PL; test rusza, gdy ostatni ok ma co najmniej 6 dni, czyli w niedzielę rano po niedzielnym prune na offsite (ok. 1:00).

---

### [5/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 4/7: alarmy, reguły i dane

Plan-restore, część 4/7: alarmy w „Wymaga uwagi” (pkt 4 zadania): trzy warunki, skąd dane, jak liczyć „2 noce z rzędu”, gdzie w kodzie.

Zasada: reguły liczy serwer, front tylko tłumaczy (jak `disasterRecovery.missing`).
- Gdzie: nowa czysta funkcja `assessBackupAlerts` w `backend/src/backup/host-manifest.ts` obok `assessDisasterRecovery` (:325), wywołana w `listHostBackups` (`host-requests.ts:142`) jako `alerts[]` w `GET /v1/admin/backups`. Ta sama funkcja zasila mail w `host-alert.ts` i `mail-templates.ts:165`. Front: `useAttention` (`app/src/features/admin/console/Overview.tsx:13`) czyta `alerts[]` z kontekstu konsoli (nowe `backups` w `shared.tsx` i `AdminPage.tsx`), teksty w `consoleText.ts`; pigułka „N do sprawdzenia” (`AdminPage.tsx:233`) liczy je sama. 503 `backup_not_configured` = brak pozycji.
- (1) Brak udanej kopii poza urządzeniem > 26 h: z `components.<offsite>.last_ok_utc` (równo 26 h jeszcze nie; stała `STALE_AFTER_MS` już jest). Kody `offsite_not_configured`, `offsite_never_run`, `offsite_stale`.
- (2) Brak udanego testu > 8 dni: z `components.restore_test.last_ok_utc` (`RESTORE_TEST_MAX_AGE_MS`). Kody `restore_test_not_configured`, `_never_run`, `_stale`, plus `_failed` (ostatni test nieudany w klasie backup, access lub rebuild, także w oknie 8 dni).
- (3) „Częściowa 2 noce z rzędu” (`offsite_partial_streak`): z nowej tablicy `runs[]` w manifeście, wpis `{kind, started_utc, finished_utc, status ok|partial|error, offsite ok|error|disabled}`, do 14 sztuk, pisze ją `backup.sh` także w ścieżce `fail()`. Warunek: dwa najnowsze przebiegi zaplanowane (kind inny niż manual) mają `partial`, a odstęp między nimi to najwyżej 36 h; pierwszy ok zeruje; `offsite=disabled` się nie liczy.
- Odrzucone: liczenie z `targets` per snapshot. `restic copy` dociąga zaległe snapshoty (ślad znika), a `offsite_stale` i tak odpala po pierwszej nieudanej nocy, więc trzeci warunek byłby zawsze spóźnionym duplikatem.
- Najwyżej jedna pozycja na grupę (priorytet: not_configured > never_run > stale > partial), żeby nie liczyć jednego problemu dwa razy. W liście pozycje o kopiach idą na początek (maks. 3), bo `useAttention` ucina do 8. Czerwony dla braku offsite i nieudanego testu, bursztynowy dla „częściowej”.

---

### [6/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 5/7: relacja, teksty, styk z offsite

Plan-restore, część 5/7: relacja do istniejących alarmów, teksty PL/EN/DE i styk z plan-offsite.

- Istniejące zostają: karta „Gotowość odtworzenia” (`missing[]`); mail orchestratora dostaje nowe kody poza `*_not_configured` (żeby przed konfiguracją nie słać maili co dobę); `alarm.sh` bez zmian (nie dokładam drugiego maila). Proponuję czwarty warunek `backup_stale` (kopia na dysku starsza niż 26 h), dziś widoczny tylko na stronie Kopie.
- Teksty (tytuł / szczegół). PL: „Brak kopii poza urządzeniem” / „Ostatnia udana: {when} · ponad 26 h”; „Test odtworzenia za stary” / „Ostatni udany: {when} · wymagany co 8 dni”; „Kopia częściowa {n} noce z rzędu” / „Dysk działa, kopia poza urządzeniem nie” (2-4 „noce”, od 5 „nocy”). EN: „No off-device copy” / „Last successful: {when} · over 26 h”; „Restore test too old” / „Last passed: {when} · needed every 8 days”; „Partial backup {n} nights in a row” / „The disk copy works, the off-device copy does not”. DE: „Keine Kopie außerhalb des Geräts” / „Zuletzt erfolgreich: {when} · über 26 Std.”; „Wiederherstellungstest zu alt” / „Zuletzt bestanden: {when} · alle 8 Tage nötig”; „Teilsicherung {n} Nächte in Folge” / „Die Festplattenkopie läuft, die Kopie außerhalb des Geräts nicht”.
- Kafelek: „Test odtworzenia · OK · 5 paź · 14 min” (EN „Restore test · OK · 5 Oct · 14 min”, DE „Wiederherstellungstest · OK · 5. Okt. · 14 Min.”); ujednolicam „odtwarzania” na „odtworzenia”. Dziś `att` w DE jest po angielsku; nowe pozycje tłumaczę.

Styk z plan-offsite, czego potrzebuję:
- Komponent offsite zostaje pod kodem `google_drive` albo dostanę nowy kod. `last_ok_utc` = czas ostatniej w pełni udanej kopii poza urządzeniem (błąd samego forget lub prune go nie cofa i nie ustawia `error`).
- `runs[]` jak w części 4 (to ich plik `backup.sh`, więc w ich kroku). `targets.<offsite>` per snapshot bez zmian.
- Współrzędne repo dla testu (`RESTIC_REPOSITORY`, typ backendu, host tag), klucz tylko do odczytu repo, osobny bucket raportów z dwoma kluczami (zapis dla VPS, odczyt dla NAS; B2 i Hetzner to umieją), okno prune poza 8:00 oraz uogólnienie warunku `rclone:*` w `restore-test.sh:59`.

---

### [7/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 6/7: pliki, schemat, testy

Plan-restore, część 6/7: pkt 3 lista plików, pkt 4 schemat i migracja, pkt 5 testy.

3. Pliki (ścieżki od korzenia repo /Users/krzysztof.mazurkiewicz/GLUKO):
- nowe `backend/ops/backup/drill/`: `restore-drill.sh` (sterownik na VPS), `docker-compose.drill.yml` (tmpfs, sieć internal, bez portów), `drill-env.allowlist`, jednostki systemd, `secrets.example/`, `cloud-init.yml`, `README.md`.
- nowy `backend/scripts/restore-drill-check.ts`; zmieniane `backend/scripts/restore-instances.ts` i `backend/src/services/restore-instances.ts` (opcja `--no-source-env`).
- w `backend/ops/backup/container/`: nowy `scripts/drill-sync.sh`; zmieniane `scripts/common.sh` (`component_set` z jawnym czasem), `scripts/restore-test.sh`, `scripts/crontab`, `backup.env.example`, `README.md`.
- backend: `src/backup/host-manifest.ts`, `host-requests.ts`, `host-alert.ts`, `src/infra/mail-templates.ts`, `openapi.yaml` (`HostBackupPanel.alerts`, `HostBackupRestoreTest`, `last_restore_drill`, `runs`).
- front: `app/src/api/types.ts`, `api/mock/mockApi.ts` i `mock/db.ts`, `features/admin/console/{Overview,Backups,BackupReadiness,backupReadinessText,shared}`, `features/admin/{AdminPage.tsx,consoleText.ts}`.
- dokumentacja: `backend/ops/backup/RUNBOOK-ODTWARZANIE.md`, `backend/CONTRACT-DIFF.md` (§6.17-6.19), `backend/deploy/release/README.md`.

4. Schemat: brak migracji (wszystko w manifeście i w `admin_settings` jsonb; baza nie ma tu roli). Ostatnia migracja to `036_onboarding.sql`; nie ma 034 (luka), są duplikaty 012 i 018, a żadna gałąź (lokalna ani zdalna) nie ma 037 ani wyższej. Gdyby kiedyś była potrzebna historia w bazie: `037_restore_drills.sql` z komentarzem `-- down: DROP TABLE` (konwencja repo). Rollback: revert PR (zmiany addytywne); kontener kopii: tryb `rollback` skryptu `backend/deploy/release/08-kopie-zapasowe.sh`.

5. Testy:
- Backend jednostkowe (`backend/test/unit`): `assessBackupAlerts` tabelarycznie (granice 26 h i 8 dni, manual pominięty, brak `runs`, zerowanie); `host-backup.test.ts`; `drill-sync.sh` ze stubem rclone (raport poprawny, za duży, zepsuty, z przyszłości, z kanarkiem sekretu, `last_ok_utc` równe czasowi raportu); sterownik z atrapami `restic` i `docker` (klasy błędów, odmowa bez tmpfs, sprzątanie po błędzie, brak sekretów w wyjściu); strażnik driftu allowlisty względem `config.ts`; w `container-backup.test.ts` `restore-test.sh` nie pisze już `components.restore_test`.
- Integracyjne: `admin-host-backups.test.ts` (`alerts[]`), `host-backup-alert.test.ts` (mail dla nowych kodów); sprawdzenia drill na embedded Postgres z `FakeNightscoutReader`.
- Uruchomienie: backend `npm run test:unit` i `npm run test:int` w Dockerze (`node:24`, jak `backend/ops/test/qnap-ci.sh`); front `cd app && TZ=UTC npx vitest run`, `npm run lint`, `npm run typecheck`.
- Ręcznie: pierwszy bieg na VPS i test negatywny (złe hasło oczekuje klasy `access`, uszkodzony snapshot oczekuje `backup`).

---

### [8/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 7/7: ryzyka, pytania, kroki

Plan-restore, część 7/7 (ostatnia): pkt 6 ryzyka, pkt 7 pytania do właściciela, pkt 8 podział na kroki.

6. Ryzyka, czego nie robię, co sprawdzić ręcznie:
- Czas: kontener kopii (krok 08, za zgodą właściciela, poza oknem 0:50-1:30) trzeba wymienić przed niedzielą 11 paź 5:30, inaczej lokalny test zrobi `restore_test=ok` i po skonfigurowaniu offsite panel pokaże fałszywe „Gotowe”.
- Kod ze snapshotu buduje się i działa na VPS, a docker-guard dostaje socket VPS: maszyna służy tylko temu zadaniu i nie ma innych sekretów niż trzy klucze i hasło. Zależność od Docker Hub, npm i apt (awaria = `harness` lub `rebuild`); bazy większe niż ok. 1 GB wymagają większego VPS (preflight to wykryje); część planów CX Hetznera bywała oznaczona jako niedostępna (sprawdzić w konsoli).
- Dane zdrowotne w RAM-ie maszyny u dostawcy: umowa powierzenia i wpis w rejestrze czynności (to nie jest porada prawna).
- Nie robię: podpisu raportów, kontroli pozytywnej (v2), testu vaulta (tylko listing), Stripe, DNS, Cloudflare ani NPM (runbook §9), drugiego maila z `alarm.sh`.
- Ręcznie po wdrożeniu: ruch z VPS tylko do magazynu, rejestrów i apt; brak zdarzeń Stripe, maili w Resend i konfliktu Telegrama; po biegu pusty `docker ps -a` i brak plików z danymi na dysku VPS; synchronizacja i „Gotowe” w panelu; test negatywny.

7. Pytania do właściciela (z rekomendacją):
1. Maszyna testowa: stały VPS w UE ok. 5,5 EUR/mies. (rekomendacja), VPS tworzony na czas testu, czy komputer właściciela? Wymaga konta u dostawcy i zgody na wydatek.
2. Dostawca VPS względem magazynu kopii: ten sam dostawca UE (rekomendacja), ale osobny projekt i osobne klucze; zależy od wyboru plan-offsite (musi umieć klucz tylko do odczytu).
3. Hasło restic na VPS: to samo z menedżera haseł, wpisane ręcznie (rekomendacja), czy osobny klucz restic?
4. Okno: sprawdzenie codziennie o 8:00 PL, bieg co najmniej co 6 dni (niedziela rano), powtórka następnego dnia po porażce. Zgoda?
5. Czy lokalny test na NAS-ie przestaje liczyć się do „Gotowe” i zostaje dodatkową kontrolą (rekomendacja: tak)?
6. Alarmy: (a) czwarty warunek „kopia na dysku starsza niż 26 h” (tak), (b) mail także dla nowych warunków poza „nie skonfigurowana” (tak), (c) czy „P9” to lista „Wymaga uwagi” (w repo tego oznaczenia nie ma).

8. Kroki dla agentów implementujących:
- R0 (plan-offsite): repo poza urządzeniem, `backup.sh` z `runs[]` i semantyką `last_ok_utc`, bucket raportów i klucze. Scalamy pierwsze (pliki wspólne: `backup.sh`, `common.sh`, `openapi.yaml`, `host-manifest.ts`, `Backups.tsx`, `backupReadinessText.ts`, `types.ts`, `mockApi.ts`, runbook, `CONTRACT-DIFF.md`).
- R1 backend (kontrakt, `alerts`, mail, testy): po R0. R2 front (typy, mock, kafelek, „Wymaga uwagi”, teksty): równolegle z R3, na kontrakcie z R1. R3 kontener NAS (`drill-sync.sh`, `common.sh`, `restore-test.sh`, cron, testy): po R0 i R1; wdrożenie krokiem 08 tylko za zgodą właściciela.
- R4 maszyna testowa (`drill/`, `restore-drill-check.ts`, `--no-source-env`, testy ze stubami): niezależna od R2 i R3. R5 runbook i kontrakt (wspólne z plan-offsite). R6 rollout z właścicielem: VPS, klucze, pierwszy bieg ręczny, test negatywny, „Gotowe”.
- Kolejność scalania: R0, R1, (R2 i R3), R4, R5, rollout R6.

---

### [9/9] 2026-10-05T06:25:46.151Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem resztę raportu do `team-lead` w 7 krótkich wiadomościach (część 1/7 do 7/7), bo poprzednia została obcięta. Niczego nie zmieniałem w repo.

- **1/7:** odrzucone alternatywy dla maszyny testowej (2a), skąd test bierze kopię i jakie poświadczenia (2b), droga wyniku do panelu (2c). Poprawka: wpis restore-test w `crontab` to linia 5, nie 4.
- **2/7:** kształt raportu i manifestu, co odtwarzamy i jak losujemy instancję (2d), początek 2e.
- **3/7:** koniec 2e (dane zdrowotne), 2f (kopia zła czy test źle ustawiony), harmonogram.
- **4/7:** alarmy w „Wymaga uwagi”: trzy warunki, skąd dane, jak liczyć „2 noce z rzędu”, gdzie w kodzie.
- **5/7:** relacja do istniejących alarmów, teksty PL/EN/DE, czego potrzebuję od `plan-offsite`.
- **6/7:** lista plików, schemat (brak migracji; ostatnia to `036_onboarding.sql`, numeru 037 żadna gałąź nie używa), testy.
- **7/7:** ryzyka, sześć pytań do właściciela z rekomendacjami, podział na kroki R0 do R6 z kolejnością scalania.

Do `plan-offsite` muszę uzgodnić m.in. tablicę `runs[]` w manifeście (potrzebna do liczenia „2 nocy z rzędu”) i bucket raportów z dwoma kluczami. Opisałem je w części 5/7.

---

---

## Część II: plan-offsite, części 1–9 (S3/VPS)

### [1/18] 2026-10-05T06:27:18.194Z | Raport plan-offsite: kopia poza urządzeniem i runbook

Raport plan-offsite gotowy (kopia poza urządzeniem, punkty 1, 2, 5): rekomenduję restic natywny S3 do OVHcloud Warszawa (zapas B2 EU), kontrakt google_drive -> offsite, 5 kroków implementacji.

Tylko odczyt, niczego nie zmieniłem ani nie zapisałem. Stan na 5.10.2026. Ścieżki względne do scratchpad/wt-int (main 798d527). Ceny pobrałem dziś z sieci; co potwierdziłem tylko wtórnie, zaznaczam.
W skrócie: restic natywny S3 (bez rclone) do OVHcloud Object Storage Warszawa, ok. 0,2-4 USD/mies.; Object Lock COMPLIANCE 14 dni; bez zmian Dockerfile i docker-compose.yml (krok 08 przejdzie); kod `google_drive` w kontrakcie zamieniam na `offsite` z zapasem na stare nazwy.

1. CO JEST, CZEGO BRAKUJE
Już częściowo zrobione w repo (więcej niż zakłada zlecenie):
- Potok restic A (dysk, /backup/restic) -> B (zdalny) istnieje: backend/ops/backup/container/scripts/backup.sh:192-227 robi `restic copy` A->B (`init --from-repo --copy-chunker-params`), retencję i prune w niedzielę. B to dziś rclone/Google Drive (container/docker-compose.yml:26), uśpiony, bo brak secrets/rclone.conf (common.sh:86-97).
- Ocenę liczy API (backend/src/backup/host-manifest.ts:325-364): kopia zewnętrzna ok i do 26 h, restore_test ok i do 8 dni (kryterium z punktu 3 już jest), kody luk `offsite_*`. Front rysuje wiersz „Kopia poza urządzeniem (Google Drive)" (app/src/features/admin/console/BackupReadiness.tsx, backupReadinessText.ts:69). Istnieją status przebiegu `partial` i mail `copy_b_failed`.
- RUNBOOK-ODTWARZANIE.md (12 sekcji) ma sensowną kolejność, ale jest pisany pod Google Drive i bez czasów.
Brakuje (mój zakres):
- Backendu S3: `b_enabled` zna tylko `rclone:*`; restore-test.sh:59 wybiera B jako źródło wyłącznie po prefiksie `rclone:`; stub restica w testach też (backend/test/unit/container-backup.test.ts:93).
- Osobnej retencji: `retain()` (backup.sh:213-220) daje A i B te same 7/4/6.
- Poświadczeń S3 z pliku, `unlock` starych blokad zdalnych, limitu czasu (zawieszone wysyłanie trzyma run.lock: „Zrób kopię teraz" czeka, a nocna kopia o 01:00 zostałaby pominięta), limitu pasma, opisu blokady i lifecycle w magazynie.
- Ponowień i alarmu: nieudane dosłanie czeka 24 h; alarm.sh:15-23 liczy 26 h od kopii lokalnej, a host-alert.ts:60-74 wysyła mail tylko przy `stale`/nieudanym teście, więc brak kopii poza urządzeniem daje tylko lukę w panelu, bez maila.
- Istniejące zagrożenie: „Usuń" (requests.sh:41-49) kasuje migawkę także w B, a ochrona „ostatniej kopii" liczy tylko dysk: da się skasować jedyną migawkę poza urządzeniem.
- Nazwa `google_drive`: 116 wystąpień w 22 plikach (skrypty, API, openapi, front w 3 językach, testy, dokumenty); komunikaty mówią „brak rclone.conf".
- Uwaga: starszy mechanizm per klient (backend/src/backup/service.ts, S3_*, BACKUP_PASSPHRASE) to nie kopia DR. Jego danych dostępowych nie używać; osobny bucket i klucz.

2. PROPOZYCJA ROZWIĄZANIA
Dostawca. Koszt miesięczny netto dla repozytorium 20 / 100 / 500 GB (ceny z 5.10.2026):
- ZALECANY: OVHcloud Object Storage Standard, Warszawa (WAW), zapas Frankfurt: ok. 0,16 / 0,81 / 4,05 USD. Cena 0,0081 USD/GiB·mies. ze strony us.ovhcloud.com/public-cloud/prices, rozliczana godzinowo; ruch wchodzący, wychodzący i API bezpłatne (ovhcloud.com/pl). Wg wtórnego streszczenia strony UE ok. 7 EUR/TB (tabeli EUR nie udało mi się pobrać). Firma z UE, dane w Polsce; Object Lock, wersjonowanie i lifecycle opisane w docs.ovhcloud.com; klasa Standard bez minimum okresu.
- Zapas: Backblaze B2, region EU (Amsterdam): 0,14 / 0,70 / 3,48 USD (6,95 USD/TB od 1.5.2026, wcześniej 6; backblaze.com/cloud-storage/pricing i wpis z 17.3.2026). Egress 3x zmagazynowanych danych gratis, potem 0,01 USD/GB; bez minimów; Object Lock da się włączyć też na istniejącym buckecie. Firma z USA (szyfrogram, ale CLOUD Act), region wybiera się przy zakładaniu konta i nie da się go zmienić. Zmiana z OVH na B2 to tylko konfiguracja plus ponowne wysłanie.
- Odrzucony: Hetzner Object Storage: 6,49 EUR/mies. stałe niezależnie od rozmiaru (od 1.4.2026, wcześniej 4,99; w cenie 1 TB + 1 TB egressu), rzędu 10-50 razy drożej przy 20-100 GB, wyrównuje się dopiero ok. 1 TB. Liczby z sliplane.io i agentdeals.dev, bo strona Hetznera nie oddała cen mojemu narzędziu; nadwyżka to ok. 0,0087 EUR/TB·h (jedno ze źródeł błędnie podaje 8,70 EUR/TB·mies.). Do tego min. rozliczany obiekt 64 KB, klucze S3 per projekt, zgłoszone timeouty i incydenty (Cloudron wrzesień 2025, statusy 2026) i ten sam dostawca co planowana produkcja (HOSTING-RESEARCH.md radzi kopię u innego).
- Pułapki minimum: OVH Infrequent Access 30 dni + opłata za odczyt, Cold Archive 180 dni (nie używać); żaden z trzech nie ma minimum dla klasy podstawowej; Object Lock to w praktyce 14 dni płatnego minimum dla skasowanych paczek. Wasabi (90 dni) znam z pamięci, nie sprawdzałem.
- Rozmiar (założenia, niezmierzone): 10 instancji, Postgres mały, Mongo 5-100 MB/mies. na instancję (zależnie od devicestatus), vault do 500 MB na konto (AAPS_STORAGE_LIMIT_MB), stos i config ok. 100 MB, kompresja x2-4 na BSON. Repo poza urządzeniem po 12 mies.: 5-30 GB (bazowo 15), skrajnie 100 GB. JEDNA LICZBA OD WŁAŚCICIELA: ile GB zajmuje katalog `restic` na dysku zewnętrznym (`du -sh`); repo poza urządzeniem będzie ok. 1,0-1,5x większe.
- Egress na testy: pobranie części ostatniej migawki co tydzień + `check --read-data-subset=10%` to ok. 0,5-1,5x rozmiaru repo miesięcznie: OVH bez opłat, B2 w limicie 3x, Hetzner w 1 TB. Wysyłanie bezpłatne wszędzie, `copy` czyta A lokalnie.
Decyzje projektowe:
- restic natywny S3, rclone poza ścieżką danych (zostaje tylko dla Google Drive jako opcja). Jeden proces mniej, brak tokenu odświeżanego w trakcie; restic 0.19.1 już jest w obrazie, więc zero zmian Dockerfile i docker-compose.yml (08-kopie-zapasowe.sh zatrzymuje się przy różnicy w compose). Odrzucone: `rclone sync` katalogu repo (propaguje skasowanie, brak osobnego klucza), drugi `restic backup` do B (inne migawki, podwójny odczyt źródeł). Zostaje `copy`.
- Konfiguracja poza repo: secrets/offsite.env (bez sekretów: OFFSITE_REPO=s3:https://.../bucket/restic, OFFSITE_LABEL, region, KEEP_B_DAILY=30, KEEP_B_WEEKLY=0, KEEP_B_MONTHLY=12, OFFSITE_TIMEOUT_S, OFFSITE_LIMIT_UPLOAD_KIB) i secrets/offsite.aws (INI, 0600, przez AWS_SHARED_CREDENTIALS_FILE: restic to czyta, klucze nie trafiają do env ani argv; potwierdzić testem). offsite.env ma pierwszeństwo przed REPO_B/rclone.conf; hasło to to samo restic.pass. Walidacja: polityka B nie węższa niż A, bo `copy` wskrzesza migawki skasowane w B.
- Kolejność: 01:00 backup.sh bez zmian aż do migawki w A; w tym samym przebiegu pod run.lock: `unlock` B, `copy` A->B (`timeout -s INT`, opcjonalnie `--limit-upload`), retencja A (7/4/6), retencja B (`forget --keep-daily 30 --keep-monthly 12 --group-by host`). Prune B na niedzielę 03:30 (`offsite.sh prune`), żeby nie wchodzić w test 05:30. Dosłanie: `offsite.sh sync` co godzinę o :35 w godz. 2-23 (poza 00:15-01:40), idempotentne, run.lock nieblokująco. Odczyty B z `--no-lock` (inaczej każde `snapshots` zostawia obiekt blokady i wersję w buckecie).
- Awaria łącza: kopia lokalna nigdy nie zależy od B. Błąd daje `partial`, `components.offsite=error` z zachowanym `last_ok_utc`, licznik `failed_nights`, mail `copy_b_failed`; dosłanie ponawia się co godzinę, udane podnosi `partial` do `ok` dla tego przebiegu; po 26 h luka `offsite_stale` i nowy mail `no_offsite_26h`. Gdy padnie sam NAS albo łącze, alarm z NAS-a nie wyjdzie: pytanie 6.
- Blokada po stronie magazynu: bucket założony Z Object Lock (na OVH i Hetznerze nie da się włączyć później), domyślna retencja COMPLIANCE 14 dni; lifecycle: wygasanie wersji nieaktualnych po 15 dniach, usuwanie markerów skasowanych obiektów, porzucone multiparty po 7 dniach (bez tego bucket rośnie bez końca, a pliki locks/ zostawiają wersje); osobny projekt tylko na kopie; klucz NAS (zapis + kasowanie, bo tego wymaga restic) i osobny klucz tylko do odczytu dla maszyny testowej. Panel „Usuń" przestaje ruszać B (retencja sama go czyści).
- Szyfrowanie po stronie klienta robi restic (AES-256, to samo hasło co A), do tego TLS; dostawca widzi tylko szyfrogram.
Kształt danych (manifest wersja 1, tylko addytywnie; API czyta `offsite`, a gdy go brak, stare `google_drive`, więc stary kontener i stary skrypt hosta działają):
- `components.offsite {status: ok|error|disabled|never_run, last_ok_utc, detail}` zastępuje `components.google_drive`. last_ok_utc = koniec ostatniej synchronizacji, po której B ma najnowszą migawkę A; disabled = brak offsite.env i rclone.conf. Kolejność komponentów: postgres, mongo, config, local_disk, offsite, restore_test.
- `storage.offsite: ok|error|not_configured` i `backups[].targets.offsite: ok|missing|error` (te same wartości, nowa nazwa).
- Nowy opcjonalny obiekt `offsite {kind: s3|rclone, label, region, snapshots, last_attempt_utc, last_duration_s, failed_nights}`. label to krótki tekst z offsite.env (bez adresu i bucketu); failed_nights = ile nocnych przebiegów z rzędu skończyło się bez kopii poza urządzeniem (zeruje je udana synchronizacja). `last_run.status=partial` znaczy: dysk OK, kopia poza urządzeniem nie.
- Panel API: `components[].code=offsite`, `storage.offsite`, `targets[].name=offsite`, opcjonalne `offsite` w HostBackupPanel (null, gdy manifest go nie ma). Kody luk `offsite_*` bez zmian, teksty bez „rclone.conf". Wiersz: „Kopia poza urządzeniem" (bez „Google Drive"), pod nim magazyn z label, „30 dziennych + 12 miesięcznych", „musi być udana i nie starsza niż 26 h". Tańsza, ale brzydsza wersja: zostawić `google_drive` w kontrakcie i zmienić tylko etykiety (ok. 8 plików zamiast ok. 25; mylna nazwa zostaje).
STYKI Z plan-restore: (a) alarmy P9 niech czytają `disasterRecovery.missing[].code` w {offsite_failed, offsite_stale, offsite_never_run, offsite_not_configured} i `offsite.failed_nights >= 2`; (b) test odtworzenia ma brać B jako źródło (restore-test.sh:59 zmieni się na „B włączone"), a maszyna testowa musi mieć własne hasło restic i osobny klucz tylko do odczytu (`restic --no-lock`), nie czytać ich z NAS-a, bo inaczej nie dowodzi, że poza NAS-em cokolwiek leży; (c) repo leży pod prefiksem restic/, prefiks reports/ w tym samym buckecie zostaje wolny, gdyby wynik testu miał wracać przez bucket; (d) wspólne pliki, więc konflikty przy scalaniu: host-manifest.ts, openapi.yaml, types.ts, mockApi.ts, BackupReadiness*, container-backup.test.ts, common.sh, restore-test.sh; proponuję scalić najpierw mój krok K1 (kontrakt).
RUNBOOK (punkt 5). Luki obecnego: brak budżetu czasu i „karty awaryjnej"; brak przygotowania VPS i Dockera (jest tylko „Docker, 8 GB RAM"); §0, §2, §10 zakładają rclone/Google Drive (14 wystąpień), brak wariantu S3, klucza tylko do odczytu i drugiego egzemplarza hasła; §11 bez oczekiwanych wyników poleceń; brak kroków po odtworzeniu (ponowne usunięcie danych klientów skasowanych po dacie migawki, rotacja kluczy po włamaniu, kontener kopii na nowym hoście); zmienne `<klon>` i `/ścieżka/...` nie są zdefiniowane na początku; CI nie publikuje obrazów (tylko paczkę glucohost-staging-bundle), więc obrazy buduje się na miejscu.
- Układ: (0) karta awaryjna na jedną stronę i zmienne zdefiniowane raz; (1) VPS (min. 8 GB RAM, Ubuntu LTS, Docker z oficjalnego repozytorium, zapora); (2) obraz narzędzi i dostęp do B; (3) pliki ze snapshotu; (4) stos i ustawienia zależne od sprzętu; (5) bazy; (6) start i instancje; (7) sieć i DNS (TTL 300 ustawiony z wyprzedzeniem); (8) weryfikacja z oczekiwanymi wynikami; (9) po odtworzeniu; (10) scenariusze: przypadkowe skasowanie w magazynie (zdjęcie markerów wersji), utrata hasła (brak odzysku), awaria dostawcy magazynu. Każdy krok: czas, polecenie, oczekiwany wynik, co robić, gdy inaczej.
- Gdzie trzymać: menedżer haseł (hasło restic, konto magazynu z MFA i kodami odzyskiwania, klucz dostępu, ENCRYPTION_KEY, loginy DNS/Stripe/Resend/Telegram) plus drugi, papierowy egzemplarz hasła restic i ENCRYPTION_KEY u zaufanej osoby. Nigdy: NAS, dysk kopii, repozytorium, czat. Hasła i klucze są poza snapshotem celowo (wykluczone secrets i backup-ctl).
- Budżet czasu (min od startu): przygotowanie 0-5; VPS + Docker 5-15; budowa obrazów równolegle z krokami 2-3: 15-30; dostęp do B i lista migawek 20-22; restore plików 22-32; stos i ustawienia 32-37; bazy 37-47; start i `restore-instances` 47-52; sieć i DNS 52-58; weryfikacja 58-60. Założenia: do 20 GB do pobrania, łącze VPS 500 Mbit/s lub więcej, budowa obrazów ok. 10 min (stąd równolegle); do potwierdzenia próbą generalną na jednorazowym VPS. Runbook i test odtworzenia mają używać tych samych poleceń (restore.sh).

3. PLIKI (względne do wt-int)
Nowe:
- backend/ops/backup/container/scripts/offsite.sh: `sync` (co godzinę), `prune` (niedziela), `check` (łącze i poświadczenia), `selftest` (próba zgodności z dostawcą w osobnym prefiksie bucketu).
- backend/ops/backup/container/secrets.example/offsite.env.example i offsite.aws.example: szablony bez sekretów (trzy przykłady dostawców w komentarzach).
- backend/test/helpers/backup-container.ts (atrapy i układ katalogów wyciągnięte z istniejącego testu) i backend/test/unit/container-offsite.test.ts.
Zmieniane:
- Kontener (backend/ops/backup/container/scripts/): common.sh (`rb`, `b_enabled`, ładowanie offsite.*, KEEP_B_*, szkielet manifestu; `refresh_manifest` nie nadpisuje targets.offsite błędem przy chwilowym braku łącza), backup.sh (kroki 6-8, licznik failed_nights), requests.sh („Usuń" nie rusza B), alarm.sh (no_offsite_26h), crontab (godzinowe sync, niedzielny prune), entrypoint.sh (log wykrytego celu bez sekretów), restore-test.sh (tylko linia 59; plik plan-restore).
- Dokumenty i wdrożenie: container/README.md, backup.env.example, manifest.json, secrets.example/rclone.conf.example (oznaczony jako opcja), RUNBOOK-ODTWARZANIE.md (przebudowa), backend/deploy/release/08-kopie-zapasowe.sh (odczyt `offsite` z zapasem `google_drive`, znacznik scripts/offsite.sh), deploy/release/README.md, deploy/staging/README-STAGING.md, backend/CONTRACT-DIFF.md.
- API: backend/src/backup/host-manifest.ts (kody, mapStorage, mapTargets, nowe mapOffsite, odczyt offsite lub google_drive, teksty luk), host-requests.ts (`listHostBackups`: pole offsite), backend/openapi.yaml (schematy HostBackup*).
- Front: app/src/api/types.ts, app/src/api/mock/mockApi.ts, BackupReadiness.tsx, backupReadinessText.ts (PL/EN/DE), Backups.tsx (kafel „Miejsca", kolumna, tekst „Usuń").
- Testy istniejące do dostosowania: container-backup.test.ts, host-backup.test.ts, admin-host-backups.test.ts, host-backup-alert.test.ts, BackupReadiness.test.tsx.
- Bez zmian: Dockerfile, docker-compose.yml, glucohost-backup.sh (starszy skrypt hosta; nadal czytelny przez zapas `google_drive`).

4. SCHEMAT
- Brak zmian schematu bazy i brak migracji (ostatnia to 036_onboarding.sql; w numeracji brakuje 034, inne agenty mogą dodać 037+; ten plan niczego nie dodaje). Zmienia się kontrakt HTTP (openapi.yaml: rename z zapasem + opcjonalne `offsite`) i manifest (addytywnie). Rollback: kontener 08-kopie-zapasowe.sh MODE=rollback, API skrypt 09; stare manifesty nadal przechodzą Ajv (additionalProperties: true).

5. TESTY
- Kontener (atrapy restica jak w container-backup.test.ts): B jako `s3:`; flagi retencji B `--keep-daily 30 --keep-monthly 12`, A bez zmian 7/4/6; klucze z offsite.aws nigdy w argv, env, logu ani manifeście (kanarek); błąd `copy`/timeout daje `partial`, components.offsite=error z zachowanym last_ok_utc, failed_nights rośnie tylko przy nocnych przebiegach i zeruje się po sukcesie; `offsite.sh sync` dosyła, gdy B nie ma najnowszej migawki, nic nie robi, gdy ma, pomija okno 00:15-01:40 i zajętą blokadę; `unlock` przed `copy`; „Usuń" nie woła `forget` na B; no_offsite_26h; offsite.env wygrywa z rclone.conf; brak obu = disabled.
- API: mapComponents/mapStorage/mapTargets czytają `offsite` i stare `google_drive`; assessDisasterRecovery z nowymi tekstami; panel przechodzi hostBackupPanelAccepts; GAP_CODES zgodne z kontraktem.
- Uruchomienie: backend przez Docker, np. `GHTEST_PREFIX=ghlocal-offsite SRC=<kopia git archive>/backend bash backend/ops/test/qnap-integration.sh test/unit/container-offsite.test.ts test/unit/container-backup.test.ts test/unit/host-backup.test.ts test/integration/admin-host-backups.test.ts`, na koniec `ALL=1`; front: `cd app && TZ=UTC npx vitest run src/features/admin/console`, `npx tsc -b --noEmit`, `npm run lint`.
- Ręcznie, jednorazowo u prawdziwego dostawcy: `offsite.sh check` i `selftest` (testem jednostkowym tego nie sprawdzę).

6. RYZYKA, CZEGO NIE ZROBIĘ, CO SPRAWDZIĆ NA PRODUKCJI
- Zgodność restic z OVH (Object Lock, lifecycle, sumy kontrolne) jest nieprzetestowana: zakaz łączenia się z dostawcami. Stąd `selftest` i B2 jako zapas.
- RODO art. 9: 12 miesięcznych migawek trzyma dane usuniętego klienta do ok. 13 miesięcy plus 14 dni blokady. Potrzebne: wpis w polityce prywatności, DPA z dostawcą magazynu i krok „ponownie usuń konta skasowane po dacie migawki" po każdym odtworzeniu.
- Utrata hasła restic = utrata wszystkich kopii, bez odzysku. Klucze S3 i hasło muszą leżeć na NAS-ie, więc włamanie na NAS pozwala czytać kopie; Object Lock chroni przed skasowaniem, nie przed odczytem.
- Pierwsze wysłanie trzyma run.lock (czas ok. GB x 8 / Mbit/s; 20 GB przy 20 Mbit/s to ok. 2,2 h): robić w dzień, nie w 00:50-01:30, bo nocna kopia zostałaby pominięta.
- Wymiana kontenera (krok 08) tylko za osobną zgodą i poza oknem 00:50-01:30; compose nie zmieniam, żeby 08 się nie zatrzymał. Pamięć kontenera 768 MB wystarcza dla repo do ok. 100 GB; powyżej wymaga zmiany compose.
- Zmiana zachowania do zatwierdzenia: „Usuń" nie kasuje w B.
- Świadomie nie robię: drugiego celu (Google Drive obok S3), weryfikacji Object Lock w panelu, zmiany formatu ani kasowania istniejących kopii, zmiany hasła restic, ruszania glucohost-backup.sh.
- Na produkcji ręcznie: bucket z Object Lock i lifecycle, dwa klucze, wpis offsite.* do secrets/, `offsite.sh check` i `selftest`, pierwsze `sync` w dzień, odczyt `restic snapshots` z drugiej maszyny hasłem z menedżera, kontrola panelu (wiersz ok) i rachunku po tygodniu.

7. PYTANIA DO WŁAŚCICIELA
1. Dostawca: OVH Warszawa (zapas B2 EU)? Podaj jedną liczbę: ile GB zajmuje katalog `restic` na dysku zewnętrznym (`du -sh`). Rekomendacja: OVH, konto i projekt wyłącznie na kopie.
2. Tryb blokady: COMPLIANCE 14 dni czy GOVERNANCE? Rekomendacja: COMPLIANCE (GOVERNANCE chroni przed pomyłką, ale nie przed kluczem skradzionym z NAS-a; COMPLIANCE nie da się skrócić, ale przy 14 dniach koszt pomyłki to grosze).
3. RODO: akceptujesz, że 12 miesięcznych migawek trzyma dane usuniętych klientów do ok. 13 miesięcy? Rekomendacja: tak, z wpisem do polityki prywatności i krokiem ponownego usunięcia po odtworzeniu (alternatywa: 6 miesięcznych).
4. Poświadczenia: kto zakłada bucket (z Object Lock od razu, później się nie da) i dwa klucze (zapis, tylko odczyt)? Rekomendacja: Ty, nam nie podawaj żadnych wartości. Gdzie leży hasło restic? Rekomendacja: menedżer haseł plus papierowy egzemplarz u zaufanej osoby.
5. Okna: kiedy wymieniamy kontener (krok 08) i robimy pierwsze wysłanie? Rekomendacja: dzień roboczy 10:00-15:00, z limitem pasma, jeśli łącze obsługuje klientów.
6. Alarm spoza NAS-a (np. healthchecks.io: ping po udanej kopii, mail przy braku; w secrets/ tylko URL; nowa zależność zewnętrzna)? Rekomendacja: tak, bo gdy padnie NAS lub łącze, żaden alarm z NAS-a nie wyjdzie.

8. KROKI IMPLEMENTACJI
- K0 (człowiek, równolegle, bez kodu): konto, bucket z Object Lock + lifecycle, dwa klucze, hasło w menedżerze. Blokuje tylko K4.
- K1 agent „offsite-contract": rename + `offsite` w API, openapi, froncie i testach z zapasem na `google_drive`; wdrażany pierwszy (skrypty 05/07), bezpieczny w obie strony. Scalić jako pierwszy, żeby plan-restore budował na nowych nazwach.
- K2 agent „offsite-container": wyciągnięcie atrap testów do test/helpers/backup-container.ts (uzgodnić z plan-restore, kto pierwszy), common.sh, backup.sh, offsite.sh, requests.sh, alarm.sh, crontab, entrypoint.sh, szablony, 08-kopie-zapasowe.sh, README i testy. Zależy od K1 tylko nazwami; scalić po K1.
- K3 agent „runbook": przebudowa RUNBOOK-ODTWARZANIE.md i sekcja konfiguracji kopii poza urządzeniem; po K2 (polecenia muszą się zgadzać), z kontrolą krzyżową poleceń z testem plan-restore.
- K4 (człowiek + agent backup-step, za zgodą): API i front (05/07), potem krok 08 poza oknem, `offsite.sh check`/`selftest`, pierwsze `sync` w dzień, kontrola panelu.
- K5 (człowiek): próba generalna runbooka na jednorazowym VPS z pomiarem 60 min i test odtworzenia z plan-restore na innej maszynie; dopiero to daje „Gotowe do odtworzenia".
- Kolejność scalania: K1, potem kroki plan-restore na nowym kontrakcie, K2, K3.

Źródła (pobrane 5.10.2026): hetzner.com/storage/object-storage, docs.hetzner.com/storage/object-storage (overview, Object Lock: Retention, restic), sliplane.io/blog/hetzner-object-storage-alternatives i agentdeals.dev/hetzner-pricing-2026 (liczby Hetznera); backblaze.com/cloud-storage/pricing, backblaze.com/blog/backblaze-pricing-and-product-updates (17.3.2026), backblaze.com/docs (regiony, Object Lock); us.ovhcloud.com/public-cloud/prices, ovhcloud.com/pl/public-cloud/object-storage, docs.ovhcloud.com (s3-location, s3-managing-object-lock, s3-limitations); restic.readthedocs.io (copy, forget, S3, scripting), CHANGELOG restica (0.19.0 z 9.6.2026). Kursu EUR/USD nie sprawdzałem.

---

### [2/18] 2026-10-05T06:29:42.688Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Raport plan-offsite (punkty 1, 2, 5). Tylko odczyt, niczego nie zmieniłem ani nie zapisałem. Stan na 5.10.2026. Ścieżki są względne do `scratchpad/wt-int` (main 798d527). Ceny pobrałem dziś z sieci. Co potwierdziłem tylko ze źródeł wtórnych, zaznaczam. Pełny raport wysłałem też na skrzynkę team-lead.

W skrócie: restic natywny S3 (bez rclone) do OVHcloud Warszawa, ok. 0,2-4 USD/mies. Object Lock w trybie COMPLIANCE na 14 dni. Bez zmian `Dockerfile` i `docker-compose.yml`, więc krok 08 przejdzie. Nazwę `google_drive` w kontrakcie zamieniam na `offsite`, z zapasem na stare nazwy.

## 1. Co jest, czego brakuje

Już zrobione w repo (więcej niż zakłada zlecenie):
- Potok restic A (dysk) -> B (zdalny) istnieje. `backend/ops/backup/container/scripts/backup.sh:192-227` robi `restic copy`, retencję i prune w niedzielę. B to dziś rclone/Google Drive (`container/docker-compose.yml:26`), uśpiony, bo brak `secrets/rclone.conf` (`common.sh:86-97`).
- Ocenę liczy API (`backend/src/backup/host-manifest.ts:325-364`): kopia zewnętrzna ok i do 26 h, `restore_test` ok i do 8 dni, kody luk `offsite_*`. Kryterium 8 dni z punktu 3 już jest. Front rysuje wiersz „Kopia poza urządzeniem (Google Drive)" (`BackupReadiness.tsx`, `backupReadinessText.ts:69`). Są też status `partial` i mail `copy_b_failed`.
- `RUNBOOK-ODTWARZANIE.md` (12 sekcji) ma sensowną kolejność, ale jest pisany pod Google Drive i bez czasów.

Brakuje:
- Backendu S3. `b_enabled` zna tylko `rclone:*`, a `restore-test.sh:59` wybiera B jako źródło wyłącznie po prefiksie `rclone:`. Stub restica w testach też (`container-backup.test.ts:93`).
- Osobnej retencji dla B. `retain()` (`backup.sh:213-220`) daje A i B te same 7/4/6.
- Poświadczeń S3 z pliku, `unlock` starych blokad zdalnych, limitu czasu i limitu pasma. Zawieszone wysyłanie trzyma `run.lock`: „Zrób kopię teraz" czeka, a nocna kopia o 01:00 zostałaby pominięta.
- Ponowień i alarmu. Nieudane dosłanie czeka 24 h. `alarm.sh:15-23` liczy 26 h od kopii lokalnej, a `host-alert.ts:60-74` wysyła mail tylko przy `stale` lub nieudanym teście. Brak kopii poza urządzeniem daje więc tylko lukę w panelu, bez maila.
- Istniejące zagrożenie: „Usuń" (`requests.sh:41-49`) kasuje migawkę także w B, a ochrona „ostatniej kopii" liczy tylko dysk. Da się skasować jedyną migawkę poza urządzeniem.
- Nazwa `google_drive` ma 116 wystąpień w 22 plikach. Komunikaty mówią „brak rclone.conf".
- Starszy mechanizm per klient (`backend/src/backup/service.ts`, `S3_*`) to nie kopia DR. Jego danych dostępowych nie używać.

## 2. Propozycja

**Dostawca.** Koszt miesięczny netto dla repozytorium 20 / 100 / 500 GB:
- **Zalecany: OVHcloud Object Storage Standard, Warszawa.** Ok. 0,16 / 0,81 / 4,05 USD. Cena 0,0081 USD/GiB·mies. z us.ovhcloud.com/public-cloud/prices, rozliczana godzinowo, ruch i API bezpłatne. Wg wtórnego streszczenia strony UE ok. 7 EUR/TB; tabeli w EUR nie udało mi się pobrać. Firma z UE, dane w Polsce, Object Lock i lifecycle opisane w dokumentacji, klasa Standard bez minimum okresu.
- **Zapas: Backblaze B2, region EU (Amsterdam).** 0,14 / 0,70 / 3,48 USD (6,95 USD/TB od 1.5.2026, wcześniej 6). Egress 3x zmagazynowanych danych gratis, potem 0,01 USD/GB, bez minimów. Firma z USA, a region wybiera się przy zakładaniu konta i nie da się go zmienić. Przejście z OVH na B2 to sama konfiguracja plus ponowne wysłanie.
- **Odrzucony: Hetzner Object Storage.** 6,49 EUR/mies. stałe (od 1.4.2026, wcześniej 4,99), rzędu 10-50 razy drożej przy 20-100 GB. Liczby z sliplane.io i agentdeals.dev, bo strona Hetznera nie oddała cen mojemu narzędziu. Do tego zgłoszone timeouty i incydenty w 2025-26 oraz ten sam dostawca co planowana produkcja, a `HOSTING-RESEARCH.md` radzi kopię u innego.
- Pułapki minimum: OVH Infrequent Access ma 30 dni i opłatę za odczyt, Cold Archive 180 dni (nie używać). Żaden z trzech nie ma minimum dla klasy podstawowej. Object Lock to w praktyce 14 dni pł
[result truncated — ask the agent for the rest via SendMessage]

---

### [3/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 1/6: styk z plan-restore

Część 1/6 raportu plan-offsite: odpowiedzi dla plan-restore i kształt danych (tylko odczyt, nic nie zmieniłem; stan 5.10.2026; ścieżki względne do drzewa wt-int, main 798d527). Te 6 części zastępuje mój wcześniejszy długi raport (zmiany: `runs[]` zamiast `failed_nights`, osobny bucket raportów, okno prune).

W skrócie: restic natywny S3 do OVHcloud Warszawa (zapas B2 EU), bez zmian Dockerfile i docker-compose.yml (krok 08 przejdzie); komponent `google_drive` zastępuje `offsite`.

(1) KOD KOMPONENTU. Nowy kod `offsite` zastępuje `google_drive` w trzech miejscach: `components.offsite`, `storage.offsite` (ok|error|not_configured), `backups[].targets.offsite` (ok|missing|error). API czyta `offsite`, a gdy go brak, stare `google_drive` (stary kontener i stary skrypt hosta działają). Kolejność w panelu bez zmian: postgres, mongo, config, local_disk, offsite, restore_test. Do scalenia mojego K1 piszcie odczyt `offsite ?? google_drive`. Tańsza alternatywa: zostawić `google_drive` i zmienić tylko etykiety (ok. 8 plików zamiast ok. 25, mylna nazwa zostaje); rekomenduję `offsite`.
`components.offsite.last_ok_utc` = koniec ostatniego w pełni udanego `copy` A->B (B ma najnowszą migawkę A). Błąd `forget`/`prune` B go nie cofa i nie daje `error`: to ostrzeżenie `offsite.retention: error`. Błąd `copy` zachowuje poprzednie `last_ok_utc` (jak dziś `component_set`).
Nowy opcjonalny obiekt `offsite` (manifest i HostBackupPanel): {kind: s3|rclone, label, region, snapshots, last_attempt_utc, last_duration_s, retention: ok|error}.

(2) `runs[]`. Zgoda, piszę w `backup.sh`: przy sukcesie, w `fail()` i dodatkowo w `heal_stale_running`. Wpis: {kind: daily|weekly|monthly|manual|unknown, started_utc, finished_utc, status: ok|partial|error, offsite: ok|error|disabled}, najnowszy na końcu, `.[-14:]`. W `fail()` offsite = disabled, gdy B wyłączone, inaczej error (nie dotarło). Dosłanie (`offsite.sh sync`) nie zmienia `runs[]`: wpis opisuje noc. Alarm „2 noce partial" = dwa ostatnie wpisy z kind != manual mają status partial. Mój licznik `failed_nights` odpada. Schemat `runs[]` w `openapi.yaml` i mapowanie w API dodajecie wy (konsument); ja tylko piszę manifest.

(3) WSPÓŁRZĘDNE REPO DLA TESTU. `RESTIC_REPOSITORY` = `OFFSITE_REPO` z `secrets/offsite.env`, format `s3:https://<endpoint>/<bucket>/restic`; typ backendu `s3` (`offsite.kind`; rclone tylko dla Google Drive); host tag `glucohost-backup` (`HOSTTAG`, `common.sh:28`), czyli `restic snapshots --host glucohost-backup`; hasło `restic.pass`; region `OFFSITE_REGION`; ścieżki w migawce jak w runbooku (`/ctl/work/staging`, `/src/gh`, `/src/vault`).
KLUCZE (zakłada człowiek, K0): bucket `restic` (Object Lock): `restic-rw` (NAS, zapis i kasowanie) i `restic-ro` (maszyna testowa, odczyt; restic z `--no-lock`). Osobny bucket `reports` (bez Object Lock): `reports-w` (maszyna testowa) i `reports-r` (NAS). NAS: `offsite.env` (`OFFSITE_REPO`, `OFFSITE_REGION`, `OFFSITE_LABEL`, `OFFSITE_REPORTS_URL`) i `offsite.aws` (INI 0600, profile `restic-rw`, `reports-r`). Maszyna testowa: własny INI (`restic-ro`, `reports-w`) i hasło restic spoza NAS-a. Odczyt raportów w kontenerze: rclone (już w obrazie) z `shared_credentials_file` i `profile` (do potwierdzenia testem). Klucze per bucket: B2 potwierdzone; OVH przez polityki użytkownika S3 niepotwierdzone; Hetzner per projekt (potwierdzone).
OKNO PRUNE. Prune B tylko w niedzielę 03:30 z limitem 90 min (koniec najpóźniej ok. 05:00); `forget` B tylko w nocnym przebiegu `scheduled` (nie w ręcznym); godzinowe `sync` robi wyłącznie `copy` (blokada niewyłączna). Nic wyłącznego nie biegnie ok. 08:00 PL; uzgodnijcie dzień testu.
`restore-test.sh:59`: warunek `rclone:*` -> „B włączone" (`b_enabled` obejmie `s3:*`). Przepisujecie ten plik, więc zmieńcie linię u siebie; ja dostarczam `b_enabled` i `rb()` (dodaje poświadczenia i `--no-lock` przy odczytach).
PLIKI WSPÓLNE I KOLEJNOŚĆ. K1 (mój kontrakt: rename + obiekt `offsite`) scalamy pierwszy; potem wasze kroki API/front (`runs[]`, alarmy P9, `last_restore_test`); K2 (kontener: `common.sh`, `backup.sh`, `offsite.sh`, `requests.sh`, `alarm.sh`, `crontab`) niezależnie, bo tylko pisze manifest. Konflikty: `host-manifest.ts`, `openapi.yaml`, `types.ts`, `mockApi.ts`, `BackupReadiness*`, `container-backup.test.ts` (ja wyciągam helpery do `test/helpers/backup-container.ts` jako pierwszy mały PR), `restore-test.sh`.

---

### [4/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 2/6: co jest, czego brakuje

Część 2/6 raportu plan-offsite: 1. Co już jest i czego brakuje (ścieżki względne do wt-int).

Już jest (częściowo zrobione w repo):
- Potok restic A (dysk) -> B (zdalny): backend/ops/backup/container/scripts/backup.sh:192-227 robi `restic copy` (`init --from-repo --copy-chunker-params`), retencję i prune w niedzielę. B to dziś rclone/Google Drive (container/docker-compose.yml:26), uśpiony bez secrets/rclone.conf (common.sh:86-97).
- Ocena w API (backend/src/backup/host-manifest.ts:325-364): kopia zewnętrzna ok i do 26 h, restore_test ok i do 8 dni (kryterium z punktu 3 już jest), kody luk `offsite_*`. Front: wiersz „Kopia poza urządzeniem (Google Drive)" (app/src/features/admin/console/BackupReadiness.tsx, backupReadinessText.ts:69). Są też status `partial` i mail `copy_b_failed`.
- RUNBOOK-ODTWARZANIE.md (12 sekcji): dobra kolejność, ale pisany pod Google Drive i bez czasów.

Brakuje:
- Backendu S3: `b_enabled` zna tylko `rclone:*`; restore-test.sh:59 wybiera B po prefiksie `rclone:`; stub restica w testach też (backend/test/unit/container-backup.test.ts:93).
- Osobnej retencji B: `retain()` (backup.sh:213-220) daje A i B te same 7/4/6.
- Poświadczeń S3 z pliku, `unlock` zdalnych blokad, limitu czasu i pasma. Zawieszone wysyłanie trzyma run.lock: „Zrób kopię teraz" czeka, a nocna kopia o 01:00 zostałaby pominięta.
- Ponowień i maila: nieudane dosłanie czeka 24 h; alarm.sh:15-23 liczy 26 h od kopii lokalnej, a host-alert.ts:60-74 reaguje na `stale`/nieudany test, nie na brak kopii poza urządzeniem (jest tylko luka w panelu).
- Zagrożenie istniejące: „Usuń" (requests.sh:41-49) kasuje migawkę także w B, a ochrona „ostatniej kopii" liczy tylko dysk: da się skasować jedyną migawkę poza urządzeniem.
- Nazwa `google_drive`: 116 wystąpień w 22 plikach (skrypty, API, openapi, front w 3 językach, testy, dokumenty); komunikaty mówią „brak rclone.conf".
- Starszy mechanizm per klient (backend/src/backup/service.ts, S3_*, BACKUP_PASSPHRASE) to nie kopia DR; jego danych dostępowych nie używać, osobny bucket i klucz.

---

### [5/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 3/6: dostawca i koszt

Część 3/6 raportu plan-offsite: 2a. Dostawca i koszt (ceny z 5.10.2026; niepotwierdzone oznaczone, bez dalszego szukania).

Koszt miesięczny netto dla repozytorium 20 / 100 / 500 GB:
- ZALECANY: OVHcloud Object Storage Standard, Warszawa (WAW; zapas Frankfurt): ok. 0,16 / 0,81 / 4,05 USD. Potwierdzone: 0,0081 USD/GiB·mies. (us.ovhcloud.com/public-cloud/prices), rozliczanie godzinowe, ruch i API bezpłatne (ovhcloud.com/pl), klasa Standard bez minimum okresu, Object Lock i lifecycle opisane w docs.ovhcloud.com. NIEPOTWIERDZONE: cena w EUR (wtórnie ok. 6-8 EUR/TB; tabeli UE nie udało się pobrać).
- Zapas: Backblaze B2, region EU (Amsterdam): 0,14 / 0,70 / 3,48 USD. Potwierdzone: 6,95 USD/TB od 1.5.2026 (wcześniej 6; strona cennika i wpis z 17.3.2026), egress 3x zmagazynowanych danych gratis, potem 0,01 USD/GB, bez minimów; region wybiera się przy zakładaniu konta i nie da się go zmienić; firma z USA. Zmiana OVH->B2 to konfiguracja plus ponowne wysłanie.
- Odrzucony: Hetzner Object Storage: 6,49 EUR/mies. stałe (od 1.4.2026, wcześniej 4,99; potwierdzone tylko wtórnie), w cenie 1 TB + 1 TB egressu; rzędu 10-50 razy drożej przy 20-100 GB (wyrównuje się dopiero ok. 1 TB). NIEPOTWIERDZONE: nadwyżka za TB (źródła rozbieżne: ok. 6,3 albo 8,7 EUR/TB). Do tego zgłoszone timeouty 2025-26, klucze S3 per projekt, min. rozliczany obiekt 64 KB i ten sam dostawca co planowana produkcja (HOSTING-RESEARCH.md radzi kopię u innego).
- Pułapki minimum: OVH Infrequent Access 30 dni + opłata za odczyt i Cold Archive 180 dni (nie używać); Standard i B2 bez minimum; Object Lock to w praktyce 14 dni płatnego minimum dla skasowanych paczek (marginalne). Wasabi (90 dni) znam z pamięci, niesprawdzane.
- Rozmiar (założenie, NIEZMIERZONE): repo poza urządzeniem po 12 mies. 5-30 GB (bazowo 15), skrajnie 100 GB. Założenia: 10 instancji, Postgres mały, Mongo 5-100 MB/mies. na instancję (zależnie od devicestatus), vault do 500 MB na konto (AAPS_STORAGE_LIMIT_MB), stos i config ok. 100 MB, kompresja x2-4 na BSON.
- JEDNA LICZBA OD WŁAŚCICIELA: ile GB zajmuje katalog `restic` na dysku zewnętrznym (`du -sh`); repo poza urządzeniem będzie ok. 1,0-1,5x większe.
- Egress na testy: ok. 0,5-1,5x rozmiaru repo miesięcznie (część ostatniej migawki co tydzień + `check --read-data-subset=10%`): OVH bez opłat, B2 w limicie 3x, Hetzner w 1 TB. Wysyłanie bezpłatne wszędzie; `copy` czyta A lokalnie.
- Kursu EUR/USD nie sprawdzałem.

---

### [6/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 4/6: decyzje i runbook

Część 4/6 raportu plan-offsite: 2b. Decyzje projektowe i runbook (punkt 5).

Decyzje:
- restic natywny S3, rclone poza ścieżką danych (zostaje tylko dla Google Drive jako opcja). restic 0.19.1 już jest w obrazie, więc Dockerfile i docker-compose.yml bez zmian (08-kopie-zapasowe.sh zatrzymuje się przy różnicy w compose). Odrzucone: `rclone sync` repo (propaguje skasowanie), drugi `restic backup` do B (inne migawki, podwójny odczyt). Zostaje `copy`.
- Konfiguracja poza repo: secrets/offsite.env (bez sekretów: OFFSITE_REPO, OFFSITE_LABEL, OFFSITE_REGION, OFFSITE_REPORTS_URL, KEEP_B_DAILY=30, KEEP_B_WEEKLY=0, KEEP_B_MONTHLY=12, OFFSITE_TIMEOUT_S, OFFSITE_LIMIT_UPLOAD_KIB) i secrets/offsite.aws (INI 0600 przez AWS_SHARED_CREDENTIALS_FILE: klucze nie trafiają do env ani argv; do potwierdzenia testem). Pierwszeństwo przed REPO_B/rclone.conf. Polityka B nie może być węższa niż A, bo `copy` wskrzesza migawki skasowane w B.
- Kolejność: 01:00 backup.sh bez zmian aż do migawki w A; potem pod run.lock: `unlock` B, `copy` A->B (`timeout`, opcjonalnie `--limit-upload`), retencja A 7/4/6, w przebiegu nocnym `forget` B (`--keep-daily 30 --keep-monthly 12 --group-by host`). Prune B w niedzielę 03:30 (limit 90 min). Dosłanie `offsite.sh sync` co godzinę o :35 w godz. 2-23, poza 00:15-01:40, idempotentne, run.lock nieblokująco. Odczyty B z `--no-lock`. Wymiana kontenera i pierwsze wysłanie poza 00:50-01:30.
- Awaria łącza: kopia lokalna nigdy nie zależy od B. Błąd daje `partial`, `components.offsite=error` (zachowuje last_ok_utc), wpis w `runs[]`, mail `copy_b_failed`; ponowienia co godzinę; po 26 h luka `offsite_stale` i mail `no_offsite_26h`. Gdy padnie NAS lub łącze, alarm z NAS-a nie wyjdzie (pytanie 6).
- Blokada w magazynie: bucket od razu z Object Lock (na OVH i Hetznerze nie da się później), domyślna retencja COMPLIANCE 14 dni; lifecycle: wersje nieaktualne wygasają po 15 dniach, markery i porzucone multiparty po 7 dniach (bez tego bucket rośnie bez końca). Panel „Usuń" przestaje ruszać B (zmiana zachowania do zatwierdzenia). Szyfrowanie po stronie klienta robi restic (to samo hasło co A).

Runbook:
- Luki obecnego: brak czasów i karty awaryjnej; brak przygotowania VPS/Dockera; §0, §2, §10 pod rclone/Google Drive (14 wystąpień), brak wariantu S3, klucza tylko do odczytu i drugiego egzemplarza hasła; §11 bez oczekiwanych wyników; brak kroków po odtworzeniu (ponowne usunięcie kont skasowanych po dacie migawki, rotacja kluczy, kontener kopii na nowym hoście); zmienne `<klon>` i `/ścieżka/...` niezdefiniowane na początku; CI nie publikuje obrazów (buduje się na miejscu).
- Układ: (0) karta awaryjna na 1 stronę + zmienne; (1) VPS (min. 8 GB, Ubuntu LTS, Docker, zapora); (2) narzędzia i dostęp do B; (3) pliki ze snapshotu; (4) stos i ustawienia zależne od sprzętu; (5) bazy; (6) start i instancje; (7) sieć i DNS (TTL 300 z wyprzedzeniem); (8) weryfikacja z oczekiwanymi wynikami; (9) po odtworzeniu; (10) scenariusze: skasowanie w magazynie, utrata hasła, awaria dostawcy. Każdy krok: czas, polecenie, wynik, co gdy inaczej.
- Gdzie trzymać: menedżer haseł (hasło restic, konto magazynu z MFA i kodami, klucz dostępu, ENCRYPTION_KEY) plus papierowy egzemplarz hasła restic i ENCRYPTION_KEY u zaufanej osoby; nigdy NAS, dysk kopii, repo, czat (poza snapshotem celowo).
- Budżet (min od startu): przygotowanie 0-5; VPS+Docker 5-15; obrazy równolegle 15-30; dostęp do B 20-22; restore plików 22-32; stos 32-37; bazy 37-47; start i `restore-instances` 47-52; sieć/DNS 52-58; weryfikacja 58-60 (założenia: do 20 GB, łącze 500 Mbit/s; do potwierdzenia próbą generalną). Runbook i test odtworzenia mają używać tych samych poleceń (`restore.sh`).

---

### [7/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 5/6: pliki, schemat, testy, ryzyka

Część 5/6 raportu plan-offsite: 3. Pliki, 4. Schemat, 5. Testy, 6. Ryzyka.

3. PLIKI. Nowe: backend/ops/backup/container/scripts/offsite.sh (`sync`, `prune`, `check`, `selftest`); container/secrets.example/offsite.env.example i offsite.aws.example (szablony bez sekretów); backend/test/helpers/backup-container.ts (helpery wyciągnięte z istniejącego testu); backend/test/unit/container-offsite.test.ts.
Zmieniane: kontener scripts/: common.sh (`rb`, `b_enabled`, offsite.*, KEEP_B_*, szkielet manifestu), backup.sh (kroki 6-8, `runs[]`), requests.sh („Usuń" nie rusza B), alarm.sh (no_offsite_26h), crontab, entrypoint.sh; dokumenty: container/README.md, backup.env.example, manifest.json, RUNBOOK-ODTWARZANIE.md, backend/deploy/release/08-kopie-zapasowe.sh (odczyt `offsite ?? google_drive`), deploy/release/README.md, deploy/staging/README-STAGING.md, backend/CONTRACT-DIFF.md; API: backend/src/backup/host-manifest.ts, host-requests.ts, backend/openapi.yaml; front: app/src/api/types.ts, app/src/api/mock/mockApi.ts, BackupReadiness.tsx, backupReadinessText.ts (PL/EN/DE), Backups.tsx; testy: container-backup.test.ts, host-backup.test.ts, admin-host-backups.test.ts, host-backup-alert.test.ts, BackupReadiness.test.tsx. Bez zmian: Dockerfile, docker-compose.yml, glucohost-backup.sh (starszy skrypt hosta; nadal czytelny przez zapas `google_drive`).

4. SCHEMAT. Brak migracji (ostatnia 036_onboarding.sql; brakuje 034; inne agenty mogą dodać 037+). Zmienia się kontrakt HTTP (openapi.yaml: addytywnie plus rename z zapasem) i manifest (addytywnie; stare manifesty przechodzą Ajv). Rollback: kontener 08 w trybie rollback, API skrypt 09.

5. TESTY. Kontener (atrapy restica jak w container-backup.test.ts): B jako `s3:`; flagi retencji B 30/12, A 7/4/6; klucze z offsite.aws nigdy w argv, env, logu ani manifeście (kanarek); błąd `copy` lub timeout daje `partial` i offsite=error z zachowanym last_ok_utc; błąd samego `forget`/`prune` B nie cofa last_ok_utc; `runs[]` (14 sztuk, także w `fail()` i `heal_stale_running`); `sync` dosyła tylko przy braku migawki, pomija okno 00:15-01:40 i zajętą blokadę; `unlock` przed `copy`; „Usuń" nie woła `forget` na B; offsite.env wygrywa z rclone.conf. API: odczyt `offsite ?? google_drive`, `assessDisasterRecovery`, `hostBackupPanelAccepts`, `GAP_CODES`. Uruchomienie: backend przez Docker: `GHTEST_PREFIX=ghlocal-offsite SRC=<git archive>/backend bash backend/ops/test/qnap-integration.sh test/unit/container-offsite.test.ts test/unit/container-backup.test.ts test/unit/host-backup.test.ts test/integration/admin-host-backups.test.ts`, potem `ALL=1`; front: `cd app && TZ=UTC npx vitest run src/features/admin/console`, `npx tsc -b --noEmit`, `npm run lint`. Ręcznie u dostawcy: `offsite.sh check` i `selftest`.

6. RYZYKA, CZEGO NIE ZROBIĘ, CO SPRAWDZIĆ NA PRODUKCJI.
- Zgodność restic z OVH (Object Lock, lifecycle, sumy kontrolne) nieprzetestowana (zakaz łączenia z dostawcami): stąd `selftest` i B2 jako zapas.
- RODO art. 9: 12 miesięcznych migawek trzyma dane usuniętego klienta do ok. 13 miesięcy plus 14 dni blokady: potrzebne wpis w polityce prywatności, DPA z dostawcą i krok „ponownie usuń konta skasowane po dacie migawki" po odtworzeniu.
- Utrata hasła restic = utrata wszystkich kopii. Klucze i hasło leżą na NAS-ie, więc włamanie pozwala czytać kopie; Object Lock chroni przed skasowaniem, nie przed odczytem.
- Pierwsze wysłanie trzyma run.lock (czas ok. GB x 8 / Mbit/s; 20 GB przy 20 Mbit/s ok. 2,2 h): robić w dzień, nie w 00:50-01:30. Wymiana kontenera (08) tylko za osobną zgodą i poza oknem; compose bez zmian. Pamięć kontenera 768 MB wystarcza dla repo do ok. 100 GB.
- Nie robię: drugiego celu (Google Drive obok S3), weryfikacji Object Lock w panelu, zmiany formatu ani kasowania istniejących kopii, zmiany hasła restic, ruszania glucohost-backup.sh.
- Ręcznie na produkcji: buckety z Object Lock i lifecycle, klucze, offsite.* w secrets/, `offsite.sh check`/`selftest`, pierwsze `sync` w dzień, odczyt `restic snapshots` z drugiej maszyny hasłem z menedżera, kontrola panelu (wiersz ok) i rachunku po tygodniu.

---

### [8/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 6/6: pytania i kroki

Część 6/6 raportu plan-offsite: 7. Pytania do właściciela, 8. Kroki implementacji, źródła.

7. PYTANIA (z rekomendacjami):
1. Dostawca: OVH Warszawa (zapas B2 EU)? Podaj jedną liczbę: `du -sh` katalogu `restic` na dysku zewnętrznym. Rekomendacja: OVH, konto i projekt wyłącznie na kopie.
2. Blokada: COMPLIANCE 14 dni czy GOVERNANCE? Rekomendacja: COMPLIANCE (GOVERNANCE chroni przed pomyłką, ale nie przed kluczem skradzionym z NAS-a; przy 14 dniach koszt pomyłki to grosze).
3. RODO: akceptujesz, że 12 miesięcznych migawek trzyma dane usuniętych klientów do ok. 13 miesięcy? Rekomendacja: tak, z wpisem do polityki prywatności i krokiem ponownego usunięcia po odtworzeniu (alternatywa: 6 miesięcznych).
4. Kto zakłada buckety (z Object Lock od razu, później się nie da) i 4 klucze (`restic-rw`, `restic-ro`, `reports-w`, `reports-r`) i gdzie leży hasło restic? Rekomendacja: Ty; menedżer haseł plus papierowy egzemplarz u zaufanej osoby; nam nie podawaj żadnych wartości.
5. Okna: kiedy wymieniamy kontener (krok 08, wymaga Twojej zgody) i robimy pierwsze wysłanie? Rekomendacja: dzień roboczy 10:00-15:00, z limitem pasma; dzień testu odtworzenia uzgodnić z plan-restore (prune B w niedzielę 03:30).
6. Alarm spoza NAS-a (np. healthchecks.io: ping po udanej kopii, mail przy braku; w secrets/ tylko URL; nowa zależność zewnętrzna)? Rekomendacja: tak, bo gdy padnie NAS lub łącze, żaden alarm z NAS-a nie wyjdzie.

8. KROKI IMPLEMENTACJI:
- K0 (człowiek, równolegle, bez kodu): konto/projekt, bucket `restic` z Object Lock + lifecycle, bucket `reports`, 4 klucze, hasło w menedżerze. Blokuje tylko K4.
- K1 agent „offsite-contract": rename `offsite` + obiekt `offsite` w API, openapi, froncie i testach, z zapasem `google_drive`; wdrażany pierwszy (skrypty 05/07), bezpieczny w obie strony. Scalić jako pierwszy.
- K2 agent „offsite-container": helpery testów do test/helpers/backup-container.ts (pierwszy mały PR), common.sh, backup.sh (`runs[]`), offsite.sh, requests.sh, alarm.sh, crontab, entrypoint.sh, szablony, 08-kopie-zapasowe.sh, README i testy. Niezależny od API (tylko pisze manifest); scalić po K1.
- K3 agent „runbook": przebudowa RUNBOOK-ODTWARZANIE.md po K2 (polecenia muszą się zgadzać), z kontrolą krzyżową z testem plan-restore.
- K4 (człowiek + agent backup-step, za zgodą): API i front (05/07), potem krok 08 poza 00:50-01:30, `offsite.sh check`/`selftest`, pierwsze `sync` w dzień, kontrola panelu.
- K5 (człowiek): próba generalna runbooka na jednorazowym VPS z pomiarem 60 min i test odtworzenia z plan-restore na innej maszynie; dopiero to daje „Gotowe do odtworzenia".
- Kolejność scalania: K1, potem kroki API/front plan-restore (`runs[]`, alarmy P9, `last_restore_test`), K2, K3.

Źródła (5.10.2026): hetzner.com/storage/object-storage i docs.hetzner.com/storage/object-storage (funkcje, limity), sliplane.io i agentdeals.dev (ceny Hetznera wtórnie); backblaze.com/cloud-storage/pricing i wpis z 17.3.2026; us.ovhcloud.com/public-cloud/prices, ovhcloud.com/pl/public-cloud/object-storage, docs.ovhcloud.com (s3-location, s3-managing-object-lock, s3-limitations); restic.readthedocs.io (copy, forget, S3) i CHANGELOG 0.19.0 (9.6.2026).

---

### [9/18] 2026-10-05T06:35:32.523Z

[idle_notification od agenta; pole `result` = jego ostatnie podsumowanie]

Wysłałem raport w 6 częściach na skrzynkę team-lead (1/6 do 6/6). Zastępuje on mój wcześniejszy długi raport. Tylko odczyt, nic nie zmieniłem ani nie zapisałem.

Co zmieniło się po wymaganiach plan-restore:
- **Kod komponentu:** nowy `offsite` zastępuje `google_drive`, z zapasem na odczyt starej nazwy. `last_ok_utc` to koniec ostatniego w pełni udanego `copy`. Błąd samego `forget`/`prune` go nie cofa, tylko ustawia ostrzeżenie `offsite.retention: error`.
- **`runs[]`:** piszę je w `backup.sh` (przy sukcesie, w `fail()` i w `heal_stale_running`, do 14 wpisów). Mój licznik `failed_nights` odpada. Schemat `runs[]` w `openapi.yaml` i mapowanie w API dodaje plan-restore.
- **Współrzędne repo i klucze:** podałem je wprost. Do tego bucket `restic` z kluczami `restic-rw` (NAS) i `restic-ro` (maszyna testowa) oraz osobny bucket `reports` z kluczami `reports-w` (maszyna testowa) i `reports-r` (NAS). Maszyna testowa używa `--no-lock`.
- **Okno prune:** prune B tylko w niedzielę 03:30 z limitem 90 min, `forget` B tylko w nocnym przebiegu, godzinowe `sync` robi wyłącznie `copy`. Nic wyłącznego nie biegnie ok. 08:00 PL.
- **`restore-test.sh:59`:** warunek `rclone:*` zmienia się na „B włączone". Plan-restore przepisuje ten plik, więc zmienia tę linię u siebie.
- **Kolejność scalania:** K1 (mój kontrakt), potem ich kroki API/front, potem K2 (kontener) i K3 (runbook).

Ceny niepotwierdzone w źródle oznaczyłem w raporcie:
- **OVH:** cena w EUR (wtórnie ok. 6-8 EUR/TB). Potwierdzone jest 0,0081 USD/GiB·mies.
- **Hetzner:** nadwyżka za TB (źródła podają ok. 6,3 albo 8,7 EUR). Bazowe 6,49 EUR potwierdziłem tylko wtórnie.
- **Klucze OVH per bucket:** polityki użytkownika S3, niepotwierdzone.
- **Poza cenami:** rozmiar repo to założenie (5-30 GB). Obsługę `AWS_SHARED_CREDENTIALS_FILE` i odczyt raportów przez rclone trzeba potwierdzić testem.
- **Kurs EUR/USD:** nie sprawdzałem.

Czekam na „ok" właściciela. Pytania do niego (OVH i liczba GB, tryb blokady, RODO przy 12 miesięcznych, kto zakłada buckety i klucze, okna, alarm spoza NAS-a) są w części 6/6.

---

