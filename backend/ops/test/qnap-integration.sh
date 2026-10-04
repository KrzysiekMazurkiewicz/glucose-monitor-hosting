#!/usr/bin/env bash
[ -n "${BASH_VERSION:-}" ] || { command -v bash >/dev/null 2>&1 && exec bash "$0" "$@"; echo 'Ten skrypt wymaga bash (tablice). Uruchom: bash qnap-integration.sh' >&2; exit 1; }
# Testy backendu (w tym integracyjne) na QNAP-ie, bez GitHub Actions i bez ruszania czegokolwiek poza własnymi zasobami.
#
# Co tworzy (i tylko to): sieć `ghtest-net`, kontener `ghtest-pg` (Postgres), kontener `ghtest-node` (Node, jednorazowy).
# Wszystko jest sprzątane na końcu (trap). Nie dotyka innych kontenerów, sieci, wolumenów ani katalogów.
# Kod bierze z katalogu SRC (rozpakowana kopia gałęzi, NIE katalog stagingu ani produkcji): tam zapisze node_modules.
#
# Kod: w przeglądarce pobierz zip gałęzi (github.com/KrzysiekMazurkiewicz/glucose-monitor-hosting/archive/refs/heads/cursor/domain-cutover-review-fixes-0437.zip),
# wgraj do NOWEGO katalogu (np. /share/Container/glucohost-test), rozpakuj, SRC = ten_katalog/<rozpakowany>/backend.
# Wymaga internetu dla kontenerów (obrazy Docker Hub, npm ci), ok. 1,5 GB RAM i kilku GB na dysku na czas testu.
#
# Użycie:
#   SRC=/share/Container/glucohost-test/backend ./qnap-integration.sh                 # domyślnie: testy cutoveru + trasy + schemat
#   SRC=... ./qnap-integration.sh test/integration/domain-cutover.test.ts             # własny filtr plików
#   SRC=... ALL=1 ./qnap-integration.sh                                               # cały zestaw backendu (wolniej)
# Zmienne: PG_IMAGE (domyślnie postgres:18-alpine), NODE_IMAGE (node:24-bookworm-slim), PG_MEM (512m), NODE_MEM (2g).
set -euo pipefail

SRC="${SRC:?ustaw SRC=<katalog backend z rozpakowaną gałęzią testową>}"
PG_IMAGE="${PG_IMAGE:-postgres:18-alpine}"
NODE_IMAGE="${NODE_IMAGE:-node:24-bookworm-slim}"
PG_MEM="${PG_MEM:-512m}"
NODE_MEM="${NODE_MEM:-2g}"
NET=ghtest-net
PG=ghtest-pg
ND=ghtest-node

[ -f "$SRC/package.json" ] && [ -d "$SRC/test" ] || { echo "SRC nie wygląda na katalog backend (brak package.json albo test/): $SRC" >&2; exit 1; }
case "$SRC" in *glucohost-staging*) echo "SRC wskazuje na katalog stagingu. Użyj osobnej, rozpakowanej kopii." >&2; exit 1;; esac
command -v docker >/dev/null || { echo "Brak docker w PATH (Container Station)." >&2; exit 1; }

# nie nadpisuj cudzych zasobów o tych samych nazwach
for n in "$PG" "$ND"; do
  if docker ps -a --format '{{.Names}}' | grep -qx "$n"; then echo "Kontener $n już istnieje. Usuń go ręcznie (docker rm -f $n), jeśli to pozostałość po poprzednim teście." >&2; exit 1; fi
done

cleanup() {
  docker rm -fv "$ND" "$PG" >/dev/null 2>&1 || true   # -v: usuwa też anonimowy wolumen Postgresa
  docker network rm "$NET" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null
docker run -d --name "$PG" --network "$NET" --memory "$PG_MEM" \
  -e POSTGRES_PASSWORD=pw -e POSTGRES_USER=postgres \
  "$PG_IMAGE" -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=300 >/dev/null

echo "Czekam na Postgresa..."
for i in $(seq 1 60); do
  docker exec "$PG" pg_isready -U postgres >/dev/null 2>&1 && break
  sleep 1
  [ "$i" = 60 ] && { echo "Postgres nie wstał w 60 s." >&2; docker logs "$PG" | tail -20 >&2; exit 1; }
done

if [ "$#" -gt 0 ]; then FILES=("$@")
elif [ "${ALL:-0}" = 1 ]; then FILES=()
else FILES=(test/integration/domain-cutover.test.ts test/integration/traefik-routing.test.ts test/integration/schema.test.ts test/unit/cutover-review.test.ts test/unit/cutover-scope.test.ts test/unit/domain-cutover-args.test.ts)
fi

set +e
docker run --rm --name "$ND" --network "$NET" --memory "$NODE_MEM" -u "$(id -u):$(id -g)" -v "$SRC":/app -w /app \
  -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e TEST_DATABASE_URL="postgres://postgres:pw@$PG:5432/postgres" -e CI=true \
  "$NODE_IMAGE" bash -c 'npm ci --no-audit --no-fund && npx tsc --noEmit && npx vitest run "$@"' _ ${FILES[@]+"${FILES[@]}"}
code=$?
set -e
echo
[ "$code" = 0 ] && echo "TESTY: ZIELONO" || echo "TESTY: CZERWONO (kod $code)"
exit "$code"
