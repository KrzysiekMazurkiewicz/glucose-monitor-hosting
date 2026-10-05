#!/bin/bash
# Entrypoint of the drill container: refuses to start without the sandbox it needs, then hands over to supercronic.
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
export APP_DIR
# shellcheck source=common.sh
. "$APP_DIR/common.sh"
# shellcheck source=drill-lib.sh
. "$APP_DIR/drill-lib.sh"
export LOG_TAG=drill-entrypoint
if ! drill_password_isolated; then
  log "FATAL: the drill container must have its own restic.drill.pass and never the restic.pass of the backup container - refusing to start"
  exit 1
fi
if ! file_secret_present "$DRILL_PASS_FILE"; then
  log "FATAL: the restic password file is missing or empty - the drill does not start"
  exit 1
fi
if [ -e "$DRILL_FORBID_DIR" ]; then
  log "FATAL: the backup disk is mounted in the drill container - refusing to start"
  exit 1
fi
if ! drill_require_tmpfs "$DRILL_ROOT"; then
  log "FATAL: $DRILL_ROOT is not a tmpfs - refusing to start"
  exit 1
fi
manifest_init
log "start: TZ=$TZ restic=$(restic version 2>/dev/null | awk 'NR==1{print $2}') rclone=$(rclone version 2>/dev/null | awk 'NR==1{print $2}') mongod=$(mongod --version 2>/dev/null | awk 'NR==1{print $3}') node=$(node --version 2>/dev/null) password_source=$DRILL_PASSWORD_SOURCE tmpfs_mb=$DRILL_TMPFS_MB"
exec supercronic -passthrough-logs "$APP_DIR/crontab.drill"
