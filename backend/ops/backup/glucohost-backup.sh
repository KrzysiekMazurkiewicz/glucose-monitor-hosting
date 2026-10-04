#!/usr/bin/env bash
# GlucoHost – kopia zapasowa hosta (QNAP). Robi kopię baz i konfiguracji stagingu, szyfruje ją resticiem na dysk zewnętrzny
# i (opcjonalnie) Google Drive przez rclone, pilnuje retencji, robi test odtwarzania i zapisuje manifest.json, który czyta
# panel admina (konsola › Kopie zapasowe). Zlecenia z panelu („zrób teraz”, „usuń”) to pliki w requests/ – obsługuje je `tick`.
#
# Użycie (cron na QNAP-ie, instrukcja: README.md obok):
#   glucohost-backup.sh nightly        # kopia nocna (daily / weekly w niedzielę / monthly 1. dnia miesiąca)
#   glucohost-backup.sh tick           # co minutę: zlecenia z panelu (run-now.json, delete-<id>.json)
#   glucohost-backup.sh restore-test   # odtworzenie ostatniej kopii do katalogu tymczasowego i sprawdzenie plików
#   glucohost-backup.sh manifest       # tylko przepisanie manifest.json ze stanu repozytoriów
#   glucohost-backup.sh check          # sprawdzenie konfiguracji i narzędzi (nic nie zmienia)
#
# Wymaga: bash, docker (compose v2), restic, jq; dla Google Drive – rclone ze skonfigurowanym remote.
# Konfiguracja: backup.env obok skryptu (wzór: backup.env.example) albo GH_BACKUP_CONF=/ścieżka.
# Bezpieczeństwo: hasło repozytorium tylko w pliku (RESTIC_PASSWORD_FILE, chmod 600). Bez niego kopii NIE da się odtworzyć –
# trzymaj je też poza QNAP-em. Kopia zawiera .env.staging (z ENCRYPTION_KEY), więc całość jest szyfrowana resticiem.
set -euo pipefail
umask 077
export TZ=UTC LC_ALL=C

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONF="${GH_BACKUP_CONF:-$HERE/backup.env}"
[ -f "$CONF" ] || { echo "Brak konfiguracji: $CONF (skopiuj backup.env.example)" >&2; exit 2; }
# shellcheck source=/dev/null
. "$CONF"

: "${STAGING_DIR:?ustaw STAGING_DIR (katalog docker-compose stagingu)}"
: "${RESTIC_PASSWORD_FILE:?ustaw RESTIC_PASSWORD_FILE}"
: "${REPO_DISK:?ustaw REPO_DISK (repozytorium restic na dysku zewnętrznym)}"
BASE="${BACKUP_BASE:-$HERE}"
REPO_DRIVE="${REPO_DRIVE:-}"             # np. rclone:gdrive:glucohost-restic; puste = Google Drive nieskonfigurowany
KEEP_DAILY="${KEEP_DAILY:-7}"
KEEP_WEEKLY="${KEEP_WEEKLY:-4}"
KEEP_MONTHLY="${KEEP_MONTHLY:-6}"
COMPOSE_ENV="${COMPOSE_ENV:-.env.staging}"
export RESTIC_PASSWORD_FILE

STATE="$BASE/state"; REQ="$BASE/requests"; WORK="$BASE/work"; LOG="$BASE/backup.log"
API_UID="${API_UID:-1000}"               # użytkownik `node` w kontenerze API – jedyny, który może zlecać
API_GID="${API_GID:-1000}"
mkdir -p "$STATE" "$REQ" "$WORK"
# manifest: tylko root i grupa API (kopie ani ich identyfikatory nie są dla innych kont na hoście)
chown "0:$API_GID" "$STATE" 2>/dev/null || true; chmod 750 "$STATE"
# zlecenia: katalog wyłącznie uid API (bez zapisu dla innych kont); skrypt i tak przyjmuje tylko pliki tego właściciela
chown "$API_UID:$API_GID" "$REQ" 2>/dev/null || true; chmod 700 "$REQ" 2>/dev/null || true

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s %s\n' "$(now)" "$*" >>"$LOG"; }
die() { log "ERROR $*"; echo "$*" >&2; exit 1; }
compose() { (cd "$STAGING_DIR" && docker compose --env-file "$COMPOSE_ENV" "$@"); }
need() { command -v "$1" >/dev/null 2>&1 || die "brak programu: $1"; }

# zapis JSON atomowo (tmp + mv), czytelny dla API
put_json() { local f="$1" tmp; tmp="$(mktemp "$STATE/.tmp.XXXXXX")"; cat >"$tmp"; chown "0:$API_GID" "$tmp" 2>/dev/null || true; chmod 640 "$tmp"; mv -f "$tmp" "$f"; }
# krótki tekst błędu: jedna linia, bez ścieżek hosta
short_err() { tr '\n' ' ' | sed -E "s#$BASE#<base>#g; s#$STAGING_DIR#<staging>#g; s#/share/[^ ]*#<path>#g" | cut -c1-300; }

LOCK="$BASE/.lock"
lock() {
  if ! mkdir "$LOCK" 2>/dev/null; then
    # blokada starsza niż 6 h = porzucona (przerwany proces)
    if [ -n "$(find "$LOCK" -maxdepth 0 -mmin +360 2>/dev/null)" ]; then rm -rf "$LOCK"; mkdir "$LOCK"; else return 1; fi
  fi
  trap 'rm -rf "$LOCK"' EXIT
}

# ------------------------------------------------------------------------------------------- manifest

snapshots() { restic -r "$1" snapshots --json --tag gh 2>/dev/null || return 1; }

refresh_manifest() {
  local disk drive disk_state drive_state
  if disk="$(snapshots "$REPO_DISK")"; then disk_state=ok; else disk='[]'; disk_state=error; fi
  if [ -z "$REPO_DRIVE" ]; then drive='[]'; drive_state=not_configured
  elif drive="$(snapshots "$REPO_DRIVE")"; then drive_state=ok; else drive='[]'; drive_state=error; fi
  local last_run last_req last_restore
  last_run="$(cat "$STATE/last_run.json" 2>/dev/null || echo null)"
  last_req="$(cat "$STATE/last_request.json" 2>/dev/null || echo null)"
  last_restore="$(cat "$STATE/last_restore_test.json" 2>/dev/null || echo null)"
  jq -n --argjson disk "$disk" --argjson drive "$drive" --arg ds "$disk_state" --arg gs "$drive_state" --arg gen "$(now)" \
    --argjson lr "$last_run" --argjson lq "$last_req" --argjson rt "$last_restore" '
    def utc: sub("\\.[0-9]+"; "") | sub("\\+00:00$"; "Z");
    def run: ([.tags[]? | select(startswith("run:")) | ltrimstr("run:")] | first);
    def kind: ([.tags[]? | select(. == "daily" or . == "weekly" or . == "monthly" or . == "manual")] | first) // "unknown";
    ([$disk[] | {src: "disk", s: .}] + [$drive[] | {src: "drive", s: .}])
    | map(select(.s | run != null)) | group_by(.s | run)
    | map(
        (map(select(.src == "disk")) | first) as $d | (map(select(.src == "drive")) | first) as $g | (($d // $g).s) as $s |
        {
          id: ($s | run), sha256: $s.id, time_utc: ($s.time | utc), kind: ($s | kind),
          size_bytes: ($s.summary.total_bytes_processed // null),
          targets: { external_disk: (if $d then "ok" else "missing" end), google_drive: (if $g then "ok" else "missing" end) },
          error: null
        })
    | sort_by(.time_utc) | reverse | .[:60] as $backups
    | { version: 1, generated_at: $gen, storage: { external_disk: $ds, google_drive: $gs },
        backups: $backups, last_run: $lr, last_request: $lq, last_restore_test: $rt }
  ' | put_json "$STATE/manifest.json"
}

set_last_run() { # kind status started finished error
  jq -n --arg k "$1" --arg st "$2" --arg s "$3" --arg f "$4" --arg e "$5" \
    '{kind: $k, status: $st, started_utc: $s, finished_utc: (if $f == "" then null else $f end), error: (if $e == "" then null else $e end)}' \
    | put_json "$STATE/last_run.json"
}
set_last_request() { # type id status message
  jq -n --arg t "$1" --arg i "$2" --arg st "$3" --arg m "$4" --arg at "$(now)" \
    '{type: $t, id: (if $i == "" then null else $i end), status: $st, message: (if $m == "" then null else $m end), time_utc: $at}' \
    | put_json "$STATE/last_request.json"
}

# ------------------------------------------------------------------------------------------- kopia

# mongodump w kontenerze mongo. Hasło nie wchodzi do argv: plik --config (0600), trap kasuje plik.
# Skrypt jedzie na stdin (`sh -s`), więc treść nie jest argumentem procesu.
dump_mongo_archive() {
  # shellcheck disable=SC2016
  compose exec -T mongo sh -s <<'EOS'
set -eu
umask 077
cfg=$(mktemp)
chmod 600 "$cfg"
trap 'rm -f "$cfg"' EXIT
uri_encode() {
  s=$1
  out=
  while [ -n "$s" ]; do
    c=$(printf '%.1s' "$s")
    s=${s#?}
    case "$c" in
      [a-zA-Z0-9.~_-]) out="$out$c" ;;
      *)
        o=$(printf '%d' "'$c")
        hex=$(printf '%02X' "$o")
        out="$out%$hex"
        ;;
    esac
  done
  printf '%s' "$out"
}
enc_user=$(uri_encode "$MONGO_INITDB_ROOT_USERNAME")
enc_pass=$(uri_encode "$MONGO_INITDB_ROOT_PASSWORD")
[ -n "$enc_pass" ] || { echo "puste hasło Mongo" >&2; exit 1; }
printf 'uri: "mongodb://%s:%s@127.0.0.1:27017/?authSource=admin"\n' "$enc_user" "$enc_pass" >"$cfg"
unset MONGO_INITDB_ROOT_PASSWORD MONGO_INITDB_ROOT_USERNAME
mongodump --quiet --archive --gzip --config="$cfg"
EOS
}

dump_all() {
  local d="$WORK/dump"
  rm -rf "$d"; mkdir -p "$d"
  compose exec -T postgres pg_dump -U glucohost -d glucohost --no-owner | gzip -6 >"$d/postgres.sql.gz"
  gzip -t "$d/postgres.sql.gz"
  # Mongo Nightscoutów (tylko gdy kontener działa – profil real-deps)
  if compose ps --status running --services 2>/dev/null | grep -qx mongo; then
    dump_mongo_archive >"$d/mongo.archive.gz"
    gzip -t "$d/mongo.archive.gz"
  fi
  # konfiguracja (sekrety: .env.staging z ENCRYPTION_KEY) – całość i tak szyfruje restic
  local files=()
  for f in "$COMPOSE_ENV" .env.testmode traefik nginx.conf; do [ -e "$STAGING_DIR/$f" ] && files+=("$f"); done
  [ "${#files[@]}" -gt 0 ] || { echo "brak plików konfiguracji w $STAGING_DIR" >&2; return 1; }
  tar -czf "$d/config.tgz" -C "$STAGING_DIR" "${files[@]}"
}

backup_to() { # repo run kind → snapshot id na stdout
  restic -r "$1" backup "$WORK/dump" --host glucohost --tag gh --tag "run:$2" --tag "$3" --json 2>>"$LOG" \
    | jq -r 'select(.message_type == "summary") | .snapshot_id' | tail -1
}

prune() {
  restic -r "$1" forget --tag gh --group-by host --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" --prune >>"$LOG" 2>&1
}

do_backup() { # kind
  local kind="$1" started run errs="" ok=0 want=1 id
  started="$(now)"
  run="$(od -An -N4 -tx1 /dev/urandom | tr -d ' \n')"
  set_last_run "$kind" running "$started" "" ""
  refresh_manifest || true
  log "backup $kind run:$run start"
  if ! dump_all 2>>"$LOG"; then
    # bez exit: tick musi jeszcze zapisać wynik zlecenia i obsłużyć kolejne pliki w requests/
    set_last_run "$kind" error "$started" "$(now)" "zrzut baz nie powiódł się (szczegóły w backup.log)"
    rm -rf "$WORK/dump"; refresh_manifest || true; log "backup $kind run:$run error: dump failed"
    return 1
  fi
  id="$(backup_to "$REPO_DISK" "$run" "$kind" || true)"
  if [ -n "$id" ]; then ok=$((ok + 1)); prune "$REPO_DISK" || errs="$errs retencja dysku;"; else errs="$errs dysk zewnętrzny: kopia nieudana;"; fi
  if [ -n "$REPO_DRIVE" ]; then
    want=2
    id="$(backup_to "$REPO_DRIVE" "$run" "$kind" || true)"
    if [ -n "$id" ]; then ok=$((ok + 1)); prune "$REPO_DRIVE" || errs="$errs retencja Google Drive;"; else errs="$errs google_drive: kopia nieudana;"; fi
  fi
  rm -rf "$WORK/dump"
  local status=ok; [ "$ok" -lt "$want" ] && status=partial; [ "$ok" -eq 0 ] && status=error
  set_last_run "$kind" "$status" "$started" "$(now)" "$(printf '%s' "$errs" | short_err)"
  refresh_manifest
  log "backup $kind run:$run $status${errs:+ ($errs)}"
  [ "$status" != error ]
}

# Przebieg przerwany (restart QNAP-a, OOM, zabity proces) zostawia last_run.status=running – API odrzucałoby wtedy
# każde „Zrób kopię teraz” (backup_run_too_soon). Wołane po zajęciu blokady: skoro ją mamy, żaden przebieg nie trwa.
heal_stale_running() {
  [ -f "$STATE/last_run.json" ] || return 0
  if [ "$(jq -r '.status // empty' "$STATE/last_run.json" 2>/dev/null)" = running ]; then
    jq --arg f "$(now)" '.status = "error" | .finished_utc = $f | .error = "przebieg przerwany (restart albo zabity proces)"' "$STATE/last_run.json" | put_json "$STATE/last_run.json"
    log "last_run: przerwany przebieg oznaczony jako błąd"
    refresh_manifest || true
  fi
}

kind_today() {
  if [ "$(date -u +%d)" = 01 ]; then echo monthly; elif [ "$(date -u +%u)" = 7 ]; then echo weekly; else echo daily; fi
}

# ------------------------------------------------------------------------------------------- zlecenia z panelu

do_delete() { # id
  local id="$1" fail="" others
  [[ "$id" =~ ^[A-Za-z0-9_-]{1,64}$ ]] || { set_last_request delete "" rejected "zły identyfikator"; return; }
  # to samo co API (409 last_ok_backup), sprawdzone tutaj drugi raz: ostatniej kopii na dysku nie usuwamy
  others="$(snapshots "$REPO_DISK" | jq --arg id "$id" '[.[] | [.tags[]? | select(startswith("run:")) | ltrimstr("run:")][0] | select(. != null and . != $id)] | unique | length' 2>/dev/null || echo 0)"
  if [ "${others:-0}" -lt 1 ]; then set_last_request delete "$id" rejected "to ostatnia kopia na dysku – nie usuwam"; log "delete run:$id rejected (last copy)"; return; fi
  restic -r "$REPO_DISK" forget --tag "run:$id" --prune >>"$LOG" 2>&1 || fail="dysk zewnętrzny"
  if [ -n "$REPO_DRIVE" ]; then restic -r "$REPO_DRIVE" forget --tag "run:$id" --prune >>"$LOG" 2>&1 || fail="${fail:+$fail, }Google Drive"; fi
  if [ -n "$fail" ]; then set_last_request delete "$id" error "nie udało się usunąć: $fail"; else set_last_request delete "$id" ok ""; fi
  log "delete run:$id ${fail:-ok}"
}

tick() {
  local f id did=0
  for f in "$REQ"/run-now.json "$REQ"/delete-*.json; do
    [ -f "$f" ] && [ ! -L "$f" ] || continue
    # tylko zlecenia zapisane przez API (uid API); inny właściciel = odrzucone i skasowane
    if [ "$(stat -c %u "$f" 2>/dev/null)" != "$API_UID" ]; then rm -f "$f"; log "request $(basename "$f") rejected: owner is not uid $API_UID"; continue; fi
    rm -f "$f"                           # zlecenie zdjęte przed wykonaniem – drugi tick go nie powtórzy
    case "$(basename "$f")" in
      run-now.json)
        if do_backup manual; then set_last_request run_now "" ok ""; else set_last_request run_now "" error "kopia nieudana – szczegóły w backup.log"; fi ;;
      delete-*.json)
        id="$(basename "$f" .json)"; do_delete "${id#delete-}" ;;
    esac
    did=1
  done
  [ "$did" = 1 ] && refresh_manifest
  # manifest starszy niż godzina (np. po restarcie dysku) – odśwież stan repozytoriów
  if [ ! -f "$STATE/manifest.json" ] || [ -n "$(find "$STATE/manifest.json" -mmin +60 2>/dev/null)" ]; then refresh_manifest || true; fi
}

# ------------------------------------------------------------------------------------------- test odtwarzania

restore_test() {
  local t="$WORK/restore" msg="" status=ok
  rm -rf "$t"; mkdir -p "$t"
  if ! restic -r "$REPO_DISK" restore latest --tag gh --target "$t" >>"$LOG" 2>&1; then
    status=error; msg="restic restore nie powiódł się"
  else
    local d; d="$(find "$t" -type d -name dump | head -1)"
    if [ -z "$d" ] || ! gzip -t "$d/postgres.sql.gz" 2>>"$LOG"; then status=error; msg="brak albo uszkodzony zrzut Postgresa"
    elif ! gzip -dc "$d/postgres.sql.gz" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then status=error; msg="zrzut Postgresa niepełny"
    elif [ -f "$d/mongo.archive.gz" ] && ! gzip -t "$d/mongo.archive.gz" 2>>"$LOG"; then status=error; msg="uszkodzone archiwum Mongo"
    elif ! tar -tzf "$d/config.tgz" >/dev/null 2>>"$LOG"; then status=error; msg="uszkodzone archiwum konfiguracji"
    else msg="Postgres, $( [ -f "$d/mongo.archive.gz" ] && echo 'Mongo, ' )konfiguracja: OK"; fi
  fi
  rm -rf "$t"
  jq -n --arg st "$status" --arg at "$(now)" --arg m "$msg" '{status: $st, time_utc: $at, message: $m}' | put_json "$STATE/last_restore_test.json"
  refresh_manifest
  log "restore-test $status: $msg"
  [ "$status" = ok ]
}

check() {
  need docker; need restic; need jq; [ -n "$REPO_DRIVE" ] && need rclone
  [ -r "$RESTIC_PASSWORD_FILE" ] || die "nie można odczytać $RESTIC_PASSWORD_FILE"
  [ -f "$STAGING_DIR/$COMPOSE_ENV" ] || die "brak $STAGING_DIR/$COMPOSE_ENV"
  restic -r "$REPO_DISK" cat config >/dev/null 2>&1 || die "repozytorium dysku niezainicjowane: restic -r $REPO_DISK init"
  if [ -n "$REPO_DRIVE" ]; then restic -r "$REPO_DRIVE" cat config >/dev/null 2>&1 || die "repozytorium Google Drive niezainicjowane: restic -r $REPO_DRIVE init"; fi
  compose ps postgres >/dev/null || die "docker compose nie widzi usługi postgres w $STAGING_DIR"
  echo "OK: konfiguracja i narzędzia w porządku. Manifest: $STATE/manifest.json, zlecenia: $REQ"
}

need jq; need restic
case "${1:-}" in
  nightly) lock || { log "nightly: inny przebieg trwa – pomijam"; exit 0; }; heal_stale_running; do_backup "$(kind_today)" ;;
  tick) lock || exit 0; heal_stale_running; tick ;;
  restore-test) lock || { log "restore-test: inny przebieg trwa – pomijam"; exit 0; }; heal_stale_running; restore_test ;;
  manifest) refresh_manifest ;;
  check) check ;;
  *) echo "użycie: $0 nightly|tick|restore-test|manifest|check" >&2; exit 2 ;;
esac
