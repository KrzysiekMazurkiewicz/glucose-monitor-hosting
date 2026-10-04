#!/bin/bash
# Co godzinę: znacznik dysku, wiek ostatniej udanej kopii (>26 h), nieudany test odtworzenia.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
export LOG_TAG=alarm
need jq
NOW=$(date +%s)
ACTIVE=()
if [ ! -f "$BACKUP_DIR/.glucobackup-marker" ]; then
  ACTIVE+=(marker_missing)
  send_alarm marker_missing "[GlucoHost backup] brak znacznika dysku" "Brak pliku-znacznika na dysku kopii. Kopie nie są wykonywane." || true
fi
LS=$(cat "$STATE/last_success" 2>/dev/null || cat "$STATE/first_seen" 2>/dev/null || echo "$NOW")
case "$LS" in
  ''|*[!0-9]*) LS=$NOW ;;
esac
AGE=$((NOW - LS))
if [ "$AGE" -gt "${MAX_AGE_S:-93600}" ]; then
  ACTIVE+=(no_backup_26h)
  send_alarm no_backup_26h "[GlucoHost backup] brak udanego backupu od ponad 26 h" "Ostatnia udana kopia jest starsza niż 26 godzin. Sprawdź panel i log kontenera." || true
fi
if [ -s "$MANIFEST" ] && [ "$(jq -r '.last_restore_test.status // "none"' "$MANIFEST")" = error ]; then
  ACTIVE+=(restore_test_failed)
  send_alarm restore_test_failed "[GlucoHost backup] ostatni test odtworzenia nieudany" "Ostatni test odtworzenia zakończył się błędem." || true
fi
manifest_init
manifest_set --argjson a "$(printf '%s\n' "${ACTIVE[@]:-}" | jq -R . | jq -s 'map(select(length>0))')" --arg t "$(now_utc)" \
  '.alarms=$a | .alarms_checked_utc=$t'
exit 0
