#!/usr/bin/env bash
# Front tests on QNAP (companion of backend/ops/test/qnap-integration.sh): tsc + lint + vitest in a throwaway node container, TZ=UTC.
# Contract with qnap-ci.sh: SRC points at <copy>/backend; the script tests <copy>/app. Prints the same "TESTY: ZIELONO/CZERWONO" line.
set -uo pipefail
SRC="${SRC:?set SRC=<copy>/backend}"
REPO_DIR="$(cd "$SRC/.." && pwd)"
[ -f "$REPO_DIR/app/package.json" ] || { echo "no app/package.json next to SRC: $REPO_DIR" >&2; exit 1; }
case "$REPO_DIR" in *glucohost-staging*) echo "refusing to run in the staging directory" >&2; exit 1;; esac
command -v docker >/dev/null 2>&1 || export PATH="$PATH:/share/CACHEDEV1_DATA/.qpkg/container-station/bin"
command -v docker >/dev/null || { echo "docker not in PATH (Container Station)" >&2; exit 1; }
# vitest arguments come from the runner FILES variable (e.g. FILES="--maxWorkers=2" or FILES="src/features/x.test.ts"); default = the whole suite on 3 workers
VT_ARGS="${*:---maxWorkers=3}"
ND="${GHTEST_PREFIX:-ghtest}-front-node"
if docker ps -a --format '{{.Names}}' | grep -qx "$ND"; then echo "container $ND already exists (leftover?): docker rm -f $ND" >&2; exit 1; fi
trap 'docker rm -f "$ND" >/dev/null 2>&1 || true' EXIT
IMG="${NODE_IMAGE:-node:24-bookworm-slim}"
docker image inspect ghtest-node-tools:1 >/dev/null 2>&1 && IMG="ghtest-node-tools:1"
set +e
docker run --rm --name "$ND" --memory "${NODE_MEM:-4g}" -u "$(id -u):$(id -g)" -v "$REPO_DIR":/repo -w /repo/app \
  -e HOME=/tmp -e npm_config_cache=/tmp/.npm -e TZ=UTC -e CI=true -e VT_ARGS="$VT_ARGS" \
  "$IMG" bash -c 'npm ci --no-audit --no-fund && npx tsc -b --noEmit && npm run lint && npx vitest run $VT_ARGS'
code=$?
set -e
echo
[ "$code" = 0 ] && echo "TESTY: ZIELONO" || echo "TESTY: CZERWONO (kod $code)"
exit "$code"
