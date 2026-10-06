#!/usr/bin/env bash
# Tworzy .env.umami ze świeżymi sekretami (openssl rand). Niczego nie uruchamia i nie wypisuje sekretów.
# Użycie: ./init-env.sh [adres_ip] [port_panelu]      np. ./init-env.sh 192.168.68.140 3015
# Nie nadpisuje istniejącego .env.umami. Wynik: chmod 600; NIE commituj go.
set -euo pipefail
cd "$(dirname "$0")"
[ -e .env.umami ] && { echo "Istnieje .env.umami – nic nie zmieniam (zmiana hasła bazy przy istniejącym wolumenie psuje start)." >&2; exit 1; }
command -v openssl >/dev/null || { echo "Brak openssl" >&2; exit 1; }
IP="${1:-192.168.68.140}"; PORT="${2:-3015}"
[[ "$IP" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || { echo "Zły adres IP: $IP" >&2; exit 1; }
[[ "$PORT" =~ ^[0-9]{2,5}$ ]] || { echo "Zły port: $PORT" >&2; exit 1; }
umask 077
cat > .env.umami <<EOF
UMAMI_BIND=$IP
UMAMI_PORT=$PORT
UMAMI_DB_PASSWORD=$(openssl rand -hex 24)
UMAMI_APP_SECRET=$(openssl rand -hex 32)
EOF
chmod 600 .env.umami
echo "Utworzono deploy/staging/umami/.env.umami. Panel: http://$IP:$PORT (pierwsze logowanie admin / umami – zmień hasło od razu)."
