#!/usr/bin/env bash
# „CI na QNAP-ie": testy backendu dowolnych gałęzi/commitów, bez GitHub Actions. Uruchamiaj z komputera deweloperskiego, w klonie repo.
#
# Dla każdego refa po kolei: git archive -> NOWY podkatalog na QNAP-ie -> weryfikacja SHA-256 każdego pliku -> qnap-integration.sh (wersja z TEGO klonu,
# nałożona na kod gałęzi: starsze gałęzie jej nie mają) -> log lokalnie -> podsumowanie -> sprzątanie kopii.
# Połączenia SSH idą jedno po drugim, nigdy równolegle: krótkie polecenia, także przy czekaniu na wynik (odpytywanie co POLL s). Test działa odłączony
# na QNAP-ie ( trap '' HUP; ... ) &, więc zerwane łącze go nie przerywa.
#
# Użycie (z katalogu repo):
#   QNAP=użytkownik@adres backend/ops/test/qnap-ci.sh origin/cursor/foo origin/main          # cały zestaw backendu dla każdego refa
#   QNAP=... FILES="test/integration/a.test.ts test/unit/b.test.ts" backend/ops/test/qnap-ci.sh origin/cursor/foo   # tylko wskazane pliki
#   KEEP=1 QNAP=... backend/ops/test/qnap-ci.sh REF     # nie usuwaj kopii i logów na QNAP-ie po teście
# Zmienne: QNAP (wymagana), BASE (katalog roboczy na QNAP-ie, domyślnie /share/Container/glucohost-test), LOGDIR (lokalnie, domyślnie ./qnap-ci-logs),
#          POLL (co ile s pytać o wynik, 45), TIMEOUT (ile s czekać na jeden ref, 2400), FILES (puste = cały zestaw, ALL=1 w qnap-integration.sh).
# Na QNAP-ie tworzy tylko: $BASE/ci-<ref>-<sha>/ (kopia), $BASE/ci-<ref>-<sha>-logs/ (log), blokadę $BASE/.ci.lock; zasoby ghtest-* tworzy i sprząta
# qnap-integration.sh. Obraz ghtest-node-tools:1 zostaje do ponownego użycia (docker rmi ghtest-node-tools:1, gdy niepotrzebny).
# Kod wyjścia: 0 = wszystko zielone, 1 = któryś ref czerwony, 2 = błąd infrastruktury (SSH, timeout, niezgodna kopia).
set -uo pipefail

QNAP="${QNAP:?ustaw QNAP=użytkownik@adres}"
BASE="${BASE:-/share/Container/glucohost-test}"
LOGDIR="${LOGDIR:-$PWD/qnap-ci-logs}"
POLL="${POLL:-45}"
TIMEOUT="${TIMEOUT:-2400}"
FILES="${FILES:-}"
KEEP="${KEEP:-0}"
# SLOT (puste = jak dotąd): numer drugiego/trzeciego równoległego przebiegu. Własna blokada $BASE/.ci.lock.$SLOT i własny prefiks zasobów ghtest-s$SLOT
# (kontenery ghtest-s$SLOT-pg/-node, sieć ghtest-s$SLOT-net), więc przebiegi z różnych slotów nie wchodzą sobie w drogę. Zasada: jedno połączenie SSH na SLOT.
SLOT="${SLOT:-}"; LOCKSUF="${SLOT:+.$SLOT}"; GHP="ghtest${SLOT:+-s$SLOT}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DOCKER_PATH='export PATH=/share/CACHEDEV1_DATA/.qpkg/container-station/bin:$PATH'
[ "$#" -gt 0 ] || { echo "Podaj co najmniej jeden ref, np. origin/cursor/foo" >&2; exit 2; }
[ -f "$HERE/qnap-integration.sh" ] || { echo "Brak $HERE/qnap-integration.sh" >&2; exit 2; }
if command -v shasum >/dev/null 2>&1; then SHA256=(shasum -a 256); else SHA256=(sha256sum); fi

rssh() { ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 "$QNAP" "$@"; }   # zawsze jedno połączenie naraz
mkdir -p "$LOGDIR"
TMP="$(mktemp -d)"
LOCKED=0
finish() { rm -rf "$TMP"; [ "$LOCKED" = 0 ] || rssh "rmdir '$BASE/.ci.lock$LOCKSUF'" >/dev/null 2>&1 || true; }
trap finish EXIT

rssh "mkdir '$BASE/.ci.lock$LOCKSUF'" 2>/dev/null || { echo "Blokada $BASE/.ci.lock$LOCKSUF istnieje (inny przebieg tego slotu albo pozostałość po przerwanym). Sprawdź: ssh $QNAP 'ls -la $BASE'; usuń ręcznie: rmdir $BASE/.ci.lock$LOCKSUF" >&2; exit 2; }
LOCKED=1

SUMMARY=()
WORST=0
ABORT=0
bump() { [ "$1" -le "$WORST" ] || WORST="$1"; }

run_ref() {
  local ref="$1" sha label dir logs src t0 raw clean rc state res_line files_line tests_line failed secs
  git rev-parse --verify -q "$ref^{commit}" >/dev/null || { SUMMARY+=("$ref | BRAK REFA"); bump 2; return; }
  sha="$(git rev-parse --short=7 "$ref^{commit}")"
  label="$(printf '%s' "${ref#origin/}" | tr -c 'A-Za-z0-9._-' '-' | cut -c1-40)"
  dir="$BASE/ci-$label-$sha"; logs="$dir-logs"; src="$TMP/src-$label"
  raw="$LOGDIR/$label-$sha.raw.log"; clean="$LOGDIR/$label-$sha.log"
  echo; echo "=== $ref ($sha) ==="

  # 1) kopia wzorcowa lokalnie + manifest SHA-256 każdego pliku
  rm -rf "$src"; mkdir -p "$src"
  git archive --format=tar "$ref" | tar -x -C "$src" || { SUMMARY+=("$ref | BŁĄD git archive"); bump 2; return; }
  ( cd "$src" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 "${SHA256[@]}" | LC_ALL=C sort ) > "$TMP/local.sha"

  # 2) wgranie do NOWEGO podkatalogu (mkdir bez -p: nic nie nadpisze) i manifest z QNAP-u
  git archive --format=tar "$ref" | rssh "set -e; mkdir '$dir' '$logs'; cd '$dir'; tar -xf -; find . -type f | LC_ALL=C sort | while read -r f; do sha256sum \"\$f\"; done" \
    | LC_ALL=C sort > "$TMP/remote.sha" || { SUMMARY+=("$ref | BŁĄD wgrania (SSH/tar)"); bump 2; return; }
  if ! diff -q "$TMP/local.sha" "$TMP/remote.sha" >/dev/null; then
    echo "NIEZGODNA kopia na QNAP-ie:"; diff "$TMP/local.sha" "$TMP/remote.sha" | head -5
    SUMMARY+=("$ref | NIEZGODNA KOPIA (zostawiona: $dir)"); bump 2; return
  fi
  echo "kopia zgodna: $(wc -l < "$TMP/local.sha" | tr -d ' ') plików, SHA-256 identyczne"

  # 3) skrypt testowy z tego klona + opakowanie uruchamiane odłączone
  rssh "cat > '$logs/qnap-integration.sh'; cat > '$logs/run.sh' <<'WRAP'
#!/bin/bash
L=\$1; D=\$2; shift 2
date +%s > \"\$L/start\"
SRC=\"\$D/backend\" bash \"\$L/qnap-integration.sh\" \"\$@\" > \"\$L/log\" 2>&1
echo \"exit=\$?\" > \"\$L/exit\"
date +%s > \"\$L/end\"
WRAP
$DOCKER_PATH
( trap '' HUP; $( [ -n "$FILES" ] || printf 'ALL=1 ' )GHTEST_PREFIX='$GHP' exec bash '$logs/run.sh' '$logs' '$dir' $FILES ) > /dev/null 2>&1 < /dev/null &
echo started" < "$HERE/qnap-integration.sh" >/dev/null || { SUMMARY+=("$ref | BŁĄD startu testu"); bump 2; return; }

  # 4) czekanie: krótkie, sekwencyjne zapytania
  t0=$SECONDS; state=""
  while :; do
    sleep "$POLL"
    state="$(rssh "[ -f '$logs/exit' ] && cat '$logs/exit' || echo RUNNING" 2>/dev/null || echo SSHFAIL)"
    [ "$state" = RUNNING ] || [ "$state" = SSHFAIL ] && { [ $((SECONDS - t0)) -lt "$TIMEOUT" ] && continue; state=TIMEOUT; }
    break
  done
  secs=$((SECONDS - t0))
  if [ "$state" = TIMEOUT ]; then echo "TIMEOUT po ${secs}s: test nadal działa na QNAP-ie ($logs), przerywam kolejkę"; SUMMARY+=("$ref | TIMEOUT (log: $logs)"); bump 2; ABORT=1; return; fi

  # 5) log lokalnie + podsumowanie
  rssh "cat '$logs/log'" > "$raw" 2>/dev/null || true
  perl -pe 's/\e\[[0-9;]*m//g' "$raw" > "$clean"
  rc="${state#exit=}"
  files_line="$(grep -E '^ *Test Files' "$clean" | tail -1 | sed -E 's/^ +//')"
  tests_line="$(grep -E '^ +Tests ' "$clean" | tail -1 | sed -E 's/^ +//')"
  res_line="$(grep -E '^TESTY: ' "$clean" | tail -1)"
  failed="$(grep -E '^ FAIL ' "$clean" | sed -E 's/^ FAIL +//' | sort -u | cut -c1-160)"
  echo "${res_line:-brak linii TESTY (kod $rc)}   | $files_line | $tests_line | ${secs}s"
  [ -z "$failed" ] || { echo "nieudane testy:"; printf '  %s\n' "$failed" | head -40; }
  SUMMARY+=("$ref ($sha) | ${res_line:-brak linii TESTY (kod $rc)} | $files_line | $tests_line | ${secs}s | $clean")
  [ "$rc" = 0 ] || bump 1

  # 6) sprzątanie kopii i logów na QNAP-ie; kontrola, że nic z ghtest-* nie zostało
  if [ "$KEEP" = 1 ]; then echo "KEEP=1: zostawiam $dir i $logs"; return; fi
  rssh "rm -rf '$dir' '$logs'; $DOCKER_PATH; docker ps -a --format '{{.Names}}' | grep '^$GHP-' || true; docker network ls --format '{{.Name}}' | grep '^$GHP-' || true; docker volume ls -qf dangling=true | wc -l | sed 's/^/wolumeny dangling: /'" \
    | sed 's/^/  QNAP po sprzątaniu: /'
}

for ref in "$@"; do run_ref "$ref"; [ "$ABORT" = 0 ] || break; done

echo; echo "================= PODSUMOWANIE ================="
printf '%s\n' "${SUMMARY[@]}" | tee "$LOGDIR/podsumowanie-$(date +%Y%m%d-%H%M%S).txt"
echo "Logi lokalnie: $LOGDIR"
exit "$WORST"
