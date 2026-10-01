#!/usr/bin/env bash
# Kopia bazy Postgres stagingu (pg_dump w kontenerze `postgres`) do ./backups/. Nic nie wysyła poza hosta.
# Użycie: ./backup-db.sh            → backups/glucohost-YYYYmmdd-HHMMSS.sql.gz
set -euo pipefail
cd "$(dirname "$0")"
umask 077; mkdir -p backups
OUT="backups/glucohost-$(date +%Y%m%d-%H%M%S).sql.gz"
docker compose --env-file .env.staging exec -T postgres pg_dump -U glucohost -d glucohost --no-owner | gzip -9 > "$OUT"
gzip -t "$OUT"
echo "OK: $OUT ($(du -h "$OUT" | cut -f1))"
echo "Pamiętaj: kopia bazy NIE zawiera ENCRYPTION_KEY – bez niego zaszyfrowane pola (np. sekrety instancji) są nieodczytywalne. Klucz trzymaj osobno."
