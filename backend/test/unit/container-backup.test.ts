import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  isHostBackupStale,
  mapBackup,
  mapLastRequest,
  mapLastRun,
  offsiteNotConfigured,
  readHostManifest,
} from '../../src/backup/host-manifest.js';
import {
  CANARY,
  CONTAINER,
  ENV_STAGING_OK,
  SCRIPTS,
  SNAP_A,
  SNAP_B,
  assertNoSecrets,
  backupCommandLine,
  envOf,
  layout,
  linkBins,
  run,
  sourceCommon,
  stubLog,
  treeText,
  writeExec,
  writeStubs,
  type Layout,
} from '../helpers/backup-container.js';

// The off-site job refuses to start a copy shortly before the nightly backup (00:15): the scripts read the clock from HM_NOW when it is set,
// so that no test depends on the time of day it happens to run at.
process.env.HM_NOW = '1200';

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
      expect(m.storage).toMatchObject({ external_disk: 'ok', offsite: 'ok' });
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        components: Record<string, { status: string; last_ok_utc: string | null; detail: string | null }>;
      };
      for (const code of ['postgres', 'mongo', 'config', 'local_disk', 'offsite']) {
        expect(raw.components[code]?.status, code).toBe('ok');
        expect(raw.components[code]?.last_ok_utc, code).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
      expect(raw.components.restore_test).toEqual({ status: 'never_run', last_ok_utc: null, detail: null });
      expect(JSON.stringify(raw.components)).not.toContain(CANARY);
      const panel = mapBackup(m.backups[0]!, offsiteNotConfigured(m));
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
      const logBeforeDelete = readFileSync(join(L.stubState, 'log'), 'utf8').length;
      const removed = run(L, 'requests.sh');
      expect(removed.status, `${removed.stdout}\n${removed.stderr}`).toBe(0);
      // „Usuń” w panelu dotyka tylko dysku: kopii poza urządzeniem nie kasuje, usuwa ją wyłącznie jej własna retencja
      const deleteCalls = readFileSync(join(L.stubState, 'log'), 'utf8').slice(logBeforeDelete).split('\n').filter((l) => l.startsWith('-r '));
      expect(deleteCalls.some((l) => l.startsWith(`-r ${join(L.disk, 'restic')} `) && l.includes(` forget ${second}`))).toBe(true);
      expect(deleteCalls.filter((l) => l.startsWith('-r rclone:') && /\s(forget|prune)\s/.test(l))).toEqual([]);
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
  it('bez rclone.conf kopia poza urządzeniem jest disabled, a nieudany mongo nie udaje sukcesu', () => {
    const L = layout();
    try {
      rmSync(join(L.secrets, 'rclone.conf'));
      const offsite = run(L, 'backup.sh', ['scheduled']);
      expect(offsite.status, `${offsite.stdout}\n${offsite.stderr}`).toBe(0);
      const raw = JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as {
        components: Record<string, { status: string; detail: string | null }>;
      };
      expect(raw.components.offsite).toMatchObject({ status: 'disabled', detail: 'rclone.conf missing' });
      expect(raw.components).not.toHaveProperty('google_drive');
      expect(raw.components.postgres.status).toBe('ok');
      expect(raw.components.restore_test.status).toBe('never_run');
      assertNoSecrets(`${offsite.stdout}\n${offsite.stderr}\n${JSON.stringify(raw.components)}`, 'disabled off-site copy');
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
      expect(raw.components.offsite.status).not.toBe('ok');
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
      // nocna kopia czeka na blokadę (AUD-019): tu tylko 1 s zamiast 900 s, potem rezygnuje bez błędu
      const busy = run(L, 'backup.sh', ['scheduled'], { BACKUP_LOCK_WAIT_S: '1' }, 10000);
      expect(busy.status, `${busy.stdout}\n${busy.stderr}`).toBe(0);
      expect(`${busy.stdout}\n${busy.stderr}`).toContain('inny job w toku');
    } finally {
      hold.kill('SIGKILL');
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('kontener backupu: czekanie na blokadę, limit czasu i nadrabianie (AUD-019, AUD-124)', () => {
  /** trzyma run.lock przez `seconds` (jak requests.sh przy odświeżaniu manifestu) i wraca, gdy blokada naprawdę jest zajęta */
  const holdLock = (L: Layout, seconds: number) => {
    const lock = join(L.ctl, 'state', 'run.lock');
    const child = spawn('flock', ['-n', lock, 'sleep', String(seconds)], { stdio: 'ignore' });
    for (let i = 0; i < 60; i++) {
      if (spawnSync('flock', ['-n', '-E', '86', lock, 'true']).status === 86) break;
      spawnSync('sleep', ['0.05']);
    }
    return child;
  };
  const lockFree = (L: Layout) => spawnSync('flock', ['-n', join(L.ctl, 'state', 'run.lock'), 'true']).status === 0;
  const lastRun = (L: Layout) => (JSON.parse(readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8')) as { last_run?: { status?: string; stage?: string; kind?: string; error?: string } }).last_run;
  const alarmSecrets = (L: Layout) => {
    writeFileSync(join(L.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
    writeFileSync(join(L.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
  };

  it('requests.sh trzyma blokadę (tu 3 s) – backup.sh scheduled czeka i robi kopię zamiast pominąć noc', () => {
    const L = layout();
    const holder = holdLock(L, 3);
    try {
      const t0 = Date.now();
      const r = run(L, 'backup.sh', ['scheduled'], {}, 30000);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(2000);
      expect(`${r.stdout}\n${r.stderr}`).not.toContain('inny job w toku');
      expect(lastRun(L)).toMatchObject({ status: 'ok', stage: 'done' });
      expect(readFileSync(join(L.ctl, 'state', 'last_success'), 'utf8').trim()).toMatch(/^\d+$/);
    } finally {
      holder.kill('SIGKILL');
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('przebieg dłuższy niż BACKUP_TIMEOUT_S – status error (etap timeout), alarm, wolna blokada i pusty katalog roboczy', () => {
    const L = layout();
    try {
      alarmSecrets(L);
      writeExec(join(L.stubs, 'pg_dump'), '#!/bin/bash\nif [[ "$*" == *--version* ]]; then echo "pg_dump (PostgreSQL) 16.14"; exit 0; fi\nsleep 60\n');
      const t0 = Date.now();
      const r = run(L, 'backup.sh', ['scheduled'], { BACKUP_TIMEOUT_S: '2', BACKUP_TIMEOUT_KILL_S: '2', ALARM_DRY_RUN: '1' }, 30000);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(1);
      expect(Date.now() - t0).toBeLessThan(15000);
      expect(lastRun(L)).toMatchObject({ status: 'error', stage: 'timeout' });
      expect(lastRun(L)?.kind).toMatch(/^(daily|weekly|monthly)$/);
      expect(`${r.stdout}\n${r.stderr}`).toMatch(/ALARM\[backup_timeout\] dry-run/);
      expect(lockFree(L)).toBe(true);
      expect(existsSync(join(L.ctl, 'work', 'staging'))).toBe(false);
      // kolejna noc idzie normalnie
      rmSync(join(L.stubs, 'pg_dump'));
      writeStubs(L.stubs);
      const again = run(L, 'backup.sh', ['scheduled'], {}, 30000);
      expect(again.status, `${again.stdout}\n${again.stderr}`).toBe(0);
      expect(lastRun(L)).toMatchObject({ status: 'ok' });
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('zlecenie „Zrób kopię teraz” dłuższe niż BACKUP_TIMEOUT_S – last_run error (timeout), last_request error, blokada wolna', async () => {
    const L = layout();
    try {
      writeExec(join(L.stubs, 'pg_dump'), '#!/bin/bash\nif [[ "$*" == *--version* ]]; then echo "pg_dump (PostgreSQL) 16.14"; exit 0; fi\nsleep 60\n');
      writeFileSync(join(L.ctl, 'requests', 'run-now.json'), '{}\n');
      const r = run(L, 'requests.sh', [], { BACKUP_TIMEOUT_S: '2', BACKUP_TIMEOUT_KILL_S: '2' }, 30000);
      expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(lastRun(L)).toMatchObject({ status: 'error', stage: 'timeout', kind: 'manual' });
      const m = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
      expect(mapLastRequest(m.last_request)).toMatchObject({ type: 'run_now', status: 'error' });
      expect(lockFree(L)).toBe(true);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('ostatnia kopia sprzed 26 h – nadrabianie startuje; świeża kopia – nadrabianie nic nie robi', () => {
    const L = layout();
    try {
      const now = Math.floor(Date.now() / 1000);
      writeFileSync(join(L.ctl, 'state', 'last_success'), `${now - 26 * 3600}\n`);
      const due = run(L, 'backup.sh', ['catchup'], {}, 30000);
      expect(due.status, `${due.stdout}\n${due.stderr}`).toBe(0);
      expect(`${due.stdout}\n${due.stderr}`).toContain('nadrabianie');
      expect(lastRun(L)).toMatchObject({ status: 'ok', stage: 'done' });
      expect(lastRun(L)?.kind).toMatch(/^(daily|weekly|monthly)$/);
      const fresh = Number(readFileSync(join(L.ctl, 'state', 'last_success'), 'utf8').trim());
      expect(fresh).toBeGreaterThanOrEqual(now);

      const before = stubLog(L);
      const idle = run(L, 'backup.sh', ['catchup'], {}, 30000);
      expect(idle.status, `${idle.stdout}\n${idle.stderr}`).toBe(0);
      expect(`${idle.stdout}\n${idle.stderr}`).toContain('nadrabianie niepotrzebne');
      expect(stubLog(L)).toBe(before); // ani pg_dump, ani restic
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('crontab: nadrabianie co godzinę o :15 poza oknem nocnej kopii', () => {
    const lines = readFileSync(join(SCRIPTS, 'crontab'), 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    expect(lines).toContain('15 2-23 * * * /app/backup.sh catchup');
  });
});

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

  it('katalog kontenera drilla (drill-ctl, obok katalogu kontenera kopii w stosie) jest wykluczony ze snapshotu tak samo jak katalog kontenera kopii', () => {
    const L = layout();
    try {
      // 10-drill.sh zakłada DD=$(dirname "$BC")/drill-ctl w katalogu stosu; plik w nim, którego uid 1000 nie odczyta, dawałby co noc kod 3 restica
      mkdirSync(join(L.src, 'drill-ctl'), { recursive: true });
      writeFileSync(join(L.src, 'drill-ctl', '.env'), 'DRILL_STATE_DIR=/x\n');
      const ok = run(L, 'backup.sh', ['scheduled']);
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      const line = backupCommandLine(L);
      expect(line).toContain(`--exclude ${L.src}/**/drill-ctl `);
      // zakotwiczone w stosie, jak pozostałe: bez gołego wzorca, który dotknąłby zrzutów albo vaultu
      expect(line).not.toMatch(/--exclude drill-ctl( |$)/);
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

describe('requests.sh nie kasuje last.err nocnej kopii', () => {
  const NIGHT = 'nocny blad: no space left on device marker';

  it('pusta kolejka zleceń zostawia wpisany błąd w last.err', () => {
    const L = layout();
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      writeFileSync(lastErr, `${NIGHT}\n`);
      const res = run(L, 'requests.sh');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readFileSync(lastErr, 'utf8')).toContain(NIGHT);
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'requests bez zleceń');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('usunięcie starszej migawki zostawia wpisany błąd nocny w last.err', () => {
    const L = layout();
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      const older = SNAP_B;
      const newer = SNAP_A;
      writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify([
        { id: newer, short_id: newer.slice(0, 8), time: '2026-10-04T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 10 } },
        { id: older, short_id: older.slice(0, 8), time: '2026-10-03T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 11 } },
      ]));
      writeFileSync(lastErr, `${NIGHT}\n`);
      writeFileSync(join(L.ctl, 'requests', `delete-${older.slice(0, 8)}.json`), '{}\n');
      const res = run(L, 'requests.sh');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readFileSync(lastErr, 'utf8')).toContain(NIGHT);
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'requests delete');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('send_alarm: MAIL_FROM ze staging, z .env.testmode i z secrets/mail.from', () => {
  const FROM_STAGING = 'backup@example.test';
  const FROM_TESTMODE = 'from-testmode@example.test';
  const FROM_FILE = 'from-file@example.test';
  const PLANTED = [FROM_STAGING, FROM_TESTMODE, FROM_FILE];
  const stagingPath = (L: Layout) => join(L.src, 'backend/deploy/staging/.env.staging');
  const testmodePath = (L: Layout) => join(L.src, 'backend/deploy/staging/.env.testmode');
  const mailFromPath = (L: Layout) => join(L.secrets, 'mail.from');
  const alarm = (L: Layout, extra: Record<string, string> = {}) =>
    sourceCommon(L, 'send_alarm probe subj body; echo rc=$?', extra);

  const writeAlert = (L: Layout, to: boolean, key: boolean) => {
    const alert = join(L.secrets, 'alert.to');
    const resend = join(L.secrets, 'resend.key');
    if (to) writeFileSync(alert, 'ops@example.test\n', { mode: 0o600 });
    else rmSync(alert, { force: true });
    if (key) writeFileSync(resend, 're_test_not_a_secret\n', { mode: 0o600 });
    else rmSync(resend, { force: true });
  };

  const missingLine = (stdout: string) => {
    const lines = stdout.split('\n').filter((l) => l.includes('ALARM[probe] bez wysyłki:'));
    expect(lines, stdout).toHaveLength(1);
    return lines[0] ?? '';
  };

  const noPlanted = (stdout: string, stderr: string) => {
    for (const addr of PLANTED) {
      expect(stdout, addr).not.toContain(addr);
      expect(stderr, addr).not.toContain(addr);
    }
  };

  const noCurl = (L: Layout) => {
    expect(existsSync(join(L.stubState, 'curl.calls'))).toBe(false);
  };

  it('czyta MAIL_FROM z .env.staging, gdy .env.testmode nie ma tej linii (dry-run)', () => {
    const L = layout();
    try {
      expect(readFileSync(testmodePath(L), 'utf8')).not.toContain('MAIL_FROM=');
      expect(readFileSync(stagingPath(L), 'utf8')).toContain(`MAIL_FROM=${FROM_STAGING}`);
      writeAlert(L, true, true);
      const res = alarm(L, { ALARM_DRY_RUN: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('rc=0');
      expect(res.stdout).toContain('ALARM[probe] dry-run');
      noPlanted(res.stdout, res.stderr);
      noCurl(L);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}`, 'dry-run staging');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('QNAP: samo MAIL_FROM w .env.testmode wygrywa i nie pojawia się w stdout ani stderr', () => {
    const L = layout();
    try {
      writeFileSync(stagingPath(L), ENV_STAGING_OK.replace(/^MAIL_FROM=.*\n/m, '# MAIL_FROM is set in .env.testmode\n'));
      expect(readFileSync(stagingPath(L), 'utf8')).not.toContain('MAIL_FROM=');
      writeFileSync(testmodePath(L), `TESTMODE=1\nMAIL_FROM=${FROM_TESTMODE}\n`);
      writeAlert(L, true, true);
      const res = alarm(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_TESTMODE);
      expect(stubLog(L)).not.toContain(FROM_STAGING);
      expect(`${res.stdout}\n${res.stderr}`).not.toContain(FROM_TESTMODE);
      noPlanted(res.stdout, res.stderr);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}`, 'from testmode');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('gdy oba pliki env mają MAIL_FROM, wygrywa późniejszy (.env.testmode)', () => {
    const L = layout();
    try {
      expect(readFileSync(stagingPath(L), 'utf8')).toContain(`MAIL_FROM=${FROM_STAGING}`);
      writeFileSync(testmodePath(L), `TESTMODE=1\nMAIL_FROM=${FROM_TESTMODE}\n`);
      writeAlert(L, true, true);
      const res = alarm(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_TESTMODE);
      expect(stubLog(L)).not.toContain(FROM_STAGING);
      noPlanted(res.stdout, res.stderr);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}`, 'later env file');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('secrets/mail.from wygrywa, gdy ma adres; pusty plik nie zasłania .env.testmode', () => {
    const L = layout();
    try {
      expect(readFileSync(stagingPath(L), 'utf8')).toContain(`MAIL_FROM=${FROM_STAGING}`);
      writeFileSync(testmodePath(L), `TESTMODE=1\nMAIL_FROM=${FROM_TESTMODE}\n`);
      writeFileSync(mailFromPath(L), `${FROM_FILE}\n`, { mode: 0o600 });
      writeAlert(L, true, true);
      const won = alarm(L);
      expect(won.status, `${won.stdout}\n${won.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_FILE);
      expect(stubLog(L)).not.toContain(FROM_STAGING);
      expect(stubLog(L)).not.toContain(FROM_TESTMODE);
      noPlanted(won.stdout, won.stderr);

      writeFileSync(join(L.stubState, 'log'), '');
      rmSync(join(L.ctl, 'state', 'alarm-probe.ts'), { force: true });
      writeFileSync(mailFromPath(L), '', { mode: 0o600 });
      const empty = alarm(L);
      expect(empty.status, `${empty.stdout}\n${empty.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_TESTMODE);
      expect(stubLog(L)).not.toContain(FROM_FILE);
      expect(stubLog(L)).not.toContain(FROM_STAGING);
      noPlanted(empty.stdout, empty.stderr);
      assertNoSecrets(`${won.stdout}\n${won.stderr}\n${empty.stdout}\n${empty.stderr}\n${stubLog(L)}`, 'mail.from');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('w logu braku wymienia tylko brakujące składniki i nie woła curl', () => {
    const L = layout();
    try {
      const stagingWithout = ENV_STAGING_OK.replace(/^MAIL_FROM=.*\n/m, '');
      const cases: { name: string; to: boolean; key: boolean; mail: boolean; line: string; absent: string[] }[] = [
        {
          name: 'niczego',
          to: false, key: false, mail: false,
          line: 'ALARM[probe] bez wysyłki: brak alert.to, resend.key, MAIL_FROM',
          absent: [],
        },
        {
          name: 'tylko alert.to',
          to: false, key: true, mail: true,
          line: 'ALARM[probe] bez wysyłki: brak alert.to',
          absent: ['resend.key', 'MAIL_FROM'],
        },
        {
          name: 'tylko resend.key',
          to: true, key: false, mail: true,
          line: 'ALARM[probe] bez wysyłki: brak resend.key',
          absent: ['alert.to', 'MAIL_FROM'],
        },
        {
          name: 'tylko MAIL_FROM',
          to: true, key: true, mail: false,
          line: 'ALARM[probe] bez wysyłki: brak MAIL_FROM',
          absent: ['alert.to', 'resend.key'],
        },
        {
          name: 'alert.to i MAIL_FROM',
          to: false, key: true, mail: false,
          line: 'ALARM[probe] bez wysyłki: brak alert.to, MAIL_FROM',
          absent: ['resend.key'],
        },
      ];
      for (const c of cases) {
        writeFileSync(stagingPath(L), c.mail ? ENV_STAGING_OK : stagingWithout);
        writeFileSync(testmodePath(L), 'TESTMODE=1\n');
        rmSync(mailFromPath(L), { force: true });
        rmSync(join(L.stubState, 'curl.calls'), { force: true });
        writeAlert(L, c.to, c.key);
        const res = alarm(L);
        const line = missingLine(res.stdout);
        expect(line, c.name).toMatch(new RegExp(`${c.line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
        for (const word of c.absent) expect(line, `${c.name}: ${word}`).not.toContain(word);
        expect(res.stdout, c.name).toContain('rc=1');
        noPlanted(res.stdout, res.stderr);
        noCurl(L);
        assertNoSecrets(`${res.stdout}\n${res.stderr}`, c.name);
      }
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('pusta linia MAIL_FROM= w .env.testmode kasuje wartość ze stagingu i nie wywala set -u', () => {
    const L = layout();
    try {
      writeFileSync(testmodePath(L), 'TESTMODE=1\nMAIL_FROM=\n');
      rmSync(mailFromPath(L), { force: true });
      writeAlert(L, true, true);
      const res = alarm(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const line = missingLine(res.stdout);
      expect(line).toMatch(/ALARM\[probe\] bez wysyłki: brak MAIL_FROM$/);
      expect(line).not.toContain('alert.to');
      expect(line).not.toContain('resend.key');
      expect(res.stdout).toContain('rc=1');
      noPlanted(res.stdout, res.stderr);
      expect(stubLog(L)).not.toContain(FROM_STAGING);
      noCurl(L);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('cudzysłowy i CRLF w plikach env dają sam adres, a sam newline albo same spacje w mail.from nie zasłaniają .env.testmode', () => {
    const L = layout();
    try {
      writeAlert(L, true, true);
      writeFileSync(testmodePath(L), 'TESTMODE=1\r\nMAIL_FROM="from-testmode@example.test"\r\n');
      const quoted = alarm(L);
      expect(quoted.status, `${quoted.stdout}\n${quoted.stderr}`).toBe(0);
      const fromField = (log: string) => /"from":\s*"((?:\\.|[^"\\])*)"/.exec(log)?.[1];
      expect(fromField(stubLog(L))).toBe(FROM_TESTMODE);
      expect(`${quoted.stdout}\n${quoted.stderr}`).not.toContain(FROM_TESTMODE);

      writeFileSync(join(L.stubState, 'log'), '');
      rmSync(join(L.ctl, 'state', 'alarm-probe.ts'), { force: true });
      writeFileSync(testmodePath(L), `TESTMODE=1\nMAIL_FROM=${FROM_TESTMODE}\n`);
      writeFileSync(mailFromPath(L), '\n', { mode: 0o600 });
      const nl = alarm(L);
      expect(nl.status, `${nl.stdout}\n${nl.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_TESTMODE);
      expect(`${nl.stdout}\n${nl.stderr}`).not.toContain(FROM_TESTMODE);

      writeFileSync(join(L.stubState, 'log'), '');
      rmSync(join(L.ctl, 'state', 'alarm-probe.ts'), { force: true });
      writeFileSync(mailFromPath(L), '   \t  \r\n', { mode: 0o600 });
      const spaces = alarm(L);
      expect(spaces.status, `${spaces.stdout}\n${spaces.stderr}`).toBe(0);
      expect(stubLog(L)).toContain(FROM_TESTMODE);

      writeFileSync(join(L.stubState, 'log'), '');
      rmSync(join(L.ctl, 'state', 'alarm-probe.ts'), { force: true });
      writeFileSync(mailFromPath(L), `  ${FROM_FILE}  \r\n`, { mode: 0o600 });
      const file = alarm(L);
      expect(file.status, `${file.stdout}\n${file.stderr}`).toBe(0);
      expect(fromField(stubLog(L))).toBe(FROM_FILE);
      expect(stubLog(L)).not.toContain(FROM_TESTMODE);
      expect(`${file.stdout}\n${file.stderr}`).not.toContain(FROM_FILE);
      noPlanted(quoted.stdout, quoted.stderr);
      noPlanted(file.stdout, file.stderr);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('brak plików env i sekretów nie jest unbound variable', () => {
    const L = layout();
    try {
      rmSync(stagingPath(L), { force: true });
      rmSync(testmodePath(L), { force: true });
      writeAlert(L, false, false);
      rmSync(mailFromPath(L), { force: true });
      const res = alarm(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(missingLine(res.stdout)).toMatch(/brak alert\.to, resend\.key, MAIL_FROM$/);
      expect(res.stdout).toContain('rc=1');
      expect(res.stderr).not.toMatch(/unbound variable|MAIL_FROM/);
      noCurl(L);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('requests.err: obcięcie, rozmiar i blokada run.lock', () => {
  const NIGHT = 'nocny blad: marker last.err';

  it('każdy przebieg obcina requests.err do zera i nie rusza last.err', () => {
    const L = layout();
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      const reqErr = join(L.ctl, 'private', 'requests.err');
      writeFileSync(lastErr, `${NIGHT}\n`);
      writeFileSync(reqErr, 'x'.repeat(200_000));
      const res = run(L, 'requests.sh');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(statSync(reqErr).size).toBe(0);
      expect(readFileSync(lastErr, 'utf8')).toContain(NIGHT);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('błąd restic przy usuwaniu trafia do requests.err, nie do last.err', () => {
    const L = layout();
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      const older = SNAP_B;
      const newer = SNAP_A;
      writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify([
        { id: newer, short_id: newer.slice(0, 8), time: '2026-10-04T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 10 } },
        { id: older, short_id: older.slice(0, 8), time: '2026-10-03T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 11 } },
      ]));
      writeFileSync(lastErr, `${NIGHT}\n`);
      renameSync(join(L.stubs, 'restic'), join(L.stubs, 'restic.real'));
      writeExec(join(L.stubs, 'restic'), `#!/bin/bash
if [[ " \$* " == *" forget "* ]]; then echo 'REQERR-MARKER forget failed' >&2; exit 1; fi
exec ${JSON.stringify(join(L.stubs, 'restic.real'))} "$@"
`);
      writeFileSync(join(L.ctl, 'requests', `delete-${older.slice(0, 8)}.json`), '{}\n');
      const res = run(L, 'requests.sh');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const reqErr = readFileSync(join(L.ctl, 'private', 'requests.err'), 'utf8');
      expect(reqErr).toContain('REQERR-MARKER');
      expect(readFileSync(lastErr, 'utf8')).toBe(`${NIGHT}\n`);
      expect(`${res.stdout}\n${res.stderr}`).not.toContain('REQERR-MARKER');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('backup.sh na starcie czyści last.err z poprzedniej nocy', () => {
    const L = layout();
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      writeFileSync(lastErr, `${NIGHT}\n`);
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readFileSync(lastErr, 'utf8')).not.toContain(NIGHT);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('gdy run.lock jest zajęty, requests kończy się zerem i nie rusza last.err ani requests.err', () => {
    const L = layout();
    const lock = join(L.ctl, 'state', 'run.lock');
    const holder = spawn('flock', ['-n', lock, 'sleep', '30'], { stdio: 'ignore' });
    try {
      const lastErr = join(L.ctl, 'private', 'last.err');
      const reqErr = join(L.ctl, 'private', 'requests.err');
      writeFileSync(lastErr, `${NIGHT}\n`);
      writeFileSync(reqErr, 'OLD-REQUESTS\n');
      let held = false;
      for (let i = 0; i < 40; i++) {
        if (spawnSync('flock', ['-n', '-E', '86', lock, 'true']).status === 86) { held = true; break; }
        spawnSync('sleep', ['0.05']);
      }
      expect(held).toBe(true);
      const res = run(L, 'requests.sh');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('job w toku');
      expect(readFileSync(lastErr, 'utf8')).toBe(`${NIGHT}\n`);
      expect(readFileSync(reqErr, 'utf8')).toBe('OLD-REQUESTS\n');
    } finally {
      holder.kill('SIGTERM');
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});
