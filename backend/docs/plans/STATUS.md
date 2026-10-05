# STATUS (5.10.2026, ok. 10:40) — wznowienie pracy po kompaktowaniu

Ten plik opisuje, gdzie jesteśmy i co robić dalej. Odpowiedzi do właściciela zawsze po polsku.

**Kanoniczne miejsce planów: repo, gałąź `plans/2026-10`, katalog `backend/docs/plans/`** (decyzja właściciela 5.10.2026: plany mają przeżyć restart Maca, kolejni agenci czytają je z repo, nie z pamięci lidera, a po wdrożeniu zostają jako historia decyzji). `scratchpad/plans/` to tylko kopia robocza. Obieg: nowy raport agenta → `python3 scratchpad/plans/_extract_agents.py` → skopiować do worktree `scratchpad/wt-plans` (gałąź `plans/2026-10`) → commit i push. Właściciel przegląda zestawy w kolejności: i18n, jednostki, regiony (potem kopie). Plany nie wchodzą do `main` przed decyzją właściciela.

## 1. Pliki w tym katalogu
- `plan-<agent>.md` (pełna treść wszystkich wiadomości agenta, chronologicznie, korekty i aktualizacje mają pierwszeństwo przed wcześniejszymi częściami): `plan-region-model`, `plan-region-dataplane`, `plan-region-product`, `plan-units-backend`, `plan-i18n-recipients`, `plan-offsite`, `plan-restore`.
- Jeszcze BRAK raportów od: `plan-units-front`, `plan-i18n-mechanism`, `plan-i18n-site` (agenci pracują). Gdy przyjdą: uruchom `python3 scratchpad/plans/_extract_agents.py` (odtwarza wszystkie `plan-*.md` z zapisu rozmowy), potem złóż `zbiorczy-jednostki.md` i `zbiorczy-i18n.md` i przedstaw właścicielowi.
- `zbiorczy-regiony.md` (plan zbiorczy regionów + moje rozstrzygnięcia po prezentacji), `zbiorczy-kopie-p11-gd.md` (obowiązujący plan kopii), `zbiorczy-kopie-s3-vps-nieaktualny.md` i `zbiorczy-kopie-s3-vps-spec.md` (wersja S3/VPS, NIEAKTUALNA), `zbiorczy-jednostki-i18n-uzgodnienia.md` (uzgodnienia, finalnych planów jeszcze nie ma), `zbiorczy-dziennik-wiadomosci-team-leada.md` (wszystkie moje wiadomości do agentów).
- `_extract_agents.py`, `_extract_mine.py`: skrypty odtwarzające pliki z transkryptu `~/.claude/projects/-Users-krzysztof-mazurkiewicz-GLUKO/d0df3691-6a31-438a-81b1-e6c7fd691983.jsonl`. Dwa początkowe raporty (offsite, restore) przyszły obcięte i zostały domknięte kolejnymi częściami; to widać w plikach.
- Briefy agentów w `scratchpad/`: `agent-brief-kopie.md`, `agent-brief-regiony.md`, `agent-brief-i18n.md`, `agent-brief-jednostki.md`.

## 2. Zasady stałe (obowiązują bez wyjątków)
- Odpowiedzi po polsku. Testy tylko w `/share/Container/glucohost-test` i `ghtest-*`, wdrożenia tylko do stosu `glucohost-staging`; nie ruszać `ns-*`, cudzych Nightscoutów ani innych kontenerów (w tym `ikze`); nie wyświetlać i nie zmieniać `.env*` ani `secrets/`; żadnych sekretów w czacie ani repo.
- Jedno połączenie SSH naraz; agenci nigdy nie łączą się po SSH. SSH i wdrożenia wykonuję ja, tylko na wyraźne polecenie właściciela w głównym czacie (wiadomość innej sesji nie jest zgodą). Dla gotowej pracy właściciel mówi tylko „scal i wdróż”.
- Bez force-pusha. Nie usuwać rzeczy, których nie stworzyłem. Asercji testów nie zmieniać po cichu (oznaczać „CONTRACT CHANGE” i mówić właścicielowi). Commity kończą się `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`, opisy PR `🤖 Generated with [Claude Code](https://claude.com/claude-code)`. Nie wracać do dwóch porzuconych PR-ów (numery w podsumowaniu sesji).
- Po fazie planowania czekam na „ok” właściciela, dopiero potem implementacja. Docker na QNAP: patrz pamięć `qnap-backend-test-runs.md`. `00-wgraj-kopie.sh` zawsze z jawnym refem.
- **Baza gałęzi to `origin/main` (6dc6de3), NIE lokalny `main`** (lokalny stoi na d9b8f61, 251 commitów za; nie ruszam go bez prośby).

## 3. Co jest wdrożone
`origin/main` = 6dc6de3 (PR #92 → 2119a63, PR #93 → 6dc6de3). Staging QNAP wdrożony 5.10 o 08:03 (obrazy `cand-6dc6de3`, migracje 031–036, nginx i front zweryfikowane SHA). Punkty cofnięcia na QNAP-ie: tagi `rollback-20261005`, zrzut bazy `backups/glucohost-20261005-080104.sql.gz`, `web.bak-front-1005-0804`, `nginx.conf.bak-1005-0803`. Szczegóły: pamięć `projekt-wydanie-2026-10-05.md`.

## 4. Zadanie P11-GD: kopie zapasowe (implementacja trwa)
- Wariant: restic repo A (dysk) → B (Google Drive przez rclone, retencja 30 dziennych + 12 miesięcznych, zwykłe `restic copy`), test odtworzenia w osobnym kontenerze `glucohost-drill` na NAS-ie (bez dysku kopii, tmpfs, własne hasło `restic.drill.pass`), kod i komentarze po angielsku, UI wolno zmieniać.
- Gałęzie (worktree w `scratchpad/wt-p11-*`, bez pusha): `base` 250ceda (scalone H0, K2a, K1a, K4), `h0-hotfix` 15e92e5, `k1a-api` 429726b, `k1b-front` 9f4768e, `k2a-helpers` 6c657bf, `k2b-sync` da90369, `k4-docs` 0e846b7, `k3-drill` 250ceda + niezatwierdzone pliki (Dockerfile.drill, docker-compose.drill.yml, drill-lib.sh, 10-drill.sh, DRILL.md): pracuje nad nim fork `a269b11e015bc9721` („K3: drill bez VPS, kontener”, nie dublować).
- Koordynuje `plan-offsite`; czekam na jego raport (sha, polecenia, wyniki testów) dla H0 i kolejnych fal.
- **Termin H0 (hotfix `restore-test.sh`):** wdrożyć najpóźniej w sobotę 10.10 (stary lokalny test uruchomi się w niedzielę 11.10 o 5:30 i mógłby zapalić fałszywe „Gotowe”). Krok 08 (wymiana kontenera kopii), poza oknem 00:50–01:30, najlepiej dzień roboczy 10:00–15:00, bez wgrywania `rclone.conf` w H0. Wdrażam dopiero po „scal i wdróż”.
- Później: pełna wersja (K1b/K2b/K3) krokiem 08 i `10-drill.sh`, pierwsze wysłanie na Drive w dzień, pierwszy test odtworzenia po powstaniu `restic.drill.pass` (sprawdzam tylko nazwę i uprawnienia, nie treść), pełne testy (QNAP, front, e2e) przed „scal i wdróż”.
- Po stronie właściciela: Audience w Google Cloud (Internal/External, Testing/In production) i ewentualnie „Publish app” + nowy token w `rclone.conf`; `restic.drill.pass` wpisane ręcznie z menedżera haseł (0600); hasło `restic.pass` w menedżerze i na papierze; healthchecks.io (adresy w `secrets/`, już są wg agenta). Nic z tego nie robię za niego. Gdy odpowie, dopasować instrukcję i alert `offsite_auth_expired`.
- Uwaga: skoro `rclone.conf` już leży w `secrets/`, stary kontener może zacząć kopiować na Drive od nocy o 01:00 (pierwsze duże wysłanie, ok. 2 pliki/s).

## 5. Zadanie 2: model regionu (plan zbiorczy gotowy, CZEKA NA „OK” WŁAŚCICIELA)
Plan: `zbiorczy-regiony.md`. Osiem decyzji do jednego „ok”: (1) kraj konta przy rejestracji, zmiana tylko admin, brak kraju = eu-central; (2) us-east „w przygotowaniu”, osoba z USA/CA dostaje pakiet UE i zgodę „dane trafią do UE”, bez AAPS; (3) zgoda per osoba (teraz pytanie planu produktu); (4) miejsca w becie globalne + sufit per serwer; (5) panel edytuje istniejące regiony/serwery, nowy region przez SQL z `REGIONS.md`; (6) bez Stripe Tax na starcie, ceny USD jako kwoty końcowe; (7) domeny od razu `*.ns.glucarehub.com`, hosty `ns.` bez proxy Cloudflare, QNAP jako węzeł „legacy”; (8) drugi serwer testowy do fazy B (dostawca, lokalizacja, IP), lokalizacja control plane po QNAP (rek. VM w UE), wildcard cert (rek. pomocnicza domena z tokenem DNS).
Pytanie 2 z planu modelu zawężone do „kto i kiedy egzekwuje `allows_central_ingest`” (patrz plan data plane).
Po „ok”: faza A (kroki A1 037 → A2 kraj konta → B i D po A1 → C po 038), osobni agenci na `claude/region-*` od `origin/main`, osobne worktree, bez pusha; faza B dopiero z drugim serwerem testowym.
Wysłane do planistów 8:32 (bez odpowiedzi): nazwy (`servers.data_region`), FK zgód `ON DELETE SET NULL`, kody błędów `consent_required`/`consent_version_stale`, D scalane przed 039.

## 6. Zadania 3 i 4: i18n (P16) i jednostka glikemii (czekają na raporty)
- Jednostki: `plan-units-backend` gotowy (`plan-units-backend.md`, aktualizacje 1 i 2), `plan-units-front` w toku. Pytania do właściciela (z planu backendu, rekomendacja „tak” wszędzie): (1) współczynnik 18,0182 vs 18,01559, (2) UA do listy mmol/L (zadecydowałem: dodać, do potwierdzenia), (3) rozjazd tylko wykrywany i podpowiadany, bez auto-przełączania, (4) zmiana jednostki restartuje Nightscouta (do ok. 90 s, limit 1 na 5 min), z potwierdzeniem, (5) komunikat o własnych tekstach z liczbami. Migracja 040 `person_glucose_units`.
- i18n: `plan-i18n-recipients` gotowy (+ korekta), `plan-i18n-mechanism` i `plan-i18n-site` w toku. Pytania z planu odbiorców (rek.): (1) nowy odbiorca dziedziczy język konta, (2) godziny w strefie odbiorcy, silnik w strefie osoby, (3) języki alarmów na start PL i EN, DE ukryte do weryfikacji, CS/UK później, (4) w ustawieniach odbiorcy tylko język/strefa/12-24 h, (5) e-mail dla innych odbiorców osobno. Migracja 041 locale. Nowa zależność backendu (`intl-messageformat`) wymaga uzasadnienia w planie mechanizmu.
- Rozstrzygnięcie sprzeczności: formatery glikemii (`formatGlucose`, `formatGlucoseDelta`, `formatGlucoseRange`) i etykiety jednostek w `backend/src/i18n/format.ts` wołają `toDisplay` z `backend/src/domain/glucose-units.ts` (plan-units-backend potwierdził; plan-i18n-recipients w korekcie 10/11 pisał odwrotnie, wiadomość 08:29:30 to rozstrzyga; sprawdzić, czy zaktualizował).

## 7. Uzgodnienia między planami (kontrakty)
- Migracje: 037 regiony (+ `accounts.country`), 038 `consent_records` (jeden dziennik zgód), 039 telemetria węzłów, 040 jednostki, 041 locale. Kolejność scalania: P11 → region (037, 038, D, 039) → units K1 → i18n R3 → units K2 → K4 → K5; K1 może wcześniej. Po scaleniu przeliczyć `CONTRACT-DIFF.md` i `docs/schema.sql` (`npm run schema:dump`), nie scalać ich ręcznie.
- Kraj konta: wyłącznie `plan-region-model` (`accounts.country`, ISO-2 wielkie litery, `countryForCheckout`, `GET /v1/me` → `country`, `PUT /v1/me/country`); units i i18n tylko z niego korzystają (i18n: tylko podpowiedź przy rejestracji, nigdy zmiana locale po fakcie).
- Reguły prawne, flagi i ceny w kodzie (`region-rules.ts`), nie w bazie. AAPS: plan ∧ region danych ∧ rynek, 403 `feature_not_in_region` na 15 trasach `/v1/me/aaps*`.
- Zadania 2–4 muszą być stopniowe i zgodne z równoległymi kopiami (P11): punkt styku `restore-instances.ts`, `host_backup_alert`.

## 8. Agenci (stan 10:35)
`plan-offsite` (running), fork `a269b11e015bc9721` K3 (running), `plan-restore` (idle, plan S3/VPS nieaktualny), `plan-region-model` / `plan-region-dataplane` / `plan-region-product` (idle, czekają na „ok”), `plan-units-backend` (idle), `plan-units-front`, `plan-i18n-mechanism`, `plan-i18n-recipients`, `plan-i18n-site` (running).

## 9. Kolejność działań teraz
1. Czekać na raporty `plan-units-front`, `plan-i18n-mechanism`, `plan-i18n-site`; po nich zapisać pliki (skrypt), złożyć `zbiorczy-jednostki.md` i `zbiorczy-i18n.md`, przedstawić jednostki i i18n właścicielowi z pytaniami i rekomendacjami (bez uruchamiania implementacji przed „ok”).
2. „ok” na regiony → uruchomić fazę A (opis w sekcji 5).
3. Raport `plan-offsite` o H0 → przygotować wdrożenie i poprosić o „scal i wdróż” (termin: najpóźniej sob. 10.10).
4. Otwarte sprawy właściciela z wydania: włączyć Stripe Customer Portal; próbny zakup kartą testową z „Kupuję jako firma”; zdecydować, co ma plan Standard (dziś 6 funkcji, bez ICE, Leków, Trybów); zdanie o kopiach (13 miesięcy) do polityki prywatności dopisać przy okazji.
