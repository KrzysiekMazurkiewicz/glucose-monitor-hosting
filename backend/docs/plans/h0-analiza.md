# H0 (hotfix kopii, #100): czy jest potrzebny? Niezależna analiza `qa-h0` (5.10.2026, tylko odczyt)

Źródła: kod w repo (`origin/main` 91875a8, H0 = 15e92e5, integracja P11-GD e49585c), fakty z działającego NAS-a zebrane przez lidera 5.10 ok. 13:56 (odczyt, bez sekretów; `scratchpad/h0-facts-nas.txt`). [FAKT] = kod albo NAS, [OCENA] = ocena agenta.

## Werdykt: warunkowo
H0 jest jednym z trzech równoważnych zabezpieczeń przed fałszywym „Gotowe do odtworzenia” w niedzielę 11.10 o 05:30; wystarczy jedno z nich przed tym terminem. **Sam H0 nie naprawia obecnego stanu** (kontener unhealthy, `restore_test: error`), a przy tym stanie krok 08 w ogóle się nie wykona (STOP, `08-kopie-zapasowe.sh:214`): najpierw trzeba wyzerować błąd w manifeście.

## Co działa na NAS-ie i co robi H0
- Kontener `cand-cf270e6`; skrypty są w obrazie (`Dockerfile: COPY scripts/ /app/`), rootfs `read_only` (nie da się wymienić jednego pliku przez `docker cp`). Katalog kontenera na `main` różni się od NAS-a tylko `restore-test.sh` (34 linie) i jedną linią README, więc „obraz tylko z H0” to dokładnie krok 08 z `main` (ref `15e92e5`).
- Stary niedzielny `restore-test.sh` (cron `30 5 * * 0`): pisze `components.restore_test` i `last_restore_test`, mail `restore_test_failed`, czyta repo B (Drive), gdy jest `rclone.conf` i `REPO_B=rclone:*`, robi `restic check` 10% na A i B. H0: pisze tylko `last_integrity_check`, mail `integrity_check_failed`, czyta A (B tylko z `RESTORE_FROM=B`, cron tego nie ustawia), bez `restic check` na B. Koszt H0: nikt nie czyta `last_integrity_check` (panel, healthcheck, alarm godzinowy go nie widzą), więc porażka tej kontroli nie zapali panelu; B nie jest weryfikowane do czasu drilla (plan przyjął to świadomie).

## Stan dziś (stary kod, ręczny test 5.10 12:18)
- `components.restore_test = error`, `last_restore_test.status = error` (źródło B: repozytorium na Drive jeszcze nie istnieje). `healthcheck.sh` → exit 1 → kontener unhealthy (Docker go nie restartuje, cron działa).
- `alarm.sh` co godzinę o :05: `restore_test_failed`, deduplikacja 6 h (`ALARM_THROTTLE_S`); jeśli maile z kontenera działają (wymaga `alert.to`, `resend.key`, `MAIL_FROM`; `alert.to` nie widać w wykazie sekretów), to ok. 3–4 maile na dobę. API co 30 min: 1 mail na `BACKUP_ALERT_EMAIL` na 24 h. Panel (karta „Gotowość odtworzenia”): „Niegotowe”, „Ostatni test odtworzenia nie powiódł się”, wiersz „Test odtworzenia: Błąd”.

## Niedziela 11.10 05:30 bez zabezpieczenia
Nocny `backup.sh` (od 6.10 01:00) zrobi pierwszy sync A→B (ok. 287 MB), niedzielny stary test przeczyta B i przy sukcesie wpisze `restore_test = ok`; panel na `main` nie sprawdza źródła testu, więc pokaże „Gotowe do odtworzenia” (odnawiane co niedzielę). Względem **danych** to nie fałsz (test naprawdę odtwarza z Drive), ale względem **założenia P11** przedwczesne: używa lokalnego `restic.pass` i `rclone.conf`, biegnie w kontenerze kopii na dysku NAS-a i z dostępem do żywych baz, a nie w sandboxie z samego Drive i hasła z menedżera; jest płytszy (Mongo `--dryRun`, w `.env` tylko obecność kluczy); nie wpisuje `source: "offsite"`.

## Trzy równoważne zabezpieczenia (wystarczy jedno przed 11.10 05:30)
- **G1:** kontener bez starego testu: krok 08 z kodem zawierającym H0 (H0 osobno z `15e92e5` albo pełna integracja; `restore-test.sh` w integracji identyczny).
- **G2:** API z integracji (krok 05): reguła fail-closed na `last_restore_test.source === 'offsite'`; stary wpis ma `source_repo`, więc „Gotowe” nie zapali się nawet przy starym kontenerze. Na `main` tej reguły nie ma.
- **G3:** odłożenie `secrets/rclone.conf` (B wyłączone, `google_drive = disabled` blokuje „Gotowe”); odwracalne, kosztem braku kopii poza urządzeniem.
Do czasu któregoś z nich **nie uruchamiać ręcznie** `/app/restore-test.sh` (RUNBOOK-ODTWARZANIE.md:168 każe to robić; po H0 i po integracji jest poprawione).

## Zerowanie obecnego stanu (zapis na produkcji, wymaga zgody; warunek wstępny krok 08 w OBU ścieżkach)
Funkcje kontenera (blokada manifestu, zapis atomowy), bez ręcznej edycji JSON:
`docker exec glucohost-backup bash -c '. /app/common.sh; component_set restore_test never_run "" && manifest_set ".last_restore_test = null"'`
Skutek: `restore_test = never_run`, `last_restore_test = null`; healthy po 1–2 min; alarm godzinowy ustaje przy najbliższym :05; panel „Test odtworzenia: Jeszcze nie było”. Odczyt kontrolny: `docker exec glucohost-backup jq -c '{rt:.components.restore_test, lrt:.last_restore_test}' /ctl/state/manifest.json` i `docker inspect glucohost-backup --format '{{.State.Health.Status}}'`.

## Krok 08 (co robi) i ryzyka
`MODE=verify` tylko odczyt (zawsze exit 0). `MODE=deploy`: m.in. STOP gdy kontener nie jest `healthy` (:214), STOP gdy plik stanu `deploy-state/backup-step-rollback.txt` wskazuje poprzedni obraz (po 08 z 4.10; skrypt sam podpowiada `mv … .old`), STOP w oknie 00:50–01:30, ≥ 10 GB na dysku kopii, dry-run compose, kopia konfiguracji, tag `prev-<12>`, podmiana skryptów z repo, `compose build`, kontrola obrazu w kontenerze bez sieci, `up -d backup`, `wait_healthy`, ręczna kopia starym `backup.sh` (pierwszy sync A→B, limit 15 min, exit 3 = czekaj, nie błąd). Rollback: `MODE=rollback`. Komunikat końcowy 08 (:371) po H0 jest nieprawdziwy (ignorować).

## Rekomendacja
Jeśli pełne P11-GD (05, 07, 08 z integracji) nie jest pewne do czwartku 8.10: **H0 osobno w dzień roboczy 10:00–15:00 (wt 6.10 lub śr 7.10), po obejrzeniu wyniku nocnego pierwszego syncu, nie w sobotę**. Jeśli pełne P11-GD wchodzi przed sobotą (G1 albo G2): H0 osobno pominąć; zerowanie błędu zostaje.
Kolejność (wykonuje lider po wyraźnym „wdróż H0” właściciela): (1) odczyt po nocy 6.10: `MODE=verify` (`last_run`, `components.google_drive`, `storage`; przy `partial/error` najpierw przyczyna, np. token); (2) zapis 1: zerowanie błędu (komenda wyżej) i odczyt kontrolny; (3) `00-wgraj-kopie.sh 15e92e5` (ref jawnie; przy STOP o pliku stanu: `mv … .old` wg skryptu); (4) zapis 2: `SHA=15e92e5 COPY=…/release-15e92e5/backend sh -s < 08-kopie-zapasowe.sh`, poza 00:50–01:30, odłączony od ssh; (5) weryfikacja tylko do odczytu (`docker inspect` status i health, `sha256sum` skryptów: `restore-test.sh` aa02119f4f1a47c0…2dd2, manifest `rt = never_run`, `lrt = null`); (6) opcjonalnie ręczny `/app/restore-test.sh` (zapisuje tylko `last_integrity_check`; oczekiwane `ok / A / ok / skipped`); (7) niedziela po 05:30: `last_integrity_check.time_utc ≈ 05:3x`, `restore_test` nadal `never_run`.

## Niepewności (do ustalenia przy odczycie)
Czy w `secrets/` jest `alert.to` (maile z kontenera) i czy `BACKUP_ALERT_EMAIL` jest ustawione; ważność tokenu `rclone.conf` (tryb Testing: 7 dni, wygasa ok. 12.10); czy unhealthy wynika wyłącznie z `last_restore_test`; czy plik stanu 08 wskazuje poprzedni obraz; czy stary cron hosta nie pisze do tego samego manifestu.
