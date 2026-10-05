#!/bin/bash
# DEVELOPER TOOL (not in cron, not used in production): end-to-end smoke test of the off-site copy (offsite.sh) with REAL restic and rclone on
# SYNTHETIC data. The "Drive" is a local directory behind an rclone remote of type local, so the whole chain (init of B with the chunker
# parameters of A, `restic copy` of the snapshots B lacks, the `original` field that tells B holds a snapshot, `forget` with the retention of B,
# `prune`, the account probe, the failure class of a wrong password, a restore from B, and a B whose folder was deleted: repo_missing instead of a
# quietly re-created empty repository) runs without any account.
# It must run inside the drill image (it has restic, rclone, jq and flock) with tmpfs mounts; the exact command is in README.md.
# Usage: offsite-e2e-smoke.sh
set -euo pipefail

APP=${APP:-/app}
S=/smoke                                   # scratch tmpfs: the "Drive" folder, the synthetic source, the restore target
for d in /ctl /backup /run/secrets "$S"; do
  [ "$(stat -f -c %T "$d")" = tmpfs ] || { echo "SMOKE: $d must be a tmpfs (see README.md)" >&2; exit 2; }
done
rm -rf "${S:?}"/* /ctl/* /backup/* /backup/.glucobackup-marker /run/secrets/* 2>/dev/null || true
mkdir -p "$S/drive" "$S/src" "$S/restore" /backup/restic /run/secrets /ctl
: >/backup/.glucobackup-marker

PASS="smoke-restic-password-$RANDOM$RANDOM"
printf '%s\n' "$PASS" >/run/secrets/restic.pass
printf '[gdrive]\ntype = local\n' >/run/secrets/rclone.conf
printf 'postgres:5432:glucohost:glucohost:synthetic\n' >/run/secrets/pgpass
printf 'synthetic\n' >/run/secrets/mongo.pass
printf 'PGHOST=postgres\n' >/run/secrets/pg.env
printf 'MONGO_HOST=mongo\n' >/run/secrets/mongo.env
chmod 600 /run/secrets/*

export TZ=UTC HM_NOW=1200                  # HM_NOW: outside the night window (00:15-01:40) of the hourly catch-up
export BACKUP_CTL_DIR=/ctl SECRETS_DIR=/run/secrets BACKUP_DIR=/backup BACKUP_FS_CHECK=0 APP_DIR=$APP
export REPO_A=/backup/restic REPO_B="rclone:gdrive:$S/drive/glucohost-restic"
export RESTIC_PASSWORD_FILE=/run/secrets/restic.pass PGPASSFILE=/run/secrets/pgpass
MF=/ctl/state/manifest.json
HOST=glucohost-backup

ra() { restic -r "$REPO_A" --password-file "$RESTIC_PASSWORD_FILE" "$@"; }
rbx() { RCLONE_CONFIG=/ctl/private/rclone.conf restic -r "$REPO_B" --password-file "$RESTIC_PASSWORD_FILE" --no-lock "$@"; }
snap() { # day (YYYY-MM-DD): one snapshot of the synthetic source, dated that day
  printf 'synthetic data %s %s\n' "$1" "$RANDOM" >"$S/src/file-$1.txt"
  head -c 150000 /dev/urandom >"$S/src/blob-$1.bin"
  ra backup --host "$HOST" --tag daily --time "$1 12:00:00" -q "$S/src" >/dev/null
}
ok() { echo "ok: $*"; }
die() { echo "SMOKE FAILED: $*" >&2; exit 1; }
sync_run() { bash "$APP/offsite.sh" sync 2>&1 | sed 's/^/   | /'; }

echo "== repository A (local disk) with three snapshots on three days"
ra init >/dev/null
snap 2026-09-20; snap 2026-09-21; snap 2026-09-22
[ "$(ra snapshots --json | jq length)" -eq 3 ] || die "A should hold 3 snapshots"

echo "== 1. first sync: B does not exist yet (init with the chunker parameters of A, then a copy of everything)"
sync_run
jq -e '.components.offsite.status == "ok" and .offsite.snapshots == 3 and .offsite.kind == "rclone" and .offsite.label == "Google Drive" and .offsite.failure_class == null' "$MF" >/dev/null \
  || { jq '{components, offsite}' "$MF"; die "manifest after the first sync"; }
[ "$(rbx snapshots --json | jq length)" -eq 3 ] || die "B should hold 3 snapshots"
a_ids=$(ra snapshots --json | jq -r '.[].id' | sort)
b_orig=$(rbx snapshots --json | jq -r '.[].original' | sort)
[ "$a_ids" = "$b_orig" ] || die "every snapshot of B must carry the id of its snapshot in A as 'original'"
ok "B holds the 3 snapshots of A; each has its source id in 'original'"
rbx cat config >/dev/null && ok "B opens with the same password"
last_ok1=$(jq -r '.components.offsite.last_ok_utc' "$MF")
[ -n "$last_ok1" ] && [ "$last_ok1" != null ] || die "last_ok_utc missing after a good copy"

echo "== 2. a fourth snapshot appears in A: only that one is copied"
snap 2026-09-23
out=$(bash "$APP/offsite.sh" sync 2>&1) || true
echo "$out" | sed 's/^/   | /'
echo "$out" | grep -q "copied 1 snapshot(s)" || die "exactly one snapshot should have been copied"
jq -e '.components.offsite.status == "ok" and .offsite.snapshots == 4' "$MF" >/dev/null || die "manifest after the second sync"
ok "one snapshot copied, B holds 4"

echo "== 3. nothing to copy: only the account is probed, nothing is uploaded"
out=$(bash "$APP/offsite.sh" sync 2>&1) || true
echo "$out" | sed 's/^/   | /'
echo "$out" | grep -q "copied" && die "nothing should have been copied"
jq -e '.components.offsite.status == "ok" and .offsite.snapshots == 4 and (.offsite.quota_total_bytes | type) == "number"' "$MF" >/dev/null || { jq '.offsite' "$MF"; die "manifest after the idle sync (quota numbers)"; }
ok "idle sync keeps the state ok and records the account quota"

echo "== 4. a wrong password is a clear failure class, and a good run afterwards clears it"
printf '%s\n' "not-the-restic-password" >/ctl/wrong.pass
RESTIC_PASSWORD_FILE=/ctl/wrong.pass bash "$APP/offsite.sh" sync 2>&1 | sed 's/^/   | /' || true
jq -e '.components.offsite.status == "error" and .offsite.failure_class == "repo_password"' "$MF" >/dev/null || { jq '{components, offsite}' "$MF"; die "class repo_password"; }
ok "a wrong password gives failure_class repo_password"
sync_run
jq -e '.components.offsite.status == "ok" and .offsite.failure_class == null' "$MF" >/dev/null || { jq '{components, offsite}' "$MF"; die "recovery after the failure"; }
ok "the next good run clears the error"

echo "== 5. retention of B: the default (30 daily, 12 monthly) forgets nothing; a narrow one forgets the oldest"
forget_run() { # KEEP_B_DAILY KEEP_B_MONTHLY
  KEEP_B_DAILY=$1 KEEP_B_MONTHLY=$2 bash -c '
    . "$APP_DIR/common.sh"; . "$APP_DIR/offsite.sh"
    LOG_TAG=offsite; need jq; manifest_init; b_enabled; OFFSITE_STATE=ok
    offsite_forget' 2>&1 | sed 's/^/   | /'
}
forget_run 30 12
[ "$(rbx snapshots --json | jq length)" -eq 4 ] || die "the default retention must keep all 4 snapshots"
jq -e '.offsite.retention == "ok"' "$MF" >/dev/null || die "retention should be ok"
forget_run 2 1
[ "$(rbx snapshots --json | jq length)" -eq 2 ] || die "KEEP_B_DAILY=2 must leave 2 snapshots"
jq -e '.offsite.retention == "ok"' "$MF" >/dev/null || die "retention should be ok after a forget"
ok "forget with the retention of B works (4 -> 2 snapshots)"

echo "== 6. weekly prune and the size of B"
bash "$APP/offsite.sh" prune 2>&1 | sed 's/^/   | /' || true
jq -e '.offsite.retention == "ok" and (.offsite.repo_bytes | type) == "number" and .offsite.repo_bytes > 0' "$MF" >/dev/null || { jq '.offsite' "$MF"; die "manifest after prune"; }
ok "prune done, repo_bytes recorded"

echo "== 7. the check command (what an operator runs by hand)"
bash "$APP/offsite.sh" check 2>&1 | sed 's/^/   | /'
ok "check exits 0"

echo "== 8. B is a faithful, restorable copy (same password)"
rbx check >/dev/null 2>&1 || die "restic check of B"
newest=$(rbx snapshots --json | jq -r 'sort_by(.time) | last | .id')
rbx restore "$newest" --target "$S/restore" >/dev/null 2>&1 || die "restore from B"
f=$(find "$S/restore" -name 'file-2026-09-22.txt' | head -n 1)
[ -n "$f" ] && grep -q "synthetic data 2026-09-22" "$f" || die "the restored file does not match"
ok "restic check passes and the newest snapshot restores"

echo "== 9. the folder of B is deleted after good copies: repo_missing, nothing is created behind the owner's back; allow-new-repo is the deliberate way out"
rm -rf "$S/drive/glucohost-restic"
sync_run
jq -e '.components.offsite.status == "error" and .offsite.failure_class == "repo_missing" and (.components.offsite.last_ok_utc != null)' "$MF" >/dev/null \
  || { jq '{components, offsite}' "$MF"; die "class repo_missing after the folder of B was deleted"; }
[ ! -e "$S/drive/glucohost-restic" ] || die "the container created the folder of B again by itself"
ok "a deleted B is repo_missing: no empty repository was created, last_ok_utc was kept"
bash "$APP/offsite.sh" allow-new-repo 2>&1 | sed 's/^/   | /'
sync_run
jq -e '.components.offsite.status == "ok" and .offsite.failure_class == null' "$MF" >/dev/null || { jq '{components, offsite}' "$MF"; die "new repository after allow-new-repo"; }
[ "$(rbx snapshots --json | jq length)" -eq "$(ra snapshots --json | jq length)" ] || die "the new B should hold what A holds"
ok "after allow-new-repo a NEW repository holds what A holds ($(rbx snapshots --json | jq length) snapshots)"

echo "== no secret in the manifest"
! grep -qF "$PASS" "$MF" || die "the restic password reached the manifest"
ok "manifest holds no password"
echo "SMOKE offsite: PASSED"
