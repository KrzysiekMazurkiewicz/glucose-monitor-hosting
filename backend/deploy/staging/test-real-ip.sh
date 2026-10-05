#!/usr/bin/env bash
# QA 7: adresy prywatne są zmiennymi, a set_real_ip_from powstaje z REAL_IP_FROM.
# bash -n, shellcheck, porównanie tekstu i nginx -t (gdy nginx jest w PATH).
set -euo pipefail
cd "$(dirname "$0")"
N=0
ok() { N=$((N + 1)); }

bash -n init-env.sh
bash -n render-real-ip.sh
bash -n bundle-tar.sh
bash -n build-bundle.sh
bash -n test-real-ip.sh
bash -n test-bundle-determinism.sh
ok

command -v shellcheck >/dev/null || { echo "BŁĄD: brak shellcheck" >&2; exit 1; }
shellcheck --severity=warning -x init-env.sh render-real-ip.sh bundle-tar.sh build-bundle.sh test-real-ip.sh test-bundle-determinism.sh
ok

for f in docker-compose.yml nginx.conf .env.staging.example init-env.sh real-ip.default.conf render-real-ip.sh bundle-tar.sh build-bundle.sh; do
  if grep -nE '192\.168\.68\.140|172\.29\.28\.0/22|172\.29\.32\.4' "$f"; then
    echo "BŁĄD: adres konkretnego hosta w $f" >&2
    exit 1
  fi
done
ok

grep -F -q 'include /etc/nginx/real-ip.conf;' nginx.conf
if grep -vE '^[[:space:]]*#' nginx.conf | grep -q 'set_real_ip_from'; then
  echo "BŁĄD: set_real_ip_from zostało w nginx.conf" >&2
  exit 1
fi
grep -F -q 'real_ip_header X-Real-IP;' real-ip.default.conf
if grep -vE '^[[:space:]]*#' real-ip.default.conf | grep -q 'set_real_ip_from'; then
  echo "BŁĄD: domyślny real-ip ufa komuś" >&2
  exit 1
fi
grep -F -q 'STAGING_BIND=127.0.0.1' .env.staging.example
grep -F -q 'TRUST_PROXY=false' .env.staging.example
grep -F -q 'REAL_IP_FROM=' .env.staging.example
grep -F -q '127.0.0.1' init-env.sh
grep -F -q '${TRUST_PROXY:-false}' docker-compose.yml
grep -F -q '${STAGING_BIND:-127.0.0.1}' docker-compose.yml
ok

for s in '192.168.68.140' '172.29.28.0/22' '172.29.32.4' 'CF-Connecting-IP' 'X-Real-IP' 'X-Forwarded-For' 'REAL_IP_FROM' 'podszy'; do
  grep -F -q "$s" README-STAGING.md || { echo "BŁĄD: README nie opisuje: $s" >&2; exit 1; }
done
ok

directives() { grep -vE '^[[:space:]]*#|^[[:space:]]*$' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

REAL_IP_FROM=172.29.32.4 REAL_IP_HEADER=X-Real-IP ./render-real-ip.sh - "$TMP/qnap.conf" >/dev/null
exp=$'set_real_ip_from 172.29.32.4;\nreal_ip_header X-Real-IP;'
got="$(directives "$TMP/qnap.conf")"
[[ "$got" == "$exp" ]] || { echo "BŁĄD: wariant prywatny:"$'\n'"$got" >&2; exit 1; }
ok

REAL_IP_FROM='173.245.48.0/20, 2400:cb00::/32' REAL_IP_HEADER=CF-Connecting-IP ./render-real-ip.sh - "$TMP/cf.conf" >/dev/null
exp=$'set_real_ip_from 173.245.48.0/20;\nset_real_ip_from 2400:cb00::/32;\nreal_ip_header CF-Connecting-IP;'
got="$(directives "$TMP/cf.conf")"
[[ "$got" == "$exp" ]] || { echo "BŁĄD: wariant Cloudflare:"$'\n'"$got" >&2; exit 1; }
ok

REAL_IP_FROM='' REAL_IP_HEADER='' ./render-real-ip.sh - "$TMP/empty.conf" >/dev/null
got="$(directives "$TMP/empty.conf")"
[[ "$got" == 'real_ip_header X-Real-IP;' ]] || { echo "BŁĄD: pusty zakres:"$'\n'"$got" >&2; exit 1; }
ok

expect_fail() {
  local name="$1"
  shift
  if "$@" >"$TMP/fail.out" 2>"$TMP/fail.err"; then
    echo "BŁĄD: $name miało się nie udać" >&2
    exit 1
  fi
  ok
}
expect_fail "0.0.0.0/0" env REAL_IP_FROM=0.0.0.0/0 REAL_IP_HEADER=X-Real-IP ./render-real-ip.sh - "$TMP/bad.conf"
grep -F -q 'odrzucam zakres' "$TMP/fail.err"
expect_fail "::/0" env REAL_IP_FROM='::/0' REAL_IP_HEADER=CF-Connecting-IP ./render-real-ip.sh - "$TMP/bad.conf"
expect_fail "wstrzyknięcie" env REAL_IP_FROM='1.2.3.4; include /etc/passwd' REAL_IP_HEADER=X-Real-IP ./render-real-ip.sh - "$TMP/bad.conf"
expect_fail "zły nagłówek" env REAL_IP_FROM=1.2.3.4 REAL_IP_HEADER='X-Real-IP; }' ./render-real-ip.sh - "$TMP/bad.conf"

nginx_ok() {
  local realip="$1" label="$2" w
  if ! command -v nginx >/dev/null 2>&1; then
    echo "nginx niedostępny — test tekstowy ($label)"
    return 0
  fi
  w="$(mktemp -d)"
  mkdir -p "$w/body" "$w/proxy" "$w/fastcgi" "$w/uwsgi" "$w/scgi"
  sed -e "s|include /etc/nginx/real-ip.conf;|include ${realip};|" \
      -e 's|http://api:3000|http://127.0.0.1:9|g' \
      -e 's|listen 80 default_server;|listen 127.0.0.1:18080 default_server;|' \
      nginx.conf > "$w/default.conf"
  grep -F -q "include ${realip};" "$w/default.conf"
  cat > "$w/nginx.conf" <<EOF
worker_processes 1;
error_log $w/error.log;
pid $w/nginx.pid;
events { worker_connections 32; }
http {
  access_log $w/access.log;
  client_body_temp_path $w/body;
  proxy_temp_path $w/proxy;
  fastcgi_temp_path $w/fastcgi;
  uwsgi_temp_path $w/uwsgi;
  scgi_temp_path $w/scgi;
  include $w/default.conf;
}
EOF
  nginx -t -c "$w/nginx.conf" -p "$w"
  rm -rf "$w"
  echo "nginx -t OK ($label)"
}
nginx_ok "$TMP/qnap.conf" "wariant prywatny"
nginx_ok "$TMP/cf.conf" "wariant Cloudflare"
nginx_ok "$TMP/empty.conf" "pusty zakres"
cp real-ip.default.conf "$TMP/default.conf"
nginx_ok "$TMP/default.conf" "plik domyślny"
ok

copy_tool() {
  local dest="$1"
  mkdir -p "$dest"
  cp init-env.sh render-real-ip.sh .env.staging.example "$dest/"
  chmod +x "$dest/init-env.sh" "$dest/render-real-ip.sh"
}

copy_tool "$TMP/def"
(cd "$TMP/def" && ./init-env.sh >"$TMP/def.out")
grep -qx 'STAGING_BIND=127.0.0.1' "$TMP/def/.env.staging"
grep -qx 'APP_URL=http://127.0.0.1:8088' "$TMP/def/.env.staging"
grep -qx 'TRUST_PROXY=false' "$TMP/def/.env.staging"
grep -qx 'REAL_IP_CONF=./real-ip.conf' "$TMP/def/.env.staging"
[[ "$(directives "$TMP/def/real-ip.conf")" == 'real_ip_header X-Real-IP;' ]]
[[ "$(stat -c %a "$TMP/def/.env.staging")" == "600" ]]
pw="$(sed -n 's/^POSTGRES_PASSWORD=//p' "$TMP/def/.env.staging")"
[[ -n "$pw" && "$pw" != CHANGE_ME ]]
grep -F -q "$pw" "$TMP/def.out" && { echo "BŁĄD: init-env wypisał sekret" >&2; exit 1; }
ok

copy_tool "$TMP/qnap"
(
  cd "$TMP/qnap"
  TRUST_PROXY=172.29.28.0/22 REAL_IP_FROM=172.29.32.4 REAL_IP_HEADER=X-Real-IP ./init-env.sh 192.168.68.140 8088 >"$TMP/qnap.out"
)
grep -qx 'STAGING_BIND=192.168.68.140' "$TMP/qnap/.env.staging"
grep -qx 'APP_URL=http://192.168.68.140:8088' "$TMP/qnap/.env.staging"
grep -qx 'CORS_ORIGIN=http://192.168.68.140:8088' "$TMP/qnap/.env.staging"
grep -qx 'TRUST_PROXY=172.29.28.0/22' "$TMP/qnap/.env.staging"
grep -qx 'REAL_IP_FROM=172.29.32.4' "$TMP/qnap/.env.staging"
grep -qx 'REAL_IP_HEADER=X-Real-IP' "$TMP/qnap/.env.staging"
grep -qx 'REAL_IP_CONF=./real-ip.conf' "$TMP/qnap/.env.staging"
[[ "$(directives "$TMP/qnap/real-ip.conf")" == $'set_real_ip_from 172.29.32.4;\nreal_ip_header X-Real-IP;' ]]
ok

echo "OK real-ip: $N sprawdzeń"
