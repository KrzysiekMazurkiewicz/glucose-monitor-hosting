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

mkdir -p "$STATE" "$REQ" "$WORKROOT" "$PRIVATE" "$RESTIC_CACHE_DIR" 2>/dev/null || true
umask 077

log() { printf '%s [%s] %s\n' "$(date -u +%FT%TZ)" "${LOG_TAG:-backup}" "$*"; }
now_utc() { date -u +%FT%TZ; }
need() { command -v "$1" >/dev/null 2>&1 || { log "brak programu: $1"; exit 1; }; }

ra() { TZ=UTC restic -r "$REPO_A" --password-file "$RESTIC_PASSWORD_FILE" "$@"; }
rb() { TZ=UTC restic -r "$REPO_B" --password-file "$RESTIC_PASSWORD_FILE" "$@"; }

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
  for name in KEEP_DAILY KEEP_WEEKLY KEEP_MONTHLY; do
    n=${!name}
    case "$n" in
      ''|*[!0-9]*) log "zła retencja $name"; return 1 ;;
    esac
  done
}

# B włączone? rclone: wymaga niepustego secrets/rclone.conf. Kopia robocza tokenu jest w private/, nie w state/ (panel go nie widzi).
b_enabled() {
  [ -n "$REPO_B" ] || return 1
  case "$REPO_B" in
    rclone:*)
      [ -s "$SECRETS/rclone.conf" ] || return 1
      if [ ! -f "$RCLONE_CONFIG" ] || [ "$SECRETS/rclone.conf" -nt "$RCLONE_CONFIG" ]; then
        cp -f "$SECRETS/rclone.conf" "$RCLONE_CONFIG" && chmod 600 "$RCLONE_CONFIG"
      fi
      ;;
  esac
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

# Tekst do components.google_drive, gdy kopia zewnętrzna jest wyłączona. Bez sekretów.
google_drive_disabled_detail() {
  if [ -z "$REPO_B" ]; then printf '%s\n' "REPO_B puste"
  else printf '%s\n' "brak rclone.conf"
  fi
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
  printf '%s\n' '{"version":1,"generated_at":null,"storage":null,"backups":[],"last_run":null,"last_restore_test":null,"last_request":null,"alarms":[],"errors":[],"components":{"postgres":{"status":"never_run","last_ok_utc":null,"detail":null},"mongo":{"status":"never_run","last_ok_utc":null,"detail":null},"config":{"status":"never_run","last_ok_utc":null,"detail":null},"local_disk":{"status":"never_run","last_ok_utc":null,"detail":null},"google_drive":{"status":"never_run","last_ok_utc":null,"detail":null},"restore_test":{"status":"never_run","last_ok_utc":null,"detail":null}}}' | atomic_write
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
      )'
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
                  google_drive: (if $bstate=="ok" then "ok" elif $bstate=="error" then "error" else "not_configured" end)}
    | .backups = ((($a // []) | map(select((.id | type) == "string" and (.id | test("^[0-9a-fA-F]{64}$")))) | sort_by(.time) | reverse | .[:60]) | map(
        . as $s | {
          id: (.short_id // .id[0:8]),
          sha256: .id,
          time_utc: (.time | utc),
          kind: kind,
          tags: (.tags // []),
          size_bytes: bytes,
          targets: {external_disk: "ok",
                    google_drive: (if $bstate=="error" then "error"
                                   elif ($bstate=="ok" and any($bids[]; . == $s.id)) then "ok"
                                   else "missing" end)},
          error: null }))'
}

# Przerwany przebieg zostawia status running. Kolejny start: błąd, alarm i sprzątanie work/.
heal_stale_running() {
  [ -s "$MANIFEST" ] || return 0
  [ "$(jq -r '.last_run.status // empty' "$MANIFEST" 2>/dev/null || true)" = running ] || return 0
  local k
  k=$(jq -r '.last_run.kind // "unknown"' "$MANIFEST" 2>/dev/null || echo unknown)
  case "$k" in daily|weekly|monthly|manual|unknown) ;; *) k=unknown ;; esac
  log "last_run: przerwany przebieg oznaczony jako błąd"
  manifest_set --arg t "$(now_utc)" --arg k "$k" '
    .generated_at = null
    | .last_run.status = "error"
    | .last_run.finished_utc = $t
    | .last_run.kind = $k
    | .last_run.error = "przebieg przerwany (restart albo zabity proces)"
  ' || return 1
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

# Alarm mailowy (Resend). Brak plików = tylko log, bez treści sekretów. Klucz nie trafia do argv curla (plik nagłówka).
send_alarm() {
  local kind=$1 subj=$2 body=$3 f="$STATE/alarm-$1.ts" now last to key from hf code
  now=$(date +%s)
  if [ -f "$f" ]; then
    last=$(cat "$f")
    [ $((now - last)) -lt "${ALARM_THROTTLE_S:-21600}" ] && return 0
  fi
  to=$( [ -r "$SECRETS/alert.to" ] && tr -d '\r\n ' <"$SECRETS/alert.to" || true )
  key=$(tr -d '\r\n ' <"$SECRETS/resend.key" 2>/dev/null || true)
  from=$(grep -E '^MAIL_FROM=' "$SRC_GH/backend/deploy/staging/.env.staging" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'\r" || true)
  if [ -z "$to" ] || [ -z "$key" ] || [ -z "$from" ]; then
    log "ALARM[$kind] bez wysyłki: brak alert.to, resend.key albo MAIL_FROM"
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
# repo_password and 124 (`timeout` fired) gives timeout. Precedence: repo_password, auth_expired, quota_exceeded, rate_limited, timeout,
# network, unknown: a definitive cause in the log wins over the bare "it took too long". Never prints any text from the log.
offsite_classify() { # [exit_code]
  local rc=${1:-} t=""
  [ "$rc" = 12 ] && { echo repo_password; return 0; }
  [ -r "$PRIVATE/last.err" ] && t=$(tail -c 6000 "$PRIVATE/last.err" 2>/dev/null | tr -d '\000')
  # here-strings, not pipes: with pipefail an early `grep -q` exit would turn into SIGPIPE (141) of the writer
  if grep -Eiq "invalid_grant|token has been expired or revoked|oauth2: cannot fetch token|couldn.t fetch token|invalid credentials|autherror|error 401([^0-9]|$)|401 unauthorized|status code 401" <<<"$t"; then echo auth_expired
  elif grep -Eiq "storagequotaexceeded|storage quota" <<<"$t"; then echo quota_exceeded
  elif grep -Eiq "ratelimitexceeded|rate limit exceeded|dailylimitexceeded|downloadquotaexceeded|download quota|too many requests|error 429([^0-9]|$)|status code 429" <<<"$t"; then echo rate_limited
  elif [ "$rc" = 124 ]; then echo timeout
  elif grep -Eiq "dial tcp|no such host|i/o timeout|connection reset|tls handshake timeout|context deadline exceeded|connection refused|network is unreachable|client\.timeout" <<<"$t"; then echo network
  else echo unknown
  fi
}

# Dead-man's-switch ping (healthchecks.io style): a plain GET on the URL kept in $SECRETS/hc.<name>.url (name = copy or drill).
# The URL is a secret (it embeds the check id), so it goes only into a curl config file (0600, removed right after the call) that curl reads
# with -K: never into argv, the environment, the log or the manifest. No request body. A missing or empty file is a no-op. A failure is only
# logged (curl's exit code, never curl's own text) and never changes the caller's result: always returns 0.
hc_ping() { # name
  local name=${1:-} f url cfg rc=0
  case "$name" in ''|*[!a-z0-9_-]*) log "hc_ping: bad check name"; return 0 ;; esac
  f="$SECRETS/hc.$name.url"
  [ -s "$f" ] || return 0
  url=$(tr -d '[:space:]' <"$f" 2>/dev/null) || url=""
  [ -n "$url" ] || return 0
  case "$url" in
    http://*|https://*) ;;
    *) log "hc_ping[$name]: the URL file does not hold an http(s) URL"; return 0 ;;
  esac
  case "$url" in *\"*|*\\*) log "hc_ping[$name]: the URL holds a quote or a backslash"; return 0 ;; esac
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
