#!/usr/bin/env bash
# Przywraca bazę stagingu z kopii. Najpierw zrzut bieżącej bazy (plik, weryfikacja że nie jest pusty),
# potem jedna transakcja: BEGIN, DROP SCHEMA, treść kopii, COMMIT.
# Przerwanie — także kod 141 (SIGPIPE) — bez COMMIT nie zostawia pustej bazy: serwer wycofuje transakcję.
# Użycie: ./restore-db.sh backups/glucohost-YYYYmmdd-HHMMSS.sql.gz
# Cofnięcie: ./restore-db.sh backups/pre-restore-YYYYmmdd-HHMMSS.sql.gz
set -euo pipefail
if ! set -o | grep -Eq '^pipefail[[:space:]]+on$'; then
  echo "wymagany jest pipefail" >&2
  exit 1
fi
cd "$(dirname "$0")"
umask 077
FILE="${1:?podaj plik .sql.gz}"
[ -f "$FILE" ] || { echo "Brak pliku $FILE" >&2; exit 1; }
gzip -t "$FILE"
read -r -p "Skasować OBECNĄ bazę stagingu i wczytać $FILE? Wpisz TAK: " ans
[ "$ans" = "TAK" ] || { echo "Przerwano."; exit 1; }

mkdir -p backups
safety="backups/pre-restore-$(date +%Y%m%d-%H%M%S).sql.gz"
tmp_safety=
sql_tmp=
cleanup_restore() {
  [ -n "${tmp_safety}" ] && rm -f "$tmp_safety"
  [ -n "${sql_tmp}" ] && rm -f "$sql_tmp"
}
trap cleanup_restore EXIT
tmp_safety=$(mktemp "backups/.partial.XXXXXX.sql.gz")
sql_tmp=$(mktemp)

rollback_hint() {
  echo "Kopia stanu sprzed próby: $safety" >&2
  echo "Cofnięcie: ./restore-db.sh $safety" >&2
}

docker compose --env-file .env.staging exec -T postgres pg_dump -U glucohost -d glucohost --no-owner | gzip -9 >"$tmp_safety"
gzip -t "$tmp_safety"
size=$(wc -c <"$tmp_safety" | tr -d ' ')
if [ "$size" -le 20 ]; then
  echo "Kopia bieżącej bazy jest pusta. Przywracanie przerwane, baza niezmieniona." >&2
  exit 1
fi
mv -f "$tmp_safety" "$safety"
tmp_safety=

if ! {
  printf '%s\n' 'BEGIN;' 'DROP SCHEMA public CASCADE;' 'CREATE SCHEMA public;'
  gunzip -c "$FILE"
  printf '%s\n' 'COMMIT;'
} >"$sql_tmp"; then
  echo "Nie udało się przygotować przywracania. Baza nie została zmieniona." >&2
  rollback_hint
  exit 1
fi

set +e
docker compose --env-file .env.staging exec -T postgres psql -U glucohost -d glucohost -v ON_ERROR_STOP=1 -q <"$sql_tmp"
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  echo "Przywracanie nie powiodło się (kod $rc). Transakcja nie została zatwierdzona — DROP SCHEMA nie zostaje, jeśli serwer nie dostał COMMIT." >&2
  rollback_hint
  exit "$rc"
fi
echo "OK. Uruchom ponownie api: docker compose --env-file .env.staging restart api"
echo "Kopia stanu sprzed przywrócenia: $safety"
echo "Cofnięcie: ./restore-db.sh $safety"
