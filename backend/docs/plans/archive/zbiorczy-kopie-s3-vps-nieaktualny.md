# Plan zbiorczy kopii zapasowych, wersja 1 (S3/VPS), NIEAKTUALNY

Zastapiony przez wariant P11-GD (Google Drive, drill w kontenerze na NAS-ie, bez VPS), patrz `../zbiorczy-kopie-p11-gd.md`. Zachowany dla historii decyzji; pelna specyfikacja z tamtego etapu jest tez w `scratchpad/plan-kopie-zbiorczy.md` (kopia: `zbiorczy-kopie-s3-vps-spec.md`).

---

## Plan zbiorczy v1 przedstawiony wlascicielowi (2026-10-05T06:29:42.622Z, wiadomosc team-leada do wlasciciela)

Mam komplet planów od obu agentów, połączony w jeden. Niczego w repo nie zmieniłem ani nie uruchomiłem. Zgodnie z Twoją regułą nr 1 czekam na „ok”.

**Co już jest (więcej niż zakłada zlecenie)**
- Kod ma już potok restic: nocna kopia na dysk zewnętrzny (01:00), a stamtąd kopiowanie do drugiego repozytorium. To drugie repozytorium to dziś Google Drive przez rclone, uśpiony bez `rclone.conf`.
- Panel już ocenia gotowość: kopia poza urządzeniem nie starsza niż 26 h, test odtworzenia nie starszy niż 8 dni.
- Test odtworzenia istnieje, ale biegnie na samym NAS-ie (niedziela 5:30, jeszcze nigdy nie biegł, pierwszy raz 11 paź) i nie uruchamia aplikacji.
- Lista „Wymaga uwagi” nie wie nic o kopiach. „P9” nie występuje w repo, zakładam, że to ta lista.

**Co zbudujemy**
1. **Kopia poza urządzeniem.** restic wysyła prosto do S3 (bez rclone) do OVHcloud Warszawa, zapas: Backblaze B2 w UE.
   - **Koszt:** poniżej 1 USD/mies. przy 100 GB, dla 5–30 GB po roku wychodzi grosze.
   - **Blokada:** Object Lock przez 14 dni, więc nawet skradziony klucz nie skasuje kopii.
   - **Retencja:** 30 dziennych + 12 miesięcznych, tylko w magazynie poza urządzeniem. Lokalnych kopii nie ruszamy.
   - **Harmonogram:** wysyłka po nocnej kopii, dosyłanie co godzinę po awarii łącza, sprzątanie starych migawek w niedzielę 03:30.
   - **Konfiguracja:** poza repo (`secrets/`). `docker-compose.yml` i Dockerfile bez zmian, więc krok 08 się nie zatrzyma. W panelu wiersz „Kopia poza urządzeniem”.
2. **Test odtworzenia poza NAS-em.** Mały VPS w UE, raz w tygodniu: pobiera ostatnią kopię z magazynu i odtwarza ją wyłącznie w pamięci RAM, żeby dane zdrowotne nie lądowały na dysku. Stawia Postgres, Mongo i API oraz jedną losową instancję Nightscout, po czym sprawdza logowanie admina, listę klientów i 10 ostatnich wpisów.
   - **Klasyfikacja porażek:** „kopia zła”, „brak dostępu”, „budowa”, „test źle ustawiony”.
   - **Raport:** liczby i czasy bez danych, trafia do osobnego bucketu, a NAS tylko go czyta (żadnych nowych portów). Panel pokaże „Test odtworzenia · OK · 5 paź · 14 min”.
   - **Test lokalny na NAS-ie:** zostaje jako dodatkowa kontrola, ale nie liczy się do „Gotowe”.
3. **Alarmy w „Wymaga uwagi”** (liczy je serwer, teksty PL/EN/DE): brak kopii poza urządzeniem > 26 h, brak udanego testu > 8 dni lub test nieudany, kopia częściowa 2 noce z rzędu. W manifeście dojdzie historia 14 ostatnich przebiegów, bo dziś „2 noce z rzędu” nie da się policzyć.
4. **Runbook przebudowany:** karta awaryjna na jedną stronę, budżet 60 minut z oczekiwanym wynikiem każdego polecenia, VPS od zera, wariant S3.
   - **Hasło restic:** menedżer haseł plus papierowa kopia u zaufanej osoby, nigdy NAS, repo ani czat.
   - **Po odtworzeniu:** ponowne usunięcie kont skasowanych po dacie migawki i rotacja kluczy.

Nie zmieniamy schematu bazy (wszystko w manifeście, więc migracja nie jest potrzebna), bez nowych zależności npm, formatu istniejących kopii ani niczego nie kasujemy.

**Pliki (ok. 45)**
- **Kontener kopii** (`backend/ops/backup/container/`): nowe `offsite.sh`, `drill-sync.sh` i szablony sekretów, zmieniane `common.sh`, `backup.sh`, `requests.sh`, `alarm.sh`, `restore-test.sh`, `crontab`, `entrypoint.sh` i README.
- **Maszyna testowa:** nowy katalog `backend/ops/backup/drill/` (sterownik, compose, jednostki systemd, cloud-init, szablony) oraz nowy `backend/scripts/restore-drill-check.ts`. Zmiana `restore-instances` (opcja `--no-source-env`).
- **API:** `host-manifest.ts`, `host-requests.ts`, `host-alert.ts`, `mail-templates.ts`, `openapi.yaml`, `CONTRACT-DIFF.md`.
- **Panel:** `types.ts`, mock API, `BackupReadiness`, `Backups`, `Overview`, `AdminPage`, teksty PL/EN/DE.
- **Wdrożenie i dokumenty:** `08-kopie-zapasowe.sh`, README wydania i stagingu, `RUNBOOK-ODTWARZANIE.md`.
- **Testy:** nowe dla `offsite.sh`, `drill-sync.sh`, sterownika, klasyfikatora i alarmów, plus 5 istniejących do dostosowania.
- **Od mnie:** jedno zdanie o kopiach zapasowych w polityce prywatności.

**Ryzyka i ograniczenia**
- Zgodność restic z blokadą OVH jest nieprzetestowana, bo agenci nie mogli łączyć się z dostawcami. Stąd test samokontrolny przy pierwszej konfiguracji i B2 jako zapas.
- Utrata hasła restic oznacza utratę wszystkich kopii, bez odzysku. Włamanie na NAS pozwala czytać kopie, bo klucze leżą na NAS-ie. Blokada chroni przed skasowaniem, nie przed odczytem.
- Maszyna testowa dostaje dostęp do całej kopii danych zdrowotnych. Środki: klucz tylko do odczytu, SSH tylko kluczem, żadnych usług nasłuchujących, restore w RAM-ie, umowa powierzenia.
- 12 miesięcznych migawek trzyma dane usuniętych klientów do ok. 13 miesięcy. Potrzebne zdanie w polityce prywatności i krok „ponownie usuń” po odtworzeniu.
- Pierwsze wysłanie trzyma blokadę kopii: ok. 2 godz. na każde 20 GB przy łączu 20 Mbit/s. Robić w dzień, nie w oknie 00:50–01:30.
- Kontener kopii musi być wymieniony przed niedzielą 11 paź 5:30, albo offsite konfigurujemy dopiero po wymianie. Inaczej stary lokalny test da fałszywe „Gotowe”.
- Ceny są ze stron dostawców z 5.10, a cena VPS niepotwierdzona w konsoli. Do sprawdzenia przy zakładaniu konta.

**Podział na agentów po „ok”**

| Agent | Zakres |
|---|---|
| A | Kontrakt, API i panel (nazwy, alarmy, mail, teksty) |
| B | Kontener NAS (`offsite.sh`, `drill-sync.sh`, `backup.sh`, testy) |
| C | Maszyna testowa (`drill/`, `restore-drill-check.ts`) |
| D | Runbook i dokumentacja |

Każdy pracuje w osobnym worktree z `main`, bez pusha. Scalam w kolejności A, B, C, D, puszczam pełny test na QNAP-ie i pokazuję Ci do scalenia. Wymiana kontenera kopii (krok 08) dopiero po Twojej osobnej zgodzie.

**Moje rekomendacje do jednego „ok”** (napisz „ok” albo zmień wybrane punkty)
1. Magazyn: OVHcloud Warszawa. Hetzner odpada: stałe 6,49 €/mies. niezależnie od rozmiaru, 10–50× drożej przy 20–100 GB.
2. Blokada Object Lock w trybie COMPLIANCE, 14 dni. Nie da się jej skrócić, ale koszt pomyłki to grosze.
3. Retencja 12 miesięcznych migawek (alternatywa: 6) wraz z wpisem w polityce i umową powierzenia z dostawcą.
4. Maszyna testowa: stały mały VPS w UE za ok. 5,5–6,5 €/mies. (ok. 70 €/rok), osobny projekt i klucze. Alternatywa: VPS tworzony na czas testu (centy za bieg, ok. 2 dni pracy więcej, token do tworzenia serwerów musi leżeć na stałe). Twój Mac odpada (dysk, usypianie).
5. Na VPS to samo hasło restic wpisane ręcznie z menedżera haseł. Wtedy test sprawdza też, że hasło z menedżera działa.
6. Rytm: sprawdzenie codziennie o 8:00, bieg gdy ostatni udany ma ≥ 6 dni (w praktyce niedziela rano), po porażce powtórka następnego dnia.
7. Test lokalny NAS nie liczy się do „Gotowe”.
8. Przycisk „Usuń” w panelu przestaje kasować migawkę poza urządzeniem (dziś potrafi skasować jedyną).
9. Dodatkowo: czwarty alarm „kopia na dysku starsza niż 26 h” i mail dla nowych warunków.
10. Zewnętrzny alarm „martwego NAS-a” (np. healthchecks.io, w `secrets/` tylko adres): gdy NAS albo łącze padnie, żaden alarm z NAS-a nie wyjdzie. To nowa zależność zewnętrzna.
11. Nazwa w kodzie: przemianować `google_drive` na `offsite` (ok. 25 plików, z zapasem na stare nazwy) zamiast zmieniać same etykiety (ok. 8 plików, mylna nazwa zostaje).

**Co musisz zrobić Ty** (bez kodu, równolegle, żadnych wartości kluczy nie wklejaj do czatu ani repo)
- Podaj jedną liczbę: ile GB zajmuje katalog `restic` na dysku zewnętrznym (`du -sh`).
- Załóż konto, bucket z Object Lock od razu (później się nie da) i dwa klucze: zapis i kasowanie dla NAS-a oraz tylko odczyt dla maszyny testowej. Do tego osobny bucket na raporty testu, też z dwoma kluczami. Klucze wpiszesz sam do `secrets/` na NAS-ie według instrukcji z runbooka.
- Zapisz hasło restic w menedżerze i na papierze.
- Zatwierdź wydatek ok. 6–7 €/mies.

„Gotowe do odtworzenia” w panelu pojawi się dopiero po tych krokach, po pierwszym biegu na VPS i po próbie generalnej runbooka na jednorazowym VPS z pomiarem 60 minut.

---

