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
: >"$PRIVATE/last.err"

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
  A=$(ra snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || { req_result delete "$id" error "nie można odczytać repozytorium dysku"; return; }
  snap=$(printf '%s' "$A" | jq -r --arg id "$id" 'map(select(.short_id==$id or .id==$id or (($id|length)>=8 and (.id|startswith($id))))) | if length==1 then .[0].id else "" end')
  if [ -z "$snap" ]; then req_result delete "$id" rejected "nie znaleziono jednoznacznego snapshotu"; return; fi
  # Ostatniej udanej kopii na dysku nie usuwamy (to samo założenie co API: last_ok_backup).
  n=$(printf '%s' "$A" | jq --arg snap "$snap" '[.[] | select(.id != $snap)] | length')
  if [ -z "$n" ] || [ "$n" -lt 1 ]; then
    req_result delete "$id" rejected "to ostatnia kopia na dysku – nie usuwam"
    log "delete odrzucone (ostatnia kopia)"
    return
  fi
  fail=""
  ra forget "$snap" >>"$PRIVATE/last.err" 2>&1 || fail="dysk zewnętrzny"
  if b_enabled; then
    local B bsnap b
    B=$(rb snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || B='[]'
    bsnap=$(printf '%s' "$B" | jq -r --arg s "$snap" 'map(select(.id==$s or .original==$s)) | .[].id')
    while IFS= read -r b; do
      [ -n "$b" ] || continue
      rb forget "$b" >>"$PRIVATE/last.err" 2>&1 || fail="${fail:+$fail, }Google Drive"
    done <<< "$bsnap"
  fi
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
  if "$APP_DIR/backup.sh" manual; then
    req_result run_now "" ok ""
  else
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
