# STATUS (5.10.2026, ok. 12:00)

Format wg handoffu właściciela: zadanie / plan / czeka na ok / wdrożenie krok X z Y / scalone / migracja / co blokuje. Odpowiedzi do właściciela po polsku, zaczynają się od „DECYZJA:” albo „INFO:”, najwyżej jedna DECYZJA naraz, bez raportów agentów w kawałkach.

**Kanoniczne miejsce planów: repo, gałąź `plans/2026-10`, `backend/docs/plans/`** (`scratchpad/plans/` to kopia robocza; do tej samej gałęzi pisze też druga sesja Claude: przed pushem `git fetch` i rebase, nigdy force). Pierwszeństwo: `HANDOFF-2026-10-05.md` > pakiet promptów `PROMPTY-CLAUDE-CODE-v3.md` > plany zbiorcze lidera > plany agentów (późniejsza korekta ważniejsza od wcześniejszej części). Czat główny właściciela jest nadrzędny wobec plików.

| Zadanie | Plan | Czeka na ok | Wdrożenie (krok X z Y) | Scalone | Migracja | Co blokuje |
|---|---|---|---|---|---|---|
| P11-GD kopie na Google Drive | `plan-offsite.md` (części 10–18), `zbiorczy-kopie-p11-gd.md` | nie (zatwierdzone) | 0 z 3 (H0 hotfix; pełna wersja krokiem 08; `10-drill.sh`) | nie (gałęzie `claude/p11-gd-*`, base 250ceda) | brak | raport H0/K1a od `plan-offsite`; fork K3 w toku; właściciel: Audience OAuth i token, `restic.drill.pass`, hasło restic w menedżerze; termin H0: najpóźniej sob. 10.10 |
| P16 i18n | `zbiorczy-i18n.md` | zatwierdzone 5.10 w całości (+ a, b, c) | – | nie | 041 | spike IB0/IF0 w toku (agent `spike-i18n`) → go/no-go pokazać właścicielowi; potem IF1a; IB1 czeka na UB1; scalanie po regionach lite |
| P13 jednostki | `zbiorczy-jednostki.md` | tak (2. w kolejności przeglądu), 9 decyzji | – | nie | 040 | „ok”; hotfix UF0 (edytor terapii w mmol/L cicho zmienia wartości, zweryfikowane) po „tak” właściciela; UB1 jako krok wstępny P16 |
| P14 regiony (lite) | `zbiorczy-regiony.md` (zakres lite; Załącznik A = pełny, odroczony) | tak (3. w kolejności), 4 decyzje | – | nie | 037 (038 i 039 zarezerwowane) | „ok”; scalane przed P16 |
| P2, P4, P1, P3, P15, P9, P12, P5, P8, P6, P7, P10 | – | – | – | nie | – | nierozpoczęte (kolejność z pakietu promptów) |

## Decyzje właściciela, które obowiązują (5.10.2026)
- Migracje: 037 regiony, 040 jednostki, 041 locale (bez przenumerowania); 038 i 039 zarezerwowane na dziennik zgód (otwarcie USA) i telemetrię węzłów (przeprowadzka na hosting); luki dopuszczalne.
- Regiony „lite” (handoff, decyzja 5): kraj konta, pole regionu, rejestr z jednym serwerem, flaga AAPS per region, kolumna w adminie, inwentarz tabel z danymi zdrowotnymi; USA/Kanada na liście oczekujących, bez instancji; orkiestrator wielowęzłowy i naprawa usuwania osoby przy przeprowadzce na hosting; dziennik zgód przy otwarciu USA.
- Kopie: Google Drive (15 TB; w wiadomości z ok. 11:35 pole było puste, przyjęto 15 TB z wcześniejszej wypowiedzi), retencja zdalnej kopii 30 dziennych + 12 miesięcznych, alarmy kwoty 80/95% ZOSTAJĄ; plan S3/VPS w `archive/plan-offsite-s3-faza2.md`, agent `plan-restore` zatrzymany.
- i18n zatwierdzone w całości (16 decyzji z rekomendacjami): obraz OG dostarczy właściciel (do tego czasu zaślepka i `TODO(owner)`), komunikaty `safety` po niemiecku zostają `draft`, panel DE nie wchodzi do menu przed weryfikacją native speakera, spike IB0/IF0 pierwszy.
- Kolejność scalania: K1a (P11) → faza A regionów (lite) → P16 → P13. Jedno wdrożenie naraz; nie więcej niż 2 forki wdrożeniowe równolegle; krok 08 i wszystko produkcyjne tylko za osobną zgodą, poza oknem 00:50–01:30. Formater glikemii należy do i18n (`i18n/format.ts`), moduł jednostek daje tylko liczby; kanonicznie mg/dL.
- Nie wdrażam niczego bez jego „scal i wdróż”; SSH tylko na jego polecenie w głównym czacie.

## Stan techniczny
- `origin/main` = 6dc6de3 (PR #92, #93), staging QNAP wdrożony 5.10 o 08:03 (obrazy `cand-6dc6de3`, migracje 031–036, nginx i front zweryfikowane SHA). Punkty cofnięcia: tagi `rollback-20261005`, zrzut `backups/glucohost-20261005-080104.sql.gz`, `web.bak-front-1005-0804`, `nginx.conf.bak-1005-0803`. Lokalny `main` jest 251 commitów za: bazą wszystkich gałęzi jest `origin/main`.
- P11-GD gałęzie (worktree `scratchpad/wt-p11-*`, bez pusha): base 250ceda (scalone H0, K2a, K1a, K4), h0-hotfix 15e92e5, k1a-api 429726b, k1b-front 9f4768e, k2a-helpers 6c657bf, k2b-sync da90369, k4-docs 0e846b7, k3-drill 250ceda + niezatwierdzone pliki (fork `a269b11e015bc9721`, nie dublować). Pierwsze wysłanie na Drive w dzień; stary kontener może zacząć kopiować na Drive od nocy 01:00, bo `rclone.conf` już leży w `secrets/`.
- Agenci: `plan-offsite` (running, koordynuje P11-GD), fork K3 (running), `spike-i18n` (running, spike IB0/IF0 w worktree `scratchpad/wt-spike-i18n`, wynik do `plans/spike-i18n-wynik.md`); wszyscy planiści regionów, jednostek i i18n idle (plany skończone, nie budzić bez potrzeby); `plan-restore` zatrzymany.
- Do zrobienia przez właściciela (nic za niego): Audience w Google Cloud i ewentualnie „Publish app” + nowy token w `rclone.conf`; `restic.drill.pass` wpisane z menedżera (0600), hasło `restic.pass` w menedżerze i na papierze; Stripe Customer Portal; próbny zakup kartą testową z „Kupuję jako firma”; decyzja, co ma plan Standard (dziś 6 funkcji); obraz OG 1200×630; prawnik health-tech; dostawca hostingu (Hetzner/OVH).

## Pliki i skrypty (scratchpad)
- `plan-<agent>.md`, `zbiorczy-*.md`, `archive/` w repo; w scratchpadzie `_extract_agents.py` (odtwarza `plan-*.md` z transkryptu), `_extract_mine.py`, `_split_s3.py`, `_sync_to_repo.sh` (kopiuje wygenerowane pliki do worktree `scratchpad/wt-plans`; pliki pisane ręcznie edytować w worktree: `README.md`, `zbiorczy-i18n.md`, `zbiorczy-jednostki.md`, `zbiorczy-regiony.md`, `zbiorczy-kopie-p11-gd.md`).
- Zasady stałe: testy tylko w `/share/Container/glucohost-test` i `ghtest-*`, wdrożenia tylko do stosu `glucohost-staging`; nie ruszać `ns-*`, cudzych Nightscoutów ani innych kontenerów (w tym `ikze`); nie wyświetlać i nie zmieniać `.env*` ani `secrets/`; jedno połączenie SSH naraz, agenci nigdy po SSH; bez force-pusha; asercji testów nie zmieniać po cichu („CONTRACT CHANGE”); commity kończą się `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`; `00-wgraj-kopie.sh` zawsze z jawnym refem; środowisko QNAP: pamięć `qnap-backend-test-runs.md`.

## Kolejność działań teraz
1. Wynik spike’u IB0/IF0 (go/no-go) → pokazać właścicielowi; potem IF1a (mały PR) i dalej wg `zbiorczy-i18n.md` §6, scalanie po regionach lite.
2. Właściciel przegląda jednostki, potem regiony (lite) i mówi „ok”.
3. Raport `plan-offsite` o H0 → przygotować wdrożenie i poprosić o „scal i wdróż” (najpóźniej sob. 10.10).
4. Hotfix UF0 po „tak” właściciela.
