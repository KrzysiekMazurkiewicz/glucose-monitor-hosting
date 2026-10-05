import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'vitest';
import { generateKeyB64, SecretBox } from '../../src/crypto/secretbox.js';
import { CANARY, SCRIPTS, assertNoSecrets, envOf, guard, layout, readManifest, run, sourceCommon, stubLog, writeExec, type Layout } from './backup-container.js';

/*
 * Fixtures for the restore-drill tests (container-drill.test.ts, restore-drill-crypto.test.ts, drill-deploy-step.test.ts): a layout with the files the
 * drill container has (only restic.drill.pass and rclone.conf in secrets/, a tmpfs stand-in directory, no backup disk) and stubs of restic and of the
 * throw-away database servers. The stubs answer from fixture files in the stub-state directory; real SecretBox blobs make the decryption check real.
 */

/** Newest snapshot of the fake off-device copy (the stub lists it second, so the drill has to sort by time) and an older one it must not use. */
export const DRILL_SNAP = 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00';
export const DRILL_SNAP_OLD = '0ddba11c0ddba11c0ddba11c0ddba11c0ddba11c0ddba11c0ddba11c0ddba11c';
/** `pg_row_counts.tsv` of the snapshot and the counts the throw-away Postgres reports (equal: the restore is complete). */
export const DRILL_PG_COUNTS = 'public.accounts\t3\npublic.instances\t3\n';
/** Plain values behind the encrypted samples: none may ever show up in a log, the manifest or the state directory. */
export const DRILL_PLAIN = { totp: 'JBSWY3DPEHPK3PXP', mongo: 'drill-mongo-password-marker', api: 'drill-api-secret-marker' };
export const DRILL_HC_URL = `https://hc.example.test/ping/drill-${CANARY}`;

export interface DrillInstance {
  id: string;
  db: string;
  /** First 8 hex of sha256 of the id: the only identifier of an instance the drill may write down. */
  ref: string;
  /** The snapshot holds a Mongo archive of this instance. */
  archive: boolean;
}

export interface DrillLayout extends Layout {
  /** Stand-in for the tmpfs /drill. */
  drill: string;
  keyB64: string;
  admins: string[];
  instances: DrillInstance[];
}

export const refOf = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 8);

// bash function of the stubs that hold (restic with STUB_FAIL=hold, mongosh with STUB_HOLD=mongosh): note the pid of the inner stage of the drill
// (the topmost ancestor whose command line is `<bash> .../restore-drill-local.sh --inner`), then wait until the test creates the `release` file.
const HOLD = `hold() {
  p=$$; inner=""
  while [ -n "$p" ] && [ "$p" -gt 1 ]; do
    if tr '\\0' ' ' < "/proc/$p/cmdline" 2>/dev/null | grep -q '^[^ ]*bash .*restore-drill-local.sh --inner'; then inner=$p; fi
    p=$(awk '{print $4}' "/proc/$p/stat" 2>/dev/null)
  done
  echo "$inner" > "$STUB_STATE/inner.pid"
  for _ in $(seq 1 600); do [ -f "$STUB_STATE/release" ] && return 0; sleep 0.1; done
}
`;

export function writeDrillStubs(dir: string) {
  // restic on the off-device copy. STUB_FAIL (auth|net|rate|pw|norepo|integrity|missing|odd|hold) fails the operations whose name starts with
  // STUB_FAIL_ON (snapshots | ls-staging | ls-vault | ls-stack | restore-staging | restore-vault | restore-mongo; default snapshots).
  writeExec(join(dir, 'restic'), `#!/bin/bash
${guard()}
${HOLD}
repo=""; pf=""; cmd=""; nolock=0; target=""; json=0
includes=(); excludes=(); pos=()
args=("$@"); i=0
while [ $i -lt \${#args[@]} ]; do
  a=\${args[$i]}
  case "$a" in
    -r) i=$((i + 1)); repo=\${args[$i]} ;;
    --password-file) i=$((i + 1)); pf=\${args[$i]} ;;
    --cache-dir|--host) i=$((i + 1)) ;;
    --no-lock) nolock=1 ;;
    --json) json=1 ;;
    --target) i=$((i + 1)); target=\${args[$i]} ;;
    --include) i=$((i + 1)); includes+=("\${args[$i]}") ;;
    --exclude) i=$((i + 1)); excludes+=("\${args[$i]}") ;;
    -*) ;;
    *) if [ -z "$cmd" ]; then cmd=$a; else pos+=("$a"); fi ;;
  esac
  i=$((i + 1))
done
case "$cmd" in
  version) echo "restic 0.19.1"; exit 0 ;;
  snapshots|ls|restore) [ "$nolock" = 1 ] || echo NOLOCK_MISSING >> "\${STUB_LOG:?}" ;;
esac
[ "$repo" = "\${STUB_REPO:?}" ] || echo WRONG_REPO >> "\${STUB_LOG:?}"
[ "$pf" = "\${STUB_PASSFILE:?}" ] || echo WRONG_PASSFILE >> "\${STUB_LOG:?}"
sub=""; op=""; snapid=""
case "$cmd" in
  snapshots) op=snapshots ;;
  ls)
    snapid=\${pos[0]:-}
    if [ "$json" = 1 ]; then
      case "\${pos[1]:-}" in /ctl/work/staging) op=ls-staging ;; /src/vault) op=ls-vault ;; *) op=ls-other ;; esac
    else op=ls-stack; fi ;;
  restore)
    snapid=\${pos[0]%%:*}; sub=\${pos[0]#*:}
    case "$sub" in
      /ctl/work/staging)
        op=restore-staging
        for inc in "\${includes[@]}"; do case "$inc" in /mongo-*) op=restore-mongo ;; esac; done ;;
      /src/vault) op=restore-vault ;;
      *) op=restore-other ;;
    esac ;;
esac
if [ -n "\${STUB_FAIL:-}" ]; then
  case "$op" in "\${STUB_FAIL_ON:-snapshots}"*)
    case "$STUB_FAIL" in
      auth) echo "Fatal: unable to open repository: couldn't fetch token: invalid_grant: Token has been expired or revoked." >&2; exit 1 ;;
      net) echo "Fatal: dial tcp: lookup www.googleapis.com: no such host" >&2; exit 1 ;;
      rate) echo "Fatal: googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded" >&2; exit 1 ;;
      pw) echo "Fatal: wrong password or no key found" >&2; exit 12 ;;
      norepo) echo "Fatal: repository does not exist: unable to open config file" >&2; exit 10 ;;
      integrity) echo "Fatal: ciphertext verification failed" >&2; exit 1 ;;
      missing) echo "Fatal: path \${sub#/}: not found" >&2; exit 1 ;;
      odd) echo "Fatal: something unexpected happened" >&2; exit 1 ;;
      hold) hold ;;
    esac ;;
  esac
fi
if [ -n "$snapid" ] && [ "$snapid" != "${DRILL_SNAP}" ]; then echo "Fatal: no matching ID found for prefix \\"$snapid\\"" >&2; exit 1; fi
emit() { jq -nc --arg t "$1" --arg p "$2" --argjson s "$3" '{message_type:"node",struct_type:"node",type:$t,path:$p,size:$s}'; }
case "$op" in
  snapshots)
    if [ "\${STUB_SNAP:-}" = empty ]; then echo '[]'; exit 0; fi
    echo '[{"id":"${DRILL_SNAP}","time":"2026-10-05T01:05:11.987654321+02:00","hostname":"glucohost-backup","tags":["daily"]},{"id":"${DRILL_SNAP_OLD}","time":"2026-10-01T01:05:00.123456789+02:00","hostname":"glucohost-backup","tags":["daily"]}]'
    exit 0 ;;
  ls-staging)
    echo '{"message_type":"snapshot","struct_type":"snapshot","id":"${DRILL_SNAP}"}'
    emit dir /ctl/work/staging/config 0
    [ "\${STUB_LS:-}" = nodump ] || emit file /ctl/work/staging/postgres.dump "\${STUB_DUMP_BYTES:-1048576}"
    emit file /ctl/work/staging/pg_row_counts.tsv 40
    emit file /ctl/work/staging/config/deploy-staging/.env.staging 300
    emit file /ctl/work/staging/config/deploy-staging/.env.testmode 20
    if [ "\${STUB_LS:-}" != noarchive ]; then
      while IFS= read -r db; do [ -n "$db" ] && emit file "/ctl/work/staging/mongo-$db.archive" "\${STUB_ARCHIVE_BYTES:-2097152}"; done < "$STUB_STATE/archives.txt"
    fi
    exit 0 ;;
  ls-vault)
    echo '{"message_type":"snapshot","struct_type":"snapshot","id":"${DRILL_SNAP}"}'
    emit file /src/vault/keys/k.key 10
    emit file /src/vault/apk/app.apk 900000000
    exit 0 ;;
  ls-stack)
    [ "\${STUB_LS_STACK:-}" = none ] || echo "/src/gh/backend/deploy/staging/docker-compose.yml"
    exit 0 ;;
  restore-staging)
    mkdir -p "$target"
    for inc in "\${includes[@]}"; do
      case "$inc" in
        /postgres.dump) [ "\${STUB_NODUMP:-}" = 1 ] || printf 'PGDMP' > "$target/postgres.dump" ;;
        /pg_row_counts.tsv) cp "$STUB_STATE/pg_row_counts.tsv" "$target/pg_row_counts.tsv" ;;
        /config)
          mkdir -p "$target/config/deploy-staging"
          cp "$STUB_STATE/env.staging" "$target/config/deploy-staging/.env.staging"
          [ "\${STUB_NOTESTMODE:-}" = 1 ] || cp "$STUB_STATE/env.testmode" "$target/config/deploy-staging/.env.testmode" ;;
      esac
    done
    exit 0 ;;
  restore-mongo)
    mkdir -p "$target"
    for inc in "\${includes[@]}"; do case "$inc" in /mongo-*.archive) printf 'arch' > "$target$inc" ;; esac; done
    exit 0 ;;
  restore-vault)
    mkdir -p "$target/keys"; printf 'key' > "$target/keys/k.key"
    skip=0; for e in "\${excludes[@]}"; do [ "$e" = '*.apk' ] && skip=1; done
    if [ "$skip" = 0 ]; then mkdir -p "$target/apk"; printf 'apk' > "$target/apk/app.apk"; fi
    exit 0 ;;
esac
exit 0
`);
  // psql of the throw-away Postgres: answers the four queries of the drill from fixture files. The SQL text is never echoed.
  writeExec(join(dir, 'psql'), `#!/bin/bash
${guard()}
sql=""; prev=""
for a in "$@"; do
  if [ "$prev" = "-c" ]; then sql=$a; fi
  prev=$a
done
[ -n "$sql" ] || sql=$(cat)
case "$sql" in
  *pg_tables*)
    [ "\${STUB_PSQL_FAIL:-}" = counts ] && exit 1
    cat "$STUB_STATE/restored_counts" ;;
  *"FROM instances WHERE status"*)
    [ "\${STUB_PSQL_FAIL:-}" = candidates ] && exit 1
    cat "$STUB_STATE/instances.tsv" ;;
  *accounts.totp*)
    cat "$STUB_STATE/secrets.totp.jsonl" ;;
  *instances.mongo_password*|*instances.api_secret*)
    kind=instances.api_secret
    case "$sql" in *instances.mongo_password*) kind=instances.mongo_password ;; esac
    id=$(grep -oE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' <<< "$sql" | head -n 1)
    echo "$id" >> "$STUB_STATE/psql.secret-ids"
    jq -c --arg id "$id" --arg k "$kind" 'select(.id == $id and .k == $k)' "$STUB_STATE/secrets.instances.jsonl" ;;
esac
exit 0
`);
  writeExec(join(dir, 'pg_ctl'), `#!/bin/bash
${guard()}
act=""
for a in "$@"; do case "$a" in start|stop) act=$a ;; esac; done
case "$act" in
  start) [ "\${STUB_PGCTL_FAIL:-}" = 1 ] && exit 1; echo up > "$STUB_STATE/pg.running" ;;
  stop) rm -f "$STUB_STATE/pg.running" ;;
esac
exit 0
`);
  writeExec(join(dir, 'pg_restore'), `#!/bin/bash
${guard()}
if [ "\${STUB_PGRESTORE_FAIL:-}" = 1 ]; then echo "pg_restore: error: could not execute query" >&2; exit 1; fi
exit 0
`);
  // mongod stays a bash process named mongod (not an exec'd sleep): the drill's own cleanup, and its leftover kill after a hard kill, look at it by name.
  writeExec(join(dir, 'mongod'), `#!/bin/bash
${guard()}
case " $* " in *" --version "*) echo "db version v7.0.43"; exit 0 ;; esac
echo $$ > "$STUB_STATE/mongod.pid"
[ "\${STUB_MONGOD_FAIL:-}" = 1 ] && exit 1
for _ in $(seq 1 600); do sleep 0.2; done
`);
  writeExec(join(dir, 'mongorestore'), `#!/bin/bash
${guard()}
for a in "$@"; do
  case "$a" in --archive=*) [ -f "\${a#--archive=}" ] || { echo "no archive" >&2; exit 1; } ;; esac
done
if [ "\${STUB_MONGORESTORE_FAIL:-}" = 1 ]; then echo "mongorestore: error" >&2; exit 1; fi
exit 0
`);
  // mongosh: --eval is the readiness ping; --file is the query of the drill (its text is kept for the test; it prints counters only).
  // STUB_ENTRIES: number of entries (default 10) | fail | bad (right count, wrong shape); STUB_ENTRIES_SEQ: per attempt, e.g. 0,7.
  writeExec(join(dir, 'mongosh'), `#!/bin/bash
${guard()}
${HOLD}
case " $* " in
  *" --eval "*)
    # readiness ping: answers only while the stub mongod of this run is alive (a mongod that died at start must not look ready)
    pid=$(cat "$STUB_STATE/mongod.pid" 2>/dev/null)
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then echo 1; fi
    exit 0 ;;
esac
file=""; prev=""
for a in "$@"; do
  if [ "$prev" = "--file" ]; then file=$a; fi
  prev=$a
done
[ -z "$file" ] || cp "$file" "$STUB_STATE/q.js"
[ "\${STUB_HOLD:-}" = mongosh ] && hold
[ "\${STUB_ENTRIES:-}" = fail ] && exit 1
n=\${STUB_ENTRIES:-10}; shape=true
if [ -n "\${STUB_ENTRIES_SEQ:-}" ]; then
  c=$(cat "$STUB_STATE/entries.count" 2>/dev/null || echo 0)
  IFS=, read -r -a seq <<< "$STUB_ENTRIES_SEQ"
  idx=$c; [ "$idx" -lt "\${#seq[@]}" ] || idx=$((\${#seq[@]} - 1))
  n=\${seq[$idx]}
  echo $((c + 1)) > "$STUB_STATE/entries.count"
fi
[ "$n" = bad ] && { n=10; shape=false; }
jq -nc --argjson n "$n" --argjson s "$shape" '{n:$n,shape_ok:$s}'
exit 0
`);
}

/** `.env.staging` of the restored configuration with the given ENCRYPTION_KEY (the other keys are the ones the drill requires). */
export const drillEnvStaging = (key: string) => ['ENCRYPTION_KEY=' + key, 'POSTGRES_PASSWORD=pgpw-test-marker', 'MONGO_INITDB_ROOT_PASSWORD=mongopw-test-marker', 'REDIS_PASSWORD=redispw-test-marker', ''].join('\n');

/** Layout of a drill container: see the header of this file. `L.stubState` holds the fixture files the stubs answer from. */
export function drillLayout(): DrillLayout {
  const base = layout();
  // the drill container gets nothing but these (the other secrets of the backup container are not mounted there)
  for (const f of ['restic.pass', 'pgpass', 'mongo.pass', 'pg.env', 'mongo.env']) rmSync(join(base.secrets, f));
  writeFileSync(join(base.secrets, 'restic.drill.pass'), `${CANARY}\n`, { mode: 0o600 });
  const drill = join(base.root, 'drill');
  mkdirSync(drill);
  writeDrillStubs(base.stubs);

  const keyB64 = generateKeyB64();
  const box = new SecretBox(keyB64);
  const admins = [randomUUID(), randomUUID()];
  const instances = (
    [['ns_testkid_one', true], ['ns_testkid_two', true], ['ns_testkid_three', false]] as const
  ).map(([db, archive]) => {
    const id = randomUUID();
    return { id, db, ref: refOf(id), archive };
  });
  const s = base.stubState;
  // running instances as the SQL of the drill returns them, plus two rows the drill has to skip (bad id, bad database name)
  writeFileSync(join(s, 'instances.tsv'), [...instances.map((i) => `${i.id}\t${i.db}`), 'not-a-uuid\tns_testkid_bad', `${randomUUID()}\tbad-name`, ''].join('\n'));
  writeFileSync(join(s, 'archives.txt'), instances.filter((i) => i.archive).map((i) => `${i.db}\n`).join(''));
  writeFileSync(join(s, 'pg_row_counts.tsv'), DRILL_PG_COUNTS);
  writeFileSync(join(s, 'restored_counts'), DRILL_PG_COUNTS);
  writeFileSync(join(s, 'env.staging'), drillEnvStaging(keyB64));
  writeFileSync(join(s, 'env.testmode'), 'TESTMODE=1\n');
  const line = (k: string, id: string, plain: string) => JSON.stringify({ k, id, blob: box.encrypt(plain, `${k}:${id}`) });
  writeFileSync(join(s, 'secrets.totp.jsonl'), admins.map((id) => line('accounts.totp', id, DRILL_PLAIN.totp)).join('\n') + '\n');
  writeFileSync(
    join(s, 'secrets.instances.jsonl'),
    instances.flatMap((i) => [line('instances.mongo_password', i.id, DRILL_PLAIN.mongo), line('instances.api_secret', i.id, DRILL_PLAIN.api)]).join('\n') + '\n',
  );
  return { ...base, drill, keyB64, admins, instances };
}

/** Environment of the drill container as the compose file would give it (all paths in the throw-away layout). `extra` wins. */
export function drillExtra(L: DrillLayout, extra: Record<string, string> = {}): Record<string, string> {
  const pass = join(L.secrets, 'restic.drill.pass');
  return {
    PATH: `${L.stubs}:${dirname(process.execPath)}:${process.env.PATH ?? ''}`,
    RESTIC_PASSWORD_FILE: pass,
    STUB_PASSFILE: pass,
    STUB_REPO: extra.REPO_B ?? 'rclone:gdrive:glucohost-restic',
    DRILL_ROOT: L.drill,
    DRILL_FORBID_DIR: join(L.root, 'no-backup-disk'),
    DRILL_FS_CHECK: '0',
    DRILL_MEM_AVAILABLE_MB: '4000',
    DRILL_PASSWORD_SOURCE: 'separate',
    // paths INSIDE the snapshot (the drill container has neither directory)
    SRC_GH: '/src/gh',
    SRC_VAULT: '/src/vault',
    ...extra,
  };
}

export function runDrill(L: DrillLayout, args: string[] = [], extra: Record<string, string> = {}, timeout = 60_000) {
  return run(L, 'restore-drill-local.sh', args, drillExtra(L, extra), timeout);
}

export interface DrillExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export interface DrillProc {
  child: ChildProcess;
  done: Promise<DrillExit>;
  /** SIGKILL for the whole process group (tests must never leave a stub behind). */
  killGroup: () => void;
}

/** Starts the drill in its own process group and returns at once (for the tests that signal it or run a second one next to it). */
export function spawnDrill(L: DrillLayout, args: string[] = [], extra: Record<string, string> = {}): DrillProc {
  const child = spawn('bash', [join(SCRIPTS, 'restore-drill-local.sh'), ...args], {
    env: envOf(L, drillExtra(L, extra)),
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
  child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
  const done = new Promise<DrillExit>((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  const killGroup = () => {
    try { process.kill(-(child.pid as number), 'SIGKILL'); } catch { /* the group is gone */ }
  };
  return { child, done, killGroup };
}

export async function waitFor(what: string, ok: () => boolean, ms = 15_000): Promise<void> {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/** pid written by a stub (inner.pid, mongod.pid) or null. */
export function stubPid(L: Layout, name: string): number | null {
  const p = join(L.stubState, name);
  if (!existsSync(p)) return null;
  const n = Number.parseInt(readFileSync(p, 'utf8').trim(), 10);
  return Number.isInteger(n) && n > 1 ? n : null;
}

/** The process exists and has not died yet: a zombie (died, not reaped by its new parent) does not count. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return true;
  }
}

export interface DrillRecord {
  started_utc: string;
  finished_utc: string;
  outcome: string;
  failure_class: string | null;
  duration_s: number;
  source: string;
  password_source: string;
}

export interface DrillManifest {
  last_restore_test: null | (DrillRecord & {
    status: string;
    time_utc: string;
    message: string;
    snapshot_id: string | null;
    snapshot_time_utc: string | null;
    instance_ref: string | null;
    checks: Record<string, unknown>;
  });
  drills: DrillRecord[];
  components: Record<string, { status: string; last_ok_utc: string | null; detail: string | null }>;
}

export const drillManifest = (L: Layout) => readManifest<DrillManifest>(L);

/** Starts from the manifest `manifest_init` makes and puts the top-level keys of `patch` on top (for tests that start from an existing result). */
export function seedManifest(L: Layout, patch: Record<string, unknown>) {
  const init = sourceCommon(L, 'manifest_init');
  if (init.status !== 0) throw new Error(`manifest_init failed: ${init.stderr}`);
  writeFileSync(join(L.ctl, 'state', 'manifest.json'), `${JSON.stringify({ ...readManifest(L), ...patch })}\n`);
}

/** Lines of the stub log that are restic calls (they all start with `-r <repository>`). */
export function resticCalls(L: Layout): string[] {
  return stubLog(L).split('\n').filter((l) => l.startsWith('-r '));
}

/** Operation word of a logged restic call: snapshots | ls | restore. */
export const resticOp = (line: string) => / (snapshots|ls|restore) /.exec(`${line} `)?.[1] ?? '';

/** The drill protocol: no secret in env or argv of any tool, restic only with --no-lock, only the off-device repository and only the drill password file. */
export function assertDrillProtocol(L: Layout, where = 'drill') {
  const log = stubLog(L);
  for (const marker of ['ENV_LEAK', 'ARG_LEAK', 'NOLOCK_MISSING', 'WRONG_REPO', 'WRONG_PASSFILE']) expect(log, `${where}: ${marker}`).not.toContain(marker);
  expect(log, where).not.toContain('restic.pass');
}

/** Nothing the drill must keep secret (keys, plain values of the samples, instance ids, database names) is in `text`. */
export function assertNoDrillSecrets(L: DrillLayout, text: string, where: string) {
  assertNoSecrets(text, where);
  expect(text, `${where}: key`).not.toContain(L.keyB64);
  for (const v of Object.values(DRILL_PLAIN)) expect(text, `${where}: plain value`).not.toContain(v);
  for (const i of L.instances) {
    expect(text, `${where}: instance id`).not.toContain(i.id);
    expect(text, `${where}: database name`).not.toContain(i.db);
  }
  expect(text, `${where}: database name`).not.toContain('testkid');
  for (const id of L.admins) expect(text, `${where}: account id`).not.toContain(id);
}
