#!/bin/bash
# Odświeża wzorce testu 3 (ml/PLAN.md 9): oryginał w node (evaluateRule, ar2.js, bgnow.js) i prawdziwa maszyna epizodów
# backendu (evaluateAlerts w harnessie testów z osadzonym Postgresem). Wymaga node ≥ 23.6 i `npm ci` w backend/.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
NS_TAG=15.0.8
# plik:początek sumy sha256 (bash 3.2 na macOS nie ma tablic asocjacyjnych)
FILES="lib/plugins/ar2.js:bdbc4bc4ffefc5eb lib/plugins/bgnow.js:8202e0223e6d604b lib/times.js:db8b277889a623df"
NS="$(mktemp -d)"
trap 'rm -rf "$NS"' EXIT
for pair in $FILES; do
  f="${pair%%:*}"; want="${pair##*:}"
  curl -fsSL -o "$NS/$(basename "$f")" "https://raw.githubusercontent.com/nightscout/cgm-remote-monitor/$NS_TAG/$f"
  got="$(shasum -a 256 "$NS/$(basename "$f")" | cut -c1-16)"
  [ "$got" = "$want" ] || { echo "suma $f się nie zgadza: $got" >&2; exit 1; }
done
"$REPO/ml/.venv/bin/python" "$HERE/make_scenarios.py" > "$HERE/scenarios.json"
node "$HERE/golden_node.mjs" "$HERE/scenarios.json" "$REPO/backend/src/services/alerts.ts" "$NS" "$HERE"
( cd "$REPO/backend" && GOLDEN_SCENARIOS="$HERE/scenarios.json" GOLDEN_OUT="$HERE/machine_golden.json" \
    npx vitest run --dir "$HERE/machine" --globals --reporter=dot )
echo "wzorce odświeżone: $(git -C "$REPO" rev-parse --short HEAD) (alerts.ts: $(git -C "$REPO" log -1 --format=%h -- backend/src/services/alerts.ts))"
