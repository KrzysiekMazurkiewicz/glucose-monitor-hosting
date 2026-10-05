import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';

/*
 * Shared fixtures for the backup-container script tests (container-backup.test.ts, container-offsite.test.ts, ...): stub binaries, a throw-away
 * layout of the container directories and helpers that run the real scripts against them. Nothing here touches real data or the network.
 */

export const SCRIPTS = fileURLToPath(new URL('../../ops/backup/container/scripts/', import.meta.url));
export const CONTAINER = fileURLToPath(new URL('../../ops/backup/container/', import.meta.url));
export const CANARY = 'GHBK_CANARY_7f3e9a1c';
export const SNAP_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
export const SNAP_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
// .env.staging z kompletem kluczy potrzebnych do odtworzenia (wartości to znaczniki, które nigdy nie mogą trafić do wyjścia ani manifestu).
export const ENV_STAGING_OK = [
  'MAIL_FROM=backup@example.test',
  'ENCRYPTION_KEY=local-test-marker',
  'POSTGRES_PASSWORD=pgpw-test-marker',
  'MONGO_INITDB_ROOT_PASSWORD=mongopw-test-marker',
  'REDIS_PASSWORD=redispw-test-marker',
  '',
].join('\n');

export function writeExec(path: string, body: string) {
  writeFileSync(path, body, { mode: 0o755 });
}

export function guard() {
  return `canary=$(cat "\${STUB_CANARY_FILE:?}")
if [ -n "\${RESTIC_PASSWORD:-}\${PGPASSWORD:-}" ]; then echo ENV_LEAK >> "\${STUB_LOG:?}"; fi
if printf '%s' "$*" | grep -F -q -- "$canary"; then echo ARG_LEAK >> "\${STUB_LOG:?}"; fi
printf '%s\\n' "$*" >> "\${STUB_LOG:?}"
`;
}

export function writeStubs(dir: string) {
  writeExec(join(dir, 'restic'), `#!/bin/bash
${guard()}
cmd=""
prev=""
repo=""
target=""
tags=()
forget_id=""
ids=()
for a in "$@"; do
  case "$a" in
    snapshots|backup|forget|prune|cat|init|copy|check|restore|version|ls|unlock|stats) cmd=$a ;;
  esac
  if [ "$prev" = "-r" ]; then repo=$a; fi
  if [ "$prev" = "--target" ]; then target=$a; fi
  if [ "$prev" = "--tag" ]; then tags+=("$a"); fi
  if [[ "$a" =~ ^[0-9a-fA-F]{64}$ ]]; then forget_id=$a; ids+=("$a"); fi
  prev=$a
done
case "$cmd" in
  version) echo "restic 0.19.1"; exit 0 ;;
  cat|init|prune|check) exit 0 ;;
  restore)
    # STUB_RESTORE_FILES: odtwarza to, co restore-test.sh oczekuje po restic restore (zrzuty, config z .env ze źródła testu)
    if [ -n "$target" ] && [ -n "\${STUB_RESTORE_FILES:-}" ]; then
      mkdir -p "$target/config/deploy-staging"
      printf 'PGDMP' > "$target/postgres.dump"
      printf 'arch' > "$target/mongo-ns_alpha.archive"
      printf 'public.instances\\t2\\n' > "$target/pg_row_counts.tsv"
      cp "$SRC_GH/backend/deploy/staging/.env.staging" "$target/config/deploy-staging/.env.staging"
      cp "$SRC_GH/backend/deploy/staging/.env.testmode" "$target/config/deploy-staging/.env.testmode"
    fi
    exit 0 ;;
  ls)
    # STUB_LS_STACK: snapshot zawiera katalog stosu
    if [ -n "\${STUB_LS_STACK:-}" ]; then printf '%s\\n' "$SRC_GH/backend/deploy/staging/docker-compose.yml"; fi
    exit 0 ;;
  backup)
    if [ -f "$STUB_STATE/fail-backup" ]; then echo "backup failed" >&2; exit 1; fi
    if [ \${#tags[@]} -eq 0 ]; then tagjson='[]'; else tagjson=$(printf '%s\\n' "\${tags[@]}" | jq -R . | jq -s .); fi
    ts=$(date -u +%Y-%m-%dT%H:%M:%S).123456789+00:00
    jq -n --arg id "${SNAP_A}" --arg short "${SNAP_A.slice(0, 8)}" --arg ts "$ts" --argjson tags "$tagjson" \\
      '[{id:$id, short_id:$short, time:$ts, hostname:"glucohost-backup", tags:$tags, summary:{total_bytes_processed:4096}}]' \\
      > "$STUB_STATE/snap-a.json"
    jq -n --arg id "${SNAP_A}" '{message_type:"summary", snapshot_id:$id, total_bytes_processed:4096, data_added:100, data_added_packed:80, files_new:1, files_changed:0, files_unmodified:0}'
    exit 0 ;;
  copy)
    # STUB_COPY_FAIL: auth | quota | rate | net (error text like rclone/Drive prints it, exit 1) | sleep (hangs STUB_COPY_SLEEP_S s, for timeout tests)
    case "\${STUB_COPY_FAIL:-}" in
      auth) echo "Fatal: unable to open repository: couldn't fetch token: invalid_grant: Token has been expired or revoked." >&2; exit 1 ;;
      quota) echo "Fatal: googleapi: Error 403: The user's Drive storage quota has been exceeded., storageQuotaExceeded" >&2; exit 1 ;;
      rate) echo "Fatal: googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded" >&2; exit 1 ;;
      net) echo "Fatal: dial tcp: lookup www.googleapis.com: no such host" >&2; exit 1 ;;
      sleep) exec sleep "\${STUB_COPY_SLEEP_S:-60}" ;;
    esac
    if [ \${#ids[@]} -eq 0 ]; then
      jq --arg nid "${SNAP_B}" 'map(.original = .id | .id = $nid | .short_id = ($nid[0:8]))' "$STUB_STATE/snap-a.json" > "$STUB_STATE/snap-b.json"
    else
      # selective copy (explicit snapshot ids): only those are added to B, the already copied ones stay (restic skips them)
      sel=$(printf '%s\\n' "\${ids[@]}" | jq -R . | jq -s .)
      old='[]'; [ -f "$STUB_STATE/snap-b.json" ] && old=$(cat "$STUB_STATE/snap-b.json")
      jq --argjson sel "$sel" --argjson old "$old" --arg nid "${SNAP_B}" \\
        '(map(select(.id as $i | $sel | index($i))) | map(.original = .id | .id = $nid | .short_id = ($nid[0:8]))) as $new | ($old + $new) | unique_by(.original)' \\
        "$STUB_STATE/snap-a.json" > "$STUB_STATE/snap-b.json.tmp"
      mv "$STUB_STATE/snap-b.json.tmp" "$STUB_STATE/snap-b.json"
    fi
    exit 0 ;;
  snapshots)
    if [[ "$repo" == rclone:* || "$repo" == s3:* ]]; then
      # STUB_B_LIST_FAIL: listing the off-site repository fails (link down)
      if [ -n "\${STUB_B_LIST_FAIL:-}" ]; then echo "Fatal: dial tcp: lookup www.googleapis.com: no such host" >&2; exit 1; fi
      f="$STUB_STATE/snap-b.json"
    else f="$STUB_STATE/snap-a.json"; fi
    if [ -f "$f" ]; then cat "$f"; else echo '[]'; fi
    exit 0 ;;
  unlock) exit 0 ;;
  stats)
    jq -n --argjson size "\${STUB_STATS_BYTES:-4096}" '{total_size:$size, total_uncompressed_size:($size*2), compression_ratio:2, total_blob_count:10, snapshots_count:1}'
    exit 0 ;;
  forget)
    # dry run with --json: the groups restic would print; "keep" defaults to every snapshot of the repository, forget-keep.json overrides it
    if [[ "$*" == *--dry-run* && "$*" == *--json* ]]; then
      if [[ "$repo" == rclone:* || "$repo" == s3:* ]]; then src="$STUB_STATE/snap-b.json"; else src="$STUB_STATE/snap-a.json"; fi
      if [ -f "$STUB_STATE/forget-keep.json" ]; then keep=$(cat "$STUB_STATE/forget-keep.json")
      elif [ -f "$src" ]; then keep=$(cat "$src"); else keep='[]'; fi
      jq -n --argjson keep "$keep" '[{host:"glucohost-backup", paths:null, tags:null, keep:$keep, remove:[], reasons:[]}]'
      exit 0
    fi
    if [[ "$*" == *--keep-daily* ]]; then exit 0; fi
    if [ -n "$forget_id" ]; then
      for f in snap-a.json snap-b.json; do
        [ -f "$STUB_STATE/$f" ] || continue
        jq --arg id "$forget_id" 'map(select(.id != $id and (.original // "") != $id))' "$STUB_STATE/$f" > "$STUB_STATE/$f.tmp"
        mv "$STUB_STATE/$f.tmp" "$STUB_STATE/$f"
      done
    fi
    exit 0 ;;
esac
exit 0
`);
  writeExec(join(dir, 'pg_dump'), `#!/bin/bash
${guard()}
if [[ "$*" == *--version* ]]; then echo "pg_dump (PostgreSQL) 16.14"; exit 0; fi
prev=""
for a in "$@"; do
  if [ "$prev" = "-f" ]; then printf 'PGDMP' > "$a"; fi
  prev=$a
done
exit 0
`);
  writeExec(join(dir, 'psql'), `#!/bin/bash
${guard()}
if [ "\${STUB_ORPHAN_LOCK:-}" = 1 ]; then
  bash -c 'sleep 120' >/dev/null 2>&1 &
  echo \$! > "\${STUB_STATE:?}/grandchild.pid"
  sleep 0.2
  kill -9 "\$PPID" 2>/dev/null || true
  exit 0
fi
# STUB_PSQL_COUNTS: odpowiedź na zapytanie o liczności tabel (restore-test.sh porównuje zrzut, odtworzoną i żywą bazę)
if [ -n "\${STUB_PSQL_COUNTS:-}" ]; then cat >/dev/null; printf '%b' "\${STUB_PSQL_COUNTS}"; fi
exit 0
`);
  writeExec(join(dir, 'initdb'), `#!/bin/bash
${guard()}
prev=""
for a in "$@"; do
  if [ "$prev" = "-D" ]; then mkdir -p "$a"; fi
  prev=$a
done
exit 0
`);
  writeExec(join(dir, 'pg_ctl'), `#!/bin/bash
${guard()}
exit 0
`);
  writeExec(join(dir, 'createdb'), `#!/bin/bash
${guard()}
exit 0
`);
  writeExec(join(dir, 'pg_restore'), `#!/bin/bash
${guard()}
exit 0
`);
  writeExec(join(dir, 'mongodump'), `#!/bin/bash
${guard()}
if [[ "$*" == *--version* ]]; then echo "mongodump version: 100.19.1"; exit 0; fi
config=""
prev=""
for a in "$@"; do
  case "$a" in
    --config=*) config="\${a#--config=}" ;;
    --archive=*) printf 'arch' > "\${a#--archive=}" ;;
  esac
  if [ "$prev" = "--config" ]; then config=$a; fi
  prev=$a
done
if [ -n "$config" ]; then
  first=$(head -c 1 "$config" || true)
  if [ "$first" = '"' ]; then echo "config YAML jest zacytowanym JSON" >&2; exit 1; fi
  grep -q '^uri: "mongodb://' "$config" || { echo "config YAML bez uri" >&2; exit 1; }
fi
exit 0
`);
  writeExec(join(dir, 'mongorestore'), `#!/bin/bash
${guard()}
config=""
for a in "$@"; do
  case "$a" in
    --config=*) config="\${a#--config=}" ;;
  esac
done
if [ -n "$config" ]; then
  first=$(head -c 1 "$config" || true)
  if [ "$first" = '"' ]; then echo "config YAML jest zacytowanym JSON" >&2; exit 1; fi
  grep -q '^uri: "mongodb://' "$config" || { echo "config YAML bez uri" >&2; exit 1; }
fi
exit 0
`);
  writeExec(join(dir, 'mongosh'), `#!/bin/bash
${guard()}
if [ -f "\${STUB_STATE:?}/fail-mongo" ]; then exit 0; fi
file=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--file" ]; then file=$a; fi
  prev=$a
done
if [ -n "$file" ]; then
  first=$(head -c 1 "$file" || true)
  if [ "$first" = '"' ]; then echo "plik JS jest zacytowanym JSON" >&2; exit 1; fi
  grep -q 'listDatabases' "$file" || { echo "plik JS bez listDatabases" >&2; exit 1; }
fi
printf 'ns_alpha\\n'
exit 0
`);
  writeExec(join(dir, 'rclone'), `#!/bin/bash
${guard()}
if [[ "$*" == *version* ]]; then echo "rclone v1.75.1"; exit 0; fi
sub=""
for a in "$@"; do
  case "$a" in
    about|cleanup) sub=$a; break ;;
  esac
done
case "$sub" in
  about)
    # STUB_ABOUT: ok (default, 5 TB account) | nototal (unlimited account: no total and no free) | auth (expired token, exit 1)
    # STUB_ABOUT_USED_PCT=<n> turns "ok" into a 1 GB account that is n% full (free = total - used), for the quota thresholds
    case "\${STUB_ABOUT:-ok}" in
      ok)
        if [ -n "\${STUB_ABOUT_USED_PCT:-}" ]; then
          jq -nc --argjson p "\${STUB_ABOUT_USED_PCT}" '{total:1000000000, used:(1000000000*$p/100|floor), trashed:0, other:0, free:(1000000000-(1000000000*$p/100|floor))}'
          exit 0
        fi
        echo '{"total":5497558138880,"used":300000000,"trashed":1000,"other":0,"free":5497258138880}'; exit 0 ;;
      nototal) echo '{"used":300000000,"trashed":0,"other":0}'; exit 0 ;;
      auth) echo "Failed to about: couldn't fetch token: invalid_grant: Token has been expired or revoked." >&2; exit 1 ;;
    esac ;;
  cleanup)
    # permanently deletes the Drive trash: no script may ever call it, tests assert this marker never appears
    : > "\${STUB_STATE:?}/rclone-cleanup-called"; exit 0 ;;
esac
exit 0
`);
  // curl serves only hc_ping and the mail alarm. The stub never prints a URL; it records HOW it was called (the -K config file, its mode and a hash of the URL in it).
  writeExec(join(dir, 'curl'), `#!/bin/bash
${guard()}
state="\${STUB_STATE:?}"
echo called >> "$state/curl.calls"
if env | grep -F -q -- "$canary"; then echo ENV_LEAK >> "\${STUB_LOG:?}"; fi
cfg=""
prev=""
for a in "$@"; do
  if [ "$prev" = "-K" ] || [ "$prev" = "--config" ]; then cfg=$a; fi
  prev=$a
done
if [ -n "$cfg" ] && [ -f "$cfg" ]; then
  echo K >> "$state/curl.k"
  (stat -c %a "$cfg" 2>/dev/null || stat -f %Lp "$cfg") > "$state/curl.cfg-mode"
  if grep -q '^url = "' "$cfg"; then echo 1 > "$state/curl.cfg-has-url"; fi
  sed -n 's/^url = "\\(.*\\)"$/\\1/p' "$cfg" | sha256sum | cut -d' ' -f1 >> "$state/curl.url-sha"
fi
if [ -n "\${STUB_CURL_FAIL:-}" ]; then exit "\${STUB_CURL_FAIL}"; fi
exit 0
`);
}

export interface Layout {
  root: string;
  ctl: string;
  disk: string;
  secrets: string;
  src: string;
  vault: string;
  stubs: string;
  stubState: string;
}

export function layout(): Layout {
  const root = mkdtempSync(join(tmpdir(), 'gh-backup-'));
  const ctl = join(root, 'ctl');
  const disk = join(root, 'disk');
  const secrets = join(root, 'secrets');
  const src = join(root, 'src');
  const vault = join(root, 'vault');
  const stubs = join(root, 'stubs');
  const stubState = join(root, 'stub-state');
  for (const d of [
    join(ctl, 'state'), join(ctl, 'requests'), join(ctl, 'work'), join(ctl, 'private'),
    disk, secrets, join(src, 'backend/deploy/staging'), vault, stubs, stubState,
  ]) mkdirSync(d, { recursive: true });
  writeFileSync(join(disk, '.glucobackup-marker'), '');
  writeFileSync(join(secrets, 'restic.pass'), `${CANARY}\n`, { mode: 0o600 });
  writeFileSync(join(secrets, 'pgpass'), `postgres:5432:glucohost:glucohost:${CANARY}\n`, { mode: 0o600 });
  writeFileSync(join(secrets, 'mongo.pass'), `${CANARY}\n`, { mode: 0o600 });
  writeFileSync(join(secrets, 'pg.env'), `PGHOST=postgres\nPGPORT=5432\nPGUSER=glucohost\nPGDATABASE=glucohost\nPGPASSFILE=${join(secrets, 'pgpass')}\n`);
  writeFileSync(join(secrets, 'mongo.env'), 'MONGO_HOST=mongo\nMONGO_PORT=27017\nMONGO_USER=mongoadmin\nMONGO_AUTHDB=admin\n');
  writeFileSync(join(secrets, 'rclone.conf'), '[gdrive]\ntype = drive\nscope = drive.file\ntoken = rclone-token-marker\n');
  writeFileSync(join(src, 'backend/deploy/staging/.env.staging'), ENV_STAGING_OK);
  writeFileSync(join(src, 'backend/deploy/staging/.env.testmode'), 'TESTMODE=1\n');
  writeFileSync(join(stubState, 'canary'), CANARY);
  writeStubs(stubs);
  return { root, ctl, disk, secrets, src, vault, stubs, stubState };
}

/** Environment of a script run. `extra` is applied LAST, so a test may override any default (REPO_B, TZ, ...) as well as add STUB_* switches. */
export function envOf(L: Layout, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    RESTIC_PASSWORD: CANARY,
    PGPASSWORD: CANARY,
    PATH: `${L.stubs}:${process.env.PATH ?? ''}`,
    TZ: 'Europe/Warsaw',
    BACKUP_CTL_DIR: L.ctl,
    SECRETS_DIR: L.secrets,
    BACKUP_DIR: L.disk,
    REPO_A: join(L.disk, 'restic'),
    REPO_B: 'rclone:gdrive:glucohost-restic',
    RESTIC_PASSWORD_FILE: join(L.secrets, 'restic.pass'),
    PGPASSFILE: join(L.secrets, 'pgpass'),
    SRC_GH: L.src,
    SRC_VAULT: L.vault,
    BACKUP_FS_CHECK: '0',
    STUB_STATE: L.stubState,
    STUB_LOG: join(L.stubState, 'log'),
    STUB_CANARY_FILE: join(L.stubState, 'canary'),
    ...extra,
  };
}

export function run(L: Layout, script: string, args: string[] = [], extra: Record<string, string> = {}, timeout?: number) {
  return spawnSync('bash', [join(SCRIPTS, script), ...args], {
    env: envOf(L, extra),
    encoding: 'utf8',
    timeout,
  });
}

export function linkBins(dir: string, names: string[]) {
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const found = spawnSync('bash', ['-lc', `command -v ${name}`], { encoding: 'utf8' });
    const src = found.stdout.trim();
    if (found.status === 0 && src) symlinkSync(src, join(dir, name));
  }
}

export function treeText(dir: string): string {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else out.push(readFileSync(p, 'utf8'));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out.join('\n');
}

export function assertNoSecrets(text: string, where: string) {
  expect(text, where).not.toContain(CANARY);
  expect(text, where).not.toContain('local-test-marker');
  expect(text, where).not.toContain('pgpw-test-marker');
  expect(text, where).not.toContain('mongopw-test-marker');
  expect(text, where).not.toContain('redispw-test-marker');
  expect(text, where).not.toContain('rclone-token-marker');
  expect(text, where).not.toContain('ENV_LEAK');
  expect(text, where).not.toContain('ARG_LEAK');
}

/** Line of the stub log (full command line) of the `restic backup` call. */
export function backupCommandLine(L: Layout): string {
  const lines = readFileSync(join(L.stubState, 'log'), 'utf8').split('\n');
  return lines.find((l) => / backup --host /.test(l)) ?? '';
}

/** Everything the stubs logged so far (one line per call: its arguments; ENV_LEAK / ARG_LEAK markers mean a secret reached env or argv). */
export function stubLog(L: Layout): string {
  const p = join(L.stubState, 'log');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

/** Parsed state/manifest.json of a layout. */
export function readManifest<T = Record<string, unknown>>(L: Layout): T {
  return JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as T;
}

/** Runs a bash snippet with common.sh already sourced ($1 = path of common.sh, further positional parameters come from `args`). */
export function sourceCommon(L: Layout, snippet: string, extra: Record<string, string> = {}, args: string[] = []) {
  return spawnSync('bash', ['-c', `. "$1"\n${snippet}`, 'probe', join(SCRIPTS, 'common.sh'), ...args], {
    env: envOf(L, extra),
    encoding: 'utf8',
  });
}
