#!/bin/bash
# Odtwarzanie baz z kopii na NOWYM sprzęcie. Narzędzia (pg_restore, mongorestore) są w obrazie kontenera kopii, więc na nowej maszynie
# uruchamiasz je tym obrazem w sieci compose stagingu (docker run --entrypoint /app/restore.sh ...). Pełna kolejność: ../../RUNBOOK-ODTWARZANIE.md.
#   restore.sh secrets <.env.staging> <katalog>   tworzy pgpass, mongo.pass, pg.env i mongo.env (0600) z odtworzonego .env; haseł nie wypisuje
#   restore.sh postgres <postgres.dump>           pg_restore do bazy z pg.env (domyślnie do PUSTEJ; niepusta = błąd; RESTORE_CLEAN=1 czyści obiekty)
#   restore.sh mongo <katalog>                    mongorestore każdego mongo-ns_*.archive z katalogu (bez --drop)
# postgres i mongo wymagają RESTORE_CONFIRM=TAK. Hasła tylko przez pliki (PGPASSFILE, plik konfiguracyjny mongo), nigdy w argv ani w logu.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
export LOG_TAG=restore

die() { log "$*"; exit 1; }
confirm() { [ "${RESTORE_CONFIRM:-}" = TAK ] || die "to polecenie zapisuje do baz: ustaw RESTORE_CONFIRM=TAK"; }

# Wartość klucza z pliku env: ostatnie wystąpienie, bez cudzysłowów i komentarza. Trafia wyłącznie do pliku, nigdy do wyjścia.
env_get() { # plik klucz
  local v
  v=$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$2=(.*)$/\\2/p" "$1" | tail -n 1)
  v=${v%%#*}
  printf '%s' "$v" | tr -d "\"' \t\r"
}

cmd_secrets() { # plik_env katalog
  local envf=${1:?podaj plik .env.staging} out=${2:?podaj katalog wyjściowy} pg mg mu pgesc
  [ -f "$envf" ] || die "brak pliku $envf"
  pg=$(env_get "$envf" POSTGRES_PASSWORD)
  mg=$(env_get "$envf" MONGO_INITDB_ROOT_PASSWORD)
  mu=$(env_get "$envf" MONGO_INITDB_ROOT_USERNAME)
  [ -n "$pg" ] || die "w .env brak POSTGRES_PASSWORD"
  [ -n "$mg" ] || die "w .env brak MONGO_INITDB_ROOT_PASSWORD"
  [ -n "$mu" ] || mu=mongoadmin
  pgesc=$(printf '%s' "$pg" | sed -e 's/[\\:]/\\&/g')   # format libpq: \ i : w haśle trzeba poprzedzić \
  umask 077
  mkdir -p "$out" || die "nie można utworzyć $out"
  printf 'postgres:5432:glucohost:glucohost:%s\n' "$pgesc" >"$out/pgpass"
  printf '%s\n' "$mg" >"$out/mongo.pass"
  printf 'PGHOST=postgres\nPGPORT=5432\nPGUSER=glucohost\nPGDATABASE=glucohost\nPGPASSFILE=/run/secrets/pgpass\n' >"$out/pg.env"
  printf 'MONGO_HOST=mongo\nMONGO_PORT=27017\nMONGO_USER=%s\nMONGO_AUTHDB=admin\n' "$mu" >"$out/mongo.env"
  chmod 600 "$out/pgpass" "$out/mongo.pass" "$out/pg.env" "$out/mongo.env"
  log "zapisano pgpass, mongo.pass, pg.env i mongo.env w $out (haseł nie wypisuję)"
}

cmd_postgres() { # plik_dump
  local dump=${1:?podaj plik postgres.dump}
  confirm
  [ -s "$dump" ] || die "brak pliku $dump"
  load_env
  [ -s "$PGPASSFILE" ] || die "brak pliku pgpass (restore.sh secrets)"
  local flags=(--no-owner --no-privileges --exit-on-error)
  [ -z "${RESTORE_CLEAN:-}" ] || flags=(--no-owner --no-privileges --clean --if-exists)
  pg_restore "${flags[@]}" -d "${PGDATABASE:?}" "$dump" || die "pg_restore nieudany (baza niepusta? RESTORE_CLEAN=1 czyści obiekty, używaj świadomie)"
  log "Postgres odtworzony z $dump"
}

cmd_mongo() { # katalog
  local dir=${1:?podaj katalog z archiwami mongo-ns_*.archive} tmp a n=0
  confirm
  load_env
  [ -s "$SECRETS/mongo.pass" ] || die "brak pliku mongo.pass (restore.sh secrets)"
  tmp=$(mktemp -d) || die "mktemp nieudany"
  trap 'rm -rf "$tmp"' EXIT
  write_mongo_tools_config "$tmp/mongo.yml" || die "konfiguracja mongo"
  shopt -s nullglob
  for a in "$dir"/mongo-ns_*.archive; do
    mongorestore --config="$tmp/mongo.yml" --archive="$a" --quiet || die "mongorestore nieudany dla $(basename "$a")"
    n=$((n + 1))
  done
  shopt -u nullglob
  [ "$n" -gt 0 ] || die "brak archiwów mongo-ns_*.archive w $dir"
  log "Mongo: odtworzono $n baz (użytkowników instancji odtworzy restore:instances w orchestratorze)"
}

case "${1:-}" in
  secrets) shift; cmd_secrets "$@" ;;
  postgres) shift; cmd_postgres "$@" ;;
  mongo) shift; cmd_mongo "$@" ;;
  *) echo "Użycie: restore.sh secrets <.env.staging> <katalog> | postgres <postgres.dump> | mongo <katalog>" >&2; exit 2 ;;
esac
