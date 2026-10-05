#!/bin/bash
# Healthy while the scheduler runs and the sandbox is intact (tmpfs present, backup disk and the backup container's restic.pass absent). A failed
# drill is a result in the manifest, not a reason to mark the container unhealthy.
set -u
pgrep -x supercronic >/dev/null 2>&1 || exit 1
[ ! -e "${DRILL_FORBID_DIR:-/backup}" ] || exit 1
[ ! -e "${SECRETS_DIR:-/run/secrets}/restic.pass" ] || exit 1
[ "${DRILL_FS_CHECK:-1}" = 0 ] || [ "$(stat -f -c %T "${DRILL_ROOT:-/drill}" 2>/dev/null || echo unknown)" = tmpfs ] || exit 1
exit 0
