# Runner testów frontu na QNAP-ie (narzędzie robocze)

Odpowiednik `backend/ops/test/qnap-ci.sh` dla frontu: `git archive` wskazanego refa na QNAP-ie, weryfikacja SHA-256 każdego pliku, potem w jednorazowym kontenerze node (jako zwykły użytkownik) `npm ci`, `npx tsc -b --noEmit`, `npm run lint`, `npx vitest run --maxWorkers=3` z `TZ=UTC` (bez UTC pada `alerts.test.tsx`). Zasady jak w runnerze backendu: jedno połączenie SSH naraz, kopia w nowym podkatalogu, sprzątanie własnych zasobów (`ghtest-front-node`).

Użycie (z katalogu klona repo, oba pliki obok siebie): `QNAP=użytkownik@adres LOGDIR=./logi ./qnap-ci-front.sh origin/main` albo lokalny ref gałęzi. `qnap-ci-front.sh` to kopia `qnap-ci.sh` z podmienionym skryptem wewnętrznym (`qnap-front-inner.sh`). Nie uruchamiaj równolegle z runnerem backendu (wspólna blokada `.ci.lock`). Kandydat do przeniesienia do `backend/ops/test/` osobnym PR-em.
