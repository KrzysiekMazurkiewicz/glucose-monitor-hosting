import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  googleDriveNotConfigured,
  isHostBackupStale,
  mapBackup,
  mapLastRequest,
  mapLastRun,
  readHostManifest,
} from '../../src/backup/host-manifest.js';

const SCRIPTS = fileURLToPath(new URL('../../ops/backup/container/scripts/', import.meta.url));
const CONTAINER = fileURLToPath(new URL('../../ops/backup/container/', import.meta.url));
const CANARY = 'GHBK_CANARY_7f3e9a1c';
const SNAP_A = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SNAP_B = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
// .env.staging z kompletem kluczy potrzebnych do odtworzenia (wartości to znaczniki, które nigdy nie mogą trafić do wyjścia ani manifestu).
const ENV_STAGING_OK = [
  'MAIL_FROM=backup@example.test',
  'ENCRYPTION_KEY=local-test-marker',
  'POSTGRES_PASSWORD=pgpw-test-marker',
  'MONGO_INITDB_ROOT_PASSWORD=mongopw-test-marker',
  'REDIS_PASSWORD=redispw-test-marker',
  '',
].join('\n');

function writeExec(path: string, body: string) {
  writeFileSync(path, body, { mode: 0o755 });
}

function guard() {
  return `canary=$(cat "\${STUB_CANARY_FILE:?}")
if [ -n "\${RESTIC_PASSWORD:-}\${PGPASSWORD:-}" ]; then echo ENV_LEAK >> "\${STUB_LOG:?}"; fi
if printf '%s' "$*" | grep -F -q -- "$canary"; then echo ARG_LEAK >> "\${STUB_LOG:?}"; fi
printf '%s\\n' "$*" >> "\${STUB_LOG:?}"
`;
}

function writeStubs(dir: string) {
  writeExec(join(dir, 'restic'), `#!/bin/bash
${guard()}
cmd=""
prev=""
repo=""
target=""
tags=()
forget_id=""
for a in "$@"; do
  case "$a" in
    snapshots|backup|forget|prune|cat|init|copy|check|restore|version|ls) cmd=$a ;;
  esac
  if [ "$prev" = "-r" ]; then repo=$a; fi
  if [ "$prev" = "--target" ]; then target=$a; fi
  if [ "$prev" = "--tag" ]; then tags+=("$a"); fi
  if [[ "$a" =~ ^[0-9a-fA-F]{64}$ ]]; then forget_id=$a; fi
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
    jq --arg nid "${SNAP_B}" 'map(.original = .id | .id = $nid | .short_id = ($nid[0:8]))' "$STUB_STATE/snap-a.json" > "$STUB_STATE/snap-b.json"
    exit 0 ;;
  snapshots)
    if [[ "$repo" == rclone:* ]]; then f="$STUB_STATE/snap-b.json"; else f="$STUB_STATE/snap-a.json"; fi
    if [ -f "$f" ]; then cat "$f"; else echo '[]'; fi
    exit 0 ;;
  forget)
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
exit 0
`);
}

interface Layout {
  root: string;
  ctl: string;
  disk: string;
  secrets: string;
  src: string;
  vault: string;
  stubs: string;
  stubState: string;
}

function layout(): Layout {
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

function envOf(L: Layout, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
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
  };
}

function run(L: Layout, script: string, args: string[] = [], extra: Record<string, string> = {}, timeout?: number) {
  return spawnSync('bash', [join(SCRIPTS, script), ...args], {
    env: envOf(L, extra),
    encoding: 'utf8',
    timeout,
  });
}

function linkBins(dir: string, names: string[]) {
  mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const found = spawnSync('bash', ['-lc', `command -v ${name}`], { encoding: 'utf8' });
    const src = found.stdout.trim();
    if (found.status === 0 && src) symlinkSync(src, join(dir, name));
  }
}

function treeText(dir: string): string {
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

function assertNoSecrets(text: string, where: string) {
  expect(text, where).not.toContain(CANARY);
  expect(text, where).not.toContain('local-test-marker');
  expect(text, where).not.toContain('pgpw-test-marker');
  expect(text, where).not.toContain('mongopw-test-marker');
  expect(text, where).not.toContain('redispw-test-marker');
  expect(text, where).not.toContain('rclone-token-marker');
  expect(text, where).not.toContain('ENV_LEAK');
  expect(text, where).not.toContain('ARG_LEAK');
}

describe('kontener backupu: backup.sh i manifest panelu', () => {
  it('sukces, błąd (nie „aktualna”), powrót, ostatniej kopii nie usuwa, bez sekretów w wyjściu', async () => {
    const L = layout();
    try {
      const ok = run(L, 'backup.sh', ['scheduled']);
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      const manifestPath = join(L.ctl, 'state', 'manifest.json');
      const m = await readHostManifest(manifestPath);
      expect(m.backups).toHaveLength(1);
      expect(m.backups[0]?.id).toBe(SNAP_A.slice(0, 8));
      expect(m.backups[0]?.sha256).toBe(SNAP_A);
      expect(m.backups[0]?.time_utc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      expect(m.last_run?.kind).toBe(m.backups[0]?.kind);
      expect(['daily', 'weekly', 'monthly']).toContain(m.last_run?.kind);
      expect(m.last_run?.status).toBe('ok');
      expect(m.storage).toMatchObject({ external_disk: 'ok', google_drive: 'ok' });
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        components: Record<string, { status: string; last_ok_utc: string | null; detail: string | null }>;
      };
      for (const code of ['postgres', 'mongo', 'config', 'local_disk', 'google_drive']) {
        expect(raw.components[code]?.status, code).toBe('ok');
        expect(raw.components[code]?.last_ok_utc, code).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
      expect(raw.components.restore_test).toEqual({ status: 'never_run', last_ok_utc: null, detail: null });
      expect(JSON.stringify(raw.components)).not.toContain(CANARY);
      const panel = mapBackup(m.backups[0]!, googleDriveNotConfigured(m));
      expect(panel.status).toBe('ok');
      expect(panel.targets.map((t) => t.status)).toEqual(['ok', 'ok']);
      expect(isHostBackupStale(m, new Date())).toBe(false);
      expect(mapLastRun(m.last_run)?.status).toBe('ok');
      const health = run(L, 'healthcheck.sh');
      expect(health.status, health.stderr).toBe(0);

      const aged = new Date(Date.now() - 27 * 60 * 60 * 1000);
      utimesSync(manifestPath, aged, aged);
      expect(run(L, 'healthcheck.sh').status).not.toBe(0);
      const fresh = new Date();
      utimesSync(manifestPath, fresh, fresh);
      expect(run(L, 'healthcheck.sh').status).toBe(0);

      writeFileSync(join(L.stubState, 'fail-backup'), '1');
      const bad = run(L, 'backup.sh', ['manual']);
      expect(bad.status, `${bad.stdout}\n${bad.stderr}`).not.toBe(0);
      const failed = await readHostManifest(manifestPath);
      expect(failed.last_run?.status).toBe('error');
      expect(failed.last_run?.kind).toBe('manual');
      expect(failed.generated_at).toBeNull();
      expect(failed.backups).toHaveLength(1);
      expect(failed.backups[0]?.targets.external_disk).toBe('ok');
      expect(isHostBackupStale(failed, new Date())).toBe(true);
      expect(mapLastRun(failed.last_run)?.status).toBe('error');
      expect(run(L, 'healthcheck.sh').status).not.toBe(0);

      rmSync(join(L.stubState, 'fail-backup'));
      writeFileSync(join(L.ctl, 'requests', 'run-now.json'), '{}\n');
      const again = run(L, 'requests.sh');
      expect(again.status, `${again.stdout}\n${again.stderr}`).toBe(0);
      const recovered = await readHostManifest(manifestPath);
      expect(mapLastRequest(recovered.last_request)?.status).toBe('ok');
      expect(mapLastRequest(recovered.last_request)?.type).toBe('run_now');
      expect(recovered.last_run?.status).toBe('ok');
      expect(isHostBackupStale(recovered, new Date())).toBe(false);
      expect(existsSync(join(L.ctl, 'requests', 'run-now.json'))).toBe(false);

      const only = SNAP_A;
      writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify([{
        id: only, short_id: only.slice(0, 8), time: '2026-10-04T01:00:00.123456789+00:00',
        tags: ['daily'], summary: { total_bytes_processed: 10 },
      }]));
      writeFileSync(join(L.ctl, 'requests', `delete-${only.slice(0, 8)}.json`), '{}\n');
      const denied = run(L, 'requests.sh');
      expect(denied.status, denied.stderr).toBe(0);
      const afterDeny = await readHostManifest(manifestPath);
      expect(mapLastRequest(afterDeny.last_request)).toMatchObject({ type: 'delete', status: 'rejected' });
      expect(readFileSync(join(L.stubState, 'log'), 'utf8')).not.toMatch(new RegExp(`forget ${only}`));

      const second = SNAP_B;
      writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify([
        { id: only, short_id: only.slice(0, 8), time: '2026-10-04T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 10 } },
        { id: second, short_id: second.slice(0, 8), time: '2026-10-03T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 11 } },
      ]));
      writeFileSync(join(L.ctl, 'requests', `delete-${second.slice(0, 8)}.json`), '{}\n');
      const removed = run(L, 'requests.sh');
      expect(removed.status, `${removed.stdout}\n${removed.stderr}`).toBe(0);
      const afterDelete = await readHostManifest(manifestPath);
      expect(mapLastRequest(afterDelete.last_request)).toMatchObject({ type: 'delete', status: 'ok', id: second.slice(0, 8) });
      const left = JSON.parse(readFileSync(join(L.stubState, 'snap-a.json'), 'utf8')) as { id: string }[];
      expect(left.map((s) => s.id)).toEqual([only]);

      const blob = [
        ok.stdout, ok.stderr, bad.stdout, bad.stderr, again.stdout, again.stderr,
        denied.stdout, denied.stderr, removed.stdout, removed.stderr,
        treeText(join(L.ctl, 'state')),
        existsSync(join(L.stubState, 'log')) ? readFileSync(join(L.stubState, 'log'), 'utf8') : '',
      ].join('\n');
      assertNoSecrets(blob, 'wyjście skryptów i state/');
      expect(existsSync(join(L.ctl, 'private', 'list-ns.js'))).toBe(false);
      expect(existsSync(join(L.ctl, 'private', 'mongo.yml'))).toBe(false);
      expect(existsSync(join(L.ctl, 'work', 'staging'))).toBe(false);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('pierwsza kopia od razu błędem też jest awarią, nie aktualną', async () => {
    const L = layout();
    try {
      writeFileSync(join(L.stubState, 'fail-backup'), '1');
      const bad = run(L, 'backup.sh', ['scheduled']);
      expect(bad.status).not.toBe(0);
      const m = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
      expect(m.backups).toEqual([]);
      expect(m.generated_at).toBeNull();
      expect(m.last_run?.status).toBe('error');
      expect(isHostBackupStale(m, new Date())).toBe(true);
      assertNoSecrets(`${bad.stdout}\n${bad.stderr}\n${treeText(join(L.ctl, 'state'))}`, 'błąd bez historii');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: pliki Mongo dla mongosh i mongodump', () => {
  it('zapisuje surowy JS z listDatabases i YAML z uri, nie zacytowany string JSON', () => {
    const L = layout();
    try {
      const jsPath = join(L.stubState, 'list-ns.js');
      const ymlPath = join(L.stubState, 'mongo.yml');
      const probe = spawnSync('bash', ['-c', `
        set -euo pipefail
        . "$1"
        load_env
        write_mongo_list_js "$2"
        write_mongo_tools_config "$3"
      `, 'probe', join(SCRIPTS, 'common.sh'), jsPath, ymlPath], {
        env: envOf(L),
        encoding: 'utf8',
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      const js = readFileSync(jsPath, 'utf8').replaceAll(CANARY, '***');
      const yml = readFileSync(ymlPath, 'utf8').replaceAll(CANARY, '***');
      expect(js.startsWith('"')).toBe(false);
      expect(yml.startsWith('"')).toBe(false);
      expect(js).toBe(
        'const m = new Mongo("mongodb://mongoadmin:***@mongo:27017/?authSource=admin");\n'
        + 'const res = m.getDB("admin").adminCommand({listDatabases:1, nameOnly:true});\n'
        + 'const names = (res.databases || []).map(function(d){ return d.name; }).filter(function(n){ return /^ns_[A-Za-z0-9_]+$/.test(n); });\n'
        + 'print(names.join("\\n"));\n\n',
      );
      expect(yml).toBe('uri: "mongodb://mongoadmin:***@mongo:27017/?authSource=admin"\n');
      expect(`${probe.stdout}\n${probe.stderr}`).not.toContain(CANARY);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: status elementów', () => {
  it('bez rclone.conf Google Drive jest disabled, a nieudany mongo nie udaje sukcesu', () => {
    const L = layout();
    try {
      rmSync(join(L.secrets, 'rclone.conf'));
      const offsite = run(L, 'backup.sh', ['scheduled']);
      expect(offsite.status, `${offsite.stdout}\n${offsite.stderr}`).toBe(0);
      const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        components: Record<string, { status: string; detail: string | null }>;
      };
      expect(raw.components.google_drive).toMatchObject({ status: 'disabled', detail: 'brak rclone.conf' });
      expect(raw.components.postgres.status).toBe('ok');
      expect(raw.components.restore_test.status).toBe('never_run');
      assertNoSecrets(`${offsite.stdout}\n${offsite.stderr}\n${JSON.stringify(raw.components)}`, 'disabled drive');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('pusty mongosh zostawia mongo error, a postgres nie jest ok', () => {
    const L = layout();
    try {
      writeFileSync(join(L.stubState, 'fail-mongo'), '1');
      const bad = run(L, 'backup.sh', ['manual']);
      expect(bad.status, `${bad.stdout}\n${bad.stderr}`).not.toBe(0);
      const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        components: Record<string, { status: string }>;
      };
      expect(raw.components.mongo.status).toBe('error');
      expect(raw.components.postgres.status).toBe('never_run');
      expect(raw.components.local_disk.status).toBe('never_run');
      expect(raw.components.config.status).toBe('never_run');
      expect(raw.components.restore_test.status).toBe('never_run');
      expect(raw.components.google_drive.status).not.toBe('ok');
      assertNoSecrets(`${bad.stdout}\n${bad.stderr}\n${JSON.stringify(raw)}`, 'mongo error');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('restore-test bez snapshotu zapisuje last_integrity_check=error i nie rusza restore_test', () => {
    const L = layout();
    try {
      const probe = run(L, 'restore-test.sh');
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).not.toBe(0);
      const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        last_integrity_check: { status: string };
        last_restore_test: unknown;
        components: { restore_test: { status: string; last_ok_utc: string | null; detail: string | null } };
      };
      expect(raw.last_integrity_check.status).toBe('error');
      expect(raw.last_restore_test).toBeNull();
      expect(raw.components.restore_test).toEqual({ status: 'never_run', last_ok_utc: null, detail: null });
      assertNoSecrets(`${probe.stdout}\n${probe.stderr}\n${JSON.stringify(raw.components)}`, 'restore-test');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: repo bez sekretów i bez ścieżek QNAP', () => {
  it('nie ma katalogu secrets, a szablony leżą w secrets.example i nie są ignorowane', () => {
    const chunks: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) {
          expect(name, p).not.toBe('secrets');
          walk(p);
        } else chunks.push(readFileSync(p, 'utf8'));
      }
    };
    walk(CONTAINER);
    expect(existsSync(join(CONTAINER, 'secrets'))).toBe(false);
    expect(existsSync(join(CONTAINER, 'secrets.example'))).toBe(true);
    const src = chunks.join('\n');
    expect(src).not.toContain(CANARY);
    expect(src).not.toMatch(/(^|\n)\s*(export\s+)?RESTIC_PASSWORD=/);
    expect(src).not.toMatch(/(^|\n)\s*(export\s+)?PGPASSWORD=/);
    expect(src).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
    expect(src).not.toMatch(/\/share\/(CACHEDEV|external)/);
    expect(src).not.toMatch(/DEV330/);
    const example = readFileSync(join(CONTAINER, 'secrets.example/rclone.conf.example'), 'utf8');
    expect(example).toMatch(/token =\s*$/m);
    expect(example).toMatch(/client_secret =\s*$/m);

    const repo = fileURLToPath(new URL('../../..', import.meta.url));
    for (const secret of ['secrets/restic.pass', 'secrets/pgpass', 'secrets/mongo.pass']) {
      const ignore = spawnSync('git', ['check-ignore', '-q', '--', `backend/ops/backup/container/${secret}`], {
        cwd: repo,
        encoding: 'utf8',
      });
      expect(ignore.status, secret).toBe(0);
    }
    for (const example of [
      'secrets.example/rclone.conf.example',
      'secrets.example/pgpass.example',
      'secrets.example/mongo.pass.example',
      'secrets.example/pg.env.example',
      'secrets.example/mongo.env.example',
    ]) {
      const keep = spawnSync('git', ['check-ignore', '-q', '--', `backend/ops/backup/container/${example}`], {
        cwd: repo,
        encoding: 'utf8',
      });
      expect(keep.status, example).not.toBe(0);
    }
  });
});

describe('kontener backupu: QA #70 — hasło, jq, przerwany flock', () => {
  it('mongo.pass z samą nową linią albo białymi znakami nie przechodzi bramki', async () => {
    for (const blank of ['\n', ' \t\n']) {
      const L = layout();
      try {
        writeFileSync(join(L.secrets, 'mongo.pass'), blank, { mode: 0o600 });
        const bad = run(L, 'backup.sh', ['scheduled']);
        expect(bad.status, `${JSON.stringify(blank)} ${bad.stdout}\n${bad.stderr}`).not.toBe(0);
        const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
          last_run?: { status?: string; stage?: string; error?: string };
        };
        expect(raw.last_run?.status).toBe('error');
        expect(raw.last_run?.stage).toBe('gate');
        expect(raw.last_run?.error).toBe('mongo_pass_empty');
      } finally {
        rmSync(L.root, { recursive: true, force: true });
      }
    }
  });

  it('przycina białe znaki hasła Mongo w pliku uri', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'mongo.pass'), `  ${CANARY}  \n`, { mode: 0o600 });
      const ymlPath = join(L.stubState, 'mongo.yml');
      const probe = spawnSync('bash', ['-c', `
        set -u
        . "$1"
        load_env
        write_mongo_tools_config "$2"
      `, 'probe', join(SCRIPTS, 'common.sh'), ymlPath], {
        env: envOf(L),
        encoding: 'utf8',
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).toBe(0);
      expect(readFileSync(ymlPath, 'utf8')).toBe(`uri: "mongodb://mongoadmin:${CANARY}@mongo:27017/?authSource=admin"\n`);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('bez jq write_mongo_tools_config i alarm.sh kończą się błędem i nie zostawiają pustego pliku', () => {
    const L = layout();
    const bin = join(L.root, 'nojq');
    try {
      linkBins(bin, ['mkdir', 'date', 'chmod', 'mktemp', 'mv', 'rm', 'cat', 'tr', 'sed', 'dirname', 'pwd']);
      const bash = spawnSync('bash', ['-lc', 'command -v bash'], { encoding: 'utf8' }).stdout.trim();
      const dest = join(L.stubState, 'mongo.yml');
      const probe = spawnSync(bash, ['-c', `
        set -u
        . "$1"
        load_env
        write_mongo_tools_config "$2"
      `, 'probe', join(SCRIPTS, 'common.sh'), dest], {
        env: { ...envOf(L), PATH: bin },
        encoding: 'utf8',
      });
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).not.toBe(0);
      expect(existsSync(dest)).toBe(false);
      expect(`${probe.stdout}\n${probe.stderr}`).toMatch(/brak programu: jq/);

      const alarm = spawnSync(bash, [join(SCRIPTS, 'alarm.sh')], {
        env: { ...envOf(L), PATH: bin },
        encoding: 'utf8',
      });
      expect(alarm.status, `${alarm.stdout}\n${alarm.stderr}`).not.toBe(0);
      expect(existsSync(join(L.ctl, 'state', 'manifest.json'))).toBe(false);
      const stateFiles = existsSync(join(L.ctl, 'state')) ? readdirSync(join(L.ctl, 'state')) : [];
      for (const name of stateFiles) {
        const p = join(L.ctl, 'state', name);
        if (statSync(p).isFile()) expect(statSync(p).size, name).toBeGreaterThan(0);
      }
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('przerwany backup nie zostawia flocka wnukowi: kolejny przebieg to błąd, alarm i puste work/', async () => {
    const L = layout();
    const grandchild = join(L.stubState, 'grandchild.pid');
    const staging = join(L.ctl, 'work', 'staging');
    try {
      writeFileSync(join(L.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
      writeFileSync(join(L.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
      const first = run(L, 'backup.sh', ['scheduled'], { STUB_ORPHAN_LOCK: '1', ALARM_DRY_RUN: '1' }, 15000);
      expect(existsSync(grandchild), `${first.stdout}\n${first.stderr}`).toBe(true);
      expect(existsSync(staging)).toBe(true);
      const mid = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as { last_run?: { status?: string } };
      expect(mid.last_run?.status).toBe('running');

      const second = run(L, 'backup.sh', ['scheduled'], { ALARM_DRY_RUN: '1' }, 15000);
      expect(second.status, `${second.stdout}\n${second.stderr}`).not.toBe(0);
      expect(`${second.stdout}\n${second.stderr}`).toMatch(/ALARM\[backup_interrupted\] dry-run/);
      const after = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        last_run?: { status?: string; error?: string };
      };
      expect(after.last_run?.status).toBe('error');
      expect(after.last_run?.error).toMatch(/przerwany/);
      expect(existsSync(staging)).toBe(false);
    } finally {
      if (existsSync(grandchild)) {
        const pid = Number(readFileSync(grandchild, 'utf8').trim());
        if (pid > 0) {
          try { process.kill(pid, 'SIGKILL'); } catch { /* już nie żyje */ }
        }
      }
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('gdy blokada jest naprawdę zajęta, przebieg kończy się kodem 0', () => {
    const L = layout();
    const lock = join(L.ctl, 'state', 'run.lock');
    const hold = spawn('flock', ['-n', lock, 'sleep', '8'], { stdio: 'ignore' });
    try {
      let held = false;
      for (let i = 0; i < 40 && !held; i++) {
        const probe = spawnSync('flock', ['-n', '-E', '86', lock, 'true']);
        held = probe.status === 86;
        if (!held) spawnSync('sleep', ['0.05']);
      }
      expect(held).toBe(true);
      const busy = run(L, 'backup.sh', ['scheduled'], {}, 10000);
      expect(busy.status, `${busy.stdout}\n${busy.stderr}`).toBe(0);
      expect(`${busy.stdout}\n${busy.stderr}`).toContain('inny job w toku');
    } finally {
      hold.kill('SIGKILL');
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

/** Wiersz wywołania `restic backup` z logu atrap (pełna linia poleceń). */
function backupCommandLine(L: Layout): string {
  const lines = readFileSync(join(L.stubState, 'log'), 'utf8').split('\n');
  return lines.find((l) => / backup --host /.test(l)) ?? '';
}

describe('kontener backupu: kopia całego środowiska', () => {
  it('snapshot obejmuje zrzuty, vault, cały katalog stosu i dodatkowe katalogi; wykluczenia stosu są zakotwiczone w stosie', () => {
    const L = layout();
    try {
      const extra = join(L.root, 'extra');
      mkdirSync(join(extra, 'npm'), { recursive: true });
      writeFileSync(join(extra, 'npm', 'database.sqlite'), 'npm-data');
      const ok = run(L, 'backup.sh', ['scheduled'], { SRC_EXTRA: extra });
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      const line = backupCommandLine(L);
      expect(line).not.toBe('');
      const work = join(L.ctl, 'work', 'staging');
      expect(line.endsWith(` -q ${work} ${L.vault} ${L.src} ${join(extra, 'npm')}`), line).toBe(true);
      for (const pat of ['node_modules', '.git', 'dist', 'coverage', 'backups', 'host-backup', 'backup-ctl', 'secrets', '*.log', 'web.step*']) {
        expect(line, pat).toContain(`--exclude ${L.src}/**/${pat}`);
      }
      // wykluczenia ogólne nie mogą dotykać zrzutów ani vaultu (np. katalogu o nazwie secrets albo dist w vaulcie)
      expect(line).not.toMatch(/--exclude (node_modules|secrets|\.git|dist|backups|host-backup|backup-ctl)( |$)/);
      expect(line).toContain('--exclude-if-present .glucobackup-marker');
      expect(line).toContain('--host glucohost-backup');
      assertNoSecrets(`${ok.stdout}\n${ok.stderr}`, 'pełne środowisko');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('bez dodatkowych katalogów źródłami są zrzuty, vault i stos; BACKUP_STACK_TREE=0 pomija stos', () => {
    const A = layout();
    const B = layout();
    try {
      const withStack = run(A, 'backup.sh', ['scheduled']);
      expect(withStack.status, `${withStack.stdout}\n${withStack.stderr}`).toBe(0);
      expect(backupCommandLine(A).endsWith(` -q ${join(A.ctl, 'work', 'staging')} ${A.vault} ${A.src}`)).toBe(true);

      const noStack = run(B, 'backup.sh', ['scheduled'], { BACKUP_STACK_TREE: '0' });
      expect(noStack.status, `${noStack.stdout}\n${noStack.stderr}`).toBe(0);
      const line = backupCommandLine(B);
      expect(line.endsWith(` -q ${join(B.ctl, 'work', 'staging')} ${B.vault}`), line).toBe(true);
      expect(line).not.toContain(`--exclude ${B.src}/**`);
    } finally {
      rmSync(A.root, { recursive: true, force: true });
      rmSync(B.root, { recursive: true, force: true });
    }
  });

  const manifestOf = (L: Layout) => JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
    components: Record<string, { status: string; detail: string | null }>;
    backups: unknown[];
    last_run: { status: string };
  };

  it('brak ENCRYPTION_KEY w .env: snapshot powstaje, ale config=error z nazwą klucza i bez żadnej wartości', () => {
    const L = layout();
    try {
      writeFileSync(join(L.src, 'backend/deploy/staging/.env.staging'), ENV_STAGING_OK.replace('ENCRYPTION_KEY=local-test-marker\n', ''));
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const raw = manifestOf(L);
      expect(raw.components.config.status).toBe('error');
      expect(raw.components.config.detail).toContain('ENCRYPTION_KEY');
      expect(raw.components.postgres.status).toBe('ok');
      expect(raw.backups).toHaveLength(1);
      expect(raw.last_run.status).toBe('ok');
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${JSON.stringify(raw)}`, 'brak klucza');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('ENCRYPTION_KEY w .env.testmode wystarcza (późniejszy plik wygrywa), config zostaje ok', () => {
    const L = layout();
    try {
      writeFileSync(join(L.src, 'backend/deploy/staging/.env.staging'), ENV_STAGING_OK.replace('ENCRYPTION_KEY=local-test-marker\n', ''));
      writeFileSync(join(L.src, 'backend/deploy/staging/.env.testmode'), 'TESTMODE=1\nENCRYPTION_KEY=local-test-marker\n');
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(manifestOf(L).components.config.status).toBe('ok');
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'klucz w testmode');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('wzór z *.example (CHANGE_ME) i pusta wartość nie liczą się jako klucz; w manifeście tylko nazwy', () => {
    const L = layout();
    try {
      writeFileSync(
        join(L.src, 'backend/deploy/staging/.env.staging'),
        'ENCRYPTION_KEY=CHANGE_ME_NOW\nPOSTGRES_PASSWORD=\nMONGO_INITDB_ROOT_PASSWORD=mongopw-test-marker\nREDIS_PASSWORD=redispw-test-marker\n',
      );
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const raw = manifestOf(L);
      expect(raw.components.config.status).toBe('error');
      expect(raw.components.config.detail).toContain('ENCRYPTION_KEY');
      expect(raw.components.config.detail).toContain('POSTGRES_PASSWORD');
      expect(raw.components.config.detail).not.toContain('MONGO_INITDB_ROOT_PASSWORD');
      expect(JSON.stringify(raw)).not.toContain('CHANGE_ME');
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${JSON.stringify(raw)}`, 'wzór CHANGE_ME');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

function stubLog(L: Layout): string {
  const p = join(L.stubState, 'log');
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

describe('kontener backupu: restore.sh (odtwarzanie baz na nowym sprzęcie)', () => {
  it('secrets: pgpass i mongo.pass z odtworzonego .env, tryb 0600, haseł nie ma w wyjściu', () => {
    const L = layout();
    try {
      const out = join(L.root, 'new-secrets');
      const res = run(L, 'restore.sh', ['secrets', join(L.src, 'backend/deploy/staging/.env.staging'), out]);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readFileSync(join(out, 'pgpass'), 'utf8')).toBe('postgres:5432:glucohost:glucohost:pgpw-test-marker\n');
      expect(readFileSync(join(out, 'mongo.pass'), 'utf8')).toBe('mongopw-test-marker\n');
      expect(readFileSync(join(out, 'pg.env'), 'utf8')).toContain('PGPASSFILE=/run/secrets/pgpass');
      expect(readFileSync(join(out, 'mongo.env'), 'utf8')).toContain('MONGO_USER=mongoadmin');
      for (const f of ['pgpass', 'mongo.pass', 'pg.env', 'mongo.env']) expect(statSync(join(out, f)).mode & 0o777, f).toBe(0o600);
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'restore secrets');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('secrets: dwukropek i ukośnik w haśle są escapowane po libpq, brak hasła w .env to błąd bez plików', () => {
    const L = layout();
    try {
      const envf = join(L.root, 'odtworzone.env');
      writeFileSync(envf, 'POSTGRES_PASSWORD=pg:pw\\with\nMONGO_INITDB_ROOT_PASSWORD=m2\nMONGO_INITDB_ROOT_USERNAME=rootuser\n');
      const out = join(L.root, 'new-secrets');
      const ok = run(L, 'restore.sh', ['secrets', envf, out]);
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      expect(readFileSync(join(out, 'pgpass'), 'utf8')).toBe('postgres:5432:glucohost:glucohost:pg\\:pw\\\\with\n');
      expect(readFileSync(join(out, 'mongo.env'), 'utf8')).toContain('MONGO_USER=rootuser');

      writeFileSync(envf, 'POSTGRES_PASSWORD=\nMONGO_INITDB_ROOT_PASSWORD=m2\n');
      const out2 = join(L.root, 'other-secrets');
      const bad = run(L, 'restore.sh', ['secrets', envf, out2]);
      expect(bad.status).not.toBe(0);
      expect(`${bad.stdout}\n${bad.stderr}`).toContain('brak POSTGRES_PASSWORD');
      expect(existsSync(join(out2, 'pgpass'))).toBe(false);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('postgres i mongo bez RESTORE_CONFIRM=TAK nic nie zapisują i kończą się błędem', () => {
    const L = layout();
    try {
      const dump = join(L.root, 'postgres.dump');
      writeFileSync(dump, 'PGDMP');
      mkdirSync(join(L.root, 'arch'));
      writeFileSync(join(L.root, 'arch', 'mongo-ns_alpha.archive'), 'arch');
      const pg = run(L, 'restore.sh', ['postgres', dump]);
      const mg = run(L, 'restore.sh', ['mongo', join(L.root, 'arch')]);
      expect(pg.status).not.toBe(0);
      expect(mg.status).not.toBe(0);
      expect(`${pg.stdout}\n${pg.stderr}`).toContain('RESTORE_CONFIRM=TAK');
      expect(stubLog(L)).not.toMatch(/pg_restore|--archive=/);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('postgres: pg_restore do bazy z pg.env, a hasło tylko z PGPASSFILE (nie z argv ani środowiska)', () => {
    const L = layout();
    try {
      const dump = join(L.root, 'postgres.dump');
      writeFileSync(dump, 'PGDMP');
      const res = run(L, 'restore.sh', ['postgres', dump], { RESTORE_CONFIRM: 'TAK' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const log = stubLog(L);
      expect(log).toContain(`--no-owner --no-privileges --exit-on-error -d glucohost ${dump}`);
      expect(log).not.toContain('ENV_LEAK');
      expect(log).not.toContain('ARG_LEAK');
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'restore postgres');

      const clean = run(L, 'restore.sh', ['postgres', dump], { RESTORE_CONFIRM: 'TAK', RESTORE_CLEAN: '1' });
      expect(clean.status, `${clean.stdout}\n${clean.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(`--no-owner --no-privileges --clean --if-exists -d glucohost ${dump}`);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('mongo: mongorestore każdego archiwum ns_* z plikiem konfiguracyjnym, hasło nie trafia do argv', () => {
    const L = layout();
    try {
      const arch = join(L.root, 'arch');
      mkdirSync(arch);
      writeFileSync(join(arch, 'mongo-ns_alpha.archive'), 'arch');
      writeFileSync(join(arch, 'mongo-ns_beta.archive'), 'arch');
      writeFileSync(join(arch, 'meta.json'), '{}');
      const res = run(L, 'restore.sh', ['mongo', arch], { RESTORE_CONFIRM: 'TAK' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const log = stubLog(L);
      expect(log).toContain(`--archive=${join(arch, 'mongo-ns_alpha.archive')}`);
      expect(log).toContain(`--archive=${join(arch, 'mongo-ns_beta.archive')}`);
      expect(log).not.toContain('meta.json');
      expect(log).not.toContain('ARG_LEAK');
      expect(`${res.stdout}\n${res.stderr}`).toContain('odtworzono 2 baz');
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'restore mongo');

      const empty = join(L.root, 'empty');
      mkdirSync(empty);
      const none = run(L, 'restore.sh', ['mongo', empty], { RESTORE_CONFIRM: 'TAK' });
      expect(none.status).not.toBe(0);
      expect(`${none.stdout}\n${none.stderr}`).toContain('brak archiwów');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: restore-test.sh (kontrola integralności: klucze w .env i katalog stosu w snapshocie)', () => {
  const restoreEnv = { STUB_RESTORE_FILES: '1', STUB_PSQL_COUNTS: 'public.instances\\t2\\n' };
  // restore-test.sh is an integrity check of the local copy: it writes only last_integrity_check and never touches the drill's keys.
  const lastCheck = (L: Layout) => JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
    last_integrity_check: { status: string; message: string; config_files: string; stack_tree: string; source_repo: string; check_a: string; check_b: string };
    last_restore_test: unknown;
    components: { restore_test: { status: string; last_ok_utc: string | null; detail: string | null } };
  };
  const NEVER_RUN = { status: 'never_run', last_ok_utc: null, detail: null };
  // restic calls recorded by the stub (its arguments start with "-r <repo>")
  const resticCalls = (L: Layout) => readFileSync(join(L.stubState, 'log'), 'utf8').split('\n').filter((l) => l.startsWith('-r '));

  it('ok, gdy odtworzony .env ma klucze, a snapshot zawiera katalog stosu', () => {
    const L = layout();
    try {
      const b = run(L, 'backup.sh', ['scheduled']);
      expect(b.status, `${b.stdout}\n${b.stderr}`).toBe(0);
      const res = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = lastCheck(L);
      expect(m.last_integrity_check).toMatchObject({ status: 'ok', config_files: 'ok', stack_tree: 'ok', source_repo: 'A', check_b: 'skipped' });
      expect(m.last_restore_test).toBeNull();
      expect(m.components.restore_test).toEqual(NEVER_RUN);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${JSON.stringify(m)}`, 'restore-test ok');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('błąd, gdy w odtworzonym .env brakuje ENCRYPTION_KEY: komunikat z nazwą klucza, bez wartości', () => {
    const L = layout();
    try {
      writeFileSync(join(L.src, 'backend/deploy/staging/.env.staging'), ENV_STAGING_OK.replace('ENCRYPTION_KEY=local-test-marker\n', ''));
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const res = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).not.toBe(0);
      const m = lastCheck(L);
      expect(m.last_integrity_check.status).toBe('error');
      expect(m.last_integrity_check.message).toContain('ENCRYPTION_KEY');
      expect(m.last_restore_test).toBeNull();
      expect(m.components.restore_test).toEqual(NEVER_RUN);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${JSON.stringify(m)}`, 'restore-test bez klucza');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('błąd, gdy snapshot nie ma katalogu stosu; BACKUP_STACK_TREE=0 pomija tę kontrolę', () => {
    const L = layout();
    try {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const missing = run(L, 'restore-test.sh', [], restoreEnv);
      expect(missing.status, `${missing.stdout}\n${missing.stderr}`).not.toBe(0);
      expect(lastCheck(L).last_integrity_check.message).toContain('katalog stosu nie jest w snapshocie');

      const skipped = run(L, 'restore-test.sh', [], { ...restoreEnv, BACKUP_STACK_TREE: '0' });
      expect(skipped.status, `${skipped.stdout}\n${skipped.stderr}`).toBe(0);
      expect(lastCheck(L).last_integrity_check).toMatchObject({ status: 'ok', stack_tree: 'skipped' });
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('nie nadpisuje wyniku drilla: last_restore_test i components.restore_test zostają, także po błędzie kontroli', () => {
    const L = layout();
    try {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      // a result written by the drill from the off-device copy (another script owns these two keys)
      const drill = { status: 'ok', time_utc: '2026-10-05T04:00:00Z', source: 'offsite', outcome: 'ok' };
      const component = { status: 'ok', last_ok_utc: '2026-10-05T04:00:00Z', detail: null };
      const manifestPath = join(L.ctl, 'state', 'manifest.json');
      const seeded = JSON.parse(readFileSync(manifestPath, 'utf8')) as { last_restore_test: unknown; components: Record<string, unknown> };
      seeded.last_restore_test = drill;
      seeded.components.restore_test = component;
      writeFileSync(manifestPath, JSON.stringify(seeded));

      const ok = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1' });
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      const afterOk = lastCheck(L);
      expect(afterOk.last_integrity_check.status).toBe('ok');
      expect(afterOk.last_restore_test).toEqual(drill);
      expect(afterOk.components.restore_test).toEqual(component);

      // the restored .env now lacks ENCRYPTION_KEY: the integrity check fails, the drill result must stay as it was
      writeFileSync(join(L.src, 'backend/deploy/staging/.env.staging'), ENV_STAGING_OK.replace('ENCRYPTION_KEY=local-test-marker\n', ''));
      const bad = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1' });
      expect(bad.status, `${bad.stdout}\n${bad.stderr}`).not.toBe(0);
      const afterBad = lastCheck(L);
      expect(afterBad.last_integrity_check.status).toBe('error');
      expect(afterBad.last_restore_test).toEqual(drill);
      expect(afterBad.components.restore_test).toEqual(component);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('czyta repo A: nie rusza kopii poza urządzeniem i nie robi na niej restic check', () => {
    const L = layout();
    try {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      writeFileSync(join(L.stubState, 'log'), '');
      const res = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const calls = resticCalls(L);
      expect(calls.some((l) => l.startsWith(`-r ${join(L.disk, 'restic')} `) && l.includes(' check --read-data-subset=10%'))).toBe(true);
      expect(calls.filter((l) => l.startsWith('-r rclone:'))).toEqual([]);
      expect(lastCheck(L).last_integrity_check).toMatchObject({ status: 'ok', source_repo: 'A', check_a: 'ok', check_b: 'skipped' });
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('RESTORE_FROM=B czyta z kopii poza urządzeniem, ale nigdy nie robi na niej restic check', () => {
    const L = layout();
    try {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      writeFileSync(join(L.stubState, 'log'), '');
      const res = run(L, 'restore-test.sh', [], { ...restoreEnv, STUB_LS_STACK: '1', RESTORE_FROM: 'B' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const onB = resticCalls(L).filter((l) => l.startsWith('-r rclone:'));
      expect(onB.some((l) => l.includes(' snapshots '))).toBe(true);
      expect(onB.some((l) => l.includes(' restore '))).toBe(true);
      expect(onB.filter((l) => /\scheck\s/.test(l))).toEqual([]);
      expect(lastCheck(L).last_integrity_check).toMatchObject({ status: 'ok', source_repo: 'B', check_b: 'skipped' });
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('RESTORE_FROM=B bez skonfigurowanej kopii poza urządzeniem kończy się czytelnym błędem', () => {
    const L = layout();
    try {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      rmSync(join(L.secrets, 'rclone.conf'));
      const res = run(L, 'restore-test.sh', [], { ...restoreEnv, RESTORE_FROM: 'B' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).not.toBe(0);
      const m = lastCheck(L);
      expect(m.last_integrity_check).toMatchObject({ status: 'error', source_repo: 'B' });
      expect(m.last_integrity_check.message).toContain('off-device copy is not configured');
      expect(m.components.restore_test).toEqual(NEVER_RUN);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('nieudana kontrola wysyła alarm integrity_check_failed (nie restore_test_failed) z tekstem o kontroli integralności', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
      writeFileSync(join(L.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
      // curl stub: records its arguments (NUL-separated) and answers HTTP 200
      writeExec(join(L.stubs, 'curl'), `#!/bin/bash
printf '%s\\0' "$@" > "\${STUB_STATE:?}/curl-args"
printf 200
`);
      const res = run(L, 'restore-test.sh'); // no snapshot yet, so the check fails
      expect(res.status, `${res.stdout}\n${res.stderr}`).not.toBe(0);
      const out = `${res.stdout}\n${res.stderr}`;
      expect(out).toMatch(/ALARM\[integrity_check_failed\] wysłany/);
      expect(out).not.toContain('restore_test_failed');
      const args = readFileSync(join(L.stubState, 'curl-args'), 'utf8').split('\0');
      const payload = JSON.parse(args[args.indexOf('-d') + 1] ?? '{}') as { subject: string; text: string };
      expect(payload.subject).toContain('kontrola integralności');
      expect(payload.subject).toContain('integrity check failed');
      expect(payload.text).toContain('To nie jest test odtworzenia');
      expect(payload.text).not.toContain('Test odtworzenia zakończył się błędem');
      assertNoSecrets(`${out}\n${payload.text}`, 'alarm kontroli integralności');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});
