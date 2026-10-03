#!/usr/bin/env bash
# Lokalny, prawdziwy Nightscout (cgm-remote-monitor 15.0.8, jak instancje klientów) + MongoDB 7.0 do testów – bez Dockera.
#
#   scripts/nightscout-local.sh install   # pobiera MongoDB i Nightscouta do /opt (idempotentne; środowisko chmurowe robi to w install)
#   scripts/nightscout-local.sh start     # mongod + Nightscout w tle, czeka na /api/v1/status
#   eval "$(scripts/nightscout-local.sh env)"   # NS_REAL_URL i NS_REAL_SECRET dla testu backend/test/integration/nightscout-real.test.ts
#   scripts/nightscout-local.sh status | stop | clean   # clean = stop + usunięcie danych Mongo i logów
#
# API_SECRET: NS_REAL_SECRET z otoczenia albo losowy, zapisany w $NS_LOCAL_DIR/api_secret (0600). Tylko do testów.
# Porty 3000, 3001 i 54777 są zajęte przez testy kontraktowe – tu zostają 1337 (Nightscout) i 27017 (Mongo).
# Ustawienia jak w kontenerze instancji (services/instance-spec.ts): AUTH_DEFAULT_ROLES=denied, ta sama lista ENABLE.
set -euo pipefail

if [ "$(id -u)" -eq 0 ]; then
  echo "uruchamiaj jako użytkownik ubuntu, nie root (embedded-postgres w testach backendu nie wstaje jako root)" >&2
  exit 1
fi

NS_VERSION="${NS_VERSION:-15.0.8}"
MONGO_VERSION="${MONGO_VERSION:-7.0.43}"
NS_HOME="${NS_HOME:-/opt/nightscout/cgm-remote-monitor-$NS_VERSION}"
MONGO_HOME="${MONGO_HOME:-/opt/mongodb/mongodb-linux-x86_64-ubuntu2204-$MONGO_VERSION}"
NS_LOCAL_DIR="${NS_LOCAL_DIR:-/tmp/nightscout-local}"
NS_LOCAL_PORT="${NS_LOCAL_PORT:-1337}"
NS_LOCAL_MONGO_PORT="${NS_LOCAL_MONGO_PORT:-27017}"
URL="http://127.0.0.1:$NS_LOCAL_PORT"

for p in "$NS_LOCAL_PORT" "$NS_LOCAL_MONGO_PORT"; do
  case "$p" in
    3000|3001|54777) echo "port $p jest zarezerwowany dla testów kontraktowych (3000, 3001, 54777)" >&2; exit 64 ;;
  esac
done

alive() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }

install() {
  if [ ! -x "$MONGO_HOME/bin/mongod" ]; then
    sudo mkdir -p "$(dirname "$MONGO_HOME")" && sudo chown "$(id -u):$(id -g)" "$(dirname "$MONGO_HOME")"
    curl -fsSL "https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-ubuntu2204-$MONGO_VERSION.tgz" | tar -xz -C "$(dirname "$MONGO_HOME")"
  fi
  local stamp="$NS_HOME/.glucohost-node"
  if [ ! -f "$NS_HOME/node_modules/.cache/_ns_cache/randomString" ] || [ "$(cat "$stamp" 2>/dev/null || true)" != "$(node -v)" ]; then
    sudo mkdir -p "$(dirname "$NS_HOME")" && sudo chown "$(id -u):$(id -g)" "$(dirname "$NS_HOME")"
    if [ ! -d "$NS_HOME/.git" ]; then
      rm -rf "$NS_HOME"
      git clone -q --depth 1 --branch "$NS_VERSION" https://github.com/nightscout/cgm-remote-monitor.git "$NS_HOME"
    fi
    # jak w Dockerfile Nightscouta: pełne drzewo (postinstall buduje bundle webpackiem), potem bez devDependencies
    (cd "$NS_HOME" && npm ci --omit=optional --force --no-audit --no-fund && npm prune --omit=dev --omit=optional --no-audit --no-fund)
    node -v > "$stamp"
  fi
  "$MONGO_HOME/bin/mongod" --version | head -1
  node -e "console.log('nightscout ' + require('$NS_HOME/package.json').version)"
}

secret() {
  if [ -n "${NS_REAL_SECRET:-}" ]; then printf '%s' "$NS_REAL_SECRET"; return; fi
  mkdir -p "$NS_LOCAL_DIR"
  [ -s "$NS_LOCAL_DIR/api_secret" ] || (umask 077 && head -c 18 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$NS_LOCAL_DIR/api_secret")
  cat "$NS_LOCAL_DIR/api_secret"
}

start() {
  [ -x "$MONGO_HOME/bin/mongod" ] && [ -f "$NS_HOME/lib/server/server.js" ] || { echo "brak MongoDB/Nightscouta – uruchom: $0 install" >&2; exit 1; }
  mkdir -p "$NS_LOCAL_DIR/db"
  if ! alive "$NS_LOCAL_DIR/mongod.pid"; then
    "$MONGO_HOME/bin/mongod" --dbpath "$NS_LOCAL_DIR/db" --bind_ip 127.0.0.1 --port "$NS_LOCAL_MONGO_PORT" \
      --fork --logpath "$NS_LOCAL_DIR/mongod.log" --pidfilepath "$NS_LOCAL_DIR/mongod.pid" --wiredTigerCacheSizeGB 0.25 >/dev/null
  fi
  if ! alive "$NS_LOCAL_DIR/nightscout.pid"; then
    local s; s="$(secret)"
    rm -f "$NS_LOCAL_DIR/nightscout.pid"
    (cd "$NS_HOME" && env NODE_ENV=production API_SECRET="$s" \
      MONGODB_URI="mongodb://127.0.0.1:$NS_LOCAL_MONGO_PORT/nightscout" PORT="$NS_LOCAL_PORT" HOSTNAME=127.0.0.1 INSECURE_USE_HTTP=true \
      DISPLAY_UNITS=mg/dl TIME_FORMAT=24 AUTH_DEFAULT_ROLES=denied CUSTOM_TITLE=Nightscout \
      ENABLE="careportal boluscalc iob cob basal bwp cage sage iage pump openaps loop" \
      setsid bash -c 'echo $$ > "$0"; exec node lib/server/server.js' "$NS_LOCAL_DIR/nightscout.pid" > "$NS_LOCAL_DIR/nightscout.log" 2>&1 < /dev/null &)
    for _ in $(seq 1 50); do [ -s "$NS_LOCAL_DIR/nightscout.pid" ] && break; sleep 0.1; done
  fi
  local hash; hash="$(printf '%s' "$(secret)" | sha1sum | cut -d' ' -f1)"
  for _ in $(seq 1 90); do
    if curl -fsS -m 2 -H "api-secret: $hash" "$URL/api/v1/status.json" -o "$NS_LOCAL_DIR/status.json" 2>/dev/null; then
      echo "Nightscout $(node -e "process.stdout.write(require('$NS_LOCAL_DIR/status.json').version)") działa: $URL"
      return 0
    fi
    alive "$NS_LOCAL_DIR/nightscout.pid" || break
    sleep 1
  done
  echo "Nightscout nie wystartował – log: $NS_LOCAL_DIR/nightscout.log" >&2
  tail -n 30 "$NS_LOCAL_DIR/nightscout.log" >&2 || true
  exit 2
}

stop() {
  local f
  for f in nightscout mongod; do
    if alive "$NS_LOCAL_DIR/$f.pid"; then
      kill -TERM "$(cat "$NS_LOCAL_DIR/$f.pid")" 2>/dev/null || true
      for _ in $(seq 1 20); do alive "$NS_LOCAL_DIR/$f.pid" || break; sleep 0.5; done
      alive "$NS_LOCAL_DIR/$f.pid" && kill -KILL "$(cat "$NS_LOCAL_DIR/$f.pid")" 2>/dev/null || true
    fi
    rm -f "$NS_LOCAL_DIR/$f.pid"
  done
}

status() {
  local f
  for f in mongod nightscout; do
    if alive "$NS_LOCAL_DIR/$f.pid"; then echo "$f: działa (pid $(cat "$NS_LOCAL_DIR/$f.pid"))"; else echo "$f: zatrzymany"; fi
  done
  curl -sS -m 2 -o /dev/null -w "GET /api/v1/status.json bez sekretu: HTTP %{http_code}\n" "$URL/api/v1/status.json" 2>/dev/null || echo "Nightscout nie odpowiada na $URL"
}

case "${1:-}" in
  install) install ;;
  start) start ;;
  stop) stop ;;
  restart) stop; start ;;
  status) status ;;
  env) printf 'export NS_REAL_URL=%q\nexport NS_REAL_SECRET=%q\n' "$URL" "$(secret)" ;;
  clean) stop; rm -rf "$NS_LOCAL_DIR" ;;
  *) echo "użycie: $0 install|start|stop|restart|status|env|clean" >&2; exit 64 ;;
esac
