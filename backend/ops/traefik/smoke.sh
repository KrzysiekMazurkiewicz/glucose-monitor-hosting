#!/usr/bin/env bash
# Smoke test of the edge proxy (backend/deploy/TRAEFIK-ONLY-QNAP.md) in local Docker – nothing on the QNAP, no ports on the host, no way out:
# every network of the test is `internal` (no gateway), every upstream a stand-in container.
#
# Two compose projects, as on the server:
#   <prefix>-proxy  the REAL proxy files (deploy/edge-proxy/docker-compose.yml + docker-compose.glucarehub.yml, traefik.yml, dynamic/00-edge.yml,
#                   cloudflare-ips.yml, 10-glucarehub.yml) + smoke/docker-compose.smoke-proxy.yml (client networks, no ports, a home-service
#                   stand-in), and hosts converted by npm-to-traefik.mjs from a fictional NPM export;
#   <prefix>-stack  stand-ins for the GlucareHub stack as docker-compose.traefik-only.yml connects it: a stand-in API with the backend's real
#                   client-address code (dist/) in proxy-edge at .3, the SPA nginx without /v1 at .5, the stack's instance Traefik
#                   (traefik/traefik.behind-proxy.yml) in proxy-edge at .4 with only-npm (update-cloudflare-ips.sh) and instance files written by
#                   the orchestrator's FileRouteWriter, two instances.
# Clients are containers: one inside a real Cloudflare range (173.245.48.0/24), one outside (198.51.100.0/24), one next to nginx, one in proxy-edge,
# one standing for NPM. Checks (smoke/checks.mjs + logs here): redirect 80 → 443; routing app/apex/api/extra host/instances through the proxy and the
# instance Traefik; 403 for anyone not from Cloudflare (also with a forged CF-Connecting-IP); the API sees the client from CF-Connecting-IP only
# from the proxy; nginx's /v1 headers; visitor headers never reach upstreams; websocket idle > 60 s; slow and large uploads; HSTS, noindex; the
# migrated hosts; no dashboard; no token path in the access log; source address kept; the instance Traefik serves the proxy and NPM, nobody else.
#
# Usage (needs docker with compose, openssl, a built backend: cd backend && npm ci && npm run build):
#   backend/ops/traefik/smoke.sh                   # about 3 minutes; exit 0 = all green
# Variables: SMOKE_PREFIX (names of containers/networks, default ghtraefik-smoke), WS_IDLE_SEC (75), SLOW_UPLOAD_SEC (70),
#            SMOKE_EDGE_NET / SMOKE_BACK_SUBNET / SMOKE_NPM_SUBNET (10.213.67 / 10.213.68.0/24 / 10.213.69.0/24; change them if they overlap a
#            network of this host), SMOKE_CF_NET / SMOKE_OUT_NET (173.245.48 / 198.51.100: the client networks; the first must lie in a
#            Cloudflare range of cloudflare-ips.yml, e.g. 103.21.244, the second in none – change both when another run uses them),
#            SMOKE_KEEP=1 (leave both projects running for a look; the cleanup commands are printed).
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
PROXY_DIR="$BACKEND/deploy/edge-proxy"
DC_PROXY=(docker compose -p "$SMOKE_PREFIX-proxy" -f "$PROXY_DIR/docker-compose.yml" -f "$PROXY_DIR/docker-compose.glucarehub.yml" -f "$HERE/smoke/docker-compose.smoke-proxy.yml")
DC_STACK=(docker compose -p "$SMOKE_PREFIX-stack" -f "$HERE/smoke/docker-compose.smoke-stack.yml")
# the proxy project as on a server (its .env), with the test's directories, networks and GlucareHub values
export EDGE_NET="$SMOKE_EDGE_NET" PROXY_EDGE_NETWORK="$SMOKE_PREFIX-proxy-edge" PROXY_ACME_VOLUME="$SMOKE_PREFIX-acme" \
  PROXY_DYNAMIC_DIR="$TMP/proxy-dynamic" PROXY_CERT_DIR="$TMP/certs" EDGE_TLS_CERT_NAMES=example,legacy EDGE_CERT_RESOLVER="" \
  PLATFORM_DOMAIN=example.test PLATFORM_EXTRA_HOSTS="panel.legacy.test, " PLATFORM_NOINDEX="" PLATFORM_INSTANCE_HOSTS="-gh.legacy.test,.example.test"
export SMOKE_STACK_DYNAMIC="$TMP/stack-dynamic" SMOKE_STACK_TRAEFIK="$TMP/stack-traefik.yml" SMOKE_WEB="$TMP/web"
down_all() {
  "${DC_STACK[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  "${DC_PROXY[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
}
cleanup() {
  if [ "${SMOKE_KEEP:-}" = 1 ]; then echo "SMOKE_KEEP=1: left running (${DC_STACK[*]} down -v; ${DC_PROXY[*]} down -v; rm -rf $TMP)"; return; fi
  down_all
  rm -rf "$TMP"
}
trap cleanup EXIT
trap 'echo "smoke: command failed at line $LINENO" >&2' ERR

echo "== 1/6 test certificates (CA + example.test, legacy.test and home.test, valid 2 days, in $TMP only)"
mkdir -p "$TMP/certs" "$TMP/proxy-dynamic" "$TMP/stack-dynamic" "$TMP/web/assets" "$TMP/cf"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=traefik smoke CA" -keyout "$TMP/certs/ca.key" -out "$TMP/certs/ca.pem" 2>/dev/null
for n in example legacy home; do
  openssl req -newkey rsa:2048 -nodes -subj "/CN=$n.test" -keyout "$TMP/certs/$n.key" -out "$TMP/certs/$n.csr" 2>/dev/null
  printf 'subjectAltName=DNS:%s.test,DNS:*.%s.test\nextendedKeyUsage=serverAuth\n' "$n" "$n" > "$TMP/certs/$n.ext"
  openssl x509 -req -in "$TMP/certs/$n.csr" -CA "$TMP/certs/ca.pem" -CAkey "$TMP/certs/ca.key" -CAcreateserial -days 2 -extfile "$TMP/certs/$n.ext" -out "$TMP/certs/$n.pem" 2>/dev/null
done
chmod 644 "$TMP"/certs/*

echo "== 2/6 proxy: repo files + migrated NPM hosts (npm-to-traefik.mjs); stack: instance Traefik behind the proxy + only-npm + instance routes"
cp "$PROXY_DIR/dynamic/00-edge.yml" "$PROXY_DIR/dynamic/cloudflare-ips.yml" "$PROXY_DIR/dynamic/10-glucarehub.yml" "$TMP/proxy-dynamic/"
# hosts migrated from a (fictional) NPM export by the converter, with a throw-away password for its access list
cp -R "$HERE/smoke/npm-export" "$TMP/npm-export"
mkdir -p "$TMP/npm-export/access"
printf 'smoke:%s\n' "$(openssl passwd -apr1 smoke-pass)" > "$TMP/npm-export/access/1"
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$HERE:/t:ro" -v "$TMP:/w" "$NODE_IMAGE" node /t/npm-to-traefik.mjs --in /w/npm-export \
  --out /w/proxy-dynamic/20-npm-migrated.yml --report /w/npm-report.md --tls home.test=file:home | tee "$TMP/npm-convert.out"
grep -q ' 0 TODO' "$TMP/npm-convert.out" || { cat "$TMP/npm-report.md"; die "converter reported TODO items for the smoke export"; }
grep -q 'proxy_host/4.conf: panel.example.test' "$TMP/npm-report.md" || die "converter did not skip the GlucareHub entry"
# the stack's instance Traefik: traefik.behind-proxy.yml with this test's addresses of NPM and the proxy
sed -e "s/172\.29\.32\.4\/32/$NPM_NET.4\/32/" -e "s/10\.213\.66\.2\/32/$SMOKE_EDGE_NET.2\/32/" "$BACKEND/deploy/staging/traefik/traefik.behind-proxy.yml" > "$TMP/stack-traefik.yml"
grep -q "\"$NPM_NET.4/32\", \"$SMOKE_EDGE_NET.2/32\"" "$TMP/stack-traefik.yml" || die "traefik.behind-proxy.yml: trustedIPs not as expected"
# the ranges of the committed cloudflare-ips.yml as the two published lists, so the step runs offline
sed -n 's/^ *- "\(.*\)"$/\1/p' "$PROXY_DIR/dynamic/cloudflare-ips.yml" | grep -v ':' > "$TMP/cf/ips-v4"
sed -n 's/^ *- "\(.*\)"$/\1/p' "$PROXY_DIR/dynamic/cloudflare-ips.yml" | grep ':' > "$TMP/cf/ips-v6"
# only-npm of the instance Traefik (runbook 1.6): NPM during the transition and the proxy
"$HERE/update-cloudflare-ips.sh" --from "$TMP/cf" --name only-npm --extra "$NPM_NET.4/32" --extra "$SMOKE_EDGE_NET.2/32" --out "$TMP/stack-dynamic/00-only-npm.yml"
docker run --rm --network none --user "$(id -u):$(id -g)" -v "$BACKEND:/backend:ro" -v "$TMP/stack-dynamic:/dynamic" "$NODE_IMAGE" node /backend/ops/traefik/smoke/render-routes.mjs /dynamic
chmod 644 "$TMP"/proxy-dynamic/* "$TMP"/stack-dynamic/* "$TMP/stack-traefik.yml"

echo "== 3/6 front files (stand-in for the SPA build)"
printf '<!doctype html><title>smoke</title><p>SMOKE-INDEX</p>\n' > "$TMP/web/index.html"
printf 'console.log("smoke")\n' > "$TMP/web/assets/app-0000.js"
chmod -R a+rX "$TMP"

echo "== 4/6 start: the proxy project (it needs nothing of the stack), then the stack (it joins the proxy's network)"
down_all
"${DC_PROXY[@]}" config --quiet
"${DC_PROXY[@]}" up -d --quiet-pull
"${DC_STACK[@]}" up -d --quiet-pull
EDGE_C="$SMOKE_PREFIX-proxy-edge-1"; STACK_TRAEFIK_C="$SMOKE_PREFIX-stack-traefik-1"
for i in $(seq 1 60); do
  h="$(docker inspect "$EDGE_C" --format '{{.State.Health.Status}}' 2>/dev/null || true)"
  [ "$h" = healthy ] && "${DC_STACK[@]}" logs api 2>/dev/null | grep -q 'fake api up' && break
  sleep 1
done
[ "$h" = healthy ] || { "${DC_PROXY[@]}" logs edge | tail -30; die "proxy not healthy ($h)"; }
echo "proxy: healthy (traefik healthcheck --ping)"

echo "== 5/6 requests (Cloudflare client: websocket ${WS_IDLE_SEC} s and a ${SLOW_UPLOAD_SEC} s upload included)"
probe() { # probe <network> <ip-or-empty> <edge address for --add-host> <mode>
  local net="$1" ip="$2" target="$3" mode="$4" args=()
  for h in "${HOSTS[@]}"; do args+=(--add-host "$h:$target"); done
  [ -n "$ip" ] && args+=(--ip "$ip")
  docker run --rm --network "$net" "${args[@]}" \
    -v "$HERE/smoke/checks.mjs:/checks.mjs:ro" -v "$TMP/certs/ca.pem:/ca.pem:ro" -e NODE_EXTRA_CA_CERTS=/ca.pem \
    -e WS_IDLE_SEC="$WS_IDLE_SEC" -e SLOW_UPLOAD_SEC="$SLOW_UPLOAD_SEC" -e EDGE_NET="$SMOKE_EDGE_NET" -e EDGE_CF_IP="$SMOKE_CF_NET.2" \
    -e CF_SRC="$SMOKE_CF_NET.10" -e OUT_SRC="$SMOKE_OUT_NET.11" \
    "$NODE_IMAGE" node /checks.mjs "$mode"
}
rc=0
P="$SMOKE_PREFIX"
probe "$P-cf" "$SMOKE_CF_NET.10" "$SMOKE_CF_NET.2" cf > "$TMP/cf.out" 2>&1 & cfpid=$!
probe "$P-outside" "$SMOKE_OUT_NET.10" "$SMOKE_OUT_NET.2" outside || rc=1
probe "$P-back" "" 127.0.0.1 back || rc=1
probe "$P-proxy-edge" "$SMOKE_EDGE_NET.50" 127.0.0.1 edge-other || rc=1
probe "$P-outside" "$SMOKE_OUT_NET.11" "$SMOKE_OUT_NET.2" migrated || rc=1
probe "$P-npm" "$NPM_NET.4" 127.0.0.1 npm || rc=1
probe "$P-npm" "$NPM_NET.5" 127.0.0.1 npm-other || rc=1
wait "$cfpid" || rc=1
cat "$TMP/cf.out"

echo "== 6/6 logs of the proxy and the instance Traefik"
docker logs "$EDGE_C" > "$TMP/edge.log" 2>&1
docker logs "$STACK_TRAEFIK_C" > "$TMP/stack-traefik.log" 2>&1
logcheck() { if eval "$2"; then echo "PASS [log] $1"; else echo "FAIL [log] $1"; rc=1; fi; }
logcheck "access log keeps the real TCP source: 403 for ClientAddr $SMOKE_OUT_NET.10 (no NAT inside Docker networks)" \
  "grep -q '\"ClientAddr\":\"$SMOKE_OUT_NET.10:[0-9]*\".*\"DownstreamStatus\":403' '$TMP/edge.log'"
logcheck "access log of a Cloudflare request carries ClientAddr $SMOKE_CF_NET.10" "grep -q '\"ClientAddr\":\"$SMOKE_CF_NET.10:' '$TMP/edge.log'"
logcheck 'no request path (tokens) in the access log' "! grep -q 'SMOKETOKEN' '$TMP/edge.log' && ! grep -q '\"RequestPath\"' '$TMP/edge.log'"
logcheck 'no ERR lines in the proxy log (configuration, certificates, routers)' "! grep -E '\\bERR\\b|level=error' '$TMP/edge.log' | grep -q ."
logcheck 'no ERR lines in the instance Traefik log (traefik.behind-proxy.yml, only-npm, ns files)' "! grep -E '\\bERR\\b|level=error' '$TMP/stack-traefik.log' | grep -q ."
if [ "$rc" -ne 0 ]; then echo "--- proxy log (last 40 lines)"; tail -40 "$TMP/edge.log"; echo "--- instance Traefik log (last 20 lines)"; tail -20 "$TMP/stack-traefik.log"; fi

echo "== 7/7 the stack removed completely (containers and networks): the proxy of the server starts and serves the home hosts"
"${DC_STACK[@]}" down -v --remove-orphans >/dev/null 2>&1
left="$(docker network ls --format '{{.Name}}' | grep -E "^$SMOKE_PREFIX-(back|ns|npm)\$" || true)"
"${DC_PROXY[@]}" down --remove-orphans >/dev/null 2>&1
"${DC_PROXY[@]}" up -d --quiet-pull
for i in $(seq 1 60); do h="$(docker inspect "$EDGE_C" --format '{{.State.Health.Status}}' 2>/dev/null || true)"; [ "$h" = healthy ] && break; sleep 1; done
logcheck 'no network of the stack left (the scenario is real)' "[ -z '$left' ]"
logcheck 'the proxy starts with no network and no container of the stack (healthy)' "[ '$h' = healthy ]"
probe "$P-outside" "$SMOKE_OUT_NET.12" "$SMOKE_OUT_NET.2" home-only || rc=1
probe "$P-cf" "$SMOKE_CF_NET.12" "$SMOKE_CF_NET.2" gh-gone || rc=1
docker logs "$EDGE_C" > "$TMP/edge-alone.log" 2>&1
logcheck 'no ERR lines in the proxy log without the stack' "! grep -E '\\bERR\\b|level=error' '$TMP/edge-alone.log' | grep -q ."

pass=$(cat "$TMP/cf.out" | grep -c '^PASS' || true)
echo "smoke: $([ "$rc" -eq 0 ] && echo GREEN || echo RED) (prefix $SMOKE_PREFIX; Cloudflare-client checks passed: $pass)"
exit "$rc"
