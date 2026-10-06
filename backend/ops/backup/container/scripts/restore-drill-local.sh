#!/bin/bash
# Restore drill from the OFF-DEVICE copy (phase 1: Google Drive over rclone). Runs in its own container (glucohost-drill), about once a week.
#   - Reads ONLY the off-device repository (restic --no-lock), never the local disk, with the password from restic.drill.pass: a file of its
#     own, typed by hand from the password manager. The container never gets the restic.pass of the backup container (the drill refuses to run
#     when it is visible), so a good drill proves that the password of the manager opens the copy (password_source is always "separate").
#     Without that file the drill is inconclusive/not_configured: it calls no restic and restores nothing.
#   - Restores into a tmpfs (fail closed when the directory is not a tmpfs): Postgres into a throw-away instance, ONE random running Nightscout
#     database into a throw-away mongod (rotation: not one of the last picks), the configuration and the vault without APK files.
#   - Checks: row counts against pg_row_counts.tsv; reads the 10 newest entries of the restored instance (counts only, never values);
#     decrypts sampled secrets (admin TOTP, the instance's Mongo password and API secret) with the ENCRYPTION_KEY of the restored .env.
#   - Records the result in the manifest (drills[] for every attempt, last_restore_test and components.restore_test for conclusive ones) and
#     pings the dead-man's switch: /start after the sandbox gate, the bare URL after OK, /fail after failed. Inconclusive does not send /fail.
#     Nothing but class words, counters and an 8-hex instance reference is ever logged or stored.
#
# Outcomes: ok | failed (proof that the copy is bad or cannot be restored) | inconclusive (could not be checked: network, token, resources).
# Usage: restore-drill-local.sh [--if-due]      exit: 0 ok, 1 failed, 2 inconclusive
#        --if-due: run only when the last conclusive OK is older than DRILL_IF_DUE_DAYS (6), or the last conclusive result was a failure.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
# shellcheck source=drill-lib.sh
. "$APP_DIR/drill-lib.sh"
export LOG_TAG=drill

STAGE=outer
IF_DUE=0
for a in "$@"; do
  case "$a" in
    --if-due) IF_DUE=1 ;;
    --inner) STAGE=inner ;;
    *) log "unknown argument"; exit 2 ;;
  esac
done
need jq

# ---------------------------------------------------------------------------------------------------------------------------------
# Outer stage: lock, time limit, and a record for the cases where the inner stage could not write its own result (timeout, kill, crash).
# ---------------------------------------------------------------------------------------------------------------------------------
if [ "$STAGE" = outer ]; then
  START=$(now_utc)
  T0=$(date +%s)
  if [ "$IF_DUE" = 1 ] && ! drill_due; then log "not due"; exit 0; fi
  export DRILL_START_UTC=$START DRILL_START_EPOCH=$T0
  # -o: the lock is not inherited by the children, so an orphaned mongod or postgres can never hold it.
  flock -n -E 86 -o "$STATE/drill.lock" timeout -k 120 -s TERM "$DRILL_TIMEOUT_S" "$0" --inner
  rc=$?
  case "$rc" in
    0) exit 0 ;;
    10) exit 1 ;;
    11) exit 2 ;;
    86) log "another drill is running - skipping"; exit 0 ;;
    124|137) class=timeout ;;
    130|143) class=interrupted ;;
    *) class=tool_error ;;
  esac
  drill_kill_leftovers
  rm -rf "$DRILL_RUN" 2>/dev/null || true
  drill_append_attempt inconclusive "$class" "$START" "$(now_utc)" "$(( $(date +%s) - T0 ))" || log "attempt not recorded"
  drill_note_attempt "$T0"
  log "RESULT outcome=inconclusive class=$class"
  exit 2
fi

# ---------------------------------------------------------------------------------------------------------------------------------
# Inner stage: the drill itself.
# ---------------------------------------------------------------------------------------------------------------------------------
START=${DRILL_START_UTC:-$(now_utc)}
T0=${DRILL_START_EPOCH:-$(date +%s)}
R=$DRILL_RUN
SNAP_WORK=${DRILL_SNAP_WORK:-/ctl/work/staging}
SNAP_VAULT=${DRILL_SNAP_VAULT:-${SRC_VAULT:-/src/vault}}
SNAP_STACK=${SRC_GH:-/src/gh}/backend/deploy/staging
SNAP8=""; SNAP_TIME=""; INST_REF=""
PG_TABLES=null; PG_TABLES_RESTORED=null; PG_ROWS=null; ENTRIES_READ=null; SECRETS_CHECKED=null; SECRETS_OK=null; VAULT_FILES=null

cleanup() {
  drill_mongo_stop
  drill_pg_stop
  rm -rf "$DRILL_RUN" 2>/dev/null || true
  rm -f "$PRIVATE/last.err" "$PRIVATE"/hc.* 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 143' TERM INT

# finish ok|failed|inconclusive [class]: writes the record, pings success or fail (inconclusive stays silent), exits 0 / 10 / 11 (the outer stage maps them to 0 / 1 / 2).
finish() {
  local outcome=$1 class=${2:-} now dur status msg checks res
  now=$(now_utc)
  dur=$(( $(date +%s) - T0 ))
  drill_append_attempt "$outcome" "$class" "$START" "$now" "$dur" || log "attempt not recorded"
  if [ "$outcome" != inconclusive ]; then
    status=ok; msg=ok
    if [ "$outcome" = failed ]; then status=error; msg=$class; fi
    checks=$(jq -n --argjson pt "$PG_TABLES" --argjson ptr "$PG_TABLES_RESTORED" --argjson pr "$PG_ROWS" --argjson er "$ENTRIES_READ" \
      --argjson sc "$SECRETS_CHECKED" --argjson so "$SECRETS_OK" --argjson vf "$VAULT_FILES" --arg ps "$DRILL_PASSWORD_SOURCE" --argjson v "$DRILL_VERSION" \
      '{pg_tables:$pt, pg_tables_restored:$ptr, pg_rows:$pr, entries_read:$er, secrets_checked:$sc, secrets_ok:$so, vault_files:$vf, password_source:$ps, script_version:$v}') || checks='{}'
    res=$(jq -n --arg st "$status" --arg m "$msg" --arg t "$now" --arg s "$START" --argjson d "$dur" --arg src "$DRILL_SOURCE" --arg o "$outcome" \
      --arg c "$class" --arg snap "$SNAP8" --arg st8 "$SNAP_TIME" --arg ref "$INST_REF" --arg ps "$DRILL_PASSWORD_SOURCE" --argjson checks "$checks" \
      '{status:$st, time_utc:$t, message:$m, started_utc:$s, finished_utc:$t, duration_s:$d, source:$src, outcome:$o,
        failure_class:(if $c=="" then null else $c end), snapshot_id:(if $snap=="" then null else $snap end),
        snapshot_time_utc:(if $st8=="" then null else $st8 end), instance_ref:(if $ref=="" then null else $ref end),
        password_source:$ps, checks:$checks}') || res=""
    if [ -n "$res" ]; then manifest_set --argjson r "$res" '.last_restore_test=$r' || log "last_restore_test not recorded"; fi
    if [ "$outcome" = ok ]; then component_set restore_test ok "restore drill passed (off-device copy)" || log "component not recorded"
    else component_set restore_test error "restore drill failed: $class" || log "component not recorded"; fi
  fi
  case "$outcome" in
    ok) hc_ping drill ;;
    failed) hc_ping drill fail ;;
  esac
  drill_note_attempt "$T0"
  log "RESULT outcome=$outcome class=${class:-none} duration_s=$dur"
  case "$outcome" in ok) exit 0 ;; failed) exit 10 ;; *) exit 11 ;; esac
}

# A failed restic call: map it to an outcome and a class (see drill_map_restic_failure) and finish.
# $2 (optional): the class of a FAILED outcome when restic says the path is not in the snapshot (a defect of the copy, not of the drill).
fail_map() { # exit_code [class_when_path_missing]
  local m
  if [ -n "${2:-}" ] && drill_err_path_missing; then finish failed "$2"; fi
  m=$(drill_map_restic_failure "$1")
  finish "${m%% *}" "${m#* }"
}

# ---- 1. sandbox gate ------------------------------------------------------------------------------------------------------------
log "phase gate: checking the sandbox"
[ ! -e "$DRILL_FORBID_DIR" ] || finish inconclusive not_configured          # the backup disk must never be visible here
[ -d "$DRILL_ROOT" ] || finish inconclusive not_configured
drill_require_tmpfs "$DRILL_ROOT" || finish inconclusive tmpfs_required
drill_require_tmpfs "$PRIVATE" || finish inconclusive tmpfs_required
[ "$(offsite_kind)" = rclone ] || finish inconclusive not_configured
case "${REPO_B:-}" in rclone:*) ;; *) finish inconclusive not_configured ;; esac
drill_password_isolated || finish inconclusive not_configured                  # only restic.drill.pass; the backup container's restic.pass is never here
file_secret_present "$DRILL_PASS_FILE" || finish inconclusive not_configured
[ -s "$SECRETS/rclone.conf" ] || finish inconclusive not_configured
for t in restic rclone pg_restore initdb pg_ctl psql mongod mongorestore mongosh node shuf sha256sum; do
  command -v "$t" >/dev/null 2>&1 || finish inconclusive tool_error
done
[ -r "$APP_DIR/drill-verify.mjs" ] || finish inconclusive tool_error
[ "$(drill_mem_available_mb)" -ge "$DRILL_MIN_MEM_MB" ] || finish inconclusive resource

umask 077
rm -rf "$R"
mkdir -p "$R/out" "$R/vault" "$R/mongo/in" "$DRILL_CACHE" || finish inconclusive tool_error
: >"$PRIVATE/last.err"
cp "$SECRETS/rclone.conf" "$DRILL_RCLONE_CONF" && chmod 600 "$DRILL_RCLONE_CONF" || finish inconclusive tool_error
export RCLONE_CONFIG="$DRILL_RCLONE_CONF"
hc_ping drill start

# ---- 2. the latest snapshot of the off-device copy -------------------------------------------------------------------------------
log "phase snapshots: listing the off-device copy"
LIST=$(rd snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || fail_map $?
SNAP=$(printf '%s' "$LIST" | jq -r 'sort_by(.time) | last | .id // empty' 2>/dev/null || true)
[[ "$SNAP" =~ ^[0-9a-f]{64}$ ]] || finish failed no_snapshot
SNAP8=${SNAP:0:8}
t=$(printf '%s' "$LIST" | jq -r 'sort_by(.time) | last | .time // empty' 2>/dev/null || true)
SNAP_TIME=$(date -u -d "$t" +%FT%TZ 2>/dev/null || true)
log "phase snapshots: latest is $SNAP8"

# ---- 3. size estimate: abort BEFORE downloading when the tmpfs cannot hold the restore ---------------------------------------------
LS_WORK=$(rd ls --json --recursive "$SNAP" "$SNAP_WORK" 2>>"$PRIVATE/last.err") || fail_map $?
PGDUMP_B=$(printf '%s\n' "$LS_WORK" | drill_sum_files "(.path // \"\") | endswith(\"/postgres.dump\")")
CONFIG_B=$(printf '%s\n' "$LS_WORK" | drill_sum_files "(.path // \"\") | contains(\"/config/\")")
# every Nightscout archive in the snapshot: "<size><TAB><file name>"; the biggest one bounds the estimate
printf '%s\n' "$LS_WORK" | jq -r 'select((.message_type // .struct_type // "") == "node" and .type == "file" and ((.path // "") | test("/mongo-ns_[A-Za-z0-9_]+\\.archive$")))
  | "\(.size // 0)\t\((.path // "") | split("/") | last)"' >"$R/archives.tsv" 2>/dev/null || true
MAXARCH_B=$(awk -F'\t' 'BEGIN {m=0} $1+0 > m {m=$1+0} END {printf "%d", m}' "$R/archives.tsv")
[ "${PGDUMP_B:-0}" -gt 0 ] || finish failed restore_error                        # the snapshot has no Postgres dump
[ -s "$R/archives.tsv" ] || finish failed restore_error                           # no Nightscout archive at all
LS_VAULT=$(rd ls --json --recursive "$SNAP" "$SNAP_VAULT" 2>>"$PRIVATE/last.err") || fail_map $?
VAULT_B=$(printf '%s\n' "$LS_VAULT" | drill_sum_files "((.path // \"\") | endswith(\".apk\") | not)")
NEED_MB=$(( (4 * PGDUMP_B + 3 * MAXARCH_B + ${CONFIG_B:-0} + ${VAULT_B:-0}) / 1048576 + 350 ))
log "phase estimate: needs about ${NEED_MB} MB of ${DRILL_TMPFS_MB} MB"
[ "$NEED_MB" -le "$DRILL_TMPFS_MB" ] || finish inconclusive too_large

# ---- 4. the stack directory must be in the snapshot (one command restores it on a new machine) --------------------------------------
if [ "${BACKUP_STACK_TREE:-1}" != 0 ]; then
  STACK_LS=$(rd ls "$SNAP" "$SNAP_STACK" 2>>"$PRIVATE/last.err") || fail_map $?
  grep '/docker-compose\.yml$' >/dev/null <<<"$STACK_LS" || finish failed config_incomplete
fi

# ---- 5. restore: Postgres dump, row counts, configuration, vault without APK ---------------------------------------------------------
log "phase restore: dump, counts, configuration"
rd restore "$SNAP:$SNAP_WORK" --target "$R/out" --include /postgres.dump --include /pg_row_counts.tsv --include /config >>"$PRIVATE/last.err" 2>&1 || fail_map $? restore_error
[ -s "$R/out/postgres.dump" ] || finish failed restore_error
[ -s "$R/out/pg_row_counts.tsv" ] || finish failed restore_error
ENVD=$R/out/config/deploy-staging
{ [ -s "$ENVD/.env.staging" ] && [ -s "$ENVD/.env.testmode" ]; } || finish failed config_incomplete
MISS=""
env_has "$ENVD/.env.staging" ENCRYPTION_KEY || env_has "$ENVD/.env.testmode" ENCRYPTION_KEY || MISS="x"
for k in POSTGRES_PASSWORD MONGO_INITDB_ROOT_PASSWORD REDIS_PASSWORD; do
  env_has "$ENVD/.env.staging" "$k" || MISS="x"
done
[ -z "$MISS" ] || finish failed config_incomplete                                # key names are not echoed: the manifest component says which

log "phase restore: vault without APK files"
rd restore "$SNAP:$SNAP_VAULT" --target "$R/vault" --exclude '*.apk' >>"$PRIVATE/last.err" 2>&1 || fail_map $? config_incomplete
VAULT_FILES=$(find "$R/vault" -type f 2>/dev/null | wc -l | tr -d '[:space:]')
VAULT_FILES=${VAULT_FILES:-0}

# ---- 6. Postgres: a throw-away instance in the tmpfs ------------------------------------------------------------------------------
log "phase postgres: restoring the dump"
drill_pg_start "$R/pg" || finish inconclusive tool_error
env -u PGPASSWORD PGHOST="$R/pg/sock" PGUSER=postgres createdb restored 2>>"$PRIVATE/last.err" || finish inconclusive tool_error
env -u PGPASSWORD -u RESTIC_PASSWORD PGHOST="$R/pg/sock" PGUSER=postgres PGDATABASE=restored \
  pg_restore --no-owner --no-privileges -d restored --exit-on-error "$R/out/postgres.dump" >>"$PRIVATE/last.err" 2>&1 || finish failed pg_restore_error
rm -f "$R/out/postgres.dump"
COUNTSQL="SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname, tablename \\gexec"
printf '%s\n' "$COUNTSQL" | drill_psql >"$R/restored.tsv" 2>>"$PRIVATE/last.err" || finish failed pg_restore_error
PG_RES=$(jq -n --rawfile s "$R/out/pg_row_counts.tsv" --rawfile r "$R/restored.tsv" '
  def m(t): t | split("\n") | map(select(length>0) | split("\t") | {(.[0]): (.[1]|tonumber)}) | add // {};
  m($s) as $S | m($r) as $R
  | { tables: ($S|length), tables_restored: ($R|length), rows_restored: ($R|[.[]]|add // 0),
      lost: [$S|to_entries[] | select(($R[.key] // -1) < .value) | .key] }
  | . + {match: ((.lost|length)==0 and .tables==.tables_restored and .tables>0)}' 2>/dev/null) || finish failed count_mismatch
PG_TABLES=$(printf '%s' "$PG_RES" | jq '.tables'); PG_TABLES_RESTORED=$(printf '%s' "$PG_RES" | jq '.tables_restored'); PG_ROWS=$(printf '%s' "$PG_RES" | jq '.rows_restored')
printf '%s' "$PG_RES" | jq -e '.match' >/dev/null || finish failed count_mismatch
log "phase postgres: $PG_TABLES tables, $PG_ROWS rows restored, counts match"

# ---- 7. one random running instance: restore its Nightscout database and read the 10 newest entries ------------------------------------
log "phase mongo: choosing an instance"
drill_psql -c "SELECT id, mongo_db FROM instances WHERE status = 'running' AND mongo_db IS NOT NULL ORDER BY id" >"$R/inst.tsv" 2>>"$PRIVATE/last.err" \
  || finish failed pg_restore_error
# candidates = running instances whose archive is in the snapshot: "<ref><TAB><id><TAB><db>"
: >"$R/cand.tsv"
while IFS=$'\t' read -r iid idb; do
  [[ "$iid" =~ ^[0-9a-f-]{36}$ ]] || continue
  [[ "$idb" =~ ^ns_[A-Za-z0-9_]+$ ]] || continue
  # awk, not `cut | grep -q`: under pipefail an early grep exit would turn into SIGPIPE of the writer
  awk -F'\t' -v n="mongo-$idb.archive" '$2 == n {f = 1} END {exit !f}' "$R/archives.tsv" || continue
  printf '%s\t%s\t%s\n' "$(drill_ref "$iid")" "$iid" "$idb" >>"$R/cand.tsv"
done <"$R/inst.tsv"
NCAND=$(wc -l <"$R/cand.tsv" | tr -d '[:space:]')
[ "${NCAND:-0}" -ge 1 ] || finish inconclusive no_running_instance
KEEP=$DRILL_PICK_KEEP
[ "$KEEP" -le $((NCAND - 1)) ] || KEEP=$((NCAND - 1))                           # always leave at least one candidate
# skip.txt starts with a sentinel line: with an empty first file the awk idiom NR==FNR would treat the candidates as skips
printf '%s\n' '-' >"$R/skip.txt"
if [ "$KEEP" -gt 0 ] && [ -s "$STATE/drill-picked" ]; then tail -n "$KEEP" "$STATE/drill-picked" >>"$R/skip.txt"; fi

drill_mongo_start "$R/mongo" || finish inconclusive tool_error
PICKED_ID=""; PICKED_DB=""
for attempt in 1 2 3; do
  PICK=$(awk -F'\t' 'NR==FNR {skip[$1]=1; next} !($1 in skip)' "$R/skip.txt" "$R/cand.tsv" | shuf -n 1)
  [ -n "$PICK" ] || break
  INST_REF=$(printf '%s' "$PICK" | cut -f1)
  PICKED_ID=$(printf '%s' "$PICK" | cut -f2)
  PICKED_DB=$(printf '%s' "$PICK" | cut -f3)
  printf '%s\n' "$INST_REF" >>"$R/skip.txt"
  drill_remember_pick "$INST_REF"
  log "phase mongo: attempt $attempt, instance $INST_REF"
  rm -rf "$R/mongo/in"; mkdir -p "$R/mongo/in"
  rd restore "$SNAP:$SNAP_WORK" --target "$R/mongo/in" --include "/mongo-$PICKED_DB.archive" >>"$PRIVATE/last.err" 2>&1 || fail_map $? restore_error
  [ -s "$R/mongo/in/mongo-$PICKED_DB.archive" ] || finish failed restore_error
  mongorestore --host 127.0.0.1 --port "$DRILL_MONGO_PORT" --archive="$R/mongo/in/mongo-$PICKED_DB.archive" --quiet >>"$PRIVATE/last.err" 2>&1 \
    || finish failed mongo_restore_error
  rm -rf "$R/mongo/in"
  # the JS file holds the database name; mongosh prints counters only (never a value of an entry)
  cat >"$R/q.js" <<JS
const d = db.getSiblingDB("$PICKED_DB");
const num = (v) => (typeof v === "number" ? v : (v && typeof v.toNumber === "function" ? v.toNumber() : NaN));
const docs = d.entries.find({}, { date: 1 }).sort({ date: -1 }).limit(10).toArray();
print(JSON.stringify({ n: docs.length, shape_ok: docs.every((x) => Number.isFinite(num(x.date))) }));
JS
  Q=$(mongosh --quiet --host 127.0.0.1 --port "$DRILL_MONGO_PORT" --file "$R/q.js" 2>>"$PRIVATE/last.err") || finish failed mongo_read_failed
  rm -f "$R/q.js"
  N=$(printf '%s' "$Q" | jq -r '.n // 0' 2>/dev/null || echo 0)
  SHAPE=$(printf '%s' "$Q" | jq -r '.shape_ok // false' 2>/dev/null || echo false)
  if [ "${N:-0}" -ge 1 ]; then
    [ "$SHAPE" = true ] || finish failed mongo_read_failed
    ENTRIES_READ=$N
    break
  fi
  log "phase mongo: no entries in this instance, trying another"
  PICKED_ID=""
done
[ "$ENTRIES_READ" != null ] || finish inconclusive mongo_empty
log "phase mongo: read $ENTRIES_READ entries"
drill_mongo_stop

# ---- 8. secrets: the restored ENCRYPTION_KEY must decrypt sampled secrets of the restored database -------------------------------
log "phase secrets: decrypting samples"
{
  drill_psql -c "SELECT json_build_object('k','accounts.totp','id',id::text,'blob',totp_secret_enc) FROM accounts WHERE role = 'admin' AND totp_enabled AND deleted_at IS NULL AND totp_secret_enc IS NOT NULL"
  drill_psql -c "SELECT json_build_object('k','instances.mongo_password','id',id::text,'blob',mongo_password_enc) FROM instances WHERE id = '$PICKED_ID'::uuid AND mongo_password_enc IS NOT NULL"
  drill_psql -c "SELECT json_build_object('k','instances.api_secret','id',id::text,'blob',api_secret_enc) FROM instances WHERE id = '$PICKED_ID'::uuid AND api_secret_enc IS NOT NULL"
} >"$R/secrets.jsonl" 2>>"$PRIVATE/last.err" || finish failed pg_restore_error
V=$(node "$APP_DIR/drill-verify.mjs" --items "$R/secrets.jsonl" --env "$ENVD/.env.staging" --env "$ENVD/.env.testmode" 2>>"$PRIVATE/last.err")
vrc=$?
rm -f "$R/secrets.jsonl"
SECRETS_CHECKED=$(printf '%s' "$V" | jq -r '.checked // 0' 2>/dev/null || echo 0)
SECRETS_OK=$(printf '%s' "$V" | jq -r '.ok // 0' 2>/dev/null || echo 0)
SECRETS_CHECKED=${SECRETS_CHECKED:-0}; SECRETS_OK=${SECRETS_OK:-0}
case "$vrc" in
  0) ;;
  3) finish failed decrypt_failed ;;
  4) finish failed config_incomplete ;;
  *) finish inconclusive tool_error ;;
esac
log "phase secrets: $SECRETS_OK of $SECRETS_CHECKED samples decrypt"

finish ok
