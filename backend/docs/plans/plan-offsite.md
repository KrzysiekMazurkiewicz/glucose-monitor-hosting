# plan-offsite: wszystkie otrzymane wiadomosci (pelna tresc, kolejnosc chronologiczna)

Zrodlo: zapis rozmowy sesji d0df3691 (JSONL), wiadomosci typu `teammate-message`. Kolejne wiadomosci tego samego agenta (czesc 1/N, 2/N, korekty, aktualizacje, idle) sa polaczone tutaj bez skracania; pozniejsze korekty maja pierwszenstwo przed wczesniejszymi czesciami planu.

Liczba wiadomosci: 18

---

## [1/18] 2026-10-05T06:27:18.194Z | Raport plan-offsite: kopia poza urządzeniem i runbook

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

## [2/18] 2026-10-05T06:29:42.688Z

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

## [3/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 1/6: styk z plan-restore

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

## [4/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 2/6: co jest, czego brakuje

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

## [5/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 3/6: dostawca i koszt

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

## [6/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 4/6: decyzje i runbook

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

## [7/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 5/6: pliki, schemat, testy, ryzyka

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

## [8/18] 2026-10-05T06:32:52.823Z | Raport plan-offsite, część 6/6: pytania i kroki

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

## [9/18] 2026-10-05T06:35:32.523Z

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

## [13/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 4/7: drill bez VPS

Część 4/7 planu P11-GD: drill bez VPS (K3).

GDZIE: OSOBNY kontener `glucohost-drill` (bez dysku kopii, bez restic.pass, bez sieci stosu, bez docker.sock). Powód: wymaga mongod i Node (zmiana Dockerfile kontenera kopii zatrzymałaby krok 08), a „czyta tylko Drive" dowodzi konstrukcją, nie dyscypliną skryptu. Nowe: `container/Dockerfile.drill` (baza i piny jak w Dockerfile kopii; mongod 7.0.43 = wersja Mongo stosu wg compose stagingu; Node z obrazu node przypiętego digestem; SHA-256 sprawdza sha256sum -c), `docker-compose.drill.yml` (projekt `glucohost-drill`), `scripts/restore-drill-local.sh`, `scripts/drill-verify.mjs` (ok. 40 linii, tylko node:crypto; odszyfrowanie AES-256-GCM `v1:iv:tag:ct` z AAD; klucz z odtworzonego .env, nigdy argv ani log), `crontab.drill`, `entrypoint.drill.sh`, `healthcheck.drill.sh`, `backend/deploy/release/10-drill.sh` (wzór: 08; deploy/verify/rollback, poza oknem 00:50-01:30).

IZOLACJA: z secrets/ tylko pliki read-only `restic.drill.pass` (wpisane RĘCZNIE z menedżera; wzoru w repo celowo brak), `rclone.conf`, `hc.drill.url`; `state/` rw (manifest przez flock manifest.lock). tmpfs `/drill` 2048m (cache restica, robocza kopia rclone.conf, PGDATA, dbpath mongod, logi, odtworzone pliki). Fail closed: `stat -f -c %T /drill` musi dać tmpfs, inaczej `inconclusive/tmpfs_required` i zero zapisów; odmowa też gdy istnieje `/backup`. mem_limit 2560m, cpus 1.5, nice, `timeout -k 120 3600`, trap sprząta po błędzie i SIGTERM. Logi Dockera tylko fazy, czasy, liczby (nazwa bazy Mongo zawiera subdomenę: nigdy do logu ani manifestu).

ALGORYTM: bramka (tmpfs, pliki, MemAvailable) -> `restic --no-lock snapshots --host glucohost-backup` z B (kod 12 = password_wrong; brak migawek = no_snapshot) -> ostatnia migawka, szacunek rozmiaru z `restic ls --long` (powyżej 2048 MB = inconclusive/too_large) -> restore tylko postgres.dump, pg_row_counts.tsv, config/** i vault z `--exclude '*.apk'` (semantyka --include z <id>:/podkatalog niepotwierdzona, sprawdzić na prawdziwym resticu) -> tymczasowy Postgres w tmpfs, `pg_restore --exit-on-error`, liczności vs pg_row_counts.tsv -> losowa DZIAŁAJĄCA instancja z rotacją (bez powtórek z 8 ostatnich, stan w `state/drill-picked`, instance_ref = sha256(id)[0:8]) -> mongod 127.0.0.1 (cache 0,25 GB), mongorestore, 10 najnowszych `entries` po date (drukowane tylko liczby, nigdy wartości glikemii; pusta kolekcja = następna instancja, do 3 prób) -> odszyfrowanie TOTP adminów i hasła Mongo wybranej instancji odtworzonym ENCRYPTION_KEY (zły klucz dla wszystkich kandydatów = decrypt_failed).

KLASY: `failed` tylko przy dowodzie złej kopii (password_wrong, no_snapshot, restore_error, pg_restore_error, count_mismatch, config_incomplete, decrypt_failed, mongo_restore_error, mongo_read_failed). `inconclusive` = nie dało się sprawdzić (auth_expired, drive_unreachable, tmpfs_required, too_large, resource, timeout, not_configured, no_running_instance, mongo_empty, tool_error, interrupted); wątpliwość = inconclusive. Zapis: ok -> `last_restore_test` + components.restore_test ok + `hc_ping drill` (check: 7 dni + 1 dzień); failed -> `last_restore_test` + components error (zachowuje last_ok), bez pingu (bez /fail, YAGNI); inconclusive -> tylko `drills[]`. Dwa inconclusive z rzędu = alert bursztynowy.

HARMONOGRAM: codziennie 06:00 (Europe/Warsaw) `restore-drill-local.sh --if-due` (biegnie, gdy ostatni rozstrzygający wynik starszy niż 6 dni; po inconclusive ponawia nazajutrz, więc chwilowa awaria nie robi luki dłuższej niż 8 dni). Poza oknem 00:50-01:30 i po prune B; czyta `--no-lock`, więc nie bierze run.lock. Obciążenie niepotwierdzone: 1-2 rdzenie przez 5-20 min, RAM do ok. 2,5 GB, pobranie z Drive 0,2-2 GB, zapis na dysk NAS-a ok. 0.

RYZYKA: pamięć NAS (nieznana), obraz +200-300 MB i internet przy budowie na NAS-ie, wersja mongod musi iść za Mongo stosu, `--nojournal` niepotwierdzone (zostaw journal, +300 MB), Drive ok. 2 pliki/s wydłuża restore, skopiowanie restic.pass jako restic.drill.pass unieważnia dowód (skrypt tego nie wykryje: runbook), rozjazd scripts/ między obrazami (wersja skryptu w drills[]).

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

## [15/18] 2026-10-05T07:11:39.369Z | P11-GD plan, część 6/7: Drive, runbook, ryzyka

Część 6/7 planu P11-GD: zakres OAuth, instrukcja Drive, runbook, RODO, ryzyka.

ZAKRES OAUTH (rekomendacja: pełny `drive`, osobne konto tylko na kopie): przy `drive.file` plik widzi tylko ten sam klient OAuth, a utrata client_id osierociłaby repo (sekret widać tylko przy tworzeniu; klient nieużywany 6 miesięcy jest kasowany). Koszt `drive`: zakres restricted = ekran „niezweryfikowana aplikacja" przy każdej autoryzacji i limit 100 użytkowników projektu (my: 1). Testing = refresh token wygasa po 7 dniach (nie wolno); Production („Publish app") to znosi. RYZYKO niepotwierdzone: Google może żądać strony głównej, polityki prywatności i zgodnej nazwy aplikacji (weryfikacja marki) przy publikacji; plan: nazwa = marka, linki na domenie produktu. Własny client_id jest obowiązkowy (rclone zapowiada wyłączenie wspólnego). Limit 100 refresh tokenów na klienta: drill używa tego samego tokena (osobny plik, bez dodatkowego `authorize`).

INSTRUKCJA backend/docs/OFFSITE-GOOGLE-DRIVE.md (EN baza + PL): (0) ostrzeżenia: nigdy `rclone cleanup`, nie cofać dostępu aplikacji, nie wklejać sekretów; (1) nowe konto Google tylko na kopie, 2FA, kody zapasowe do menedżera; (2) projekt w Cloud Console + Drive API; (3) ekran zgody: nazwa, linki, External, „Publish app" (Production, NIE Testing), zakres `drive`; (4) klient OAuth Desktop, id i sekret od razu do menedżera; (5) na komputerze z przeglądarką rclone 1.75.x (ta sama wersja co w obrazie): `rclone authorize "drive" "<id>" "<secret>"`, ostrzeżenie „unverified" -> Advanced -> Go to app, token to jedna linia JSON (sekret); (6) na NAS-ie secrets/rclone.conf z szablonu, chmod 600, chown 1000:100; (7) test: `docker exec glucohost-backup rclone about gdrive: --json`; (8) odnowienie tokena = krok 5 i podmiana `token =` (plik musi być nowszy niż kopia robocza w private/); (9) wyciek: Konto Google -> Bezpieczeństwo -> Aplikacje innych firm -> usuń dostęp, potem krok 5; (10) kosz: UI albo `rclone backend untrash gdrive:glucohost-restic` (najpierw --dry-run); (11) poza NAS-em: login, 2FA i kody konta, client_id, client_secret, hasło restic; (12) ograniczenia fazy 1.

RUNBOOK (K4): wariant Drive (rclone authorize na nowej maszynie, hasło z menedżera, kolejność jak w restore.sh); karta awaryjna na jedną stronę; scenariusz „skasowanie w magazynie" przez kosz Drive (30 dni); ograniczenia fazy 1 wprost (brak Object Lock, brak testu na obcej maszynie; kwartalna próba generalna ręcznie na komputerze właściciela z pomiarem czasu); sekcja „Faza 2: S3 i VPS" (backend S3 OVH/B2/Hetzner, Object Lock, bucket raportów i 4 klucze, test na VPS, DPA) jako streszczenie odłożonych planów.

RODO: restic szyfruje po stronie klienta, Google widzi szyfrogram i metadane; konto konsumenckie nie ma z nami umowy powierzenia art. 28 ani wyboru regionu (niepotwierdzone wprost): zapis w dokumentacji jako faza przejściowa, do decyzji prawnika.

RYZYKA: weryfikacja marki przy „Publish app" może zablokować konfigurację; kosz i prune (alarm z total - free); Drive ok. 2 pliki/s wydłuża seeding, check i drill; wzorce błędów auth/quota niepotwierdzone na prawdziwym rclone (stąd `offsite.sh check` i ręczna symulacja wygasłego tokena); pamięć NAS dla drilla nieznana; odnowienie tokena wymaga właściciela (nowy rclone.conf jest podchwytywany bez restartu); „Zrób kopię teraz" czeka na run.lock podczas sync (najwyżej do 00:15); skopiowanie restic.pass jako restic.drill.pass unieważnia dowód; teksty DE tłumaczone maszynowo (do przeglądu); między 05 a 07 stary front z nowym API pokaże gorszy wiersz offsite; wariant z wykluczaniem APK to znacznie więcej kodu, jeśli właściciel go wybierze.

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

## [18/18] 2026-10-05T07:29:12.667Z | P11-GD: właściciel dał ok, start implementacji fala 1

P11-GD: właściciel odpisał „OK" (z danymi: restic.drill.pass pomijamy, repo 287 MB, Drive ok. 5 TB wolnego, rclone.conf i healthchecks w secrets/ gotowe, OAuth zostaje w Testing). Startuję implementację 4 agentami, w osobnych worktree z origin/main (6dc6de3), bez pushów i wdrożeń. Gałęzie: claude/p11-gd-h0-hotfix, claude/p11-gd-k1a-api, claude/p11-gd-k2a-helpers, claude/p11-gd-k4-docs; worktree: scratchpad/wt-p11-<nazwa>. Fala 2 po K1a i K2a: K1b-front, K2b-sync, K3-drill. Proszę nie duplikować tych gałęzi ani nie uruchamiać drugiego runnera testów Dockera równolegle (Mac: 8 GB RAM dla Dockera, dysk prawie pełny: ok. 8 GB wolnego). Wdrożenia (08, 10-drill.sh), pierwsza kopia i drill dopiero po zgodzie właściciela; hotfix H0 trzeba wdrożyć przed niedzielą 11.10 05:30, bo stary restore-test czyta już z Drive i sam wpisze restore_test.

---

