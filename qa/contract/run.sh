#!/usr/bin/env bash
# Świeży launcher (embedded-postgres + fake'i) → testy → sprzątanie. Nie rusza node serve.mjs na :4173.
# Zmienne: SMOKE_API_PORT/SMOKE_CTRL_PORT/SMOKE_PG_PORT (domyślnie 3000/3001/54777), argumenty = prefiksy obszarów (np. 01 02).
set -u
D="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"   # katalog tego skryptu (qa/contract)
ROOT="${REPO_ROOT:-$(cd "$D/../.." && pwd)}"          # układ repo: $ROOT/{app,backend,qa/contract,smoke}
export REPO_ROOT="$ROOT"
cd "$D"
stop() { if [ -f launcher.pid ]; then P=$(cat launcher.pid); kill -TERM -- -"$P" 2>/dev/null; sleep 3; kill -KILL -- -"$P" 2>/dev/null; rm -f launcher.pid; fi; }
stop
[ -f launcher.out.log ] && mv launcher.out.log launcher.prev.log
cd "$ROOT/smoke"
SMOKE_ENV='{"NODE_MEMORY_MB":"40000","NODE_RESERVE_MB":"3000"}' setsid nohup "$ROOT/smoke/node_modules/.bin/tsx" launcher.ts > "$D/launcher.out.log" 2>&1 &
echo $! > "$D/launcher.pid"
cd "$D"
for i in $(seq 1 40); do grep -q "SMOKE READY" launcher.out.log && break; sleep 1; done
grep -q "SMOKE READY" launcher.out.log || { echo "launcher nie wystartował"; cat launcher.out.log; stop; exit 2; }
node build-adapter.mjs || { echo "build adaptera frontu (esbuild) nie powiódł się"; stop; exit 3; }
npx tsx run.ts "$@"; RC=$?
cp launcher.out.log launcher.final.log 2>/dev/null
stop
exit $RC
