import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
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
tags=()
forget_id=""
for a in "$@"; do
  case "$a" in
    snapshots|backup|forget|prune|cat|init|copy|check|restore|version|ls) cmd=$a ;;
  esac
  if [ "$prev" = "-r" ]; then repo=$a; fi
  if [ "$prev" = "--tag" ]; then tags+=("$a"); fi
  if [[ "$a" =~ ^[0-9a-fA-F]{64}$ ]]; then forget_id=$a; fi
  prev=$a
done
case "$cmd" in
  version) echo "restic 0.19.1"; exit 0 ;;
  cat|init|prune|check|restore) exit 0 ;;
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
exit 0
`);
  writeExec(join(dir, 'pg_restore'), `#!/bin/bash
${guard()}
exit 0
`);
  writeExec(join(dir, 'mongodump'), `#!/bin/bash
${guard()}
if [[ "$*" == *--version* ]]; then echo "mongodump version: 100.19.1"; exit 0; fi
for a in "$@"; do
  case "$a" in
    --archive=*) printf 'arch' > "\${a#--archive=}" ;;
  esac
done
exit 0
`);
  writeExec(join(dir, 'mongosh'), `#!/bin/bash
${guard()}
if [ -f "\${STUB_STATE:?}/fail-mongo" ]; then exit 0; fi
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
  writeFileSync(join(src, 'backend/deploy/staging/.env.staging'), 'MAIL_FROM=backup@example.test\nENCRYPTION_KEY=local-test-marker\n');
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

function run(L: Layout, script: string, args: string[] = [], extra: Record<string, string> = {}) {
  return spawnSync('bash', [join(SCRIPTS, script), ...args], {
    env: envOf(L, extra),
    encoding: 'utf8',
  });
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

  it('restore-test bez snapshotu zapisuje error, nie ok', () => {
    const L = layout();
    try {
      const probe = run(L, 'restore-test.sh');
      expect(probe.status, `${probe.stdout}\n${probe.stderr}`).not.toBe(0);
      const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        last_restore_test: { status: string };
        components: { restore_test: { status: string; last_ok_utc: string | null; detail: string | null } };
      };
      expect(raw.last_restore_test.status).toBe('error');
      expect(raw.components.restore_test).toEqual({
        status: 'error', last_ok_utc: null, detail: 'test odtworzenia nieudany',
      });
      assertNoSecrets(`${probe.stdout}\n${probe.stderr}\n${JSON.stringify(raw.components)}`, 'restore-test');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: repo bez sekretów i bez ścieżek QNAP', () => {
  it('pliki w repo nie mają haseł, a secrets/ poza przykładami jest ignorowane', () => {
    const chunks: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else chunks.push(readFileSync(p, 'utf8'));
      }
    };
    walk(CONTAINER);
    const src = chunks.join('\n');
    expect(src).not.toContain(CANARY);
    expect(src).not.toMatch(/(^|\n)\s*(export\s+)?RESTIC_PASSWORD=/);
    expect(src).not.toMatch(/(^|\n)\s*(export\s+)?PGPASSWORD=/);
    expect(src).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
    expect(src).not.toMatch(/\/share\/(CACHEDEV|external)/);
    expect(src).not.toMatch(/DEV330/);
    const example = readFileSync(join(CONTAINER, 'secrets/rclone.conf.example'), 'utf8');
    expect(example).toMatch(/token =\s*$/m);
    expect(example).toMatch(/client_secret =\s*$/m);

    const ignore = spawnSync('git', ['check-ignore', '-q', '--', 'backend/ops/backup/container/secrets/restic.pass'], {
      cwd: fileURLToPath(new URL('../../..', import.meta.url)),
      encoding: 'utf8',
    });
    expect(ignore.status).toBe(0);
    const keep = spawnSync('git', ['check-ignore', '-q', '--', 'backend/ops/backup/container/secrets/rclone.conf.example'], {
      cwd: fileURLToPath(new URL('../../..', import.meta.url)),
      encoding: 'utf8',
    });
    expect(keep.status).not.toBe(0);
  });
});
