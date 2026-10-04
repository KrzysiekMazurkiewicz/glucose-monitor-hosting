#!/usr/bin/env bash
# Kopia bazy Postgres stagingu (pg_dump w kontenerze `postgres`) do ./backups/. Nic nie wysyła poza hosta.
# Użycie: ./backup-db.sh            → backups/glucohost-YYYYmmdd-HHMMSS.sql.gz
# Potok pg_dump | gzip pisze do pliku tymczasowego. Docelowy .sql.gz powstaje przez mv dopiero po sukcesie,
# więc błąd potoku nie zostawia pustego gzipa (20 B, gzip -t OK).
set -euo pipefail
if ! set -o | grep -Eq '^pipefail[[:space:]]+on$'; then
  echo "wymagany jest pipefail" >&2
  exit 1
fi
cd "$(dirname "$0")"
umask 077
mkdir -p backups
OUT="backups/glucohost-$(date +%Y%m%d-%H%M%S).sql.gz"
tmp=$(mktemp "backups/.partial.XXXXXX.sql.gz")
trap 'rm -f "$tmp"' EXIT
docker compose --env-file .env.staging exec -T postgres pg_dump -U glucohost -d glucohost --no-owner | gzip -9 >"$tmp"
gzip -t "$tmp"
mv -f "$tmp" "$OUT"
trap - EXIT
echo "OK: $OUT ($(du -h "$OUT" | cut -f1))"
echo "Pamiętaj: kopia bazy NIE zawiera ENCRYPTION_KEY – bez niego zaszyfrowane pola (np. sekrety instancji) są nieodczytywalne. Klucz trzymaj osobno."
