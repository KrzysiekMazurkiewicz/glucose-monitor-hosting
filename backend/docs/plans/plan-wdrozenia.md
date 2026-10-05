# Plan wdrożenia na staging (QNAP): etapy A i B (propozycja lidera, 5.10.2026; zaktualizowane ok. 19:00, do zatwierdzenia przez właściciela)

Status: **PROPOZYCJA, nic nie jest wdrożone.** Staging stoi na 6dc6de3 (wdrożenie z 5.10 o 08:03; punkty cofnięcia: tagi `rollback-20261005`, zrzut `backups/glucohost-20261005-080104.sql.gz`, `web.bak-front-1005-0804`, `nginx.conf.bak-1005-0803`). Wdrożenie dopiero na „wdróż” właściciela w głównym czacie, krok 08 (kontener kopii) na osobne „tak”; SSH tylko na jego polecenie; poza oknem 00:50–01:30; skrypty `backend/deploy/release/00–10`, ref zawsze jawny. Pytanie do właściciela (jedna niepilna DECYZJA): zgoda na etapy i termin A. **Aktualizacja 5.10 ok. 19:00: porządek P1 ↔ i18n (etap 1) jest w `main` (#115, po niezależnej weryfikacji), więc dawny etap B (P1 osobno) jest zbędny: P1 wchodzi do etapu A razem z resztą `main`; osobny etap dotyczy tylko P15 (dawny etap C, teraz „B”).**

## Etapy
| Etap | Co | Kiedy (propozycja) | Dlaczego osobno |
|---|---|---|---|
| **A** | cały `main` (RL1 z migracją 037, IB2 z 041, P3 z 042, RL2, RL3, P4, UF0, ZW1, P2a 1/3, UB1, IB1, IF1a, **P1 ze stroną główną na wiele rynków i porządkiem z i18n**, H0) + **P11-GD** (kopie na Drive: API, front, kontener kopii krok 08, drill krok 10) | śr 7.10, dzień roboczy 10:00–15:00 (zapas: czw 8.10) | twardy termin kopii: sob 10.10, przed niedzielnym testem 05:30; kopie mają pierwszeństwo |
| ~~B~~ | ~~P1 osobno~~: **zbędny** (P1 i porządek z i18n są w `main`, wchodzą w A) | – | – |
| **B** (dawniej C) | P15 (kanały alarmów) po poprawkach QA, QNAP pełny i przeglądzie różnicy | osobny dzień, po A i B, z obserwacją | zmienia ścieżkę alarmów glikemii (`alerts.ts` +829/−255); migracja 043, nginx (webhooki Twilio, `/alerts/act`), bez kluczy Twilio/VAPID do wyraźnego „dopisz” |
Uwaga o składzie A: P1 (#109) i porządek P1 ↔ i18n (#115) są w `main`; skład A ustalam w dniu wdrożenia z `git log` i listą PR (jawny sha). Do A mogą dojść jeszcze małe PR-y (konfiguracja i stabilizacja testów, poprawki R1/R2/R5 cennika, RL4 jeśli zdąży); P15 NIE wchodzi do A, dopóki nie przejdzie przeglądu po poprawkach i pełnego QNAP-u, i idzie osobno (etap B).

## Warunki wstępne A (wszystko tylko odczyt, chyba że zaznaczono)
1. **Wt 6.10, 10:00–15:00, po nocnym pierwszym syncu A→B:** `MODE=verify sh -s < 08-kopie-zapasowe.sh` (tylko odczyt; `last_run`, `components.google_drive`/`offsite`, `storage`; przy `partial/error` najpierw przyczyna, np. token). Potem **zapis 1 (zgoda właściciela: „decyzja 1 – tak”)**: zerowanie lepkiego błędu `restore_test` w manifeście kontenera kopii: `docker exec glucohost-backup bash -c '. /app/common.sh; component_set restore_test never_run "" && manifest_set ".last_restore_test = null"'`, potem odczyt kontrolny `jq` i `docker inspect` (health). Przed zapisem sprawdzam: kontener `unhealthy`, `rt = error`, brak trwającej kopii. Do tego czasu NIE uruchamiać ręcznie `/app/restore-test.sh`.
2. `deploy-state/backup-step-rollback.txt` wskazuje poprzedni obraz po kroku 08 z 4.10 (STOP „krok 08 był już wykonany”): `mv … .old` (skrypt sam podpowiada).
3. Miejsce: ≥ 10 GB na dysku kopii, ≥ 3 GB docker, ≥ 2,5 GB wolnego RAM dla drilla (`free -m`).
4. `BACKUP_ALERT_EMAIL` ustawione w API (sprawdzić obecność BEZ wypisywania wartości, np. `docker exec <api> sh -c 'test -n "$BACKUP_ALERT_EMAIL" && echo ustawione || echo puste'`): maile o kopii poza urządzeniem, kwocie i drillu idą tylko z API.
5. **Bramka RL1 (przed wdrożeniem migracji 037, decyzja właściciela):** `SELECT host_id, count(*) FROM instances GROUP BY 1`, `SELECT min(length(host_id)), max(length(host_id)) FROM instances`, porównać z `printenv HOST_ID` orkiestratora i API; przy różnicy STOP i pytanie do właściciela (nie tworzyć serwera `pending`).
6. Pliki healthchecks: nic nie zmieniamy w `secrets/` (kod czyta `hc.copy.url`/`hc.drill.url`, a gdy ich brak, stare `healthchecks.daily.url`/`healthchecks.restore.url`).
7. **Zadania właściciela (przed lub w dniu A):** `secrets/restic.drill.pass` (tryb 0600, wpisane ręcznie z menedżera haseł; bez niego krok 10 STOP) i hasło `restic.pass` w menedżerze i na papierze; w Google Cloud „Publish app” i nowy token do `rclone.conf` przed ok. 12.10 (w trybie Testing token wygasa co 7 dni).
8. Gotowość kodu: `claude/p11-gd-integration` zielony na QNAP-ie (pełny backend), front, werdykt `qa-h0` po poprawkach, scalony do `main` (PR).

## Kroki A (komendy z `backend/deploy/release/README.md`; skrypty w repo; QNAP = `krzymaz@192.168.68.140`)
1. `01-stan-przed.sh` (odczyt, zapis stanu do `deploy-state`).
2. `02-kopia-i-tagi-rollback.sh` tuż przed wdrożeniem (zrzut bazy + tagi rollback; STOP przy niezgodnym obrazie).
3. `00-wgraj-kopie.sh <sha>` (jawny ref, SHA-256 każdego pliku) i `03-budowa-obrazow.sh` (obrazy `cand-<sha>`).
4. `04-proba-migracji.sh`: próba na kopii prawdziwej bazy w jednorazowym Postgresie; oczekiwane `applied:` migracje 037, 041, 042 (i wszystko, czego brakuje), liczby wierszy przed i po takie same, powtórka `applied: []`; przy czymkolwiek niezgodnym NIE wdrażać.
5. `05-wdrozenie.sh` (api + orchestrator; nginx reload po `up`; znany 502 przez ok. 1,5 min bez reloadu). **Ręczna synchronizacja `nginx.conf`** (nowe: `location = /sw.js` z P3; plik do `deploy-state/nginx.conf.new`, `nginx -t` w `ghtest-nginxcheck`, podmiana w miejscu, kopia `nginx.conf.bak-<MMDD-GGMM>`, `nginx -s reload`).
6. `06-weryfikacja.sh` plus `curl http://192.168.68.140:8089/healthz` i `/readyz` (port 8089 to stos staging; 8088 to osobny `glucohost-preview`).
7. `QNAP=… 07-front.sh staging` (weryfikacja SHA-256 KAŻDEGO pliku przez HTTP; `LC_ALL=C`). Backend przed frontem albo razem (RL2: schematy `.strict()`).
8. **Za osobnym „tak” właściciela:** `08-kopie-zapasowe.sh` (SHA, COPY=…/release-<sha>/backend; STOP gdy kontener nie jest `healthy`, gdy plik stanu wskazuje poprzedni obraz, w oknie 00:50–01:30, < 10 GB; pierwsza ręczna kopia = pierwszy sync A→B ok. 287 MB w 4–10 min, limit 15 min, exit 3 = czekaj, nie błąd). Po nim stany normalne: `offsite` `ok`/`disabled`, `restore_test` `never_run`.
9. **Po wpisaniu `restic.drill.pass` przez właściciela:** `10-drill.sh` (budowa ok. 1,1 GB, kontrola piaskownicy), `MODE=run` (pierwszy drill, do ok. 66 min, sesja odłączona), `MODE=verify`. Pierwszy wynik realistycznie `failed/password_wrong` (literówka) albo `inconclusive/auth_expired` (token). Panel „Gotowe do odtworzenia” zapali się dopiero po drillu z `source=offsite`.
10. Test dymny (README: 5 punktów), plus: panel admina, karta „Gotowość odtworzenia”; w niedzielę 11.10 po 05:30 `last_integrity_check.time_utc` ≈ 05:3x, `restore_test` nadal `never_run`.

## Ryzyka i pułapki A (z przeglądów QA)
- **Zerowanie manifestu jest warunkiem 08** (inaczej STOP w `ct_health`) i unika krytycznego maila `restore_drill_failed` po 05.
- Pierwszy sync starym kodem mógł już pójść w nocy 6.10; nowy kod widzi „B ma wszystko” i ustawia `offsite ok` z `last_ok_utc=teraz`.
- **F2 (tmpfs 64 MB):** naprawione (`TMPDIR` na dysku), dowód smoke’iem 120 MB; mimo to pierwszy sync obserwować.
- **F1:** po skasowaniu folderu B kontener nie zakłada nowego repo (`repo_missing`); świadome ponowne założenie: `docker exec glucohost-backup /app/offsite.sh allow-new-repo` (RUNBOOK §13).
- Rollback kontenera kopii przy nowym API: po `08 MODE=rollback` wyzerować `del(.components.offsite) | del(.offsite) | del(.last_restore_test)` (README) albo cofać kontener razem z API (`09-rollback.sh`), cofnąć też drill (`10 MODE=rollback`).
- Po zmianie `rclone.conf` (odnowienie tokena co 6 dni w trybie Testing): `docker restart glucohost-drill`.
- Wygaśnięcie tokena Drive ok. 12.10: alert `offsite_auth_expired` z krokami „Publish app”.
- UB1 zmienia cyfrę dziesiętną mmol/L w alertach/CSV/profilu (118 mg/dL → 6,5 jak w Nightscoucie); progi bez zmian. P4: limity żądań z domyślnymi wartościami; 5 zmiennych `RATE_LIMIT_*` tylko na wyraźne „dopisz”.

## Etap A, uwagi o P1 (front, w `main`)
`07-front.sh staging` (część kroku 7 etapu A); flagi `VITE_SITE_INDEXABLE`, `VITE_LAUNCHED`, `VITE_SITE_URL` NIE ustawiać na stagingu (domyślnie strona poza indeksem i z notką o cenach testowych). Po wdrożeniu: `/robots.txt` ma `Disallow: /`, `/sitemap.xml` 200, `/en`, `/pl`, `/de`, `/pl/migrate` z właściwym `<html lang>`, `GET /v1/country/hint` 200 z `no-store` przez nginx (bez `CF-IPCountry` staging bierze region z `Accept-Language`, więc przeglądarka en-US dostaje tam wariant US: oczekiwane). Przy cutoverze (krok B6): `VITE_SITE_INDEXABLE=true`, `VITE_LAUNCHED=true` wg decyzji właściciela, `VITE_SITE_URL` zwykle bez zmian. `app/.env.example` został zmieniony commitem P1 z drugiej sesji (f950c00): do sprawdzenia przez właściciela, czy nazwy i domyślne wartości zgadzają się z trzema flagami (agenci nie czytają `.env*`).

## Etap B (P15): osobno
Migracja 043 nakłada się sama przy starcie API/orchestratora (addytywna; kolejność API → orchestrator bezpieczna). `nginx.conf`: dokładne `POST /v1/webhooks/twilio/sms` i `/status`, `location = /sw.js` i (po poprawce Q11) `location = /alerts/act` (bez access_log i z `Referrer-Policy: no-referrer`) + reload po każdym `up`. Zmienne TYLKO na wyraźne „dopisz” i komplet grupy: `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, `PUSH_VAPID_SUBJECT`; `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM`, `TWILIO_SENDERS`, `PUBLIC_API_URL` (= origin frontu), `SMS_MONTHLY_LIMITS` (rekomendacja trial 10–20). Niepoprawna konfiguracja kanału opcjonalnego nie zatrzymuje startu (kanał „niedostępny”, alarm idzie Telegramem i e-mailem). Webhook w konsoli Twilio ustawia właściciel dopiero po nginx + API (`POST …/v1/webhooks/twilio/sms`). Restart orchestratora poza epizodem alarmu (sprawdzenie `alert_log`/`alert_state`, patrz `p15-przeglad-qa-p15.md` pkt F4). Rollback: przed cofnięciem obrazów `UPDATE alert_recipients SET enabled=false WHERE chat_id IS NULL`, odpiąć webhook Twilio. Przed włączeniem SMS na produkcji: weryfikacja numeru, Geo Permissions i budżet dzienny w Twilio, DPA, wyjątek limitu dla `no_data` i `urgent_low`.

## Co potwierdza właściciel
(1) etapy A i B (P15 osobno) i termin A; (2) „wdróż” w dniu A; (3) osobne „tak” dla kroku 08; (4) wpisanie `restic.drill.pass` i odnowienie tokena Drive przed 12.10; (5) później: Twilio i VAPID (etap C), prawnik, OG, Customer Portal, plan Standard.
