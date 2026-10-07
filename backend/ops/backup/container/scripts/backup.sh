#!/bin/bash
# Użycie: backup.sh [scheduled|manual|catchup]
# Kopia Postgres + Mongo (ns_*) + konfiguracja, restic na dysk i (gdy jest rclone.conf) kopia poza urządzeniem (offsite.sh).
# catchup (cron co godzinę): kopia jak nocna, ale tylko gdy ostatnia udana jest starsza niż CATCHUP_AGE_S (25 h) – nadrabia pominiętą albo nieudaną noc.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
# shellcheck source=offsite.sh
. "$APP_DIR/offsite.sh"
export LOG_TAG=backup
MODE=${1:-scheduled}
case "$MODE" in
  scheduled|manual|catchup) ;;
  *) log "nieznany tryb"; exit 2 ;;
esac

need jq
if [ -z "${LOCK_HELD:-}" ]; then
  export LOCK_HELD=1
  # Czekamy na blokadę do BACKUP_LOCK_WAIT_S (900 s): requests.sh trzyma ją co minutę, przy odświeżaniu manifestu do 300 s, a offsite.sh na czas
  # kopii poza urządzeniem. Dawniej flock -n przy zajętej blokadzie pomijał całą noc bez nadrobienia (AUD-019).
  # Wewnętrzny przebieg ma limit czasu BACKUP_TIMEOUT_S (4 h; po nim TERM, po kolejnych BACKUP_TIMEOUT_KILL_S – KILL): zawieszony pg_dump, mongodump
  # albo restic nie trzyma blokady bez końca (AUD-124). flock --close: proces potomny i wnuk nie dziedziczą deskryptora blokady.
  T_OUTER=$(date +%s)
  flock -w "${BACKUP_LOCK_WAIT_S:-900}" -E 86 -o "$STATE/run.lock" \
    timeout -k "${BACKUP_TIMEOUT_KILL_S:-300}" "${BACKUP_TIMEOUT_S:-14400}" "$APP_DIR/backup.sh" "$@"
  rc=$?
  if [ "$rc" -eq 86 ]; then
    log "inny job w toku - pomijam"
    exit 0
  fi
  if backup_hit_timeout "$rc" "$T_OUTER"; then
    backup_timed_out "$(kind_for "$MODE")"
    exit 1
  fi
  exit "$rc"
fi

# Nadrabianie: dopiero pod blokadą (nocna kopia mogła właśnie skończyć) sprawdzamy, czy ostatnia udana kopia jest za stara.
if [ "$MODE" = catchup ]; then
  if ! backup_catchup_due; then
    log "nadrabianie niepotrzebne (ostatnia udana kopia jest świeża)"
    exit 0
  fi
  log "nadrabianie: ostatnia udana kopia starsza niż ${CATCHUP_AGE_S:-90000} s"
  MODE=scheduled
fi

cleanup() { rm -rf "$WORK" "$PRIVATE"/mongo.* "$PRIVATE"/list-ns.js "$PRIVATE"/backup.json "$PRIVATE"/hc.*; }
trap cleanup EXIT

if ! heal_stale_running; then
  exit 1
fi
KIND=$(kind_for "$MODE")
START=$(now_utc)
T0=$(date +%s)
: >"$PRIVATE/last.err"

mark() { # component status detail — stały tekst, bez errtail
  component_set "$1" "$2" "$3" || log "nie zapisano komponentu $1"
}

fail() { # kind stage msg started
  local kind=$1 stage=$2 msg started=$4 t_now
  msg=$(printf '%s' "$3" | sanitize)
  t_now=$(now_utc)
  log "FAIL stage=$stage: $msg"
  manifest_set --arg t "$t_now" --arg k "$kind" --arg s "$stage" --arg m "$msg" --arg st "$started" '
    .generated_at = null
    | .last_run = {kind:$k, started_utc:$st, finished_utc:$t, status:"error", stage:$s, error:(if $m=="" then null else $m end)}
    | .errors = (((.errors // []) + [{time_utc:$t, stage:$s, error:(if $m=="" then null else $m end)}]) | .[-20:])
  ' || log "nie udało się zapisać manifestu błędu"
  # a failed run is recorded too: the run never reached the copy, so the off-site part is "error" (or "disabled" when the copy is off)
  runs_append "$kind" "$started" "$t_now" error "$(offsite_runs_state)" || log "runs: the failed run was not recorded"
  # Treść błędu zostaje w manifeście (po sanitize). Mail nie powtarza jej, żeby nie rozesłać resztek z logu narzędzia.
  send_alarm "backup_failed" "[$BRAND backup] błąd kopii" "Kopia zakończyła się błędem. Panel pokaże awarię (kopia nieaktualna). Szczegóły: log kontenera." || true
  exit 1
}
errtail() { tail -c 400 "$PRIVATE/last.err" 2>/dev/null | sanitize || true; }
warn() { WARN="${WARN:-}$1; "; log "WARN: $1"; }

if ! gate; then fail "$KIND" gate "$GATE_ERR" "$START"; fi
load_env
validate_keep || fail "$KIND" config "zła retencja" "$START"
manifest_init
component_set_if_absent restore_test never_run "" || true
component_set_if_absent offsite never_run "" || true
# a configured off-site copy: the "no copy for 26 h" alarm counts from the first time it was seen until the first success
if b_enabled; then offsite_mark_first_seen; fi
manifest_set --arg k "$KIND" --arg st "$START" \
  '.last_run={kind:$k,started_utc:$st,finished_utc:null,status:"running",stage:"start",error:null}'

rm -rf "$WORK"
mkdir -p "$WORK/config"

# 1. repo A
if ! ra cat config >/dev/null 2>>"$PRIVATE/last.err"; then
  log "inicjalizacja repo A"
  ra init >>"$PRIVATE/last.err" 2>&1 || { mark local_disk error "restic na dysku nieudany"; fail "$KIND" repo_a "restic init A: $(errtail)" "$START"; }
fi

# 2. Postgres — sieć compose (PGHOST z pg.env), hasło tylko z PGPASSFILE
log "pg_dump"
psql -X -At -F $'\t' -v ON_ERROR_STOP=1 >"$WORK/pg_row_counts.tsv" 2>>"$PRIVATE/last.err" <<'SQL' || { mark postgres error "pg_dump nieudany"; fail "$KIND" pg_counts "psql: $(errtail)" "$START"; }
SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename)
FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname, tablename \gexec
SQL
pg_dump -Fc -Z0 -f "$WORK/postgres.dump" 2>>"$PRIVATE/last.err" || { mark postgres error "pg_dump nieudany"; fail "$KIND" pg_dump "pg_dump: $(errtail)" "$START"; }
pg_restore -l "$WORK/postgres.dump" >/dev/null 2>>"$PRIVATE/last.err" || { mark postgres error "pg_dump nieudany"; fail "$KIND" pg_dump "pg_restore -l: $(errtail)" "$START"; }

# 3. Mongo — tylko bazy ns_* stagingu. URI w pliku konfiguracyjnym, nie w argv.
log "mongodump"
MCFG=$PRIVATE/mongo.yml
write_mongo_tools_config "$MCFG" || { mark mongo error "mongodump nieudany"; fail "$KIND" mongodump "konfiguracja mongo" "$START"; }
LISTJS=$PRIVATE/list-ns.js
write_mongo_list_js "$LISTJS" || { mark mongo error "mongodump nieudany"; fail "$KIND" mongodump "lista baz mongo" "$START"; }
DBS=$(mongosh --quiet --norc --nodb --file "$LISTJS" 2>>"$PRIVATE/last.err") || { mark mongo error "mongodump nieudany"; fail "$KIND" mongodump "listDatabases: $(errtail)" "$START"; }
NDB=0
while IFS= read -r d; do
  [ -n "$d" ] || continue
  case "$d" in
    ns_[A-Za-z0-9_]*) ;;
    *) continue ;;
  esac
  mongodump --config="$MCFG" --db="$d" --archive="$WORK/mongo-$d.archive" --quiet 2>>"$PRIVATE/last.err" \
    || { mark mongo error "mongodump nieudany"; fail "$KIND" mongodump "mongodump: $(errtail)" "$START"; }
  NDB=$((NDB + 1))
done <<< "$DBS"
rm -f "$MCFG" "$LISTJS"
[ "$NDB" -gt 0 ] || { mark mongo error "brak baz ns_*"; fail "$KIND" mongodump "brak baz ns_*" "$START"; }
log "mongodump: $NDB baz"

# 4. konfiguracja (w środku snapshotu restic; nie w manifeście)
log "konfiguracja"
D=$SRC_GH/backend/deploy/staging
cfg() { # źródło cel [req]
  if [ -f "$1" ]; then
    mkdir -p "$(dirname "$WORK/config/$2")"
    cp -p "$1" "$WORK/config/$2" 2>>"$PRIVATE/last.err" || { mark config error "konfiguracja niekompletna"; fail "$KIND" config "cp: $(errtail)" "$START"; }
  elif [ "${3:-}" = req ]; then
    mark config error "konfiguracja niekompletna"
    fail "$KIND" config "brak wymaganego pliku konfiguracji" "$START"
  else
    warn "brak opcjonalnego pliku konfiguracji"
  fi
}
cfg "$D/.env.staging" deploy-staging/.env.staging req
cfg "$D/.env.testmode" deploy-staging/.env.testmode req
shopt -s nullglob
for f in "$D"/docker-compose*.yml; do
  cfg "$f" "deploy-staging/$(basename "$f")"
done
shopt -u nullglob
cfg "$D/build-front.sh" deploy-staging/build-front.sh
cfg "$SRC_GH/docker-compose.aaps.yml" glucohost-staging/docker-compose.aaps.yml
# Kopia bez kluczy z .env nie wystarczy do odtworzenia: ENCRYPTION_KEY odszyfrowuje sekrety instancji w Postgresie, a hasła baz
# są potrzebne do startu stosu. Sprawdzamy tylko OBECNOŚĆ (env_has nic nie wypisuje); brak = config=error, snapshot i tak powstaje.
MISSING_KEYS=""
env_has "$D/.env.staging" ENCRYPTION_KEY || env_has "$D/.env.testmode" ENCRYPTION_KEY || MISSING_KEYS="$MISSING_KEYS ENCRYPTION_KEY"
for k in POSTGRES_PASSWORD MONGO_INITDB_ROOT_PASSWORD REDIS_PASSWORD; do
  env_has "$D/.env.staging" "$k" || MISSING_KEYS="$MISSING_KEYS $k"
done
[ -z "$MISSING_KEYS" ] || warn "w .env brakuje:$MISSING_KEYS"
if [ -d "$APP_DIR" ]; then
  mkdir -p "$WORK/config/backup-ctl"
  cp -a "$APP_DIR" "$WORK/config/backup-ctl/scripts" 2>>"$PRIVATE/last.err" || true
fi
[ -d "$SRC_VAULT" ] || { mark config error "konfiguracja niekompletna"; fail "$KIND" config "brak vaultu" "$START"; }
jq -n --arg t "$(now_utc)" --arg mode "$KIND" \
  --arg r "$(restic version 2>/dev/null | awk 'NR==1{print $2}')" \
  --arg pg "$(pg_dump --version 2>/dev/null | awk '{print $3}')" \
  --arg mt "$(mongodump --version 2>/dev/null | awk 'NR==1{print $NF}')" \
  '{created_utc:$t,mode:$mode,restic:$r,pg_dump:$pg,mongodump:$mt,contents:["postgres.dump","mongo-<db>.archive","pg_row_counts.tsv","config/","vault","stack (cały katalog stosu, ścieżka źródłowa)","extra (opcjonalne katalogi)"]}' \
  >"$WORK/meta.json"

# 5. restic backup -> A
log "restic backup -> A"
if [ "$MODE" = manual ]; then TAGS=(--tag manual)
else
  TAGS=(--tag daily)
  [ "$(date +%u)" = 7 ] && TAGS+=(--tag weekly)
  [ "$(date +%d)" = 01 ] && TAGS+=(--tag monthly)
fi
# Źródła: zrzuty i config ($WORK), vault, CAŁY katalog stosu ($SRC_GH: traefik, nginx, skrypty, front, pliki compose także te spoza listy
# wyżej) oraz opcjonalne katalogi z $SRC_EXTRA. Katalog stosu wraca jednym poleceniem: restic restore <snap>:$SRC_GH --target <nowy katalog>.
# Wykluczenia stosu są zakotwiczone w $SRC_GH (nie dotykają zrzutów ani vaultu): zależności i artefakty budowy, zrzuty bazy ze skryptu
# backup-db.sh (kopia robi własne), katalog kontenera kopii (host-backup albo backup-ctl, zależnie od układu hosta: w nim są work, private z kopią
# rclone.conf, state i logi), katalog kontenera drilla `drill-ctl` (10-drill.sh zakłada go obok katalogu kontenera kopii, w katalogu stosu: compose i skrypty
# do odtworzenia z repo oraz .env ze ścieżkami; plik, którego właściciel nie jest uid 1000, dawałby co noc kod 3 restica) i każdy katalog `secrets`
# (nie wkładamy haseł kopii do jej własnego repozytorium).
BK_PATHS=("$WORK" "$SRC_VAULT")
BK_EXCL=(--exclude '*.bak-*' --exclude '/dev/shm')
if [ "${BACKUP_STACK_TREE:-1}" != 0 ] && [ -d "$SRC_GH" ]; then   # BACKUP_STACK_TREE=0 wyłącza kopię całego katalogu stosu
  BK_PATHS+=("$SRC_GH")
  for pat in node_modules .git dist coverage backups host-backup backup-ctl drill-ctl secrets '*.log' 'web.step*'; do
    BK_EXCL+=(--exclude "$SRC_GH/**/$pat")
  done
fi
shopt -s nullglob
for xd in "$SRC_EXTRA"/*/; do
  [ -d "$xd" ] && BK_PATHS+=("${xd%/}")
done
shopt -u nullglob
ra backup --host "$HOSTTAG" "${TAGS[@]}" "${BK_EXCL[@]}" --exclude-if-present .glucobackup-marker --exclude-caches --json -q "${BK_PATHS[@]}" \
  >"$PRIVATE/backup.json" 2>>"$PRIVATE/last.err"
RC=$?
if [ "$RC" -ne 0 ] && [ "$RC" -ne 3 ]; then mark local_disk error "restic na dysku nieudany"; fail "$KIND" restic_backup "restic backup rc=$RC: $(errtail)" "$START"; fi
[ "$RC" -eq 3 ] && warn "restic: część plików nieczytelna"
SUM=$(jq -c 'select(.message_type=="summary")' "$PRIVATE/backup.json" | tail -1)
[ -n "$SUM" ] || { mark local_disk error "restic na dysku nieudany"; fail "$KIND" restic_backup "brak podsumowania snapshotu" "$START"; }
SNAP=$(printf '%s' "$SUM" | jq -r '.snapshot_id')
[[ "$SNAP" =~ ^[0-9a-fA-F]{64}$ ]] || { mark local_disk error "restic na dysku nieudany"; fail "$KIND" restic_backup "zły identyfikator snapshotu" "$START"; }
mark postgres ok "pg_dump w snapshotcie"
mark mongo ok "zrzut baz ns_*"
if [ -z "$MISSING_KEYS" ]; then mark config ok "config, vault i katalog stosu w snapshotcie"
else mark config error "w .env brakuje:$MISSING_KEYS"; fi
mark local_disk ok "snapshot restic na dysku"
SHORT=${SNAP:0:8}

# 6. off-site copy A -> B (offsite.sh): `restic copy` of every snapshot B does not hold yet. It sets OFFSITE_STATE
#    (disabled | ok | error), the components.offsite entry and the manifest.offsite object. A failure here never fails the local backup:
#    it makes the run "partial", and offsite.sh sync retries every hour.
offsite_sync "$MODE"
BSTATUS=$OFFSITE_STATE
[ "$BSTATUS" != error ] || warn "off-site copy failed (${OFFSITE_CLASS:-unknown})"

# 7. retencja A: 7 dziennych / 4 tygodniowe / 6 miesięcznych. Prune w niedzielę (scheduled) albo FORCE_PRUNE=1.
#    B has its own, wider retention (KEEP_B_*, 30 daily / 12 monthly): `forget` only in the nightly run and only after a good copy; a
#    failure of it is a warning (manifest.offsite.retention) and does not change the copy's result. Its `prune` is a separate weekly job
#    (offsite.sh prune).
log "retencja"
PRUNE=0
if [ "$MODE" = scheduled ] && { [ "$(date +%u)" = 7 ] || [ -n "${FORCE_PRUNE:-}" ]; }; then PRUNE=1; fi
retain() {
  "$1" forget --host "$HOSTTAG" --group-by host \
    --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" \
    >>"$PRIVATE/last.err" 2>&1 || return 1
  if [ "$PRUNE" -eq 1 ]; then "$1" prune >>"$PRIVATE/last.err" 2>&1 || return 1; fi
}
retain ra || { mark local_disk error "retencja na dysku nieudana"; fail "$KIND" retention "forget/prune A: $(errtail)" "$START"; }
if [ "$MODE" = scheduled ]; then offsite_forget || warn "retention of the off-site repository failed"; fi

# 8. manifest. refresh widzi jeszcze status running, więc generated_at = teraz (nie null po poprzednim błędzie).
refresh_manifest || fail "$KIND" manifest "manifest: $(errtail)" "$START"
STATUS=ok
[ "$BSTATUS" = error ] && STATUS=partial
T1=$(date +%s)
echo "$T1" >"$STATE/last_success"
WARN_SANITIZED=$(printf '%s' "${WARN:-}" | sanitize)
T_END=$(now_utc)
manifest_set --arg k "$KIND" --arg st "$START" --arg t "$T_END" --arg status "$STATUS" \
  --arg sid "$SHORT" --arg full "$SNAP" --argjson d "$((T1 - T0))" --arg b "$BSTATUS" --arg w "$WARN_SANITIZED" '
  .last_run = {
    kind:$k, started_utc:$st, finished_utc:$t, duration_s:$d, status:$status, stage:"done",
    error:(if $w=="" then null else $w end),
    snapshot_id:$sid, snapshot_sha256:$full, repo_b:$b
  }'
runs_append "$KIND" "$START" "$T_END" "$STATUS" "$BSTATUS" || log "runs: the run was not recorded"
log "OK status=$STATUS snapshot=$SHORT czas=$((T1 - T0))s"
# The mail about a failed copy comes from the API (after 26 h without a good copy, or at once for an expired token), not from here.
# The dead-man's-switch ping goes last, after the manifest is written: it may take a while when the network is down.
if [ "${OFFSITE_COPIED:-0}" = 1 ]; then hc_ping copy; fi
exit 0
