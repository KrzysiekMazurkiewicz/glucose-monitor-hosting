#!/bin/bash
# Sunday integrity check of the LOCAL backup (repo A on the external disk): restic check (10% of the data), restore of the
# latest snapshot, pg_restore into a throw-away Postgres and mongorestore --dryRun.
# It is NOT the restore test that "Ready to restore" depends on. The result goes to `last_integrity_check` (status ok|error);
# this script never writes `components.restore_test` or `last_restore_test` (the weekly drill from the off-device copy owns them).
# Source: repo A. RESTORE_FROM=B restores from the off-device copy instead; `restic check` is never run on B.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
export LOG_TAG=restore-test
if [ -z "${LOCK_HELD:-}" ]; then
  exec 9>"$STATE/run.lock"
  if ! flock -n 9; then log "inny job w toku - pomijam"; exit 0; fi
fi
START=$(now_utc)
T0=$(date +%s)
: >"$PRIVATE/last.err"
R=$WORKROOT/restore
cleanup() {
  [ -d "$R/pgdata" ] && pg_ctl -D "$R/pgdata" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$R" "$PRIVATE"/mongo.*
}
trap cleanup EXIT

finish() { # status [error]
  local status=$1 err=${2:-}
  err=$(printf '%s' "$err" | sanitize)
  local RES
  RES=$(jq -n --arg st "$status" --arg e "$err" --arg t "$(now_utc)" --arg s "$START" \
    --argjson d "$(( $(date +%s) - T0 ))" \
    --arg src "${SRC:-}" --arg snap "${SNAPSHORT:-}" \
    --arg ca "${CHECK_A:-skipped}" --arg cb "${CHECK_B:-skipped}" \
    --argjson pg "${PG_RES:-null}" --arg mg "${MONGO_RES:-skipped}" --arg cf "${CFG_RES:-skipped}" --arg sk "${STACK_RES:-skipped}" \
    '{status:$st,time_utc:$t,message:(if $e=="" then "ok" else $e end),started_utc:$s,finished_utc:$t,duration_s:$d,source_repo:$src,snapshot_id:$snap,check_a:$ca,check_b:$cb,postgres:$pg,mongo_dryrun:$mg,config_files:$cf,stack_tree:$sk,error:(if $e=="" then null else $e end)}')
  # Only `last_integrity_check`: components.restore_test and last_restore_test belong to the drill from the off-device copy.
  manifest_set --argjson r "$RES" '.last_integrity_check=$r' || log "nie zapisano last_integrity_check"
  log "WYNIK status=$status"
  if [ "$status" != ok ]; then
    send_alarm "integrity_check_failed" "[$BRAND backup] kontrola integralności kopii nieudana (integrity check failed)" \
      "Kontrola integralności lokalnej kopii (restic check, próbne odtworzenie do tymczasowego Postgresa) zakończyła się błędem. To nie jest test odtworzenia z kopii poza urządzeniem. Szczegóły są w manifeście (last_integrity_check). / The integrity check of the local backup (restic check, trial restore into a throw-away Postgres) failed. It is not the restore test from the off-device copy. Details are in the manifest (last_integrity_check)." || true
    exit 1
  fi
  exit 0
}

gate || finish error "gate: $GATE_ERR"
load_env
manifest_init

CHECK_A=ok
ra check --read-data-subset=10% >>"$PRIVATE/last.err" 2>&1 || CHECK_A=error
# The off-device copy is never checked here: reading 10% of the data over the network is slow and the drill restores from it.
CHECK_B=skipped

# Repo A by default. B (off-device) only on request; b_enabled also prepares the rclone working copy.
SRC=A
if [ "${RESTORE_FROM:-}" = B ]; then
  SRC=B
  b_enabled || finish error "RESTORE_FROM=B but the off-device copy is not configured"
fi
if [ "$SRC" = B ]; then rx() { rb "$@"; }; else rx() { ra "$@"; }; fi

LIST=$(rx snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || finish error "snapshots: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"
SNAP=$(printf '%s' "$LIST" | jq -r 'sort_by(.time) | last | .id // empty')
[ -n "$SNAP" ] || finish error "brak snapshotów"
SNAPSHORT=${SNAP:0:8}

rm -rf "$R"
mkdir -p "$R/out" "$R/sock"
rx restore "$SNAP:$WORK" --target "$R/out" >>"$PRIVATE/last.err" 2>&1 || finish error "restic restore: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"
[ -s "$R/out/postgres.dump" ] || finish error "brak postgres.dump po odtworzeniu"
shopt -s nullglob
archives=("$R"/out/mongo-ns_*.archive)
shopt -u nullglob
[ "${#archives[@]}" -gt 0 ] || finish error "brak archiwów mongo po odtworzeniu"
CFG_RES=ok
for f in deploy-staging/.env.staging deploy-staging/.env.testmode; do
  [ -s "$R/out/config/$f" ] || CFG_RES="brak pliku konfiguracji"
done
[ -d "$R/out/config" ] || CFG_RES="brak config"
# Odtworzony .env ma pozwolić postawić stos i odszyfrować dane: klucze muszą być (tylko obecność, wartości nigdy nie są wypisywane).
ENVD="$R/out/config/deploy-staging"
MISS=""
env_has "$ENVD/.env.staging" ENCRYPTION_KEY || env_has "$ENVD/.env.testmode" ENCRYPTION_KEY || MISS="$MISS ENCRYPTION_KEY"
for k in POSTGRES_PASSWORD MONGO_INITDB_ROOT_PASSWORD REDIS_PASSWORD; do
  env_has "$ENVD/.env.staging" "$k" || MISS="$MISS $k"
done
[ -z "$MISS" ] || CFG_RES="w odtworzonym .env brakuje:$MISS"
# Katalog stosu ma być w snapshocie (jedno polecenie przywraca go na nowym sprzęcie). BACKUP_STACK_TREE=0 = świadomie wyłączone.
# grep bez -q: przy pipefail wczesne wyjście grep -q daje SIGPIPE (141) i fałszywy błąd.
STACK_RES=skipped
if [ "${BACKUP_STACK_TREE:-1}" != 0 ]; then
  if rx ls "$SNAP" "$SRC_GH/backend/deploy/staging" 2>>"$PRIVATE/last.err" | grep '/docker-compose\.yml$' >/dev/null; then STACK_RES=ok; else STACK_RES=error; fi
fi
[ "$CFG_RES" = ok ] || finish error "config: $CFG_RES"
[ "$STACK_RES" != error ] || finish error "katalog stosu nie jest w snapshocie"

initdb -D "$R/pgdata" -U postgres -A trust -E UTF8 --no-sync >/dev/null 2>>"$PRIVATE/last.err" \
  || finish error "initdb: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"
pg_ctl -D "$R/pgdata" -o "-c listen_addresses='' -c unix_socket_directories=$R/sock -c shared_buffers=32MB -c fsync=off -c max_connections=10" \
  -w -l "$R/pg.log" start >/dev/null 2>>"$PRIVATE/last.err" \
  || finish error "pg_ctl start: $(tail -c 300 "$R/pg.log" 2>/dev/null | sanitize)"

env -u PGPASSWORD -u RESTIC_PASSWORD PGHOST="$R/sock" PGUSER=postgres createdb restored 2>>"$PRIVATE/last.err" \
  || finish error "createdb: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"
env -u PGPASSWORD -u RESTIC_PASSWORD PGHOST="$R/sock" PGUSER=postgres PGDATABASE=restored \
  pg_restore --no-owner --no-privileges -d restored --exit-on-error "$R/out/postgres.dump" >>"$PRIVATE/last.err" 2>&1 \
  || finish error "pg_restore: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"

COUNTSQL="SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname, tablename \\gexec"
printf '%s\n' "$COUNTSQL" | env -u PGPASSWORD -u RESTIC_PASSWORD PGHOST="$R/sock" PGUSER=postgres PGDATABASE=restored \
  psql -X -At -F $'\t' -v ON_ERROR_STOP=1 >"$R/restored.tsv" 2>>"$PRIVATE/last.err" \
  || finish error "liczności restored: $(tail -c 300 "$PRIVATE/last.err" | sanitize)"
printf '%s\n' "$COUNTSQL" | psql -X -At -F $'\t' -v ON_ERROR_STOP=1 >"$R/live.tsv" 2>>"$PRIVATE/last.err" \
  || { : >"$R/live.tsv"; log "WARN: brak liczności z żywej bazy"; }

PG_RES=$(jq -n --rawfile s "$R/out/pg_row_counts.tsv" --rawfile r "$R/restored.tsv" --rawfile l "$R/live.tsv" '
  def m(t): t | split("\n") | map(select(length>0) | split("\t") | {(.[0]): (.[1]|tonumber)}) | add // {};
  m($s) as $S | m($r) as $R | m($l) as $L
  | { tables: ($S|length), tables_restored: ($R|length),
      rows_at_dump: ($S|[.[]]|add), rows_restored: ($R|[.[]]|add), rows_live_now: (if ($L|length)>0 then ($L|[.[]]|add) else null end),
      lost: [$S|to_entries[] | select(($R[.key] // -1) < .value) | {table:.key, at_dump:.value, restored:($R[.key] // null)}],
      grew_during_dump: [$S|to_entries[] | select(($R[.key] // -1) > .value) | {table:.key, at_dump:.value, restored:$R[.key]}],
      live_differs: [$S|to_entries[] | select(($L[.key] // null) != null and $L[.key] != $R[.key]) | {table:.key, restored:$R[.key], live:$L[.key]}] }
  | . + {match: ((.lost|length)==0 and .tables==.tables_restored and .tables>0)}')
printf '%s' "$PG_RES" | jq -e '.match' >/dev/null || finish error "Postgres: niezgodne liczby wierszy"

MCFG=$PRIVATE/mongo.yml
write_mongo_tools_config "$MCFG" || finish error "konfiguracja mongo"
MONGO_RES=ok
NA=0
: >"$R/mongo.out"
for a in "${archives[@]}"; do
  NA=$((NA + 1))
  mongorestore --config="$MCFG" --dryRun --archive="$a" >>"$R/mongo.out" 2>&1 || MONGO_RES=error
done
rm -f "$MCFG"
if [ "$MONGO_RES" = ok ]; then MONGO_RES="ok($NA archiwow)"; else finish error "mongorestore --dryRun: $(tail -c 300 "$R/mongo.out" | sanitize)"; fi

if [ "$CHECK_A" != ok ]; then
  finish error "restic check: A=$CHECK_A B=$CHECK_B"
fi
finish ok
