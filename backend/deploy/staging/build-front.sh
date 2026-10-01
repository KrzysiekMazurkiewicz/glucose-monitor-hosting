#!/usr/bin/env bash
# Buduje front (../../../app) do deploy/staging/web: backend HTTP (VITE_API_MODE=http), ten sam origin (puste VITE_API_BASE_URL => /v1 przez nginx),
# nazwa cookie CSRF zgodna z backendem (gh_csrf). Adresy instancji: <nazwa><sufiks>.<domena> (np. abc-gh.xyz-365.com) – zgodnie z backendem
# (INSTANCE_HOST_SUFFIX, BASE_DOMAIN); domyślnie -gh i xyz-365.com, do nadpisania zmiennymi środowiska INSTANCE_HOST_SUFFIX / INSTANCE_BASE_DOMAIN
# (INSTANCE_HOST_SUFFIX= puste = bez sufiksu). Sesja = cookie gh_session (front nie wysyła Authorization).
# Wymaga Node 20+ i `npm ci` w katalogu app/. Nie modyfikuje app/ (wyjście trafia do deploy/staging/web).
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="${APP_DIR:-$HERE/../../../app}"
[ -f "$APP/package.json" ] || { echo "Nie znaleziono frontu: $APP (ustaw APP_DIR)" >&2; exit 1; }
# ${VAR-default}: ustawiona, ale pusta zmienna zostaje pusta (bez sufiksu)
INSTANCE_HOST_SUFFIX="${INSTANCE_HOST_SUFFIX--gh}"
INSTANCE_BASE_DOMAIN="${INSTANCE_BASE_DOMAIN:-xyz-365.com}"
cd "$APP"
[ -d node_modules ] || npm ci
VITE_API_MODE=http VITE_API_BASE_URL= VITE_CSRF_COOKIE=gh_csrf VITE_CSRF_HEADER=X-CSRF-Token \
  VITE_INSTANCE_HOST_SUFFIX="$INSTANCE_HOST_SUFFIX" VITE_INSTANCE_BASE_DOMAIN="$INSTANCE_BASE_DOMAIN" npx vite build --outDir "$HERE/web" --emptyOutDir
echo "Front zbudowany w $HERE/web (adresy instancji: <nazwa>${INSTANCE_HOST_SUFFIX}.${INSTANCE_BASE_DOMAIN})"
