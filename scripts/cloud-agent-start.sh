#!/usr/bin/env bash
# Start środowiska Cloud Agent: Redis na 127.0.0.1:6379, na pierwszym planie (bez demona).
# Nie zajmuje portów 3000, 3001 i 54777. Mongo i Nightscout uruchamia scripts/nightscout-local.sh, nie ten skrypt.
set -euo pipefail
mkdir -p "$HOME/.local/share/redis"
# Świeży start agenta nie ma Redisa. Jeśli port jest zajęty, proces kończy się błędem (widać to w starcie), zamiast udawać pracę.
exec redis-server --daemonize no --bind 127.0.0.1 --port 6379 --protected-mode yes \
  --dir "$HOME/.local/share/redis" --dbfilename dump.rdb --logfile ""
