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
  send_alarm marker_missing "[$BRAND backup] brak znacznika dysku" "Brak pliku-znacznika na dysku kopii. Kopie nie są wykonywane." || true
fi
LS=$(cat "$STATE/last_success" 2>/dev/null || cat "$STATE/first_seen" 2>/dev/null || echo "$NOW")
case "$LS" in
  ''|*[!0-9]*) LS=$NOW ;;
esac
AGE=$((NOW - LS))
if [ "$AGE" -gt "${MAX_AGE_S:-93600}" ]; then
  ACTIVE+=(no_backup_26h)
  send_alarm no_backup_26h "[$BRAND backup] brak udanego backupu od ponad 26 h" "Ostatnia udana kopia jest starsza niż 26 godzin. Sprawdź panel i log kontenera." || true
fi
if [ -s "$MANIFEST" ] && [ "$(jq -r '.last_restore_test.status // "none"' "$MANIFEST")" = error ]; then
  ACTIVE+=(restore_test_failed)
  send_alarm restore_test_failed "[$BRAND backup] ostatni test odtworzenia nieudany" "Ostatni test odtworzenia zakończył się błędem." || true
fi
manifest_init
# Off-site copy: only the NAMES go to alarms[]. The mail and the "needs attention" entry come from the API, which reads the same manifest
# (one channel, so one problem is never reported twice). Nothing here when the off-site copy is not configured.
if [ "$(offsite_kind)" = rclone ] && b_enabled; then
  [ -f "$STATE/offsite_first_seen" ] || date +%s >"$STATE/offsite_first_seen"
  OFF_OK=$(jq -r '.components.offsite.last_ok_utc // empty' "$MANIFEST" 2>/dev/null || true)
  OFF_SINCE=""
  [ -z "$OFF_OK" ] || OFF_SINCE=$(date -u -d "$OFF_OK" +%s 2>/dev/null || true)
  # last good copy; before the first one, the moment the off-site copy was first seen configured
  case "$OFF_SINCE" in ''|*[!0-9]*) OFF_SINCE=$(cat "$STATE/offsite_first_seen" 2>/dev/null || echo "$NOW") ;; esac
  case "$OFF_SINCE" in ''|*[!0-9]*) OFF_SINCE=$NOW ;; esac
  if [ $((NOW - OFF_SINCE)) -gt "${MAX_AGE_S:-93600}" ]; then ACTIVE+=(no_offsite_26h); fi
  if jq -e '.components.offsite.status == "error" and .offsite.failure_class == "auth_expired"' "$MANIFEST" >/dev/null 2>&1; then ACTIVE+=(offsite_auth_expired); fi
  if jq -e '((.offsite.quota_total_bytes // 0) > 0) and ((.offsite.quota_used_bytes // 0) * 100 >= (.offsite.quota_total_bytes * 80))' "$MANIFEST" >/dev/null 2>&1; then ACTIVE+=(offsite_quota); fi
  OFF_WARN_GB=$(offsite_cfg OFFSITE_REPO_WARN_GB 10)
  case "$OFF_WARN_GB" in ''|*[!0-9]*) OFF_WARN_GB=10 ;; esac
  if jq -e --argjson lim "$((OFF_WARN_GB * 1073741824))" '(.offsite.repo_bytes // 0) > $lim' "$MANIFEST" >/dev/null 2>&1; then ACTIVE+=(offsite_repo_large); fi
fi
manifest_set --argjson a "$(printf '%s\n' "${ACTIVE[@]:-}" | jq -R . | jq -s 'map(select(length>0))')" --arg t "$(now_utc)" \
  '.alarms=$a | .alarms_checked_utc=$t'
exit 0
