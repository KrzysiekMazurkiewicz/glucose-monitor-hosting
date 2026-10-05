#!/bin/bash
# Zdrowy, gdy manifest.json jest świeższy niż 26 h ORAZ nie ma oznaczonej awarii.
# Awaria: last_run.status=error albo storage.external_disk=error. Nieudany drill (last_restore_test) NIE jest awarią kontenera kopii:
# to wynik w manifeście (panel i alerty), a niezdrowy kontener blokowałby krok 08.
# Brak pierwszej kopii (last_run null, generated_at null) nie jest awarią — alarm >26 h robi alarm.sh i panel.
set -u
MANIFEST=${BACKUP_MANIFEST:-${BACKUP_CTL_DIR:-/ctl}/state/manifest.json}
[ -f "$MANIFEST" ] || exit 1
now=$(date +%s)
mt=$(stat -c %Y "$MANIFEST" 2>/dev/null || echo 0)
[ $((now - mt)) -le 93600 ] || exit 1
jq -e '
  (.last_run.status // "none") != "error"
  and ((.storage.external_disk // "none") != "error")
' "$MANIFEST" >/dev/null
