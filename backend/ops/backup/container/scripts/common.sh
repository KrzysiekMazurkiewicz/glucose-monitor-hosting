#!/bin/bash
# Wspólne funkcje kontenera kopii. Widoczna marka w mailach alarmowych = BRAND (ta sama wartość co config.brand w backendzie).
# Hasło restic: wyłącznie plik RESTIC_PASSWORD_FILE. Nigdy RESTIC_PASSWORD (ani w logu, ani w manifeście).
# Hasła Postgres/Mongo: pliki (PGPASSFILE, secrets/mongo.pass), nie argumenty pg_dump/mongodump.
set -u -o pipefail

unset RESTIC_PASSWORD RESTIC_PASSWORD_COMMAND || true
unset PGPASSWORD || true

export TZ="${TZ:-Europe/Warsaw}"
CTL=${BACKUP_CTL_DIR:-/ctl}
STATE=$CTL/state
MANIFEST=$STATE/manifest.json
REQ=$CTL/requests
WORKROOT=$CTL/work
export WORK=$WORKROOT/staging
PRIVATE=$CTL/private
SECRETS=${SECRETS_DIR:-/run/secrets}
BACKUP_DIR=${BACKUP_DIR:-/backup}
REPO_A=${REPO_A:-$BACKUP_DIR/restic}
REPO_B=${REPO_B:-}
PASS_FILE=${RESTIC_PASSWORD_FILE:-${PASS_FILE:-$SECRETS/restic.pass}}
export RESTIC_PASSWORD_FILE=$PASS_FILE
SRC_GH=${SRC_GH:-/src/gh}
SRC_VAULT=${SRC_VAULT:-/src/vault}
# Opcjonalne dodatkowe katalogi tylko do odczytu (np. dane Nginx Proxy Manager): każdy podkatalog $SRC_EXTRA/* trafia do snapshotu. Brak = nic.
SRC_EXTRA=${SRC_EXTRA:-/src/extra}
HOSTTAG=${HOSTTAG:-glucohost-backup}
# Marka w tematach maili. Domyślnie jak DEFAULT_BRAND w backend/src/config.ts. HOSTTAG zostaje nazwą techniczną restic.
BRAND=${BRAND:-GlucareHub}
KEEP_DAILY=${KEEP_DAILY:-7}
KEEP_WEEKLY=${KEEP_WEEKLY:-4}
KEEP_MONTHLY=${KEEP_MONTHLY:-6}
APP_DIR=${APP_DIR:-/app}
export RESTIC_CACHE_DIR=${RESTIC_CACHE_DIR:-$PRIVATE/restic-cache}
export RCLONE_CONFIG=${RCLONE_CONFIG:-$PRIVATE/rclone.conf}
export PGPASSFILE=${PGPASSFILE:-$SECRETS/pgpass}

# umask before mkdir: otherwise private/tmp is 755 and restic packs are readable by anyone in the container.
umask 077
mkdir -p "$STATE" "$REQ" "$WORKROOT" "$PRIVATE" "$RESTIC_CACHE_DIR" "$PRIVATE/tmp" 2>/dev/null || true
chmod 700 "$PRIVATE/tmp" 2>/dev/null || true

log() { printf '%s [%s] %s\n' "$(date -u +%FT%TZ)" "${LOG_TAG:-backup}" "$*"; }
now_utc() { date -u +%FT%TZ; }
need() { command -v "$1" >/dev/null 2>&1 || { log "brak programu: $1"; exit 1; }; }

# Optional off-site settings file, $SECRETS/offsite.env: kind, label, retention of B, limits. It holds NO secrets, so it is parsed with sed
# and never sourced. Precedence: the file, then the environment variable of the same name, then the default. A surrounding pair of quotes and
# an inline " # comment" are stripped; the value keeps its inner spaces (a label may be "Google Drive").
offsite_cfg() { # KEY [default]
  local key=$1 def=${2:-} f="$SECRETS/offsite.env" v=""
  if [ -r "$f" ]; then
    v=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?'"$key"'=(.*)$/\2/p' "$f" 2>/dev/null | tail -n 1 | tr -d '\r')
    v=$(printf '%s' "$v" | sed -E -e 's/[[:space:]]+#.*$//' -e 's/^[[:space:]]+//' -e 's/[[:space:]]+$//' -e 's/^"(.*)"$/\1/' -e "s/^'(.*)'\$/\\1/")
  fi
  [ -n "$v" ] || v=${!key:-}
  [ -n "$v" ] || v=$def
  printf '%s\n' "$v"
}

# Retention of the off-site repository B: its own and WIDER than A's KEEP_* above (A 7 daily / 4 weekly / 6 monthly, B 30 daily / 12 monthly).
# B therefore never forgets a snapshot that A still holds, so the plain `restic copy` (it copies every snapshot B lacks) does not upload
# again what B's `forget` just removed. A narrower policy of B breaks that; offsite_warn_narrow_policy says so in the log.
KEEP_B_DAILY=$(offsite_cfg KEEP_B_DAILY 30)
KEEP_B_WEEKLY=$(offsite_cfg KEEP_B_WEEKLY 0)
KEEP_B_MONTHLY=$(offsite_cfg KEEP_B_MONTHLY 12)

ra() { env TZ=UTC "TMPDIR=$PRIVATE/tmp" restic -r "$REPO_A" --password-file "$RESTIC_PASSWORD_FILE" "$@"; }

# restic on the off-site repository B; $1 = timeout in seconds (0 = none), wrapped in `timeout -s INT -k 5m` so restic can stop cleanly.
# Reads (snapshots, cat, ls, stats) take no lock: nothing else writes to B while this container holds run.lock, and on a Drive remote every
# lock is a file that is created and then deleted (into the trash). Everything else is throttled with --limit-upload (KiB/s, default 2048,
# 0 = unlimited) because the NAS also serves production traffic. The RCLONE_* values keep rclone inside the Drive API limits and make
# "delete" mean "move to the trash"; they reach rclone because restic starts it as a child process. Each can be tuned in offsite.env.
# TMPDIR: the temp files of restic and rclone go to private/tmp on the disk for every call in this container (local repository A via ra,
# off-site B via rb_run, and direct rclone), because /tmp is a 64 MB tmpfs. restic builds every pack (16 MiB) in a temp file before it uploads
# it, and with --limit-upload and several connections a queue of them builds up. The root file system of the container is read-only, so the first
# copy of a few hundred MB overflows ("no space left on device", every hour); offsite_clean_tmp removes leftovers of a killed run. No global
# export of TMPDIR: the drill container sources this file and its /ctl/private is a 16 MB tmpfs, so only ra and rb_run pass it on the command.
# OFFSITE_CONNECTIONS (default 2; restic's own default is 5) keeps the uploads, and so the temp packs and the memory of rclone (a Drive upload
# buffers one chunk per connection), small next to the 768 MB of the container; the throttled upload gains nothing from more.
rb_run() { # timeout_s restic-args...
  local tmo=$1 sub limit conn
  local -a extra=()
  shift
  sub=${1:-}
  conn=$(offsite_cfg OFFSITE_CONNECTIONS 2)
  case "$conn" in ''|*[!0-9]*|0) conn=2 ;; esac
  case "$sub" in
    snapshots|cat|ls|stats) extra=(--no-lock) ;;
    *)
      limit=$(offsite_cfg OFFSITE_LIMIT_UPLOAD_KIB 2048)
      case "$limit" in ''|*[!0-9]*) limit=2048 ;; esac
      [ "$limit" -eq 0 ] || extra=(--limit-upload "$limit")
      ;;
  esac
  local -a cmd=(env TZ=UTC "TMPDIR=$PRIVATE/tmp"
    "RCLONE_TPSLIMIT=$(offsite_cfg RCLONE_TPSLIMIT 8)"
    "RCLONE_DRIVE_CHUNK_SIZE=$(offsite_cfg RCLONE_DRIVE_CHUNK_SIZE 32M)"
    "RCLONE_FAST_LIST=$(offsite_cfg RCLONE_FAST_LIST true)"
    RCLONE_DRIVE_USE_TRASH=true
    "RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT=$(offsite_cfg RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT true)"
    restic -r "$REPO_B" --password-file "$RESTIC_PASSWORD_FILE" -o "rclone.connections=$conn" ${extra[@]+"${extra[@]}"} "$@")
  if [ "$tmo" -gt 0 ]; then timeout -s INT -k 5m "$tmo" "${cmd[@]}"; else "${cmd[@]}"; fi
}
# The calls that only read or touch a few small files (cat, snapshots, unlock, init, forget) have a limit of their own: OFFSITE_CALL_TIMEOUT_S
# (default 300 s; 0 = none). A link that hangs would otherwise keep run.lock until the nightly backup at 01:00 found it taken (flock -n) and
# skipped the night, and the local backup is worth more than the off-site one. Running out of time is the class `timeout`, as in the long
# jobs, and nothing is written. Those (copy, prune, stats) use rb_timed with a limit of their own.
rb_call_timeout() {
  local t
  t=$(offsite_cfg OFFSITE_CALL_TIMEOUT_S 300)
  case "$t" in ''|*[!0-9]*) t=300 ;; esac
  printf '%s\n' "$t"
}
rb() { rb_run "$(rb_call_timeout)" "$@"; }
rb_timed() { rb_run "$@"; } # seconds restic-args...

# Rodzaj kopii zgodny z enum panelu (daily|weekly|monthly|manual|unknown). Czas: Europe/Warsaw.
kind_for() {
  if [ "$1" = manual ]; then echo manual; return; fi
  if [ "$(date +%d)" = 01 ]; then echo monthly
  elif [ "$(date +%u)" = 7 ]; then echo weekly
  else echo daily
  fi
}

load_env() {
  set -a
  # shellcheck disable=SC1090
  [ -f "$SECRETS/pg.env" ] && . "$SECRETS/pg.env"
  # shellcheck disable=SC1090
  [ -f "$SECRETS/mongo.env" ] && . "$SECRETS/mongo.env"
  set +a
  # Plik env nie może przemycić hasła do środowiska procesu.
  if [ -n "${PGPASSWORD:-}" ]; then
    unset PGPASSWORD
    log "PGPASSWORD z pliku zignorowane — hasło Postgresa tylko przez PGPASSFILE"
  fi
  unset RESTIC_PASSWORD RESTIC_PASSWORD_COMMAND || true
  export RESTIC_PASSWORD_FILE=$PASS_FILE
  export PGPASSFILE="${PGPASSFILE:-$SECRETS/pgpass}"
}

validate_keep() {
  local n name
  for name in KEEP_DAILY KEEP_WEEKLY KEEP_MONTHLY KEEP_B_DAILY KEEP_B_WEEKLY KEEP_B_MONTHLY; do
    n=${!name}
    case "$n" in
      ''|*[!0-9]*) log "zła retencja $name"; return 1 ;;
    esac
  done
}

# One WARNING line (never an error) when B's retention is narrower than A's: the next `copy` would then upload again the snapshots that B's
# `forget` removed (a copy and a trash entry on the Drive each time). B is narrower when it keeps fewer dailies than A, fewer monthlies than
# A, or neither dailies nor weeklies reach as far back as A's weeklies (KEEP_WEEKLY weeks = 28 days with the defaults). Always returns 0.
offsite_warn_narrow_policy() {
  local weeks_days
  validate_keep >/dev/null 2>&1 || return 0   # not numbers: the jobs refuse to run anyway
  weeks_days=$((KEEP_WEEKLY * 7))
  if [ "$KEEP_B_DAILY" -lt "$KEEP_DAILY" ] || [ "$KEEP_B_MONTHLY" -lt "$KEEP_MONTHLY" ] \
    || { [ "$KEEP_B_DAILY" -lt "$weeks_days" ] && [ "$KEEP_B_WEEKLY" -lt "$KEEP_WEEKLY" ]; }; then
    log "WARNING offsite: the off-site retention (KEEP_B_*) is narrower than the local one (KEEP_*); snapshots that B's forget removes will be copied again"
  fi
  return 0
}

# Is the off-site copy usable? Only an rclone remote is supported for now (phase 1: Google Drive). S3 is recognised by offsite_kind but is not
# supported yet, so B stays off for it; so does anything else (empty REPO_B, a local path). rclone needs a non-empty secrets/rclone.conf. Its
# working copy lives in private/ (rclone rewrites the access token in it), never in state/ (the panel can read that directory).
b_enabled() {
  [ -n "$REPO_B" ] || return 1
  [ "$(offsite_kind)" = rclone ] || return 1
  case "$REPO_B" in rclone:*) ;; *) return 1 ;; esac
  [ -s "$SECRETS/rclone.conf" ] || return 1
  if [ ! -f "$RCLONE_CONFIG" ] || [ "$SECRETS/rclone.conf" -nt "$RCLONE_CONFIG" ]; then
    cp -f "$SECRETS/rclone.conf" "$RCLONE_CONFIG" && chmod 600 "$RCLONE_CONFIG"
  fi
  return 0
}

# Plik sekretu po obcięciu białych znaków (w tym samej nowej linii) musi zostać niepusty.
file_secret_present() {
  local t
  [ -f "$1" ] && [ -s "$1" ] || return 1
  t=$(tr -d '\r' <"$1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
  [ -n "$t" ]
}

# Czy plik env ma niepustą wartość klucza (innego niż wzór z *.example). Zwraca tylko status i NIGDY nie wypisuje wartości.
# Ostatnie wystąpienie wygrywa, jak przy ładowaniu env. Służy do oceny, czy kopia wystarczy do odtworzenia (ENCRYPTION_KEY, hasła baz).
env_has() { # plik klucz
  local v
  [ -f "$1" ] || return 1
  v=$(sed -n -E "s/^[[:space:]]*(export[[:space:]]+)?$2=(.*)$/\\2/p" "$1" | tail -n 1)
  v=${v%%#*}
  v=$(printf '%s' "$v" | tr -d "\"' \t\r")
  [ -n "$v" ] || return 1
  case "$(printf '%s' "$v" | tr '[:lower:]' '[:upper:]')" in
    CHANGE_ME*|CHANGEME*|ZMIEN*|REPLACE_ME*) return 1 ;;
  esac
  return 0
}

# Fixed text for components.offsite when the off-site copy is off. No secrets, no paths.
offsite_disabled_detail() {
  local k
  k=$(offsite_kind)
  if [ -z "$REPO_B" ]; then printf '%s\n' "REPO_B is empty"
  elif [ "$k" = invalid ]; then printf '%s\n' "OFFSITE_KIND must be rclone or s3"
  elif [ "$k" = rclone ]; then
    case "$REPO_B" in
      rclone:*) printf '%s\n' "rclone.conf missing" ;;
      *) printf '%s\n' "REPO_B is not an rclone remote" ;;
    esac
  else printf '%s\n' "REPO_B is not an rclone remote"
  fi
}

# Label of the off-site target in the panel: OFFSITE_LABEL, else "Google Drive" for the usual remote, else a generic word.
offsite_label() {
  local l
  l=$(offsite_cfg OFFSITE_LABEL "")
  if [ -z "$l" ]; then
    case "$REPO_B" in
      rclone:gdrive:*) l="Google Drive" ;;
      rclone:*) l="rclone" ;;
      s3:*) l="S3" ;;
    esac
  fi
  printf '%s\n' "$l"
}

# Name of the rclone remote behind REPO_B (rclone:<remote>:<path>); prints nothing for another kind.
offsite_remote() {
  local r
  case "$REPO_B" in
    rclone:*) r=${REPO_B#rclone:}; printf '%s\n' "${r%%:*}" ;;
  esac
}

# Dysk kopii musi być prawdziwym dyskiem, nie warstwą zapisu kontenera. BACKUP_FS_CHECK=0 tylko dla testów z atrapami.
gate() {
  export GATE_ERR=""
  if [ ! -f "$BACKUP_DIR/.glucobackup-marker" ]; then GATE_ERR="marker_missing"; return 1; fi
  if [ "${BACKUP_FS_CHECK:-1}" != 0 ]; then
    local fst
    fst=$(stat -f -c %T "$BACKUP_DIR" 2>/dev/null || echo unknown)
    case "$fst" in
      tmpfs|overlayfs|overlay|ramfs|rootfs) GATE_ERR="backup_dir_on_$fst"; return 1 ;;
    esac
  fi
  if [ ! -s "$RESTIC_PASSWORD_FILE" ]; then GATE_ERR="restic_pass_missing"; return 1; fi
  if [ ! -s "$PGPASSFILE" ]; then GATE_ERR="pgpass_missing"; return 1; fi
  if [ ! -s "$SECRETS/mongo.pass" ]; then GATE_ERR="mongo_pass_missing"; return 1; fi
  if ! file_secret_present "$SECRETS/mongo.pass"; then GATE_ERR="mongo_pass_empty"; return 1; fi
  if [ ! -s "$SECRETS/pg.env" ] || [ ! -s "$SECRETS/mongo.env" ]; then GATE_ERR="db_env_missing"; return 1; fi
  return 0
}

# Zapis atomowy: plik tymczasowy w tym samym katalogu + mv.
atomic_write() {
  local tmp
  tmp=$(mktemp "$STATE/.manifest.XXXXXX") || return 1
  if ! cat >"$tmp"; then rm -f "$tmp"; return 1; fi
  chmod 644 "$tmp" || { rm -f "$tmp"; return 1; }
  mv -f "$tmp" "$MANIFEST"
}

manifest_init() {
  [ -s "$MANIFEST" ] && return 0
  printf '%s\n' '{"version":1,"generated_at":null,"storage":null,"backups":[],"last_run":null,"last_restore_test":null,"last_request":null,"alarms":[],"errors":[],"runs":[],"drills":[],"offsite":null,"components":{"postgres":{"status":"never_run","last_ok_utc":null,"detail":null},"mongo":{"status":"never_run","last_ok_utc":null,"detail":null},"config":{"status":"never_run","last_ok_utc":null,"detail":null},"local_disk":{"status":"never_run","last_ok_utc":null,"detail":null},"offsite":{"status":"never_run","last_ok_utc":null,"detail":null},"restore_test":{"status":"never_run","last_ok_utc":null,"detail":null}}}' | atomic_write
}

# Status elementu kopii. detail to krótki tekst bez haseł i URI (nie przekazuj tu errtail).
# error zostawia poprzednie last_ok_utc. disabled i never_run zerują je — nie udajemy sukcesu.
component_set() { # name status detail
  local name=$1 status=$2 detail=${3:-}
  case "$status" in
    ok|error|disabled|never_run) ;;
    *) log "zły status komponentu"; return 1 ;;
  esac
  manifest_init
  # the old name of the off-site component (google_drive) is dropped once the new one is written: the API prefers offsite anyway
  manifest_set --arg n "$name" --arg st "$status" --arg d "$detail" --arg now "$(now_utc)" '
    .components = (.components // {})
    | .components[$n] = (
        (.components[$n] // {}) as $prev
        | {
            status: $st,
            last_ok_utc: (
              if $st == "ok" then $now
              elif $st == "error" then (if ($prev.last_ok_utc | type) == "string" then $prev.last_ok_utc else null end)
              else null end
            ),
            detail: (if $d == "" then null else $d end)
          }
      )
    | (if $n == "offsite" then del(.components.google_drive) else . end)'
}

# An error that is over (the check that failed now passes) goes back to ok WITHOUT touching last_ok_utc: that stays the time of the last
# real success, so nothing claims a success that did not happen.
component_clear_error() { # name
  manifest_init
  manifest_set --arg n "$1" '
    if (.components[$n].status // "") == "error"
    then .components[$n] |= (.status = "ok" | .detail = null)
    else . end'
}

component_set_if_absent() { # name status detail
  local name=$1 st
  manifest_init
  st=$(jq -r --arg n "$name" '.components[$n].status // empty' "$MANIFEST" 2>/dev/null || true)
  if [ -z "$st" ]; then component_set "$name" "$2" "${3:-}"; fi
}

manifest_set() {
  (
    flock 8
    manifest_init
    local out
    out=$(jq "$@" "$MANIFEST") || exit 1
    printf '%s\n' "$out" | atomic_write
  ) 8>"$STATE/manifest.lock"
}

# Jedna linia, bez haseł, tokenów i URI. Nie wstawiaj tu treści plików sekretów (trafiłaby do argv seda).
sanitize() {
  tr '\n' ' ' | sed -E \
    -e 's/(password|PASSWORD|passwd|secret|token|Bearer|api[_-]?key|client_secret|access_token|refresh_token)["'\'' ]*[:=][^[:space:]]*/\1=***/Ig' \
    -e 's#mongodb(\+srv)?://[^[:space:]]+#mongodb://***#g' \
    -e 's#postgres(ql)?://[^[:space:]]+#postgres://***#g' \
    | cut -c1-300
}

# generated_at zostaje null, gdy ostatni przebieg jest błędem: parser panelu (isHostBackupStale)
# traktuje null jako nieaktualne, więc świeża kopia z celem ok nie gasi pigułki „Aktualna”.
# Off-site target of a snapshot: `ok` when B holds it, `missing` when it does not, `error` when B could not be listed.
refresh_manifest() {
  local A B bstate=disabled
  A=$(ra snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || { log "refresh: snapshots A failed"; return 1; }
  [ -n "$A" ] || A='[]'
  if b_enabled; then
    if B=$(rb snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err"); then bstate=ok; else B='[]'; bstate=error; fi
    [ -n "$B" ] || B='[]'
  else
    B='[]'
  fi
  manifest_set --argjson a "$A" --argjson b "$B" --arg bstate "$bstate" --arg now "$(now_utc)" '
    def kind: (.tags // []) as $t
      | if ($t|index("manual")) then "manual" elif ($t|index("monthly")) then "monthly"
        elif ($t|index("weekly")) then "weekly" elif ($t|index("daily")) then "daily" else "unknown" end;
    def utc: sub("\\.[0-9]+"; "") | sub("[+]00:00$"; "Z") | if endswith("Z") then . else . end;
    def bytes: if (.summary.total_bytes_processed | type) == "number" then (.summary.total_bytes_processed | floor) else null end;
    (($b // []) | map([.id, .original] | map(select(. != null))) | flatten) as $bids
    | .generated_at = (if (.last_run.status // "") == "error" then null else $now end)
    | .storage = {external_disk: "ok",
                  offsite: (if $bstate=="ok" then "ok" elif $bstate=="error" then "error" else "not_configured" end)}
    | .backups = ((($a // []) | map(select((.id | type) == "string" and (.id | test("^[0-9a-fA-F]{64}$")))) | sort_by(.time) | reverse | .[:60]) | map(
        . as $s | {
          id: (.short_id // .id[0:8]),
          sha256: .id,
          time_utc: (.time | utc),
          kind: kind,
          tags: (.tags // []),
          size_bytes: bytes,
          targets: {external_disk: "ok",
                    offsite: (if $bstate=="error" then "error"
                              elif ($bstate=="ok" and any($bids[]; . == $s.id)) then "ok"
                              else "missing" end)},
          error: null }))'
}

# One entry of runs[] (newest last, the latest 14 kept): what a backup run ended with. backup.sh writes it for every run, failed ones
# included, and heal_stale_running for an interrupted one. The later off-site catch-up never edits it: an entry says what that night ended
# with, which is what the "partial two nights in a row" alert counts.
runs_append() { # kind started_utc finished_utc status offsite
  local kind=$1
  case "$kind" in daily|weekly|monthly|manual|unknown) ;; *) kind=unknown ;; esac
  manifest_set --arg k "$kind" --arg s "${2:-}" --arg f "${3:-}" --arg st "$4" --arg o "$5" '
    .runs = (((.runs // []) + [{
      kind: $k,
      started_utc: (if $s == "" then null else $s end),
      finished_utc: (if $f == "" then null else $f end),
      status: $st,
      offsite: $o
    }]) | .[-14:])'
}

# For a run that did not get as far as the copy: "disabled" when the off-site copy is off, otherwise "error" (nothing was delivered).
offsite_runs_state() { if b_enabled; then echo error; else echo disabled; fi; }

# Przerwany przebieg zostawia status running. Kolejny start: błąd, alarm i sprzątanie work/.
# Limit czasu kopii (AUD-124). `timeout` kończy się kodem 124 po TERM, a 137, gdy po BACKUP_TIMEOUT_KILL_S trzeba było KILL – ale 137 daje też
# zabicie przebiegu z zewnątrz (restart kontenera, OOM): wtedy liczy się czas od startu ($2, epoch), a przerwany przebieg sprząta heal_stale_running.
backup_hit_timeout() { # rc started_epoch
  [ "$1" -eq 124 ] && return 0
  [ "$1" -eq 137 ] && [ $(( $(date +%s) - $2 )) -ge "${BACKUP_TIMEOUT_S:-14400}" ]
}

# Przebieg kopii przerwany limitem czasu: wewnętrzny proces nie zapisał wyniku, robi to proces nadrzędny (backup.sh poza blokadą, requests.sh
# pod nią). last_run = error z etapem timeout, wpis w runs[], pusty katalog roboczy, alarm. $1 = rodzaj, gdy przebieg nie zdążył zapisać swojego.
backup_timed_out() { # kind
  local k=$1 started="" t msg
  if [ -s "$MANIFEST" ] && [ "$(jq -r '.last_run.status // empty' "$MANIFEST" 2>/dev/null || true)" = running ]; then
    k=$(jq -r '.last_run.kind // empty' "$MANIFEST" 2>/dev/null || echo "$1")
    started=$(jq -r '.last_run.started_utc // empty' "$MANIFEST" 2>/dev/null || true)
  fi
  case "$k" in daily|weekly|monthly|manual) ;; *) k=unknown ;; esac
  t=$(now_utc)
  msg="przekroczony limit czasu kopii (${BACKUP_TIMEOUT_S:-14400} s)"
  log "FAIL stage=timeout: $msg"
  manifest_init
  manifest_set --arg t "$t" --arg k "$k" --arg st "$started" --arg m "$msg" '
    .generated_at = null
    | .last_run = {kind:$k, started_utc:(if $st=="" then null else $st end), finished_utc:$t, status:"error", stage:"timeout", error:$m}
    | .errors = (((.errors // []) + [{time_utc:$t, stage:"timeout", error:$m}]) | .[-20:])
  ' || log "nie udało się zapisać manifestu błędu"
  runs_append "$k" "${started:-$t}" "$t" error "$(offsite_runs_state)" || log "runs: the timed-out run was not recorded"
  rm -rf "$WORK"
  send_alarm "backup_timeout" "[$BRAND backup] kopia przerwana po limicie czasu" "Kopia trwała dłużej niż ${BACKUP_TIMEOUT_S:-14400} s i została przerwana; blokada jest wolna, kolejna kopia pójdzie normalnie. Panel pokaże awarię. Szczegóły: log kontenera." || true
}

# Nadrabianie (backup.sh catchup, cron co godzinę): ostatnia udana kopia starsza niż CATCHUP_AGE_S (25 h) albo jeszcze żadnej.
backup_catchup_due() {
  local last
  last=$(cat "$STATE/last_success" 2>/dev/null || true)
  case "$last" in ''|*[!0-9]*) return 0 ;; esac
  [ $(( $(date +%s) - last )) -gt "${CATCHUP_AGE_S:-90000}" ]
}

heal_stale_running() {
  [ -s "$MANIFEST" ] || return 0
  [ "$(jq -r '.last_run.status // empty' "$MANIFEST" 2>/dev/null || true)" = running ] || return 0
  local k started t
  k=$(jq -r '.last_run.kind // "unknown"' "$MANIFEST" 2>/dev/null || echo unknown)
  case "$k" in daily|weekly|monthly|manual|unknown) ;; *) k=unknown ;; esac
  started=$(jq -r '.last_run.started_utc // empty' "$MANIFEST" 2>/dev/null || true)
  t=$(now_utc)
  log "last_run: przerwany przebieg oznaczony jako błąd"
  manifest_set --arg t "$t" --arg k "$k" '
    .generated_at = null
    | .last_run.status = "error"
    | .last_run.finished_utc = $t
    | .last_run.kind = $k
    | .last_run.error = "przebieg przerwany (restart albo zabity proces)"
  ' || return 1
  runs_append "$k" "$started" "$t" error "$(offsite_runs_state)" || log "runs: the interrupted run was not recorded"
  rm -rf "$WORK"
  send_alarm "backup_interrupted" "[$BRAND backup] przerwany przebieg" "Poprzednia kopia została przerwana. Katalog roboczy został usunięty. Panel pokaże awarię." || true
  return 1
}

# Konfiguracja mongodump/mongorestore. Hasło czyta jq z pliku (--rawfile), nie z argv.
# -r jest wymagane: filtr zwraca string. Bez -r jq zapisuje zacytowany JSON, a mongosh nic nie drukuje.
# Białe znaki na brzegach są obcinane; puste hasło to błąd (nie URI z pustym hasłem).
write_mongo_tools_config() {
  local dest=$1 tmp
  need jq
  umask 077
  tmp=$(mktemp "$(dirname "$dest")/.mongo.XXXXXX") || exit 1
  if ! jq -Rnr --rawfile pass "$SECRETS/mongo.pass" \
    --arg user "${MONGO_USER:?}" --arg host "${MONGO_HOST:?}" --arg port "${MONGO_PORT:?}" --arg auth "${MONGO_AUTHDB:?}" '
      ($pass | sub("^\\s+"; "") | sub("\\s+$"; "")) as $p
      | if $p == "" then error("empty mongo password") else
          "uri: " + ("mongodb://\($user|@uri):\($p|@uri)@\($host):\($port)/?authSource=\($auth|@uri)" | tojson)
        end
    ' >"$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  chmod 600 "$tmp" || { rm -f "$tmp"; return 1; }
  mv -f "$tmp" "$dest"
}

# Skrypt mongosh: hasło tylko w pliku 600, uruchamiany jako `mongosh --file` (bez URI w argv).
# -r jak wyżej: inaczej plik to jeden string JSON i listDatabases nie zwraca baz ns_*.
write_mongo_list_js() {
  local dest=$1 tmp
  need jq
  umask 077
  tmp=$(mktemp "$(dirname "$dest")/.mongo.XXXXXX") || exit 1
  if ! jq -Rnr --rawfile pass "$SECRETS/mongo.pass" \
    --arg user "${MONGO_USER:?}" --arg host "${MONGO_HOST:?}" --arg port "${MONGO_PORT:?}" --arg auth "${MONGO_AUTHDB:?}" '
      ($pass | sub("^\\s+"; "") | sub("\\s+$"; "")) as $p
      | if $p == "" then error("empty mongo password") else
          ("mongodb://\($user|@uri):\($p|@uri)@\($host):\($port)/?authSource=\($auth|@uri)") as $uri
          | "const m = new Mongo(\($uri|tojson));\nconst res = m.getDB(\"admin\").adminCommand({listDatabases:1, nameOnly:true});\nconst names = (res.databases || []).map(function(d){ return d.name; }).filter(function(n){ return /^ns_[A-Za-z0-9_]+$/.test(n); });\nprint(names.join(\"\\n\"));\n"
        end
    ' >"$tmp"; then
    rm -f "$tmp"
    return 1
  fi
  chmod 600 "$tmp" || { rm -f "$tmp"; return 1; }
  mv -f "$tmp" "$dest"
}

# Sender address for an alarm. Last MAIL_FROM= line of each file, in the env_file order of docker-compose.test-mode.yml (later wins, even when
# the value is empty; a file without the key leaves the previous value). Grep only, never source (the files hold other secrets). A non-empty
# first line of $SECRETS/mail.from then wins. Printed with printf, never logged.
mail_from() {
  local f line v=""
  for f in "$SRC_GH/backend/deploy/staging/.env.staging" "$SRC_GH/backend/deploy/staging/.env.testmode"; do
    line=$(grep -E '^MAIL_FROM=' "$f" 2>/dev/null | tail -n 1 || true)
    if [ -n "$line" ]; then
      v=${line#MAIL_FROM=}
      v=$(printf '%s' "$v" | tr -d '\r' | sed -E \
        -e 's/^[[:space:]]+//' -e 's/[[:space:]]+$//' \
        -e 's/^"(.*)"$/\1/' -e "s/^'(.*)'\$/\\1/" \
        -e 's/^[[:space:]]+//' -e 's/[[:space:]]+$//')
    fi
  done
  if [ -f "$SECRETS/mail.from" ]; then
    line=$(head -n 1 "$SECRETS/mail.from" 2>/dev/null | tr -d '\r' | sed -E -e 's/^[[:space:]]+//' -e 's/[[:space:]]+$//' || true)
    [ -n "$line" ] && v=$line
  fi
  printf '%s' "$v"
}

# Alarm mailowy (Resend). Brak plików = tylko log, bez treści sekretów. Klucz nie trafia do argv curla (plik nagłówka).
send_alarm() {
  local kind=$1 subj=$2 body=$3 f="$STATE/alarm-$1.ts" now last to key from hf code missing=""
  now=$(date +%s)
  if [ -f "$f" ]; then
    last=$(cat "$f")
    [ $((now - last)) -lt "${ALARM_THROTTLE_S:-21600}" ] && return 0
  fi
  to=$( [ -r "$SECRETS/alert.to" ] && tr -d '\r\n ' <"$SECRETS/alert.to" || true )
  key=$(tr -d '\r\n ' <"$SECRETS/resend.key" 2>/dev/null || true)
  from=$(mail_from)
  if [ -z "$to" ] || [ -z "$key" ] || [ -z "$from" ]; then
    [ -z "$to" ] && missing="${missing:+$missing, }alert.to"
    [ -z "$key" ] && missing="${missing:+$missing, }resend.key"
    [ -z "$from" ] && missing="${missing:+$missing, }MAIL_FROM"
    log "ALARM[$kind] bez wysyłki: brak $missing"
    return 1
  fi
  if [ -n "${ALARM_DRY_RUN:-}" ]; then
    log "ALARM[$kind] dry-run (bez wysyłki)"
    return 0
  fi
  local payload
  payload=$(jq -n --arg f "$from" --arg t "$to" --arg s "$subj" --arg b "$body" '{from:$f,to:[$t],subject:$s,text:$b}')
  hf=$(mktemp "$PRIVATE/hdr.XXXXXX")
  printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$key" >"$hf"
  key=""
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 -X POST https://api.resend.com/emails -H @"$hf" -d "$payload" || true)
  rm -f "$hf"
  payload=""
  if [ "$code" = "200" ] || [ "$code" = "201" ]; then echo "$now" >"$f"; log "ALARM[$kind] wysłany (HTTP $code)"; return 0; fi
  log "ALARM[$kind] błąd wysyłki (HTTP $code)"
  return 1
}

# ---------------------------------------------------------------------------------------------------------------------------------
# Off-site helpers (phase 1: Google Drive over rclone; s3 is recognised but not supported yet). Nothing here ever prints a secret,
# a token, a URL or any text taken from a log.
# ---------------------------------------------------------------------------------------------------------------------------------

# Kind of the off-site target, one word: rclone | s3 | none | invalid.
# Precedence: OFFSITE_KIND in the optional $SECRETS/offsite.env (the file is parsed, never sourced; the last assignment wins),
# then the OFFSITE_KIND environment variable, then the prefix of REPO_B (rclone:* -> rclone, s3:* -> s3). Anything else, including an
# empty REPO_B or a local path, is "none". An explicit value other than rclone or s3 (any case) gives "invalid".
offsite_kind() {
  local f="$SECRETS/offsite.env" v=""
  if [ -r "$f" ]; then
    v=$(sed -n -E 's/^[[:space:]]*(export[[:space:]]+)?OFFSITE_KIND=(.*)$/\2/p' "$f" 2>/dev/null | tail -n 1)
    v=${v%%#*}
    v=$(printf '%s' "$v" | tr -d "\"' \t\r")
  fi
  [ -n "$v" ] || v=$(printf '%s' "${OFFSITE_KIND:-}" | tr -d "\"' \t\r")
  case "$(printf '%s' "$v" | tr '[:upper:]' '[:lower:]')" in
    rclone) echo rclone; return 0 ;;
    s3) echo s3; return 0 ;;
    '') ;;
    *) echo invalid; return 0 ;;
  esac
  case "${REPO_B:-}" in
    rclone:*) echo rclone ;;
    s3:*) echo s3 ;;
    *) echo none ;;
  esac
}

# Class of the last off-site failure, one word, from the tail of $PRIVATE/last.err: auth_expired | quota_exceeded | rate_limited |
# timeout | network | repo_password | unknown. Optional $1 is the exit code of the failed command: 12 (restic: wrong password) gives
# repo_password; 124 (`timeout` fired) and 137 (`timeout` had to KILL the command once the grace period of its -k ran out) give timeout.
# Precedence: repo_password, auth_expired, quota_exceeded, rate_limited, timeout, network, unknown: a definitive cause in the log wins over
# the bare "it took too long". Never prints any text from the log.
offsite_classify() { # [exit_code]
  local rc=${1:-} t=""
  [ "$rc" = 12 ] && { echo repo_password; return 0; }
  [ -r "$PRIVATE/last.err" ] && t=$(tail -c 6000 "$PRIVATE/last.err" 2>/dev/null | tr -d '\000')
  # here-strings, not pipes: with pipefail an early `grep -q` exit would turn into SIGPIPE (141) of the writer
  if grep -Eiq "invalid_grant|token has been expired or revoked|oauth2: cannot fetch token|couldn.t fetch token|invalid credentials|autherror|error 401([^0-9]|$)|401 unauthorized|status code 401" <<<"$t"; then echo auth_expired
  elif grep -Eiq "storagequotaexceeded|storage quota" <<<"$t"; then echo quota_exceeded
  elif grep -Eiq "ratelimitexceeded|rate limit exceeded|dailylimitexceeded|downloadquotaexceeded|download quota|too many requests|error 429([^0-9]|$)|status code 429" <<<"$t"; then echo rate_limited
  elif [ "$rc" = 124 ] || [ "$rc" = 137 ]; then echo timeout
  elif grep -Eiq "dial tcp|no such host|i/o timeout|connection reset|tls handshake timeout|context deadline exceeded|connection refused|network is unreachable|client\.timeout" <<<"$t"; then echo network
  else echo unknown
  fi
}

# The URL files of a check, in the order they are tried: hc.<name>.url, then the name the owner's own set-up already uses (healthchecks.daily.url for
# the copy check, healthchecks.restore.url for the drill check), so a deployment needs no change in secrets/. One name per line.
hc_url_files() { # name
  case "$1" in
    copy) printf '%s\n' "$SECRETS/hc.copy.url" "$SECRETS/healthchecks.daily.url" ;;
    drill) printf '%s\n' "$SECRETS/hc.drill.url" "$SECRETS/healthchecks.restore.url" ;;
    *) printf '%s\n' "$SECRETS/hc.$1.url" ;;
  esac
}

# Dead-man's-switch ping (healthchecks.io style): a plain GET on the URL kept in $SECRETS/hc.<name>.url (name = copy or drill), or in the older
# name of hc_url_files when that file is not there or holds no URL line. Optional second argument is the signal (healthchecks.io: /start when
# the job begins, the bare URL on success, /fail when it fails).
# The URL is a secret (it embeds the check id), so it goes only into a curl config file (0600, removed right after the call) that curl reads
# with -K: never into argv, the environment, the log or the manifest. No request body. A missing or empty file is a no-op. A failure is only
# logged (curl's exit code, never curl's own text) and never changes the caller's result: always returns 0.
hc_ping() { # name [signal]
  local name=${1:-} signal=${2:-} f url="" cfg rc=0
  case "$name" in ''|*[!a-z0-9_-]*) log "hc_ping: bad check name"; return 0 ;; esac
  while IFS= read -r f; do
    [ -s "$f" ] || continue
    # the first line that is neither blank nor a "#" comment (the template in secrets.example is all comments: copy it, add the URL line);
    # a file with comments only is skipped, so a copied template does not hide the older file
    url=$(sed -n -E '/^[[:space:]]*(#|$)/d; p' "$f" 2>/dev/null | head -n 1 | tr -d '[:space:]') || url=""
    [ -z "$url" ] || break
  done < <(hc_url_files "$name")
  [ -n "$url" ] || return 0
  case "$url" in
    http://*|https://*) ;;
    *) log "hc_ping[$name]: the URL file does not hold an http(s) URL"; return 0 ;;
  esac
  case "$url" in *\"*|*\\*) log "hc_ping[$name]: the URL holds a quote or a backslash"; return 0 ;; esac
  case "$signal" in
    ''|success) ;;
    start|fail) url="${url%/}/$signal" ;;
    *) log "hc_ping[$name]: bad signal"; return 0 ;;
  esac
  command -v curl >/dev/null 2>&1 || { log "hc_ping[$name]: no curl"; return 0; }
  cfg=$(mktemp "$PRIVATE/hc.XXXXXX") || { log "hc_ping[$name]: cannot create the curl config file"; return 0; }
  chmod 600 "$cfg" 2>/dev/null || true
  printf 'url = "%s"\n' "$url" >"$cfg"
  url=""
  curl -fsS -m 15 --retry 2 -o /dev/null -K "$cfg" >/dev/null 2>&1 || rc=$?
  rm -f "$cfg"
  [ "$rc" -eq 0 ] || log "hc_ping[$name]: failed (curl exit $rc)"
  return 0
}
