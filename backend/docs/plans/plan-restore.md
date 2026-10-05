# plan-restore: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 9

---

## [1/9] 2026-10-05T06:21:17.629Z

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

## [2/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 1/7: 2(a)-2(c)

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

## [3/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 2/7: kształt danych, 2(d)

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

## [4/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 3/7: 2(e), 2(f), harmonogram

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

## [5/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 4/7: alarmy, reguły i dane

Plan-restore, część 4/7: alarmy w „Wymaga uwagi” (pkt 4 zadania): trzy warunki, skąd dane, jak liczyć „2 noce z rzędu”, gdzie w kodzie.

Zasada: reguły liczy serwer, front tylko tłumaczy (jak `disasterRecovery.missing`).
- Gdzie: nowa czysta funkcja `assessBackupAlerts` w `backend/src/backup/host-manifest.ts` obok `assessDisasterRecovery` (:325), wywołana w `listHostBackups` (`host-requests.ts:142`) jako `alerts[]` w `GET /v1/admin/backups`. Ta sama funkcja zasila mail w `host-alert.ts` i `mail-templates.ts:165`. Front: `useAttention` (`app/src/features/admin/console/Overview.tsx:13`) czyta `alerts[]` z kontekstu konsoli (nowe `backups` w `shared.tsx` i `AdminPage.tsx`), teksty w `consoleText.ts`; pigułka „N do sprawdzenia” (`AdminPage.tsx:233`) liczy je sama. 503 `backup_not_configured` = brak pozycji.
- (1) Brak udanej kopii poza urządzeniem > 26 h: z `components.<offsite>.last_ok_utc` (równo 26 h jeszcze nie; stała `STALE_AFTER_MS` już jest). Kody `offsite_not_configured`, `offsite_never_run`, `offsite_stale`.
- (2) Brak udanego testu > 8 dni: z `components.restore_test.last_ok_utc` (`RESTORE_TEST_MAX_AGE_MS`). Kody `restore_test_not_configured`, `_never_run`, `_stale`, plus `_failed` (ostatni test nieudany w klasie backup, access lub rebuild, także w oknie 8 dni).
- (3) „Częściowa 2 noce z rzędu” (`offsite_partial_streak`): z nowej tablicy `runs[]` w manifeście, wpis `{kind, started_utc, finished_utc, status ok|partial|error, offsite ok|error|disabled}`, do 14 sztuk, pisze ją `backup.sh` także w ścieżce `fail()`. Warunek: dwa najnowsze przebiegi zaplanowane (kind inny niż manual) mają `partial`, a odstęp między nimi to najwyżej 36 h; pierwszy ok zeruje; `offsite=disabled` się nie liczy.
- Odrzucone: liczenie z `targets` per snapshot. `restic copy` dociąga zaległe snapshoty (ślad znika), a `offsite_stale` i tak odpala po pierwszej nieudanej nocy, więc trzeci warunek byłby zawsze spóźnionym duplikatem.
- Najwyżej jedna pozycja na grupę (priorytet: not_configured > never_run > stale > partial), żeby nie liczyć jednego problemu dwa razy. W liście pozycje o kopiach idą na początek (maks. 3), bo `useAttention` ucina do 8. Czerwony dla braku offsite i nieudanego testu, bursztynowy dla „częściowej”.

---

## [6/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 5/7: relacja, teksty, styk z offsite

Plan-restore, część 5/7: relacja do istniejących alarmów, teksty PL/EN/DE i styk z plan-offsite.

- Istniejące zostają: karta „Gotowość odtworzenia” (`missing[]`); mail orchestratora dostaje nowe kody poza `*_not_configured` (żeby przed konfiguracją nie słać maili co dobę); `alarm.sh` bez zmian (nie dokładam drugiego maila). Proponuję czwarty warunek `backup_stale` (kopia na dysku starsza niż 26 h), dziś widoczny tylko na stronie Kopie.
- Teksty (tytuł / szczegół). PL: „Brak kopii poza urządzeniem” / „Ostatnia udana: {when} · ponad 26 h”; „Test odtworzenia za stary” / „Ostatni udany: {when} · wymagany co 8 dni”; „Kopia częściowa {n} noce z rzędu” / „Dysk działa, kopia poza urządzeniem nie” (2-4 „noce”, od 5 „nocy”). EN: „No off-device copy” / „Last successful: {when} · over 26 h”; „Restore test too old” / „Last passed: {when} · needed every 8 days”; „Partial backup {n} nights in a row” / „The disk copy works, the off-device copy does not”. DE: „Keine Kopie außerhalb des Geräts” / „Zuletzt erfolgreich: {when} · über 26 Std.”; „Wiederherstellungstest zu alt” / „Zuletzt bestanden: {when} · alle 8 Tage nötig”; „Teilsicherung {n} Nächte in Folge” / „Die Festplattenkopie läuft, die Kopie außerhalb des Geräts nicht”.
- Kafelek: „Test odtworzenia · OK · 5 paź · 14 min” (EN „Restore test · OK · 5 Oct · 14 min”, DE „Wiederherstellungstest · OK · 5. Okt. · 14 Min.”); ujednolicam „odtwarzania” na „odtworzenia”. Dziś `att` w DE jest po angielsku; nowe pozycje tłumaczę.

Styk z plan-offsite, czego potrzebuję:
- Komponent offsite zostaje pod kodem `google_drive` albo dostanę nowy kod. `last_ok_utc` = czas ostatniej w pełni udanej kopii poza urządzeniem (błąd samego forget lub prune go nie cofa i nie ustawia `error`).
- `runs[]` jak w części 4 (to ich plik `backup.sh`, więc w ich kroku). `targets.<offsite>` per snapshot bez zmian.
- Współrzędne repo dla testu (`RESTIC_REPOSITORY`, typ backendu, host tag), klucz tylko do odczytu repo, osobny bucket raportów z dwoma kluczami (zapis dla VPS, odczyt dla NAS; B2 i Hetzner to umieją), okno prune poza 8:00 oraz uogólnienie warunku `rclone:*` w `restore-test.sh:59`.

---

## [7/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 6/7: pliki, schemat, testy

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

## [8/9] 2026-10-05T06:25:08.022Z | Raport plan-restore, część 7/7: ryzyka, pytania, kroki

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

## [9/9] 2026-10-05T06:25:46.151Z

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

