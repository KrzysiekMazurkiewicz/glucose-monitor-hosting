#!/usr/bin/env bash
# Test restore na CZYSTEJ, jednorazowej instancji Mongo. NIE dotyka produkcyjnego mongo-saas.
# Użycie (na hoście z Dockerem, np. na stagingu/VPS – NIE na QNAP produkcyjnym):
#   ./ops/backup/restore-test.sh <backupId | latest:<instanceId>>
# Wymaga: docker, załadowanego .env (DATABASE_URL, ENCRYPTION_KEY, S3_*, BACKUP_PASSPHRASE), mongodb-database-tools, npm ci.
# UWAGA: skrypt napisany, ale NIEURUCHAMIANY w środowisku budowy (brak Dockera/Mongo) – zweryfikować przy pierwszym wdrożeniu.
set -euo pipefail
ARG="${1:?usage: restore-test.sh <backupId|latest:<instanceId>>}"
NAME="gh-restore-test-$$"
PORT="${RESTORE_PORT:-27099}"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
docker run -d --rm --name "$NAME" -p "127.0.0.1:${PORT}:27017" mongo:7 >/dev/null
for i in $(seq 1 30); do docker exec "$NAME" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | grep -q 1 && break; sleep 1; done
export RESTORE_TARGET_URI="mongodb://127.0.0.1:${PORT}"
npm run --silent restore:test -- "$ARG"
echo "Kolekcje po odtworzeniu:"
docker exec "$NAME" mongosh --quiet --eval 'db.getMongo().getDBNames().filter(n=>!["admin","local","config"].includes(n)).forEach(n=>{print(n); db.getSiblingDB(n).getCollectionNames().forEach(c=>print("  "+c+": "+db.getSiblingDB(n)[c].countDocuments()))})'
