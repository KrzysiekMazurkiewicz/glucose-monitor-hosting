#!/bin/bash
# Co minutę: zlecenia panelu (requests/run-now.json, requests/delete-<id>.json) oraz odświeżenie manifestu.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
export LOG_TAG=requests

exec 9>"$STATE/run.lock"
if ! flock -n 9; then log "job w toku - zlecenia poczekają"; exit 0; fi
export LOCK_HELD=1
heal_stale_running || true
: >"$PRIVATE/requests.err"

req_result() { # type id status msg
  manifest_set --arg ty "$1" --arg id "$2" --arg st "$3" --arg m "$4" --arg t "$(now_utc)" '
    .last_request = {
      type:$ty,
      id:(if $id=="" then null else $id end),
      status:$st,
      message:(if $m=="" then null else $m end),
      time_utc:$t
    }'
}

do_delete() {
  local id=$1 A snap n fail
  gate || { req_result delete "$id" rejected "gate: $GATE_ERR"; return; }
  A=$(ra snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/requests.err") || { req_result delete "$id" error "nie można odczytać repozytorium dysku"; return; }
  snap=$(printf '%s' "$A" | jq -r --arg id "$id" 'map(select(.short_id==$id or .id==$id or (($id|length)>=8 and (.id|startswith($id))))) | if length==1 then .[0].id else "" end')
  if [ -z "$snap" ]; then req_result delete "$id" rejected "nie znaleziono jednoznacznego snapshotu"; return; fi
  # Ostatniej udanej kopii na dysku nie usuwamy (to samo założenie co API: last_ok_backup).
  n=$(printf '%s' "$A" | jq --arg snap "$snap" '[.[] | select(.id != $snap)] | length')
  if [ -z "$n" ] || [ "$n" -lt 1 ]; then
    req_result delete "$id" rejected "to ostatnia kopia na dysku – nie usuwam"
    log "delete odrzucone (ostatnia kopia)"
    return
  fi
  # Only the local disk (A). The off-site repository B is never touched here: its own retention is the only thing that removes snapshots
  # from it, so one mistaken click in the panel cannot delete the only off-site copy.
  fail=""
  ra forget "$snap" >>"$PRIVATE/requests.err" 2>&1 || fail="dysk zewnętrzny"
  refresh_manifest || true
  if [ -n "$fail" ]; then
    req_result delete "$id" error "nie udało się usunąć: $fail"
  else
    req_result delete "$id" ok ""
  fi
  log "delete ${fail:-ok}"
}

shopt -s nullglob
DELS=("$REQ"/delete-*.json)
for f in "${DELS[@]}"; do
  base=$(basename "$f" .json)
  id=${base#delete-}
  if [ -L "$f" ] || ! [[ $id =~ ^[A-Za-z0-9_-]{1,64}$ ]]; then
    rm -f -- "$f"
    req_result delete "" rejected "niepoprawny identyfikator albo symlink"
    log "odrzucono zlecenie usunięcia"
    continue
  fi
  rm -f -- "$f"
  log "delete zlecone"
  do_delete "$id"
done

RUNNOW=$REQ/run-now.json
if [ -L "$RUNNOW" ]; then
  rm -f -- "$RUNNOW"
  req_result run_now "" rejected "symlink"
  log "odrzucono symlink run-now"
elif [ -f "$RUNNOW" ]; then
  rm -f -- "$RUNNOW"
  log "run-now -> backup manual"
  # ten sam limit czasu co nocna kopia (AUD-124): zawieszona kopia z panelu nie trzyma blokady (i kolejnych nocy) bez końca
  T_RUN=$(date +%s)
  timeout -k "${BACKUP_TIMEOUT_KILL_S:-300}" "${BACKUP_TIMEOUT_S:-14400}" "$APP_DIR/backup.sh" manual
  rc=$?
  if [ "$rc" -eq 0 ]; then
    req_result run_now "" ok ""
  else
    if backup_hit_timeout "$rc" "$T_RUN"; then backup_timed_out manual; fi
    req_result run_now "" error "kopia nieudana"
  fi
fi

# Manifest starszy niż godzina: odśwież listę snapshotów. Błąd ostatniego przebiegu zostawia generated_at=null.
if [ ! -f "$MANIFEST" ] || [ -n "$(find "$MANIFEST" -mmin +60 2>/dev/null)" ]; then
  if gate; then
    refresh_manifest || log "refresh manifest nieudany"
  else
    log "refresh pominięty: $GATE_ERR"
  fi
fi
exit 0
