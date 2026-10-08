import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { MongodumpDumper } from '../../src/backup/service.js';

const BACKUP_DB = fileURLToPath(new URL('../../deploy/staging/backup-db.sh', import.meta.url));
const RESTORE_DB = fileURLToPath(new URL('../../deploy/staging/restore-db.sh', import.meta.url));
const HOST_SH = fileURLToPath(new URL('../../ops/backup/glucohost-backup.sh', import.meta.url));
const PASS = 'Qa70 Canary@';

function writeExec(path: string, body: string) {
  writeFileSync(path, body, { mode: 0o755 });
}

function gzOf(sql: string): Buffer {
  return gzipSync(Buffer.from(sql));
}

/** Atrapa `docker` dla backup-db.sh / restore-db.sh. Stan bazy jest plikiem, nie Postgresem. */
function stagingDockerStub(): string {
  return `#!/bin/bash
set -u
printf '%s\\n' "$*" >> "\${STUB_LOG:?}"
line="$*"
if [[ "$line" == *pg_dump* ]]; then
  if [ "\${STUB_PG_DUMP_RC:-0}" != 0 ]; then exit "$STUB_PG_DUMP_RC"; fi
  if [ -n "\${STUB_PG_DUMP_EMPTY:-}" ]; then exit 0; fi
  printf '%s\\n' "-- stub dump marker=\${STUB_DB_MARKER:-ORIGINAL}"
  exit 0
fi
if [[ "$line" == *psql* ]]; then
  sql=$(cat || true)
  printf '%s\\n' "$line" >> "\${STUB_PSQL_ARGV:?}"
  if [[ "$line" == *"-c"* ]]; then
    if [[ "$line" == *"DROP SCHEMA"* ]]; then printf '%s\\n' EMPTY > "\${STUB_DB:?}"; fi
    exit 0
  fi
  printf '%s' "$sql" > "\${STUB_PSQL_SQL:?}"
  if [ -n "\${STUB_PSQL_RC:-}" ]; then exit "$STUB_PSQL_RC"; fi
  if printf '%s\\n' "$sql" | grep -qx 'COMMIT;'; then printf '%s\\n' RESTORED > "\${STUB_DB:?}"; fi
  exit 0
fi
echo "nieobsłużone docker: $line" >&2
exit 1
`;
}

function stagingEnv(dir: string, state: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ...extra,
    PATH: `${dir}:${process.env.PATH ?? ''}`,
    STUB_LOG: join(state, 'docker.log'),
    STUB_DB: join(state, 'db.txt'),
    STUB_PSQL_ARGV: join(state, 'psql.argv'),
    STUB_PSQL_SQL: join(state, 'psql.sql'),
    STUB_DB_MARKER: 'ORIGINAL',
  };
}

function copyScript(src: string, dir: string, name: string) {
  const dest = join(dir, name);
  writeFileSync(dest, readFileSync(src));
  chmodSync(dest, 0o755);
  return dest;
}

describe('backup-db.sh: błąd potoku nie zostawia .sql.gz', () => {
  it('pg_dump kończy się błędem: kod != 0 i brak pliku wynikowego', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-bakdb-'));
    const state = join(dir, 'state');
    mkdirSync(state);
    try {
      writeExec(join(dir, 'docker'), stagingDockerStub());
      const script = copyScript(BACKUP_DB, dir, 'backup-db.sh');
      const run = spawnSync('bash', [script], {
        env: stagingEnv(dir, state, { STUB_PG_DUMP_RC: '1' }),
        encoding: 'utf8',
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).not.toBe(0);
      const backups = existsSync(join(dir, 'backups')) ? readdirSync(join(dir, 'backups')) : [];
      expect(backups.filter((n) => n.endsWith('.sql.gz') || n.includes('partial'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('udany zrzut zostawia niepusty gzip', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-bakdb-'));
    const state = join(dir, 'state');
    mkdirSync(state);
    try {
      writeExec(join(dir, 'docker'), stagingDockerStub());
      const script = copyScript(BACKUP_DB, dir, 'backup-db.sh');
      const run = spawnSync('bash', [script], { env: stagingEnv(dir, state), encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      const files = readdirSync(join(dir, 'backups')).filter((n) => n.endsWith('.sql.gz'));
      expect(files).toHaveLength(1);
      const out = join(dir, 'backups', files[0]!);
      expect(statSync(out).size).toBeGreaterThan(20);
      expect(spawnSync('gzip', ['-t', out]).status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('restore-db.sh: DROP nie zostawia pustej bazy', () => {
  function prepare(extra: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'gh-restdb-'));
    const state = join(dir, 'state');
    mkdirSync(state);
    writeFileSync(join(state, 'db.txt'), 'ORIGINAL\n');
    writeExec(join(dir, 'docker'), stagingDockerStub());
    const script = copyScript(RESTORE_DB, dir, 'restore-db.sh');
    const dump = join(dir, 'incoming.sql.gz');
    writeFileSync(dump, gzOf('CREATE TABLE restored(id int);\n'));
    return { dir, state, script, dump, env: stagingEnv(dir, state, extra) };
  }

  it('kod 141 po treści z DROP nie kasuje bazy i mówi, jak cofnąć', () => {
    const t = prepare({ STUB_PSQL_RC: '141' });
    try {
      const run = spawnSync('bash', [t.script, t.dump], { env: t.env, input: 'TAK\n', encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(141);
      expect(readFileSync(join(t.state, 'db.txt'), 'utf8')).toBe('ORIGINAL\n');
      const text = `${run.stdout}\n${run.stderr}`;
      expect(text).toMatch(/Cofnięcie: \.\/restore-db\.sh backups\/pre-restore-/);
      const safety = readdirSync(join(t.dir, 'backups')).filter((n) => n.startsWith('pre-restore-') && n.endsWith('.sql.gz'));
      expect(safety).toHaveLength(1);
      const safetyPath = join(t.dir, 'backups', safety[0]!);
      expect(statSync(safetyPath).size).toBeGreaterThan(20);
      expect(spawnSync('gzip', ['-t', safetyPath]).status).toBe(0);
      const argv = readFileSync(join(t.state, 'psql.argv'), 'utf8');
      expect(argv).not.toContain('DROP SCHEMA');
      const sql = readFileSync(join(t.state, 'psql.sql'), 'utf8');
      expect(sql.startsWith('BEGIN;\nDROP SCHEMA public CASCADE;\n')).toBe(true);
      expect(sql.trimEnd().endsWith('COMMIT;')).toBe(true);
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });

  it('pusty zrzut bieżącej bazy przerywa przywracanie i nie tyka schematu', () => {
    const t = prepare({ STUB_PG_DUMP_EMPTY: '1' });
    try {
      const run = spawnSync('bash', [t.script, t.dump], { env: t.env, input: 'TAK\n', encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).not.toBe(0);
      expect(readFileSync(join(t.state, 'db.txt'), 'utf8')).toBe('ORIGINAL\n');
      expect(existsSync(join(t.state, 'psql.argv'))).toBe(false);
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });

  it('udane przywrócenie commituje i podaje plik cofnięcia', () => {
    const t = prepare();
    try {
      const run = spawnSync('bash', [t.script, t.dump], { env: t.env, input: 'TAK\n', encoding: 'utf8' });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
      expect(readFileSync(join(t.state, 'db.txt'), 'utf8')).toBe('RESTORED\n');
      expect(`${run.stdout}\n${run.stderr}`).toMatch(/Cofnięcie: \.\/restore-db\.sh backups\/pre-restore-/);
    } finally {
      rmSync(t.dir, { recursive: true, force: true });
    }
  });
});

describe('glucohost-backup.sh: hasło Mongo poza argv', () => {
  it('mongodump dostaje --config 0600, a plik znika w trap', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-hostbak-'));
    const bin = join(dir, 'bin');
    const base = join(dir, 'base');
    const staging = join(dir, 'staging');
    mkdirSync(bin);
    mkdirSync(staging, { recursive: true });
    writeFileSync(join(staging, '.env.staging'), 'MAIL_FROM=backup@example.test\n');
    writeFileSync(join(dir, 'restic.pass'), 'restic-not-the-mongo-password\n', { mode: 0o600 });
    writeFileSync(join(dir, 'backup.env'), [
      `STAGING_DIR=${staging}`,
      `RESTIC_PASSWORD_FILE=${join(dir, 'restic.pass')}`,
      `REPO_DISK=${join(dir, 'repo')}`,
      `BACKUP_BASE=${base}`,
      '',
    ].join('\n'));
    writeExec(join(bin, 'restic'), `#!/bin/bash
if [[ "$*" == *snapshots* ]]; then echo '[]'; exit 0; fi
if [[ "$*" == *backup* ]]; then
  printf '%s\\n' '{"message_type":"summary","snapshot_id":"abc123"}'
  exit 0
fi
exit 0
`);
    writeExec(join(bin, 'mongodump'), `#!/bin/bash
printf '%s\\n' "$*" >> "\${STUB_MONGO_ARGV:?}"
tr '\\0' ' ' < /proc/self/cmdline >> "\${STUB_MONGO_ARGV:?}"
printf '\\n' >> "\${STUB_MONGO_ARGV:?}"
cfg=""
for a in "$@"; do
  case "$a" in
    --config=*) cfg="\${a#--config=}" ;;
  esac
done
if [ -n "$cfg" ] && [ -f "$cfg" ]; then
  stat -c %a "$cfg" > "\${STUB_MONGO_MODE:?}"
  cp -a "$cfg" "\${STUB_MONGO_CFG_COPY:?}"
  printf '%s\\n' "$cfg" > "\${STUB_MONGO_CFG_PATH:?}"
fi
printf 'hello' | gzip
exit 0
`);
    writeExec(join(bin, 'docker'), `#!/bin/bash
printf '%s\\n' "$*" >> "\${STUB_DOCKER_ARGV:?}"
line="$*"
if [[ "$line" == *pg_dump* ]]; then
  printf '%s\\n' 'CREATE TABLE t(id int);'
  exit 0
fi
if [[ "$line" == *"ps --status running --services"* ]]; then
  printf '%s\\n' mongo
  exit 0
fi
if [[ "$line" == *mongo* ]]; then
  prev=""
  script=""
  for a in "$@"; do
    if [ "$prev" = "-c" ]; then script=$a; fi
    prev=$a
  done
  if [ -n "$script" ]; then
    sh -c "$script"
    exit $?
  fi
  exec sh -s
fi
echo "nieobsłużone docker: $line" >&2
exit 1
`);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      GH_BACKUP_CONF: join(dir, 'backup.env'),
      MONGO_INITDB_ROOT_USERNAME: 'mongoadmin',
      MONGO_INITDB_ROOT_PASSWORD: PASS,
      STUB_MONGO_ARGV: join(dir, 'mongo.argv'),
      STUB_MONGO_MODE: join(dir, 'mongo.mode'),
      STUB_MONGO_CFG_COPY: join(dir, 'mongo.yml.copy'),
      STUB_MONGO_CFG_PATH: join(dir, 'mongo.path'),
      STUB_DOCKER_ARGV: join(dir, 'docker.argv'),
    };
    try {
      const run = spawnSync('bash', [HOST_SH, 'nightly'], { env, encoding: 'utf8', timeout: 20000 });
      const argv = existsSync(join(dir, 'mongo.argv')) ? readFileSync(join(dir, 'mongo.argv'), 'utf8') : '';
      const dockerArgv = existsSync(join(dir, 'docker.argv')) ? readFileSync(join(dir, 'docker.argv'), 'utf8') : '';
      expect(run.status, `${run.stdout}\n${run.stderr}\nARGV:\n${argv}\nDOCKER:\n${dockerArgv}`).toBe(0);
      expect(argv, 'argv mongodump').not.toContain('Qa70');
      expect(argv).toContain('--config=');
      expect(argv).not.toContain('-p ');
      expect(dockerArgv).not.toContain(PASS);
      expect(readFileSync(join(dir, 'mongo.mode'), 'utf8').trim()).toBe('600');
      const cfg = readFileSync(join(dir, 'mongo.yml.copy'), 'utf8');
      expect(cfg).toBe('uri: "mongodb://mongoadmin:Qa70%20Canary%40@127.0.0.1:27017/?authSource=admin"\n');
      const cfgPath = readFileSync(join(dir, 'mongo.path'), 'utf8').trim();
      expect(existsSync(cfgPath)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('MongodumpDumper: hasło tylko w pliku --config', () => {
  function fakeTool(log: string): string {
    return `#!/bin/bash
printf '%s\\n' "$0" >> "${log}.argv"
printf '%s\\n' "$*" >> "${log}.argv"
cat /proc/self/environ > "${log}.env"
cfg=""
arch=""
prev=""
for a in "$@"; do
  case "$a" in
    --config=*) cfg="\${a#--config=}" ;;
    --archive=*) arch="\${a#--archive=}" ;;
  esac
  if [ "$prev" = "--config" ]; then cfg=$a; fi
  prev=$a
done
if [ -n "$cfg" ] && [ -f "$cfg" ]; then
  stat -c %a "$cfg" > "${log}.mode"
  cp -a "$cfg" "${log}.cfg"
  printf '%s\\n' "$cfg" > "${log}.path"
fi
cat > "${log}.stdin" || true
if [ -n "$arch" ]; then printf 'archived' > "$arch"; else printf 'archived'; fi
exit 0
`;
  }

  it('dump i restore nie wkładają hasła do argv i kasują plik 0600', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gh-dumper-'));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const log = join(dir, 'tool');
    writeExec(join(bin, 'mongodump'), fakeTool(log));
    writeExec(join(bin, 'mongorestore'), fakeTool(log));
    const prev = process.env.PATH;
    process.env.PATH = `${bin}:${prev ?? ''}`;
    try {
      const src = readFileSync(fileURLToPath(new URL('../../src/backup/service.ts', import.meta.url)), 'utf8');
      expect(src).toContain("trap 'rm -f \"$cfg\"' EXIT");
      expect(src).not.toContain('GH_URI');
      expect(src).not.toContain('--uri');

      const dumper = new MongodumpDumper('mongo.internal:27017');
      // AUD-120: archiwum prosto do pliku (--archive=<plik>), nie przez stdout do pamięci
      const archiveFile = join(dir, 'dump.archive');
      await dumper.dumpToFile({ db: 'ns_a', user: 'owner', password: PASS }, archiveFile);
      expect(readFileSync(archiveFile, 'utf8')).toBe('archived');
      const argv = readFileSync(`${log}.argv`, 'utf8');
      expect(argv).not.toContain('Qa70');
      expect(argv).toContain('--config=');
      expect(readFileSync(`${log}.env`, 'utf8')).not.toContain('Qa70');
      expect(readFileSync(`${log}.mode`, 'utf8').trim()).toBe('600');
      expect(readFileSync(`${log}.cfg`, 'utf8')).toBe(
        `uri: "mongodb://owner:${encodeURIComponent(PASS)}@mongo.internal:27017/ns_a?authSource=ns_a"\n`,
      );
      expect(existsSync(readFileSync(`${log}.path`, 'utf8').trim())).toBe(false);

      rmSync(`${log}.argv`);
      const target = `mongodb://owner:${encodeURIComponent(PASS)}@clean:27017/ns_a?authSource=ns_a`;
      const archive = Buffer.from('archive-bytes');
      await dumper.restore({ targetUri: target, db: 'ns_a', data: archive });
      const argv2 = readFileSync(`${log}.argv`, 'utf8');
      expect(argv2).not.toContain('Qa70');
      expect(argv2).toContain('mongorestore');
      expect(argv2).toContain('--config=');
      expect(readFileSync(`${log}.stdin`)).toEqual(archive);
      expect(existsSync(readFileSync(`${log}.path`, 'utf8').trim())).toBe(false);
      expect(readFileSync(`${log}.cfg`, 'utf8')).toContain('uri: ');
    } finally {
      process.env.PATH = prev;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
