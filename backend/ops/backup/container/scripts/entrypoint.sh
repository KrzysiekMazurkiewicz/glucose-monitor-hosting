#!/bin/bash
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
export LOG_TAG=entrypoint
if [ ! -s "$RESTIC_PASSWORD_FILE" ]; then
  log "FATAL: brak pliku hasła restic (RESTIC_PASSWORD_FILE) — zadania nie startują"
  exit 1
fi
[ -f "$STATE/first_seen" ] || date +%s >"$STATE/first_seen"
manifest_init
log "start: TZ=$TZ restic=$(restic version 2>/dev/null | awk 'NR==1{print $2}') rclone=$(rclone version 2>/dev/null | awk 'NR==1{print $2}')"
# which off-site target was detected (only the kind and the label: no remote name, URL or secret)
if b_enabled; then log "off-site: kind=$(offsite_kind) label=$(offsite_label)"
else log "off-site: off ($(offsite_disabled_detail))"; fi
exec supercronic -passthrough-logs "$APP_DIR/crontab"
