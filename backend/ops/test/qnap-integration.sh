#!/usr/bin/env bash
[ -n "${BASH_VERSION:-}" ] || { command -v bash >/dev/null 2>&1 && exec bash "$0" "$@"; echo 'Ten skrypt wymaga bash (tablice). Uruchom: bash qnap-integration.sh' >&2; exit 1; }
# Testy backendu (w tym integracyjne) na QNAP-ie, bez GitHub Actions i bez ruszania czegokolwiek poza własnymi zasobami.
#
# Co tworzy (i tylko to): kontener `ghtest-pg` (Postgres, w domyślnej sieci bridge) i kontener `ghtest-node` (Node, jednorazowy, w przestrzeni sieciowej
# Postgresa: łączy się z nim przez 127.0.0.1, a internet dla npm ma przez domyślny bridge). Bez własnej sieci Dockera: na QNAP-ie każde
# `docker network create/rm` przebudowuje Virtual Switch w QTS i restartuje kontener webtop (pulpit właściciela).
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
# Obraz testowy `ghtest-node-tools` powstaje raz (node + openssl, jq, git: wymagają ich testy kopii zapasowych; libcurl4: mongod z mongodb-memory-server
# w testach change streams) i zostaje do ponownego użycia; usuń go, gdy niepotrzebny: docker rmi ghtest-node-tools:2 (dawny :1 bez libcurl4 też można usunąć). Całe repo (rodzic katalogu SRC) jest montowane jako /repo i dostaje `git init`,
# bo test .gitignore woła `git check-ignore` względem katalogu głównego repo (kopia z `git archive` nie ma .git).
# Na QNAP-ie nie ma nohup: w tle uruchamiaj tak: ( trap '' HUP; ALL=1 SRC=... bash ...qnap-integration.sh > log 2>&1 ) &
# Zmienne: PG_IMAGE (domyślnie postgres:18-alpine), NODE_IMAGE (node:24-bookworm-slim), PG_MEM (512m), NODE_MEM (2g), GHTEST_PREFIX (ghtest: prefiks nazw kontenerów).
# Działa też lokalnie (Docker Desktop): na kopii z `git archive`, np. GHTEST_PREFIX=ghlocal-x SRC=/tmp/kopia/backend bash qnap-integration.sh test/unit/x.test.ts
set -euo pipefail

SRC="${SRC:?ustaw SRC=<katalog backend z rozpakowaną gałęzią testową>}"
PG_IMAGE="${PG_IMAGE:-postgres:18-alpine}"
NODE_IMAGE="${NODE_IMAGE:-node:24-bookworm-slim}"
PG_MEM="${PG_MEM:-512m}"
NODE_MEM="${NODE_MEM:-2g}"
TOOLS_IMAGE="ghtest-node-tools:2"   # :2 = :1 + libcurl4 (mongod); nowy tag, żeby stary obraz bez biblioteki nie został użyty
P="${GHTEST_PREFIX:-ghtest}"   # prefiks nazw zasobów; lokalnie kilka przebiegów naraz: GHTEST_PREFIX=ghlocal-<nazwa>
PG="$P-pg"
ND="$P-node"

REPO_DIR="$(cd "$SRC/.." && pwd)"
[ -f "$SRC/package.json" ] && [ -d "$SRC/test" ] || { echo "SRC nie wygląda na katalog backend (brak package.json albo test/): $SRC" >&2; exit 1; }
case "$SRC" in *glucohost-staging*) echo "SRC wskazuje na katalog stagingu. Użyj osobnej, rozpakowanej kopii." >&2; exit 1;; esac
command -v docker >/dev/null 2>&1 || export PATH="$PATH:/share/CACHEDEV1_DATA/.qpkg/container-station/bin"
command -v docker >/dev/null || { echo "Brak docker w PATH (Container Station)." >&2; exit 1; }

# nie nadpisuj cudzych zasobów o tych samych nazwach
for n in "$PG" "$ND"; do
  if docker ps -a --format '{{.Names}}' | grep -qx "$n"; then echo "Kontener $n już istnieje. Usuń go ręcznie (docker rm -f $n), jeśli to pozostałość po poprzednim teście." >&2; exit 1; fi
done

BUILD_CFG=""
cleanup() {
  docker rm -fv "$ND" "$PG" >/dev/null 2>&1 || true   # -v: usuwa też anonimowy wolumen Postgresa
  [ -z "$BUILD_CFG" ] || rm -rf "$BUILD_CFG"
}
trap cleanup EXIT

if ! docker image inspect "$TOOLS_IMAGE" >/dev/null 2>&1; then
  echo "Buduję obraz $TOOLS_IMAGE (node + openssl, jq, git, libcurl4), jednorazowo..."
  TOOLS_DOCKERFILE="$(printf 'FROM %s\nRUN apt-get update && apt-get install -y --no-install-recommends openssl jq git ca-certificates libcurl4 && rm -rf /var/lib/apt/lists/*' "$NODE_IMAGE")"
  if ! printf '%s\n' "$TOOLS_DOCKERFILE" | docker build -q -t "$TOOLS_IMAGE" - >/dev/null 2>&1; then
    # Container Station (QNAP) kieruje konfigurację dockera zwykłego użytkownika do .qpkg/container-station/homes/<user>, którego to konto nie utworzy
    # (docker build/buildx: "mkdir ...: permission denied"). Druga próba z własnym, tymczasowym DOCKER_CONFIG obok kopii repo, sprzątanym w trapie.
    # Pierwsza próba jest zwykła, bo pusty DOCKER_CONFIG zgubiłby np. kontekst demona Docker Desktop (Mac).
    BUILD_CFG="$(mktemp -d "$REPO_DIR.dockercfg.XXXXXX")"
    printf '%s\n' "$TOOLS_DOCKERFILE" | DOCKER_CONFIG="$BUILD_CFG" docker build -q -t "$TOOLS_IMAGE" - >/dev/null
  fi
fi

docker run -d --name "$PG" --memory "$PG_MEM" \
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
# GIT_CONFIG_*: safe.directory=* (właściciel zamontowanego /repo bywa inny niż użytkownik w kontenerze, np. Docker Desktop na Macu; bez tego
# `git check-ignore` w teście .gitignore kończy się kodem 128 „dubious ownership"). Na QNAP-ie (zgodny UID) nic nie zmienia.
docker run --rm --name "$ND" --network "container:$PG" --memory "$NODE_MEM" -u "$(id -u):$(id -g)" -v "$REPO_DIR":/repo -w /repo/backend \
  -e HOME=/tmp -e npm_config_cache=/tmp/.npm \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
  -e TEST_DATABASE_URL="postgres://postgres:pw@127.0.0.1:5432/postgres" -e CI=true \
  "$TOOLS_IMAGE" bash -c '[ -d /repo/.git ] || git init -q /repo; npm ci --no-audit --no-fund && npx tsc --noEmit && npx vitest run "$@"' _ ${FILES[@]+"${FILES[@]}"}
code=$?
set -e
echo
[ "$code" = 0 ] && echo "TESTY: ZIELONO" || echo "TESTY: CZERWONO (kod $code)"
exit "$code"
