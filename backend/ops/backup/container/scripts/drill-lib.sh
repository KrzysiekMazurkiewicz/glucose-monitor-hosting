#!/bin/bash
# Helpers of the restore drill (restore-drill-local.sh). Sourced after common.sh.
# Rules: nothing here prints a secret, an identifier of an instance, a database name or any text taken from a tool's output. Tool output goes
# to $PRIVATE/last.err (tmpfs) and is only ever turned into a short class word.

# shellcheck disable=SC2034  # recorded in checks.script_version by restore-drill-local.sh
DRILL_VERSION=1
DRILL_SOURCE=offsite                                   # what the drill read from: the off-device copy (never the local disk)
DRILL_ROOT=${DRILL_ROOT:-/drill}                       # tmpfs: restored files, PGDATA, mongod dbpath, restic cache, rclone working copy
DRILL_TMPFS_MB=${DRILL_TMPFS_MB:-1024}                 # budget of the tmpfs above (the compose file sets the real size)
DRILL_TIMEOUT_S=${DRILL_TIMEOUT_S:-3600}
DRILL_IF_DUE_DAYS=${DRILL_IF_DUE_DAYS:-6}
DRILL_MIN_MEM_MB=${DRILL_MIN_MEM_MB:-1200}             # MemAvailable below this: do not start (the NAS serves production)
DRILL_PICK_KEEP=${DRILL_PICK_KEEP:-8}                  # how many recent picks are skipped when choosing the instance
DRILL_MONGO_PORT=${DRILL_MONGO_PORT:-27018}
DRILL_FORBID_DIR=${DRILL_FORBID_DIR:-/backup}          # the backup disk must never be visible in this container
DRILL_PASS_FILE=$RESTIC_PASSWORD_FILE                  # common.sh always sets it; the compose file points it at secrets/restic.drill.pass, the only password file here
DRILL_RUN=$DRILL_ROOT/run                              # everything of one run lives here, so a single rm -rf cleans it
DRILL_CACHE=$DRILL_RUN/cache
DRILL_RCLONE_CONF=$DRILL_RUN/rclone.conf
DRILL_PG_DIR=""
DRILL_MONGOD_PID=""
# Where the password comes from, as the API knows it: always the drill's own file (typed by hand from the password manager, never a copy of
# the backup container's restic.pass), so a good drill proves that the password of the manager opens the copy. Set here, never read from the
# environment: nothing outside can claim another source.
DRILL_PASSWORD_SOURCE=separate

# Fail closed, like the backup disk: the password file in use must be the drill's own restic.drill.pass, and the restic.pass of the backup
# container must not be visible in the secrets directory at all.
drill_password_isolated() {
  [ "${DRILL_PASS_FILE##*/}" = restic.drill.pass ] && [ ! -e "$SECRETS/restic.pass" ]
}

# Same quirks as restore-test.sh: a plain `grep -q` on the right side of a pipe would turn into SIGPIPE under pipefail.
drill_fs_type() { stat -f -c %T "$1" 2>/dev/null || echo unknown; }

# Fail closed: data may only land on tmpfs. DRILL_FS_CHECK=0 is for tests with fake directories only.
drill_require_tmpfs() { # path
  [ "${DRILL_FS_CHECK:-1}" = 0 ] && return 0
  [ "$(drill_fs_type "$1")" = tmpfs ]
}

# MemAvailable of the host in MB (0 when unknown). DRILL_MEM_AVAILABLE_MB overrides it (tests).
drill_mem_available_mb() {
  if [ -n "${DRILL_MEM_AVAILABLE_MB:-}" ]; then echo "$DRILL_MEM_AVAILABLE_MB"; return 0; fi
  awk '/^MemAvailable:/ {print int($2/1024); found=1} END {if (!found) print 0}' /proc/meminfo 2>/dev/null || echo 0
}

# Read-only restic on the off-device copy: never takes a lock (the key may be read-only, prune on B must not be blocked), the cache lives
# in the tmpfs, temp files use $DRILL_RUN/tmp (removed with the run; not the 64 MB /tmp), and the rclone settings are tuned for the Drive API limits.
# Never any other repository.
rd() {
  # Temp files live under DRILL_RUN, which the EXIT trap removes. DRILL_ROOT/tmp would survive that and fail the empty-sandbox check;
  # /tmp is a 64 MB tmpfs and /ctl/private is 16 MB. env, because a quoted assignment word is a command name.
  mkdir -p "$DRILL_RUN/tmp" 2>/dev/null || true
  chmod 700 "$DRILL_RUN/tmp" 2>/dev/null || true
  env TZ=UTC "TMPDIR=$DRILL_RUN/tmp" RCLONE_CONFIG="$DRILL_RCLONE_CONF" \
    RCLONE_TPSLIMIT="${RCLONE_TPSLIMIT:-8}" RCLONE_FAST_LIST="${RCLONE_FAST_LIST:-true}" \
    RCLONE_DRIVE_STOP_ON_DOWNLOAD_LIMIT="${RCLONE_DRIVE_STOP_ON_DOWNLOAD_LIMIT:-true}" RCLONE_DRIVE_USE_TRASH=true \
    restic -r "$REPO_B" --password-file "$DRILL_PASS_FILE" --no-lock --cache-dir "$DRILL_CACHE" "$@"
}

# Map a failed restic call to "<outcome> <class>". $1 = exit code. Uses the tail of $PRIVATE/last.err through offsite_classify.
#   wrong password            -> failed       password_wrong       (proof: the stored password does not open the copy)
#   expired / revoked token   -> inconclusive auth_expired
#   network, quota, rate      -> inconclusive drive_unreachable
#   `timeout` fired           -> inconclusive timeout
#   repository does not exist -> failed       no_snapshot          (restic exit code 10: there is nothing to restore)
#   clear integrity error     -> failed       restore_error
#   anything else             -> inconclusive tool_error           (doubt means inconclusive)
drill_map_restic_failure() { # exit_code
  local rc=${1:-1} cls t=""
  cls=$(offsite_classify "$rc")
  case "$cls" in
    repo_password) echo "failed password_wrong"; return 0 ;;
    auth_expired) echo "inconclusive auth_expired"; return 0 ;;
    network|rate_limited|quota_exceeded) echo "inconclusive drive_unreachable"; return 0 ;;
    timeout) echo "inconclusive timeout"; return 0 ;;
  esac
  [ "$rc" = 10 ] && { echo "failed no_snapshot"; return 0; }
  [ -r "$PRIVATE/last.err" ] && t=$(tail -c 6000 "$PRIVATE/last.err" 2>/dev/null | tr -d '\000')
  if grep -Eiq "ciphertext verification failed|blob [0-9a-f]+ not found|pack [0-9a-f]+ not found|not found in (the )?index|hash does not match|id does not match|invalid data returned|wrong password or no key" <<<"$t"; then
    echo "failed restore_error"
  else
    echo "inconclusive tool_error"
  fi
}

# Did restic say that a path is not in the snapshot ("path x: not found", exit code 1)? Only a word is returned, never the text.
drill_err_path_missing() {
  [ -r "$PRIVATE/last.err" ] && tail -c 2000 "$PRIVATE/last.err" 2>/dev/null | grep -Eiq 'path [^ ]+: not found|subfolder .* not found'
}

# Is a drill due? (--if-due) Due when there is no conclusive OK from the off-device copy, or the last conclusive result is a failure
# (retry on the next daily run), or the last OK is older than DRILL_IF_DUE_DAYS. Never twice within 18 h (cron plus a manual run).
drill_due() {
  local now last_attempt=0 st src t ok_epoch
  now=$(date +%s)
  [ -s "$STATE/drill-last-attempt" ] && last_attempt=$(tr -dc '0-9' <"$STATE/drill-last-attempt" 2>/dev/null)
  last_attempt=${last_attempt:-0}
  [ $((now - last_attempt)) -ge 64800 ] || return 1
  [ -s "$MANIFEST" ] || return 0
  st=$(jq -r '.last_restore_test.status // ""' "$MANIFEST" 2>/dev/null || true)
  src=$(jq -r '.last_restore_test.source // ""' "$MANIFEST" 2>/dev/null || true)
  { [ "$st" = ok ] && [ "$src" = "$DRILL_SOURCE" ]; } || return 0
  t=$(jq -r '.last_restore_test.finished_utc // .last_restore_test.time_utc // ""' "$MANIFEST" 2>/dev/null || true)
  [ -n "$t" ] || return 0
  ok_epoch=$(date -u -d "$t" +%s 2>/dev/null || true)
  [ -n "$ok_epoch" ] || return 0
  [ $(( (now - ok_epoch) / 86400 )) -ge "$DRILL_IF_DUE_DAYS" ]
}

# Appends one attempt to drills[] (newest last, the latest 14 kept) in the manifest.
drill_append_attempt() { # outcome class started finished duration_s
  local entry
  entry=$(jq -n --arg o "$1" --arg c "${2:-}" --arg s "$3" --arg f "$4" --argjson d "${5:-0}" --arg src "$DRILL_SOURCE" --arg ps "$DRILL_PASSWORD_SOURCE" \
    '{started_utc:$s, finished_utc:$f, outcome:$o, failure_class:(if $c=="" then null else $c end), duration_s:$d, source:$src, password_source:$ps}') || return 1
  manifest_set --argjson e "$entry" \
    '.drills = (((if (.drills | type) == "array" then .drills else [] end) + [$e]) | .[-14:])'
}

# Remembers the pick (an 8-hex reference, never an id or a name) and keeps the last DRILL_PICK_KEEP entries.
drill_remember_pick() { # ref
  local f="$STATE/drill-picked" tmp
  tmp=$(mktemp "$STATE/.drill-picked.XXXXXX") || return 0
  { [ -f "$f" ] && cat "$f"; printf '%s\n' "$1"; } | grep -E '^[0-9a-f]{8}$' | tail -n "$DRILL_PICK_KEEP" >"$tmp" 2>/dev/null
  chmod 644 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$f" 2>/dev/null || rm -f "$tmp"
}

drill_note_attempt() { # epoch of the start
  local tmp
  tmp=$(mktemp "$STATE/.drill-attempt.XXXXXX") || return 0
  printf '%s\n' "$1" >"$tmp"
  chmod 644 "$tmp" 2>/dev/null || true
  mv -f "$tmp" "$STATE/drill-last-attempt" 2>/dev/null || rm -f "$tmp"
}

# Instance reference: first 8 hex of sha256 of the id. It is the only identifier of an instance that ever leaves the tmpfs.
drill_ref() { printf '%s' "$1" | sha256sum | cut -c1-8; }

# Sum of file sizes (bytes) from `restic ls --json` lines on stdin; $1 = jq filter on the node (default: every file).
drill_sum_files() { # [jq_select]
  jq -s -r "[ .[] | select((.message_type // .struct_type // \"\") == \"node\" and .type == \"file\") | select(${1:-true}) | .size // 0 ] | add // 0"
}

# Postgres: a throw-away instance in the tmpfs, reachable only through a unix socket.
drill_pg_start() { # dir
  local d=$1
  mkdir -p "$d/sock" || return 1
  initdb -D "$d/pgdata" -U postgres -A trust -E UTF8 --no-sync >/dev/null 2>>"$PRIVATE/last.err" || return 1
  pg_ctl -D "$d/pgdata" -o "-c listen_addresses='' -c unix_socket_directories=$d/sock -c shared_buffers=32MB -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=10 -c max_wal_size=128MB" \
    -w -t 120 -l "$d/pg.log" start >/dev/null 2>>"$PRIVATE/last.err" || return 1
  DRILL_PG_DIR=$d
}

drill_pg_stop() {
  [ -n "${DRILL_PG_DIR:-}" ] && [ -d "$DRILL_PG_DIR/pgdata" ] && pg_ctl -D "$DRILL_PG_DIR/pgdata" -m immediate stop >/dev/null 2>&1 || true
  DRILL_PG_DIR=""
}

# psql against the throw-away Postgres (trust auth on the socket, database "restored"). Output is the caller's to handle.
drill_psql() {
  env -u PGPASSWORD -u RESTIC_PASSWORD PGHOST="$DRILL_PG_DIR/sock" PGUSER=postgres PGDATABASE=restored psql -X -At -F $'\t' -v ON_ERROR_STOP=1 "$@"
}

# mongod: a throw-away instance on loopback, no auth, logs in the tmpfs (its log lines carry namespaces, so never stdout).
drill_mongo_start() { # dir
  local d=$1 i
  mkdir -p "$d/db" "$d/sock" || return 1
  mongod --dbpath "$d/db" --bind_ip 127.0.0.1 --port "$DRILL_MONGO_PORT" --wiredTigerCacheSizeGB 0.25 --unixSocketPrefix "$d/sock" \
    --logpath "$d/mongod.log" --setParameter diagnosticDataCollectionEnabled=false --quiet >/dev/null 2>&1 &
  DRILL_MONGOD_PID=$!
  for _ in $(seq 1 60); do
    kill -0 "$DRILL_MONGOD_PID" 2>/dev/null || return 1
    [ "$(mongosh --quiet --host 127.0.0.1 --port "$DRILL_MONGO_PORT" --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | tr -d '[:space:]')" = 1 ] && return 0
    sleep 1
  done
  return 1
}

drill_mongo_stop() {
  if [ -n "${DRILL_MONGOD_PID:-}" ]; then
    kill "$DRILL_MONGOD_PID" 2>/dev/null || true
    for _ in $(seq 1 50); do kill -0 "$DRILL_MONGOD_PID" 2>/dev/null || break; sleep 0.2; done      # up to 10 s for a clean shutdown
    kill -9 "$DRILL_MONGOD_PID" 2>/dev/null || true
    wait "$DRILL_MONGOD_PID" 2>/dev/null || true
    DRILL_MONGOD_PID=""
  fi
}

# After a hard kill (timeout -k, OOM) the inner trap never ran: stop what it left behind. Only the servers of THIS run are touched: a process
# counts when it is a mongod or a postgres (comm) and its command line holds $DRILL_RUN (--dbpath / -D). Children of the postmaster follow it.
drill_kill_leftovers() {
  local pass p comm cmd
  for pass in term kill; do
    for p in /proc/[0-9]*; do
      comm=$(cat "$p/comm" 2>/dev/null) || continue
      case "$comm" in mongod|postgres) ;; *) continue ;; esac
      cmd=$(tr '\0' ' ' <"$p/cmdline" 2>/dev/null) || continue
      [[ "$cmd" == *"$DRILL_RUN"* ]] || continue
      if [ "$pass" = kill ]; then kill -9 "${p#/proc/}" 2>/dev/null || true
      elif [ "$comm" = postgres ]; then kill -QUIT "${p#/proc/}" 2>/dev/null || true       # immediate shutdown, children included
      else kill -TERM "${p#/proc/}" 2>/dev/null || true; fi
    done
    [ "$pass" = term ] && sleep 1
  done
  return 0
}
