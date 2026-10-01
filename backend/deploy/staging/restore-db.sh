#!/usr/bin/env bash
# Przywraca bazę stagingu z kopii. DESTRUKCYJNE: kasuje i odtwarza schemat `public`. Wymaga jawnego potwierdzenia.
# Użycie: ./restore-db.sh backups/glucohost-YYYYmmdd-HHMMSS.sql.gz
# Zalecenie: najpierw ./backup-db.sh, potem `docker compose --env-file .env.staging stop api`, restore, `start api`.
set -euo pipefail
cd "$(dirname "$0")"
FILE="${1:?podaj plik .sql.gz}"
[ -f "$FILE" ] || { echo "Brak pliku $FILE" >&2; exit 1; }
gzip -t "$FILE"
read -r -p "Skasować OBECNĄ bazę stagingu i wczytać $FILE? Wpisz TAK: " ans
[ "$ans" = "TAK" ] || { echo "Przerwano."; exit 1; }
docker compose --env-file .env.staging exec -T postgres psql -U glucohost -d glucohost -v ON_ERROR_STOP=1 -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public;'
gunzip -c "$FILE" | docker compose --env-file .env.staging exec -T postgres psql -U glucohost -d glucohost -v ON_ERROR_STOP=1 -q
echo "OK. Uruchom ponownie api: docker compose --env-file .env.staging restart api"
