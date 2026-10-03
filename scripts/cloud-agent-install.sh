#!/usr/bin/env bash
# Instalacja środowiska Cloud Agent dla glucose-monitor-hosting. Idempotentna, kończy się (bez serwerów w tle).
# Uruchamiana jako użytkownik ubuntu (nie root): testy backendu wstają z embedded-postgres, który odmawia startu jako root.
# Nie zajmuje portów 3000, 3001 i 54777 (testy kontraktowe). Nie startuje Mongo, Nightscouta ani Redisa.
set -euo pipefail

NODE_VERSION=24.21.0
NS_VERSION=15.0.8
MONGO_VERSION=7.0.43
NS_HOME="/opt/nightscout/cgm-remote-monitor-${NS_VERSION}"
MONGO_HOME="/opt/mongodb/mongodb-linux-x86_64-ubuntu2204-${MONGO_VERSION}"

if ! /usr/local/bin/node -v 2>/dev/null | grep -qx "v${NODE_VERSION}"; then
  tmp="$(mktemp)"
  curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" -o "$tmp"
  sudo tar -xJf "$tmp" -C /usr/local --strip-components=1 --no-same-owner
  rm -f "$tmp"
fi
# Ostatnie w bashrc, więc wygrywa z nvm (Node 22 w obrazie bazowym) i z /exec-daemon.
if ! grep -q '### glucohost-node24' "$HOME/.bashrc" 2>/dev/null; then
  printf '\n### glucohost-node24\nexport PATH="/usr/local/bin:$PATH"\n' >> "$HOME/.bashrc"
fi
export PATH="/usr/local/bin:$PATH"
hash -r
[ "$(/usr/local/bin/node -v)" = "v${NODE_VERSION}" ]
[ "$(/usr/local/bin/npm -v | cut -d. -f1)" = "11" ]

sudo DEBIAN_FRONTEND=noninteractive apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y redis-server
# paczka potrafi wystartować demona; install ma tylko położyć binarkę, start środowiska uruchamia Redis na pierwszym planie
sudo systemctl disable --now redis-server >/dev/null 2>&1 || sudo service redis-server stop >/dev/null 2>&1 || true
if redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; then
  redis-cli -h 127.0.0.1 -p 6379 shutdown || true
fi

cd /workspace
npm ci --prefix app
npm ci --prefix backend
npm ci --prefix smoke
npm ci --prefix qa/contract
# przeglądarka Playwrighta (app/package.json) + biblioteki systemowe, żeby `npm run e2e` w app/ nie pobierało nic w locie.
# install-deps jako root (apt); samą przeglądarkę jako ubuntu, do ~/.cache – inaczej e2e jej nie widzi.
(cd /workspace/app && sudo env DEBIAN_FRONTEND=noninteractive ./node_modules/.bin/playwright install-deps chromium)
(cd /workspace/app && ./node_modules/.bin/playwright install chromium)

if [ ! -x "$MONGO_HOME/bin/mongod" ]; then
  sudo mkdir -p "$(dirname "$MONGO_HOME")"
  sudo chown "$(id -u):$(id -g)" "$(dirname "$MONGO_HOME")"
  curl -fsSL "https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-ubuntu2204-${MONGO_VERSION}.tgz" | tar -xz -C "$(dirname "$MONGO_HOME")"
fi
ns_stamp="$NS_HOME/.glucohost-node"
if [ ! -f "$NS_HOME/node_modules/.cache/_ns_cache/randomString" ] || [ "$(cat "$ns_stamp" 2>/dev/null || true)" != "$(node -v)" ]; then
  sudo mkdir -p "$(dirname "$NS_HOME")"
  sudo chown "$(id -u):$(id -g)" "$(dirname "$NS_HOME")"
  if [ ! -d "$NS_HOME/.git" ]; then
    rm -rf "$NS_HOME"
    git clone -q --depth 1 --branch "$NS_VERSION" https://github.com/nightscout/cgm-remote-monitor.git "$NS_HOME"
  fi
  # jak oficjalny Dockerfile 15.0.8: pełne drzewo (postinstall buduje bundle), potem bez devDependencies
  (cd "$NS_HOME" && npm ci --omit=optional --force --no-audit --no-fund && npm prune --omit=dev --omit=optional --no-audit --no-fund)
  node -v > "$ns_stamp"
fi

/usr/local/bin/node -v
/usr/local/bin/npm -v
"$MONGO_HOME/bin/mongod" --version | head -1
/usr/local/bin/node -e "process.stdout.write('nightscout ' + require('${NS_HOME}/package.json').version + '\n')"
redis-server --version
test -x /workspace/app/node_modules/.bin/playwright
find "$HOME/.cache/ms-playwright" -maxdepth 1 -type d -name 'chromium-*' | grep -q .
if redis-cli -h 127.0.0.1 -p 6379 ping 2>/dev/null | grep -q PONG; then
  echo "Redis nasłuchuje po install – ma wstać dopiero w start" >&2
  exit 1
fi
