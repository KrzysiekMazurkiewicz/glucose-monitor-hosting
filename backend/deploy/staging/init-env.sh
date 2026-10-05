#!/usr/bin/env bash
# Tworzy .env.staging z .env.staging.example i wstawia świeżo wygenerowane sekrety (openssl rand).
# Składa też real-ip.conf (render-real-ip.sh). Niczego nie wysyła ani nie uruchamia.
# Użycie: ./init-env.sh [adres_ip] [port]
#   domyślnie 127.0.0.1 8088 (tylko loopback, nie adres konkretnego hosta).
# Opcjonalnie ze środowiska, nadpisują wzór: TRUST_PROXY, REAL_IP_FROM, REAL_IP_HEADER.
# Nie nadpisuje istniejącego .env.staging. Wynik: chmod 600; NIE commituj go.
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env.staging ] && { echo "Istnieje .env.staging – nic nie zmieniam (usuń go świadomie, jeśli chcesz wygenerować nowe sekrety; uwaga: zmiana ENCRYPTION_KEY/POSTGRES_PASSWORD przy istniejących wolumenach psuje stan)." >&2; exit 1; }
command -v openssl >/dev/null || { echo "Brak openssl" >&2; exit 1; }
IP="${1:-127.0.0.1}"; PORT="${2:-8088}"
[[ "$IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Zły adres IP: $IP" >&2; exit 1; }
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || { echo "Zły port: $PORT" >&2; exit 1; }
umask 077
cp .env.staging.example .env.staging
set_kv() { # set_kv KLUCZ WARTOŚĆ  (base64 może mieć '/', stąd separator '|')
  case "$2" in
    *'|'*|*'&'*|*'\\'*|*$'\n'*) echo "BŁĄD: niedozwolony znak w $1" >&2; exit 1 ;;
  esac
  sed -i "s|^$1=.*|$1=$2|" .env.staging
}
set_kv STAGING_BIND "$IP"
set_kv STAGING_PORT "$PORT"
set_kv APP_URL "http://$IP:$PORT"
set_kv CORS_ORIGIN "http://$IP:$PORT"
if [[ -n "${TRUST_PROXY+x}" ]]; then set_kv TRUST_PROXY "$TRUST_PROXY"; fi
if [[ -n "${REAL_IP_FROM+x}" ]]; then set_kv REAL_IP_FROM "$REAL_IP_FROM"; fi
if [[ -n "${REAL_IP_HEADER+x}" ]]; then set_kv REAL_IP_HEADER "$REAL_IP_HEADER"; fi
set_kv POSTGRES_PASSWORD "$(openssl rand -hex 24)"
set_kv JWT_SECRET "$(openssl rand -base64 48 | tr -d '\n')"
set_kv ENCRYPTION_KEY "$(openssl rand -base64 32 | tr -d '\n')"
set_kv STRIPE_WEBHOOK_SECRET "whsec_$(openssl rand -hex 32)"
set_kv REDIS_PASSWORD "$(openssl rand -hex 24)"
set_kv MONGO_INITDB_ROOT_PASSWORD "$(openssl rand -hex 24)"
if grep -Eq "^[A-Z_]+=CHANGE_ME" .env.staging; then echo "Zostały wartości CHANGE_ME w przypisaniach – sprawdź plik" >&2; rm -f .env.staging; exit 1; fi
if ! ./render-real-ip.sh .env.staging; then
  rm -f .env.staging real-ip.conf
  exit 1
fi
chmod 600 .env.staging
echo "Utworzono deploy/staging/.env.staging (sekrety wygenerowane lokalnie, nie wypisane) i real-ip.conf. Zrób kopię ENCRYPTION_KEY poza maszyną."
