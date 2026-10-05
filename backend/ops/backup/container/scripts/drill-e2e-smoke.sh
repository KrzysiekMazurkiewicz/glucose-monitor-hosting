#!/bin/bash
# DEVELOPER TOOL (not in cron, not used in production): end-to-end smoke test of restore-drill-local.sh with REAL tools (restic, rclone,
# Postgres, mongod, mongosh, node) on SYNTHETIC data. The "Drive" is a local directory behind an rclone remote of type local, so the whole
# chain (restic over rclone, restore, throw-away Postgres and mongod, row counts, entries, decryption) runs without any account.
# It must run inside the drill image with tmpfs mounts; the exact command is in DRILL.md.
# Usage: drill-e2e-smoke.sh [ok|wrong_password|wrong_key|hardkill]
#   ok:             the drill must finish OK (exit 0) and record last_restore_test (source offsite, password_source separate) and a drills[] entry
#   wrong_password: the drill gets another password: it must finish FAILED password_wrong (exit 1)
#   wrong_key:      the restored .env holds another ENCRYPTION_KEY: the drill must finish FAILED decrypt_failed (exit 1)
#   hardkill:       the inner stage is killed with SIGKILL while the throw-away Postgres and mongod run: the outer stage must stop both servers,
#                   empty the tmpfs and record inconclusive/timeout (exit 2)
set -euo pipefail
SCENARIO=${1:-ok}
case "$SCENARIO" in ok|wrong_password|wrong_key|hardkill) ;; *) echo "unknown scenario" >&2; exit 2 ;; esac

S=/smoke                                   # scratch tmpfs
WORK=/ctl/work/staging                     # same paths as in the real snapshot (backup.sh)
VAULT=/src/vault
GH=/src/gh
export TZ=UTC
for d in "$S" /ctl/work /src /ctl/state /ctl/private /drill /run/secrets; do
  [ "$(stat -f -c %T "$d")" = tmpfs ] || { echo "SMOKE: $d must be a tmpfs (see DRILL.md)" >&2; exit 2; }
done
rm -rf "${S:?}"/* "$WORK" "$VAULT" "$GH" /ctl/state/* /drill/* /run/secrets/* 2>/dev/null || true
mkdir -p "$S/drive" "$WORK/config/deploy-staging" "$VAULT/keys" "$VAULT/apk" "$VAULT/jobs" "$GH/backend/deploy/staging"

echo "== synthetic secrets and keys"
KEY=$(head -c 32 /dev/urandom | base64)
OTHER_KEY=$(head -c 32 /dev/urandom | base64)
printf '%s\n' "smoke-restic-password-$RANDOM$RANDOM" >/run/secrets/restic.drill.pass
printf '[gdrive]\ntype = local\n' >/run/secrets/rclone.conf
chmod 600 /run/secrets/*
enc() { # <aad> <plain>: same format as SecretBox (AES-256-GCM, v1:iv:tag:ct, base64url)
  ENC_KEY=$KEY ENC_AAD=$1 ENC_PLAIN=$2 node -e '
    const c = require("node:crypto");
    const iv = c.randomBytes(12);
    const ci = c.createCipheriv("aes-256-gcm", Buffer.from(process.env.ENC_KEY, "base64"), iv);
    ci.setAAD(Buffer.from(process.env.ENC_AAD));
    const ct = Buffer.concat([ci.update(process.env.ENC_PLAIN, "utf8"), ci.final()]);
    process.stdout.write(["v1", iv.toString("base64url"), ci.getAuthTag().toString("base64url"), ct.toString("base64url")].join(":"));'
}
ADMIN=$(cat /proc/sys/kernel/random/uuid); IA=$(cat /proc/sys/kernel/random/uuid); IB=$(cat /proc/sys/kernel/random/uuid); IC=$(cat /proc/sys/kernel/random/uuid)

echo "== synthetic Postgres (the production tables the drill reads, plus one more)"
PGD=$S/pg
mkdir -p "$PGD/sock"
initdb -D "$PGD/data" -U postgres -A trust -E UTF8 --no-sync >/dev/null
pg_ctl -D "$PGD/data" -o "-c listen_addresses='' -c unix_socket_directories=$PGD/sock -c fsync=off" -w -l "$PGD/pg.log" start >/dev/null
P() { env PGHOST="$PGD/sock" PGUSER=postgres PGDATABASE=glucohost psql -X -At -F $'\t' -v ON_ERROR_STOP=1 "$@"; }
env PGHOST="$PGD/sock" PGUSER=postgres createdb glucohost
P -c "CREATE TABLE accounts (id uuid PRIMARY KEY, role text, totp_secret_enc text, totp_enabled boolean, deleted_at timestamptz);
      CREATE TABLE instances (id uuid PRIMARY KEY, status text, mongo_db text, mongo_password_enc text, api_secret_enc text);
      CREATE TABLE audit_log (id serial PRIMARY KEY, note text);
      INSERT INTO audit_log (note) SELECT 'row ' || g FROM generate_series(1, 250) g;"
P -c "INSERT INTO accounts VALUES ('$ADMIN', 'admin', '$(enc "accounts.totp:$ADMIN" "JBSWY3DPEHPK3PXP")', true, NULL)"
P -c "INSERT INTO instances VALUES
      ('$IA', 'running', 'ns_smoke_a', '$(enc "instances.mongo_password:$IA" pw-a)', '$(enc "instances.api_secret:$IA" secret-a)'),
      ('$IB', 'running', 'ns_smoke_b', '$(enc "instances.mongo_password:$IB" pw-b)', '$(enc "instances.api_secret:$IB" secret-b)'),
      ('$IC', 'stopped', 'ns_smoke_c', '$(enc "instances.mongo_password:$IC" pw-c)', '$(enc "instances.api_secret:$IC" secret-c)')"
printf '%s\n' "SELECT format('SELECT %L, count(*) FROM %I.%I', schemaname||'.'||tablename, schemaname, tablename) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY schemaname, tablename \\gexec" \
  | P >"$WORK/pg_row_counts.tsv"
env PGHOST="$PGD/sock" PGUSER=postgres pg_dump -Fc -Z0 -d glucohost -f "$WORK/postgres.dump"
pg_ctl -D "$PGD/data" -m immediate stop >/dev/null

echo "== synthetic Mongo (instance a: 12 entries, instance b: empty, instance c is stopped and has no archive)"
MD=$S/mongo
mkdir -p "$MD/db" "$MD/sock"
mongod --dbpath "$MD/db" --bind_ip 127.0.0.1 --port 27019 --wiredTigerCacheSizeGB 0.25 --unixSocketPrefix "$MD/sock" --logpath "$MD/mongod.log" --quiet >/dev/null 2>&1 &
MPID=$!
for _ in $(seq 1 60); do
  [ "$(mongosh --quiet --port 27019 --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | tr -d '[:space:]')" = 1 ] && break
  sleep 1
done
mongosh --quiet --port 27019 --eval '
  const a = db.getSiblingDB("ns_smoke_a");
  const now = Date.now();
  a.entries.insertMany(Array.from({ length: 12 }, (_, i) => ({ type: "sgv", sgv: 100 + i, date: now - i * 300000, dateString: new Date(now - i * 300000).toISOString() })));
  db.getSiblingDB("ns_smoke_b").createCollection("entries");' >/dev/null
for db in ns_smoke_a ns_smoke_b; do
  mongodump --host 127.0.0.1 --port 27019 --db="$db" --archive="$WORK/mongo-$db.archive" --quiet
done
kill "$MPID"; wait "$MPID" 2>/dev/null || true

echo "== synthetic configuration, vault (with an APK that must NOT be restored) and stack directory"
if [ "$SCENARIO" = wrong_key ]; then USE_KEY=$OTHER_KEY; else USE_KEY=$KEY; fi
printf 'ENCRYPTION_KEY=%s\nPOSTGRES_PASSWORD=smoke-pg\nMONGO_INITDB_ROOT_PASSWORD=smoke-mongo\nREDIS_PASSWORD=smoke-redis\n' "$USE_KEY" >"$WORK/config/deploy-staging/.env.staging"
printf 'TESTMODE=1\n' >"$WORK/config/deploy-staging/.env.testmode"
head -c 2048 /dev/urandom >"$VAULT/keys/signing.key"
head -c 1048576 /dev/urandom >"$VAULT/apk/app.apk"
printf '{}\n' >"$VAULT/jobs/job.json"
printf 'services: {}\n' >"$GH/backend/deploy/staging/docker-compose.yml"

echo "== restic repository on the fake Drive (rclone local remote), snapshot like backup.sh makes it"
export RCLONE_CONFIG=/run/secrets/rclone.conf
REPO="rclone:gdrive:$S/drive/glucohost-restic"
restic -r "$REPO" --password-file /run/secrets/restic.drill.pass init >/dev/null
restic -r "$REPO" --password-file /run/secrets/restic.drill.pass backup --host glucohost-backup --tag daily -q "$WORK" "$VAULT" "$GH" >/dev/null
rm -rf "$WORK" "$VAULT" "$GH" "$S/pg" "$S/mongo"          # the drill must work from the repository alone

if [ "$SCENARIO" = wrong_password ]; then printf '%s\n' "not-the-restic-password" >/run/secrets/restic.drill.pass; fi

echo "== running the drill"
export REPO_B=$REPO RESTIC_PASSWORD_FILE=/run/secrets/restic.drill.pass BACKUP_CTL_DIR=/ctl SECRETS_DIR=/run/secrets DRILL_ROOT=/drill
export DRILL_TMPFS_MB=${DRILL_TMPFS_MB:-1024} DRILL_MIN_MEM_MB=${DRILL_MIN_MEM_MB:-300}
set +e
if [ "$SCENARIO" = hardkill ]; then
  /app/restore-drill-local.sh >"$S/drill.out" 2>&1 &
  OUTER=$!
  for _ in $(seq 1 1200); do pgrep -x mongod >/dev/null && break; sleep 0.1; done
  pgrep -x mongod >/dev/null || { echo "SMOKE: the throw-away mongod never appeared" >&2; kill "$OUTER" 2>/dev/null; exit 1; }
  echo "== servers up: $(pgrep -x postgres | wc -l | tr -d ' ') postgres, $(pgrep -x mongod | wc -l | tr -d ' ') mongod; killing the inner stage with SIGKILL"
  pkill -9 -f '^/bin/bash /app/restore-drill-local.sh --inner'
  wait "$OUTER"
  RC=$?
  grep -c 'RESULT outcome=inconclusive class=timeout' "$S/drill.out" | sed 's/^/== RESULT lines of the outer stage: /'
else
  /app/restore-drill-local.sh
  RC=$?
fi
set -e
echo "== drill exit code: $RC"
echo "== manifest (synthetic data only)"
jq '{last_restore_test, drills, restore_test: .components.restore_test}' /ctl/state/manifest.json
echo "== leftovers in the drill tmpfs (must be empty):"
ls -A /drill | head -5
[ -z "$(ls -A /drill)" ]
case "$SCENARIO" in
  ok)
    [ "$RC" -eq 0 ]
    jq -e '.last_restore_test.password_source == "separate" and .last_restore_test.checks.password_source == "separate" and .drills[-1].password_source == "separate"' \
      /ctl/state/manifest.json >/dev/null ;;            # the drill has its own password file: always "separate"
  hardkill)
    [ "$RC" -eq 2 ]
    ! pgrep -x mongod >/dev/null && ! pgrep -x postgres >/dev/null     # no server of the killed run is left
    jq -e '.drills[-1] | .outcome == "inconclusive" and .failure_class == "timeout"' /ctl/state/manifest.json >/dev/null ;;
  *) [ "$RC" -eq 1 ] ;;
esac
echo "SMOKE $SCENARIO: PASSED"
