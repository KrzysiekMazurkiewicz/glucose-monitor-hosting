#!/usr/bin/env bash
# Smoke test of the Traefik-only edge (backend/deploy/TRAEFIK-ONLY-QNAP.md) in local Docker – nothing on the QNAP, no ports on the host.
#
# What runs: the edge Traefik with the REPO files (deploy/staging/traefik-only/traefik.yml, dynamic/10-platform.yml, dynamic/cloudflare-ips.yml),
# the SPA nginx without /v1 (deploy/staging/nginx.traefik-only.conf), a stand-in API with the backend's real client-address code (dist/), two
# stand-in instances with routing files written by the orchestrator's FileRouteWriter, a transition only-npm file made by update-cloudflare-ips.sh,
# and the NPM-era Traefik (deploy/staging/traefik/traefik.yml) on the same dynamic directory, as during the switch on the QNAP.
# Clients are containers: one inside a real Cloudflare range (173.245.48.0/24), one outside (198.51.100.0/24), one next to nginx.
# Checks (smoke/checks.mjs + logs here): redirect 80 → 443; routing app/apex/api/extra host/instances; 403 for anyone not from Cloudflare (also
# with a forged CF-Connecting-IP); the API sees the client from CF-Connecting-IP and never a forged X-Forwarded-For, and takes the header only
# from the edge Traefik (not from another address of its network); X-Real-Ip/X-Forwarded-Host of a visitor never reach upstreams; nginx path unchanged;
# websocket idle > 60 s; slow and large uploads; HSTS, noindex; no dashboard; no token path in the access log; source address kept in Docker;
# the NPM-era Traefik still serves instances to NPM (and only to NPM) next to the new files.
#
# Usage (needs docker with compose, openssl, a built backend: cd backend && npm ci && npm run build):
#   backend/ops/traefik/smoke.sh                   # about 2 minutes; exit 0 = all green
# Variables: SMOKE_PREFIX (names of containers/networks, default ghtraefik-smoke), WS_IDLE_SEC (75), SLOW_UPLOAD_SEC (70),
#            SMOKE_EDGE_NET / SMOKE_BACK_SUBNET / SMOKE_NPM_SUBNET (10.213.67 / 10.213.68.0/24 / 10.213.69.0/24; change them if they overlap a
#            network of this host), SMOKE_CF_NET / SMOKE_OUT_NET (173.245.48 / 198.51.100: the client networks; the first must lie in a
#            Cloudflare range of cloudflare-ips.yml, e.g. 103.21.244, the second in none – change both when another run uses them),
#            SMOKE_KEEP=1 (leave the stack running for a look; remove later: docker compose -p <prefix> down -v).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BACKEND="$(cd "$HERE/../.." && pwd)"
export SMOKE_PREFIX="${SMOKE_PREFIX:-ghtraefik-smoke}"
case "$SMOKE_PREFIX" in *[!a-z0-9-]*|'') echo "SMOKE_PREFIX: only [a-z0-9-]" >&2; exit 2 ;; esac
export SMOKE_EDGE_NET="${SMOKE_EDGE_NET:-10.213.67}" SMOKE_BACK_SUBNET="${SMOKE_BACK_SUBNET:-10.213.68.0/24}" SMOKE_NPM_SUBNET="${SMOKE_NPM_SUBNET:-10.213.69.0/24}"
export SMOKE_CF_NET="${SMOKE_CF_NET:-173.245.48}" SMOKE_OUT_NET="${SMOKE_OUT_NET:-198.51.100}"
for n in "$SMOKE_CF_NET" "$SMOKE_OUT_NET"; do case "$n" in *[!0-9.]*|*.*.*.*|'') echo "SMOKE_CF_NET / SMOKE_OUT_NET: three octets, e.g. 173.245.48" >&2; exit 2 ;; esac; done
NPM_NET="${SMOKE_NPM_SUBNET%.*}"   # the "NPM container" is .4 of that network (glucohost-staging-front on the QNAP)
WS_IDLE_SEC="${WS_IDLE_SEC:-75}"
SLOW_UPLOAD_SEC="${SLOW_UPLOAD_SEC:-70}"
NODE_IMAGE=node:24-bookworm-slim@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6
HOSTS=(app.example.test example.test api.example.test panel.legacy.test legacy-gh.legacy.test vps.example.test unknown.example.test
  svc.home.test secure.home.test plain.home.test old.home.test)

die() { echo "smoke: $*" >&2; exit 2; }
command -v docker >/dev/null || die "docker not found"
docker compose version >/dev/null 2>&1 || die "docker compose (v2) not found"
command -v openssl >/dev/null || die "openssl not found"
[ -f "$BACKEND/dist/src/api/client-ip.js" ] && [ -f "$BACKEND/dist/src/infra/traefik-file.js" ] || die "build the backend first: (cd backend && npm ci && npm run build)"
[ -d "$BACKEND/node_modules/fastify" ] || die "backend/node_modules missing: (cd backend && npm ci)"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/traefik-smoke.XXXXXX")"
DC=(docker compose -p "$SMOKE_PREFIX" -f "$HERE/smoke/docker-compose.smoke.yml")
export SMOKE_DYNAMIC="$TMP/dynamic" SMOKE_CERTS="$TMP/certs" SMOKE_WEB="$TMP/web"
cleanup() {
  if [ "${SMOKE_KEEP:-}" = 1 ]; then echo "SMOKE_KEEP=1: stack left running (${DC[*]} down -v; rm -rf $TMP)"; return; fi
  "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'echo "smoke: command failed at line $LINENO" >&2' ERR

echo "== 1/6 test certificates (CA + example.test and legacy.test, valid 2 days, in $TMP only)"
mkdir -p "$TMP/certs" "$TMP/dynamic" "$TMP/web/assets" "$TMP/cf"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=traefik smoke CA" -keyout "$TMP/certs/ca.key" -out "$TMP/certs/ca.pem" 2>/dev/null
for n in example legacy home; do
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$n.test" -keyout "$TMP/certs/$n.key" -out "$TMP/certs/$n.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s.test,DNS:*.%s.test\nextendedKeyUsage=serverAuth\n' "$n" "$n" > "$TMP/certs/$n.ext"
  openssl x509 -req -in "$TMP/certs/$n.csr" -CA "$TMP/certs/ca.pem" -CAkey "$TMP/certs/ca.key" -CAcreateserial -days 2 -extfile "$TMP/certs/$n.ext" -out "$TMP/certs/$n.pem" 2>/dev/null
done
chmod 644 "$TMP"/certs/*

echo "== 2/6 dynamic directory: repo files + only-npm (update-cloudflare-ips.sh) + instance routes (FileRouteWriter) + migrated NPM hosts (npm-to-traefik.mjs)"
cp "$BACKEND/deploy/staging/traefik-only/dynamic/cloudflare-ips.yml" "$BACKEND/deploy/staging/traefik-only/dynamic/10-platform.yml" "$TMP/dynamic/"
# the ranges of the committed cloudflare-ips.yml as the two published lists, so the step runs offline
sed -n 's/^ *- "\(.*\)"$/\1/p' "$TMP/dynamic/cloudflare-ips.yml" | grep -v ':' > "$TMP/cf/ips-v4"
sed -n 's/^ *- "\(.*\)"$/\1/p' "$TMP/dynamic/cloudflare-ips.yml" | grep ':' > "$TMP/cf/ips-v6"
# state after the router switch (runbook 4.2): only-npm = Cloudflare + NPM, then noindex and header hygiene for the instance routers (as NPM: no HSTS)
"$HERE/update-cloudflare-ips.sh" --from "$TMP/cf" --name only-npm --extra "$NPM_NET.4/32" --chain platform-noindex,gh-headers --out "$TMP/dynamic/00-only-npm.yml"
docker run --rm --user "$(id -u):$(id -g)" -v "$BACKEND:/backend:ro" -v "$TMP/dynamic:/dynamic" "$NODE_IMAGE" node /backend/ops/traefik/smoke/render-routes.mjs /dynamic
# hosts migrated from a (fictional) NPM export by the converter, with a throw-away password for its access list
cp -R "$HERE/smoke/npm-export" "$TMP/npm-export"
mkdir -p "$TMP/npm-export/access"
printf 'smoke:%s\n' "$(openssl passwd -apr1 smoke-pass)" > "$TMP/npm-export/access/1"
docker run --rm --user "$(id -u):$(id -g)" -v "$HERE:/t:ro" -v "$TMP:/w" "$NODE_IMAGE" node /t/npm-to-traefik.mjs --in /w/npm-export \
  --out /w/dynamic/20-npm-migrated.yml --report /w/npm-report.md --tls home.test=file:home | tee "$TMP/npm-convert.out"
grep -q ' 0 TODO' "$TMP/npm-convert.out" || { cat "$TMP/npm-report.md"; die "converter reported TODO items for the smoke export"; }
grep -q 'proxy_host/4.conf: panel.example.test' "$TMP/npm-report.md" || die "converter did not skip the GlucareHub entry"
chmod 644 "$TMP"/dynamic/*

echo "== 3/6 front files (stand-in for the SPA build)"
printf '<!doctype html><title>smoke</title><p>SMOKE-INDEX</p>\n' > "$TMP/web/index.html"
printf 'console.log("smoke")\n' > "$TMP/web/assets/app-0000.js"
chmod -R a+rX "$TMP"

echo "== 4/6 start: edge, npm-traefik, api, web, ns-legacy, ns-vps ($SMOKE_PREFIX)"
"${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
"${DC[@]}" up -d --quiet-pull
for i in $(seq 1 60); do
  h="$(docker inspect "$SMOKE_PREFIX-edge-1" --format '{{.State.Health.Status}}' 2>/dev/null || true)"
  [ "$h" = healthy ] && "${DC[@]}" logs api 2>/dev/null | grep -q 'fake api up' && break
  sleep 1
done
[ "$h" = healthy ] || { "${DC[@]}" logs edge | tail -30; die "edge not healthy ($h)"; }
echo "edge: healthy (traefik healthcheck --ping)"

echo "== 5/6 requests (Cloudflare client: websocket ${WS_IDLE_SEC} s and a ${SLOW_UPLOAD_SEC} s upload included)"
probe() { # probe <network> <ip-or-empty> <edge address for --add-host> <mode>
  local net="$1" ip="$2" target="$3" mode="$4" args=()
  for h in "${HOSTS[@]}"; do args+=(--add-host "$h:$target"); done
  [ -n "$ip" ] && args+=(--ip "$ip")
  docker run --rm --network "$SMOKE_PREFIX-$net" "${args[@]}" \
    -v "$HERE/smoke/checks.mjs:/checks.mjs:ro" -v "$TMP/certs/ca.pem:/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/ca.pem \
    -e WS_IDLE_SEC="$WS_IDLE_SEC" -e SLOW_UPLOAD_SEC="$SLOW_UPLOAD_SEC" -e EDGE_NET="$SMOKE_EDGE_NET" -e EDGE_CF_IP="$SMOKE_CF_NET.2" \
    -e CF_SRC="$SMOKE_CF_NET.10" -e OUT_SRC="$SMOKE_OUT_NET.11" \
    "$NODE_IMAGE" node /checks.mjs "$mode"
}
rc=0
probe cf "$SMOKE_CF_NET.10" "$SMOKE_CF_NET.2" cf > "$TMP/cf.out" 2>&1 & cfpid=$!
probe outside "$SMOKE_OUT_NET.10" "$SMOKE_OUT_NET.2" outside || rc=1
probe back "" 127.0.0.1 back || rc=1
probe edge "$SMOKE_EDGE_NET.50" 127.0.0.1 edge-other || rc=1
probe outside "$SMOKE_OUT_NET.11" "$SMOKE_OUT_NET.2" migrated || rc=1
probe npm "$NPM_NET.4" 127.0.0.1 npm || rc=1
probe npm "$NPM_NET.5" 127.0.0.1 npm-other || rc=1
wait "$cfpid" || rc=1
cat "$TMP/cf.out"

echo "== 6/6 edge logs"
docker logs "$SMOKE_PREFIX-edge-1" > "$TMP/edge.log" 2>&1
docker logs "$SMOKE_PREFIX-npm-traefik-1" > "$TMP/npm-traefik.log" 2>&1
logcheck() { if eval "$2"; then echo "PASS [log] $1"; else echo "FAIL [log] $1"; rc=1; fi; }
logcheck "access log keeps the real TCP source: 403 for ClientAddr $SMOKE_OUT_NET.10 (no NAT inside Docker networks)" \
  "grep -q '\"ClientAddr\":\"$SMOKE_OUT_NET.10:[0-9]*\".*\"DownstreamStatus\":403' '$TMP/edge.log'"
logcheck "access log of a Cloudflare request carries ClientAddr $SMOKE_CF_NET.10" "grep -q '\"ClientAddr\":\"$SMOKE_CF_NET.10:' '$TMP/edge.log'"
logcheck 'no request path (tokens) in the access log' "! grep -q 'SMOKETOKEN' '$TMP/edge.log' && ! grep -q '\"RequestPath\"' '$TMP/edge.log'"
logcheck 'no ERR lines in the Traefik log (configuration, certificates, routers)' "! grep -E '\\bERR\\b|level=error' '$TMP/edge.log' | grep -q ."
logcheck 'no ERR lines in the NPM-era Traefik log (it loads 10-platform.yml and cloudflare-ips.yml too)' "! grep -E '\\bERR\\b|level=error' '$TMP/npm-traefik.log' | grep -q ."
if [ "$rc" -ne 0 ]; then echo "--- edge log (last 40 lines)"; tail -40 "$TMP/edge.log"; echo "--- npm-traefik log (last 20 lines)"; tail -20 "$TMP/npm-traefik.log"; fi

pass=$(cat "$TMP/cf.out" | grep -c '^PASS' || true)
echo "smoke: $([ "$rc" -eq 0 ] && echo GREEN || echo RED) (prefix $SMOKE_PREFIX; Cloudflare-client checks passed: $pass)"
exit "$rc"
