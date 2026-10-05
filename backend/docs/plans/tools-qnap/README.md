# Runner testów frontu na QNAP-ie (narzędzie robocze)

Odpowiednik `backend/ops/test/qnap-ci.sh` dla frontu: `git archive` wskazanego refa na QNAP-ie, weryfikacja SHA-256 każdego pliku, potem w jednorazowym kontenerze node (jako zwykły użytkownik) `npm ci`, `npx tsc -b --noEmit`, `npm run lint`, `npx vitest run --maxWorkers=3` z `TZ=UTC` (bez UTC pada `alerts.test.tsx`). Zasady jak w runnerze backendu: jedno połączenie SSH naraz, kopia w nowym podkatalogu, sprzątanie własnych zasobów (`ghtest-front-node`).

Użycie (z katalogu klona repo, oba pliki obok siebie): `QNAP=użytkownik@adres LOGDIR=./logi ./qnap-ci-front.sh origin/main` albo lokalny ref gałęzi. `qnap-ci-front.sh` to kopia `qnap-ci.sh` z podmienionym skryptem wewnętrznym (`qnap-front-inner.sh`). Nie uruchamiaj równolegle z runnerem backendu (wspólna blokada `.ci.lock`). Kandydat do przeniesienia do `backend/ops/test/` osobnym PR-em.

## Równoległe przebiegi (sloty)

`qnap-ci-slot.sh` to kopia `backend/ops/test/qnap-ci.sh` (leży obok `qnap-integration.sh`) z jedną różnicą: zmienna `SLOT` (puste = jak dotąd) nadaje przebiegowi własną blokadę `$BASE/.ci.lock.$SLOT` i własny prefiks zasobów `ghtest-s$SLOT-*` (sieć, `-pg`, `-node`), dzięki czemu dwa przebiegi z różnych slotów nie wchodzą sobie w drogę. Zasada właściciela (5.10.2026): najwyżej dwa połączenia SSH naraz, jedno na slot; domyślny slot to `qnap-ci.sh` bez `SLOT`, drugi to `SLOT=2`. NAS: AMD Ryzen Embedded V1500B (4 rdzenie), 24 GB RAM, żywe `ns-*` rodziny i staging na tym samym urządzeniu, więc gdy czas przebiegu rośnie o >30% albo pojawiają się timeouty, wróć do jednego. Kandydat do przeniesienia do `backend/ops/test/` osobnym PR-em.
