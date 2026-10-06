#!/bin/bash
# Off-site copy of the restic repository (phase 1: Google Drive through rclone; S3 is recognised but not supported yet).
#
# Two ways to use it:
#   - sourced by backup.sh, which calls offsite_sync inline right after the snapshot reached repository A (nightly and manual runs);
#   - run by cron: `offsite.sh sync` (hourly catch-up and token check), `offsite.sh prune` (weekly); by hand: `offsite.sh check` and, only after a
#     deliberate decision, `offsite.sh allow-new-repo` (see offsite_sync: B is never re-created behind the owner's back).
#
# B only ever receives snapshots through `restic copy` from A: every snapshot of A that B does not hold yet. B keeps its own retention
# (KEEP_B_*, 30 daily / 12 monthly by default), WIDER than A's (7 / 4 / 6), so B's `forget` never removes a snapshot that A still holds and
# nothing is copied twice. A narrower KEEP_B_* is allowed but logged as a WARNING at the start of every copy (offsite_warn_narrow_policy).
# What the copy did is written to the manifest as fixed words and numbers: no secret, token, URL or text from a tool's log ever reaches the
# output, the log or the manifest.
#
# Result of offsite_sync, for the caller:
#   OFFSITE_STATE  disabled | ok | error   (error includes "S3 is not supported yet")
#   OFFSITE_CLASS  failure class when error (auth_expired, quota_exceeded, rate_limited, network, timeout, repo_password, ...)
#   OFFSITE_COPIED 1 when this run copied at least one snapshot (the caller then pings the "copy" check once the manifest is written)
# shellcheck disable=SC2034 # the result variables above are read by backup.sh, which sources this file
APP_DIR=${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}
export APP_DIR
if ! declare -F log >/dev/null 2>&1; then
  # shellcheck source=common.sh
  . "$APP_DIR/common.sh"
fi

OFFSITE_STATE=disabled
OFFSITE_CLASS=""
OFFSITE_COPIED=0
OFFSITE_T0=0
OFFSITE_ATTEMPT_UTC=""
# account quota as JSON numbers (or the word null when unknown)
OFFSITE_Q_TOTAL=null
OFFSITE_Q_USED=null
OFFSITE_Q_TRASHED=null

# One fixed English sentence per failure class (no paths, no text from any tool). The panel localizes by failure_class and shows this
# sentence only as a fallback; it stays well under the 200 characters the API keeps.
offsite_class_detail() { # class
  case "$1" in
    auth_expired) printf '%s' 'Drive token expired or revoked; renew it (see OFFSITE-GOOGLE-DRIVE.md)' ;;
    quota_exceeded) printf '%s' 'Drive storage quota exceeded; free space or use a larger account' ;;
    rate_limited) printf '%s' 'Drive rate limit hit; the copy is retried hourly' ;;
    network) printf '%s' 'Drive unreachable (network error); the copy is retried hourly' ;;
    timeout) printf '%s' 'Off-site copy timed out; it resumes at the next hourly run' ;;
    repo_password) printf '%s' 'The off-site repository rejected the restic password' ;;
    repo_missing) printf '%s' 'Off-site repository missing on the Drive; nothing was written. Restore it from the trash or allow a new one (OFFSITE-GOOGLE-DRIVE.md)' ;;
    unsupported_kind) printf '%s' 'S3 offsite is not supported yet (phase 2)' ;;
    *) printf '%s' 'Off-site copy failed; see the container log' ;;
  esac
}

# Merges a JSON object into manifest.offsite (fields that are not in it stay as they were).
offsite_obj_merge() { # json_object
  manifest_set --argjson p "$1" '.offsite = ((.offsite // {}) + $p)'
}

# The moment the off-site copy was first seen configured (state/offsite_first_seen, written once and never refreshed), as an ISO UTC time;
# empty when the file is not there yet. It is the clock of the "no copy for 26 h" alert until the first good copy: the API measures from
# last_ok_utc and, when there is none, from this time (last_attempt_utc is no use for that, every hourly retry refreshes it).
offsite_since_utc() {
  local t
  t=$(cat "$STATE/offsite_first_seen" 2>/dev/null || true)
  case "$t" in ''|*[!0-9]*) return 0 ;; esac
  date -u -d "@$t" +%FT%TZ 2>/dev/null || true
}

# Creates state/offsite_first_seen when the off-site copy is configured and the file is not there yet (the nightly run, the hourly job and
# alarm.sh all call this, whichever sees the configured copy first).
offsite_mark_first_seen() {
  [ -f "$STATE/offsite_first_seen" ] || date +%s >"$STATE/offsite_first_seen"
}

# Has a copy ever succeeded? A last_ok_utc (components.offsite, or the google_drive entry an older container wrote) is the proof that B existed.
# Nothing else in the manifest says so, and offsite_sync must know: an empty repository may only be created where none has ever been.
offsite_ever_ok() {
  local t
  t=$(jq -r '(.components.offsite.last_ok_utc // .components.google_drive.last_ok_utc // empty)' "$MANIFEST" 2>/dev/null || true)
  [ -n "$t" ]
}

# kind, label, last attempt and its duration (refreshed by every attempt) and since_utc (always the same value): the common part of manifest.offsite.
offsite_base_patch() {
  local now dur
  now=$(date +%s)
  dur=$((now - ${OFFSITE_T0:-$now}))
  [ "$dur" -ge 0 ] || dur=0
  jq -nc --arg k "$(offsite_kind)" --arg l "$(offsite_label)" --arg at "${OFFSITE_ATTEMPT_UTC:-$(now_utc)}" --argjson d "$dur" --arg s "$(offsite_since_utc)" \
    '{kind: $k, label: (if $l == "" then null else $l end), since_utc: (if $s == "" then null else $s end), last_attempt_utc: $at, last_duration_s: $d}'
}

# The attempt failed: components.offsite goes to error (last_ok_utc stays), the class is recorded. Always returns 1.
offsite_fail() { # class
  local cls=${1:-unknown}
  OFFSITE_STATE=error
  OFFSITE_CLASS=$cls
  log "offsite: failed (class=$cls)"
  component_set offsite error "$(offsite_class_detail "$cls")" || log "offsite: component not written"
  offsite_obj_merge "$(offsite_base_patch | jq -c --arg c "$cls" '. + {failure_class: $c}')" || true
  hc_ping copy fail
  return 1
}

# The off-site copy is off (not configured, e.g. rclone.conf is not there yet): components.offsite says `disabled`, and manifest.offsite
# keeps only what the target is (kind and label; the rest null) so the panel can say "Google Drive is not connected yet". Whatever an earlier
# run measured is dropped. A kind that is neither rclone nor s3 stays null.
offsite_set_disabled() { # detail
  local k l
  OFFSITE_STATE=disabled
  OFFSITE_CLASS=""
  component_set offsite disabled "$1" || log "offsite: component not written"
  k=$(offsite_kind)
  l=$(offsite_label)
  manifest_set --arg k "$k" --arg l "$l" '
    .offsite = {
      kind: (if $k == "rclone" or $k == "s3" then $k else null end),
      label: (if $l == "" then null else $l end),
      snapshots: null, last_attempt_utc: null, last_duration_s: null,
      quota_used_bytes: null, quota_total_bytes: null, quota_trashed_bytes: null,
      repo_bytes: null, failure_class: null, retention: null, since_utc: null
    }' || true
}

# Local wall clock as HHMM (HM_NOW overrides it in tests).
offsite_hm() { printf '%s' "${HM_NOW:-$(date +%H%M)}"; }

# 00:15-01:40: the nightly backup runs at 01:00 and must find run.lock free, so the catch-up stays out of this window.
offsite_in_night_window() {
  local hm
  hm=$((10#$(offsite_hm)))
  [ "$hm" -ge 15 ] && [ "$hm" -le 140 ]
}

# Seconds until the next 00:15 (minute resolution).
offsite_secs_to_0015() {
  local hm h m now
  hm=$(offsite_hm)
  h=$((10#${hm:0:2}))
  m=$((10#${hm:2:2}))
  now=$((h * 3600 + m * 60))
  if [ "$now" -lt 900 ]; then echo $((900 - now)); else echo $((86400 - now + 900)); fi
}

# Time the copy may take: OFFSITE_TIMEOUT_S (default 3 h) in the nightly run; for every other run also never past the next 00:15, so a
# slow upload cannot keep run.lock into the nightly backup.
offsite_copy_deadline_s() { # mode
  local cap left
  cap=$(offsite_cfg OFFSITE_TIMEOUT_S 10800)
  case "$cap" in ''|*[!0-9]*) cap=10800 ;; esac
  if [ "$1" != scheduled ]; then
    left=$(offsite_secs_to_0015)
    [ "$left" -ge "$cap" ] || cap=$left
  fi
  echo "$cap"
}

# `rclone about` on the remote: sets OFFSITE_Q_*; returns 1 when the account does not answer (the reason is in last.err).
# Quota used = total - free: that is what counts against the account (trash and the account's other services included). An account without
# a total (unlimited) keeps null.
offsite_quota_probe() {
  local remote j line total used trashed
  OFFSITE_Q_TOTAL=null
  OFFSITE_Q_USED=null
  OFFSITE_Q_TRASHED=null
  remote=$(offsite_remote)
  [ -n "$remote" ] || return 1
  j=$(env "TMPDIR=$PRIVATE/tmp" timeout -k 10 120 rclone about "$remote": --json 2>>"$PRIVATE/last.err") || return 1
  line=$(jq -r '[(.total // null), (if (.total != null and .free != null) then (.total - .free) else null end), (.trashed // null)] | map(tostring) | join(" ")' <<<"$j" 2>/dev/null) || return 1
  read -r total used trashed <<<"$line"
  case "$total" in ''|*[!0-9]*) total=null ;; esac
  case "$used" in ''|*[!0-9]*) used=null ;; esac
  case "$trashed" in ''|*[!0-9]*) trashed=null ;; esac
  OFFSITE_Q_TOTAL=$total
  OFFSITE_Q_USED=$used
  OFFSITE_Q_TRASHED=$trashed
  return 0
}

# The A snapshots (ids, one per line) that B does not hold yet. $1 = A's snapshots, $2 = B's snapshots (restic snapshots --json). B holds a
# snapshot of A under the same id or as the `original` of a copy.
offsite_missing_ids() {
  jq -r --argjson b "$2" '
    ($b | map([.id, .original] | map(select(. != null))) | flatten) as $have
    | .[] | .id | select(type == "string" and test("^[0-9a-fA-F]{64}$")) | select(. as $i | ($have | any(. == $i)) | not)' <<<"$1"
}

# The first `restic init` of B through rclone creates the 256 directories data/00..ff one by one (some 260 calls; at RCLONE_TPSLIMIT=8 on a Drive that
# is minutes, not measured), which the 300 s of the other small calls (rb_call_timeout) may not cover. It has a limit of its own, OFFSITE_INIT_TIMEOUT_S
# (default 900 s; 0 = none; a value that is not a number means 900). Running out of time is still the class `timeout`, and the next hourly run finishes.
offsite_init_timeout() {
  local t
  t=$(offsite_cfg OFFSITE_INIT_TIMEOUT_S 900)
  case "$t" in ''|*[!0-9]*) t=900 ;; esac
  printf '%s\n' "$t"
}

# Removes the temp packs a killed copy or prune left in private/tmp (restic deletes its own when it ends normally). Only files older than two
# hours: a run that is still writing never has one that old. The directory is created here too, in case the host directory was cleaned.
offsite_clean_tmp() {
  # Same order as common.sh: umask before mkdir, then chmod, so a deleted private/tmp comes back as 700.
  umask 077
  mkdir -p "$PRIVATE/tmp" 2>/dev/null || true
  chmod 700 "$PRIVATE/tmp" 2>/dev/null || true
  find "$PRIVATE/tmp" -maxdepth 1 -type f -name 'restic-temp-pack-*' -mmin +120 -delete 2>/dev/null || true
}

# Records the size of repository B in bytes (restic stats reads the index only).
offsite_repo_size() {
  local st size
  st=$(rb_timed 600 stats --mode raw-data --json 2>>"$PRIVATE/last.err") || return 1
  size=$(jq -r '.total_size // empty' <<<"$st" 2>/dev/null) || return 1
  case "$size" in ''|*[!0-9]*) return 1 ;; esac
  offsite_obj_merge "$(jq -nc --argjson n "$size" '{repo_bytes: $n}')"
}

# Brings B up to date with A. $1 = scheduled | manual | cli. Returns 0 unless the copy failed; see the header for the result variables.
offsite_sync() { # mode
  local mode=${1:-cli} kind cls rc limit a_json b_json miss id newest snaps patch st
  local -a missing=()
  OFFSITE_STATE=disabled
  OFFSITE_CLASS=""
  OFFSITE_COPIED=0
  OFFSITE_T0=$(date +%s)
  OFFSITE_ATTEMPT_UTC=$(now_utc)
  offsite_clean_tmp

  kind=$(offsite_kind)
  case "$kind" in
    rclone) ;;
    s3) offsite_fail unsupported_kind; return 1 ;;
    *) offsite_set_disabled "$(offsite_disabled_detail)"; return 0 ;;
  esac
  if ! b_enabled; then offsite_set_disabled "$(offsite_disabled_detail)"; return 0; fi
  offsite_mark_first_seen   # whichever job sees the configured copy first starts the 26 h clock (see offsite_since_utc)
  offsite_warn_narrow_policy

  : >"$PRIVATE/last.err"
  # First use: create B with A's chunker parameters (same parameters = deduplication across the copies, and `copy` needs them). Only when B
  # really is not there: a clear password, token, quota or network failure is reported as such instead of being "fixed" with an init.
  # And only the very first time: once a copy has succeeded, a B that is gone (the folder was deleted, a token of someone else, another Google
  # account) is a failure of its own (repo_missing), never "fixed" by quietly creating an empty repository under the same name, which would
  # upload only what A holds today (7/4/6) and lose the history of B (30 daily + 12 monthly) without a word. Nothing is written to the Drive;
  # the operator restores the folder from the trash or says so on purpose: `offsite.sh allow-new-repo`.
  rb cat config >/dev/null 2>>"$PRIVATE/last.err"
  rc=$?
  if [ "$rc" -ne 0 ]; then
    cls=$(offsite_classify "$rc")
    if [ "$rc" -ne 10 ] && [ "$cls" != unknown ]; then offsite_fail "$cls"; return 1; fi
    if offsite_ever_ok; then
      if [ "$rc" -eq 10 ]; then offsite_fail repo_missing; else offsite_fail unknown; fi
      return 1
    fi
    log "offsite: initialising the off-site repository"
    rb_timed "$(offsite_init_timeout)" init --from-repo "$REPO_A" --from-password-file "$RESTIC_PASSWORD_FILE" --copy-chunker-params >>"$PRIVATE/last.err" 2>&1
    rc=$?
    if [ "$rc" -ne 0 ]; then
      cls=$(offsite_classify "$rc")   # the exit code tells a timeout (124) and a wrong password (12) from the text in the log
      offsite_fail "$cls"
      return 1
    fi
  fi

  a_json=$(ra snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || { offsite_fail unknown; return 1; }
  [ -n "$a_json" ] || a_json='[]'
  b_json=$(rb snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || { rc=$?; cls=$(offsite_classify "$rc"); offsite_fail "$cls"; return 1; }
  [ -n "$b_json" ] || b_json='[]'
  miss=$(offsite_missing_ids "$a_json" "$b_json") || { offsite_fail unknown; return 1; }
  while IFS= read -r id; do
    [ -n "$id" ] && missing+=("$id")
  done <<<"$miss"

  if [ "${#missing[@]}" -eq 0 ]; then
    # Nothing to copy. B is complete, so only the account is probed: an expired token shows within the hour, not at the next night.
    snaps=$(jq 'length' <<<"$b_json")
    if offsite_quota_probe; then
      # B holds all it should and Drive answers. An earlier failure (say, a token renewed since) is over and last_ok_utc is not touched. A
      # component that never had a success under this code (the copy was made by an older version) becomes ok now: B was just verified.
      st=$(jq -r '.components.offsite.status // "never_run"' "$MANIFEST" 2>/dev/null || echo never_run)
      case "$st" in
        error) component_clear_error offsite || true ;;
        never_run|disabled) component_set offsite ok "the off-site repository is up to date" || true ;;
      esac
      patch=$(offsite_base_patch | jq -c --argjson s "$snaps" --argjson t "$OFFSITE_Q_TOTAL" --argjson u "$OFFSITE_Q_USED" --argjson r "$OFFSITE_Q_TRASHED" \
        '. + {snapshots: $s, quota_total_bytes: $t, quota_used_bytes: $u, quota_trashed_bytes: $r, failure_class: null}')
      offsite_obj_merge "$patch" || true
      OFFSITE_STATE=ok
      return 0
    fi
    cls=$(offsite_classify)
    if [ "$cls" = auth_expired ]; then offsite_fail auth_expired; return 1; fi
    log "offsite: the account probe failed (class=$cls); nothing to copy, so B stays as it is"
    OFFSITE_STATE=ok
    return 0
  fi

  limit=$(offsite_copy_deadline_s "$mode")
  if [ "$limit" -lt 120 ]; then
    log "offsite: too close to the night window; the copy waits for the next hourly run"
    offsite_fail timeout
    return 1
  fi
  rb unlock >/dev/null 2>&1 || true   # restic removes only stale locks (left by a copy that was killed mid-way)
  : >"$PRIVATE/last.err"
  hc_ping copy start
  rb_timed "$limit" copy --from-repo "$REPO_A" --from-password-file "$RESTIC_PASSWORD_FILE" "${missing[@]}" >>"$PRIVATE/last.err" 2>&1
  rc=$?
  if [ "$rc" -ne 0 ]; then
    [ "$rc" -ne 137 ] || rc=124   # killed after the grace period: still a timeout
    cls=$(offsite_classify "$rc")
    offsite_fail "$cls"
    return 1
  fi

  # only a copy that left B holding the newest snapshot of A counts as a success
  b_json=$(rb snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || { rc=$?; cls=$(offsite_classify "$rc"); offsite_fail "$cls"; return 1; }
  [ -n "$b_json" ] || b_json='[]'
  newest=$(jq -r 'sort_by(.time) | last | .id // empty' <<<"$a_json" 2>/dev/null || true)
  if [ -n "$newest" ] && ! jq -e --arg n "$newest" 'any(.[]; .original == $n or .id == $n)' <<<"$b_json" >/dev/null 2>&1; then
    offsite_fail unknown
    return 1
  fi

  OFFSITE_STATE=ok
  OFFSITE_COPIED=1
  snaps=$(jq 'length' <<<"$b_json")
  offsite_quota_probe || log "offsite: the account probe failed after a good copy (ignored)"
  component_set offsite ok "snapshots copied to the off-site repository" || log "offsite: component not written"
  patch=$(offsite_base_patch | jq -c --argjson s "$snaps" --argjson t "$OFFSITE_Q_TOTAL" --argjson u "$OFFSITE_Q_USED" --argjson r "$OFFSITE_Q_TRASHED" \
    '. + {snapshots: $s, quota_total_bytes: $t, quota_used_bytes: $u, quota_trashed_bytes: $r, failure_class: null}')
  offsite_obj_merge "$patch" || true
  # the size of B is recorded after the very first good copy (and weekly by `prune`), so a repository that outgrew its budget shows up early
  if [ ! -f "$STATE/offsite_first_ok" ]; then
    offsite_repo_size && : >"$STATE/offsite_first_ok"
  fi
  log "offsite: copied ${#missing[@]} snapshot(s) in $(($(date +%s) - OFFSITE_T0)) s"
  return 0
}

# Retention of B (its own KEEP_B_* policy, 30 daily / 12 monthly by default, without --prune; the data is removed by `prune`). Only after a
# good copy. A failure is a warning in manifest.offsite.retention and never touches components.offsite or its last_ok_utc: the copy itself
# succeeded. Returns 1 on failure.
offsite_forget() {
  [ "$OFFSITE_STATE" = ok ] || return 0
  if rb forget --host "$HOSTTAG" --group-by host \
    --keep-daily "$KEEP_B_DAILY" --keep-weekly "$KEEP_B_WEEKLY" --keep-monthly "$KEEP_B_MONTHLY" >>"$PRIVATE/last.err" 2>&1; then
    offsite_obj_merge '{"retention":"ok"}' || true
    return 0
  fi
  offsite_obj_merge '{"retention":"error"}' || true
  log "offsite: retention of the off-site repository failed"
  return 1
}

# Weekly: removes the data no snapshot of B refers to any more, then records the size of B and the account quota. On a Drive the removed
# files go to the trash and still count against the quota for up to 30 days (the trash is kept on purpose).
offsite_prune() {
  local rc cls patch
  if ! b_enabled; then log "offsite: nothing to prune (the off-site copy is off)"; return 0; fi
  offsite_clean_tmp
  rb unlock >/dev/null 2>&1 || true
  : >"$PRIVATE/last.err"
  rb_timed 5400 prune >>"$PRIVATE/last.err" 2>&1
  rc=$?
  if [ "$rc" -ne 0 ]; then
    [ "$rc" -ne 137 ] || rc=124
    cls=$(offsite_classify "$rc")
    log "offsite: prune failed (class=$cls)"
    offsite_obj_merge '{"retention":"error"}' || true
    return 1
  fi
  OFFSITE_T0=$(date +%s)
  OFFSITE_ATTEMPT_UTC=$(now_utc)
  offsite_repo_size || log "offsite: the repository size could not be read (ignored)"
  if offsite_quota_probe; then
    patch=$(jq -nc --argjson t "$OFFSITE_Q_TOTAL" --argjson u "$OFFSITE_Q_USED" --argjson r "$OFFSITE_Q_TRASHED" \
      '{quota_total_bytes: $t, quota_used_bytes: $u, quota_trashed_bytes: $r}')
    offsite_obj_merge "$patch" || true
  fi
  log "offsite: prune done"
  return 0
}

# run.lock: the cron jobs start in the same second as requests.sh (every minute), so they wait a little instead of giving up at once.
# OFFSITE_LOCK_WAIT_S (default 120; 0 = do not wait). The descriptor stays open for the rest of the process.
offsite_acquire_lock() {
  local wait
  wait=$(offsite_cfg OFFSITE_LOCK_WAIT_S 120)
  case "$wait" in ''|*[!0-9]*) wait=120 ;; esac
  exec 9>"$STATE/run.lock" || return 1
  if [ "$wait" -gt 0 ]; then flock -w "$wait" 9; else flock -n 9; fi
}

# What every CLI job needs before it touches the repositories.
offsite_cli_prepare() {
  need jq
  if ! offsite_acquire_lock; then log "offsite: another job holds run.lock; skipped"; return 1; fi
  export LOCK_HELD=1
  trap 'rm -f "$PRIVATE"/hc.*' EXIT
  if ! gate; then log "offsite: skipped (gate: $GATE_ERR)"; return 1; fi
  # the policy of B goes into restic's own arguments: a value that is not a number must stop here, with a clear line in the log
  validate_keep || { log "offsite: skipped (a retention setting is not a number)"; return 1; }
  load_env
  manifest_init
  component_set_if_absent offsite never_run "" || true
  : >"$PRIVATE/last.err"
  return 0
}

# Hourly catch-up (cron 35 2-23): copies what an earlier night could not, or only probes the account when nothing is missing.
offsite_cli_sync() {
  if offsite_in_night_window; then log "offsite: night window (00:15-01:40); skipped"; return 0; fi
  offsite_cli_prepare || return 0
  # first sight of a configured off-site copy: the "no copy for 26 h" alarm counts from here until the first success
  if b_enabled; then offsite_mark_first_seen; fi
  offsite_sync cli || true
  # the per-snapshot targets and the storage state follow what the sync did
  refresh_manifest || log "offsite: manifest refresh failed"
  if [ "$OFFSITE_COPIED" = 1 ]; then hc_ping copy; fi
  return 0
}

# Weekly (cron Sunday 03:30).
offsite_cli_prune() {
  offsite_cli_prepare || return 0
  offsite_prune || true
  return 0
}

# By hand: what an operator needs to know, never a secret. Exit code 0 when everything answers.
offsite_cli_check() {
  local kind cls j snaps rcb rc=0
  need jq
  export LOG_TAG=offsite
  : >"$PRIVATE/last.err" 2>/dev/null || true
  kind=$(offsite_kind)
  echo "kind: $kind"
  echo "label: $(offsite_label)"
  if [ "$kind" = s3 ]; then echo "S3 offsite is not supported yet (phase 2)"; return 1; fi
  if ! b_enabled; then echo "off-site copy: off ($(offsite_disabled_detail))"; return 1; fi
  if offsite_quota_probe; then
    echo "account: ok (total=$OFFSITE_Q_TOTAL used=$OFFSITE_Q_USED trashed=$OFFSITE_Q_TRASHED bytes; null = unknown)"
  else
    cls=$(offsite_classify)
    echo "account: failed (class=$cls)"
    rc=1
  fi
  if rb cat config >/dev/null 2>>"$PRIVATE/last.err"; then
    j=$(rb snapshots --host "$HOSTTAG" --json 2>>"$PRIVATE/last.err") || j='[]'
    snaps=$(jq 'length' <<<"${j:-[]}" 2>/dev/null || echo "?")
    echo "repository: reachable ($snaps snapshots of this host)"
  else
    rcb=$?
    cls=$(offsite_classify "$rcb")
    if [ "$rcb" -eq 10 ] && offsite_ever_ok; then
      echo "repository: MISSING on the Drive although a copy succeeded before (restore it from the trash, or: offsite.sh allow-new-repo)"
    else
      echo "repository: not reachable or not initialised yet (class=$cls)"
    fi
    rc=1
  fi
  return "$rc"
}

# By hand, after a DELIBERATE decision: B is gone for good (the folder was deleted and the trash cannot give it back) or REPO_B points to a new, empty
# place. Allows the next sync to create a NEW repository: it forgets that a copy ever succeeded (components.offsite goes to never_run, last_ok_utc
# null) and restarts the 26 h clock. It deletes nothing, on the Drive or here; where a repository still exists at REPO_B, the sync keeps using it.
# The history of the old B is lost with it: only what A holds (7 daily, 4 weekly, 6 monthly) is uploaded again.
offsite_cli_allow_new_repo() {
  offsite_cli_prepare || return 1
  b_enabled || { echo "the off-site copy is off ($(offsite_disabled_detail)): nothing to allow" >&2; return 1; }
  component_set offsite never_run "a new off-site repository was allowed by hand" || return 1
  # The 26 h clock restarts NOW, in the manifest as well: with last_ok_utc gone, the API measures from manifest.offsite.since_utc, which would still
  # be the old moment the copy was first seen configured and would raise no_offsite_26h at once.
  date +%s >"$STATE/offsite_first_seen"
  manifest_set --arg s "$(offsite_since_utc)" '.offsite = ((.offsite // {}) + {failure_class: null, since_utc: (if $s == "" then null else $s end)})' || true
  log "offsite: a new off-site repository is allowed; the next sync creates it and uploads what A holds"
  echo "ok: the next sync (at most an hour away; or: /app/offsite.sh sync) creates a NEW repository at the off-site location if none is there"
}

offsite_main() {
  export LOG_TAG=offsite
  case "${1:-}" in
    sync) offsite_cli_sync ;;
    prune) offsite_cli_prune ;;
    check) offsite_cli_check ;;
    allow-new-repo) offsite_cli_allow_new_repo ;;
    *) echo "usage: offsite.sh sync | prune | check | allow-new-repo" >&2; return 2 ;;
  esac
}

# run as a script (not sourced by backup.sh)
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  offsite_main "$@"
  exit $?
fi
