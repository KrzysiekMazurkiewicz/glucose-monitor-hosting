import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CANARY, writeExec } from '../helpers/backup-container.js';

/*
 * backend/deploy/release/10-drill.sh (deployment of the drill container) run the way it runs in production (`sh -s` with the script on stdin),
 * against a stub of docker and throw-away directories. The step must change nothing but the drill: not the backup container, not its files, not secrets/.
 */

const BACKEND = fileURLToPath(new URL('../..', import.meta.url));
const STEP = join(BACKEND, 'deploy/release/10-drill.sh');
const BCT = 'glucohost-backup';
const CT = 'glucohost-drill';

// docker stub: logs every call to STUB_LOG and answers `inspect`, `info`, `compose`, `run`, `exec` and `logs` from STUB_* variables.
const DOCKER = `#!/bin/bash
printf '%s\\n' "docker $*" >> "\${STUB_LOG:?}"
cmd=$1; shift
case "$cmd" in
  info) echo "\${STUB_DOCKER_ROOT:?}"; exit 0 ;;
  inspect)
    name=$1; fmt=$3
    if [ "$name" = ${BCT} ]; then
      case "$fmt" in
        *'"/ctl/state"'*) echo "$STUB_STATE_SRC" ;;
        *'"/run/secrets"'*) echo "$STUB_SEC_SRC" ;;
        *working_dir*) echo "$STUB_BC" ;;
        *State.Status*) echo "\${STUB_BCT_STATE:-running}" ;;
      esac
      exit 0
    fi
    [ "\${STUB_CT_ABSENT:-}" != 1 ] || exit 1
    case "$fmt" in
      *State.Health*) echo "\${STUB_HEALTH:-healthy}" ;;
      *State.Status*) echo "\${STUB_CT_STATE:-running}" ;;
      *Source*) printf '%s\\n' "\${STUB_CT_SOURCES:-/nas/state /nas/secrets/restic.drill.pass /nas/secrets/rclone.conf /nas/secrets/hc.drill.url}" | tr ' ' '\\n' ;;
      *Mounts*) printf '%s\\n' "\${STUB_CT_MOUNTS:-/ctl/state /run/secrets/restic.drill.pass /run/secrets/rclone.conf /run/secrets/hc.drill.url}" | tr ' ' '\\n' ;;
      *Config.User*) echo "\${STUB_CT_USER:-1000:100}" ;;
      *ReadonlyRootfs*) echo "\${STUB_CT_RO:-true}" ;;
      *Config.Image*) echo glucohost-drill:restic-0.19.1 ;;
    esac
    exit 0 ;;
  compose)
    shift 2
    case "$1" in
      build) echo "#1 building (stub)"; exit "\${STUB_BUILD_RC:-0}" ;;
      up) echo "Container ${CT} Started"; exit "\${STUB_UP_RC:-0}" ;;
      down) echo "Container ${CT} Removed"; exit "\${STUB_DOWN_RC:-0}" ;;
    esac
    exit 0 ;;
  run)
    echo "restic 0.19.1 compiled with go1.25"; echo "rclone v1.75.1"; echo "db version v7.0.43"
    exit "\${STUB_RUN_RC:-0}" ;;
  exec)
    [ "$1" = -d ] && shift
    shift
    case "$1" in
      stat) echo "\${STUB_FS:-tmpfs}" ;;
      test) case "$4" in /run/secrets/restic.pass) exit "\${STUB_RESTIC_PASS_PRESENT:-0}" ;; *) exit "\${STUB_BACKUP_PRESENT:-0}" ;; esac ;;
      jq) jq -r "$3" "$STUB_MANIFEST" ;;
      sh) echo "restic 0.19.1"; echo "db version v7.0.43"; echo "v24.21.0" ;;
      /app/restore-drill-local.sh)
        if [ "\${STUB_DRILL_NOWRITE:-}" != 1 ]; then
          t="$(date -u +%FT%TZ).$RANDOM"
          jq --arg o "\${STUB_DRILL_OUTCOME:-ok}" --arg t "$t" \\
            '.drills = ((.drills // []) + [{started_utc:$t, finished_utc:$t, outcome:$o, failure_class:(if $o == "ok" then null else "restore_error" end), duration_s:1, source:"offsite", password_source:"separate"}])' \\
            "$STUB_MANIFEST" > "$STUB_MANIFEST.new" && mv "$STUB_MANIFEST.new" "$STUB_MANIFEST"
        fi ;;
    esac
    exit 0 ;;
  logs) exit 0 ;;
esac
exit 0
`;

interface StepLayout {
  root: string;
  bc: string;
  dd: string;
  state: string;
  secrets: string;
  sd: string;
  stubs: string;
  log: string;
  manifest: string;
}

/** `drillPass`: restic.drill.pass is there (default), empty or missing. The restic.pass of the backup container is always there, as on the NAS. */
function stepLayout(opts: { drillPass?: 'file' | 'empty' | 'none'; hc?: boolean; rclone?: boolean } = {}): StepLayout {
  const root = mkdtempSync(join(tmpdir(), 'gh-drill-step-'));
  const L: StepLayout = {
    root, bc: join(root, 'backup'), dd: join(root, 'drill-ctl'), state: join(root, 'backup-state'), secrets: join(root, 'secrets'),
    sd: join(root, 'deploy-state'), stubs: join(root, 'stubs'), log: join(root, 'docker.log'), manifest: join(root, 'manifest.json'),
  };
  for (const d of [L.bc, L.state, L.secrets, L.sd, L.stubs, join(root, 'docker-root'), join(L.bc, 'scripts')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(L.bc, 'docker-compose.yml'), 'services: {}\n');
  writeFileSync(join(L.bc, '.env'), `BACKUP_MARKER=${CANARY}\n`, { mode: 0o600 });
  writeFileSync(join(L.bc, 'scripts', 'backup.sh'), '#!/bin/bash\n');
  const drillPass = opts.drillPass ?? 'file';
  if (drillPass === 'file') writeFileSync(join(L.secrets, 'restic.drill.pass'), `${CANARY}-drill\n`, { mode: 0o600 });
  if (drillPass === 'empty') writeFileSync(join(L.secrets, 'restic.drill.pass'), '', { mode: 0o600 });
  writeFileSync(join(L.secrets, 'restic.pass'), `${CANARY}-backup\n`, { mode: 0o600 });
  if (opts.rclone !== false) writeFileSync(join(L.secrets, 'rclone.conf'), `[gdrive]\ntype = drive\ntoken = ${CANARY}-token\n`, { mode: 0o600 });
  if (opts.hc) writeFileSync(join(L.secrets, 'hc.drill.url'), `https://hc.example.test/ping/${CANARY}\n`, { mode: 0o600 });
  writeFileSync(L.manifest, `${JSON.stringify({ version: 1, drills: [], last_restore_test: null, components: { restore_test: { status: 'never_run', last_ok_utc: null, detail: null } } })}\n`);
  writeExec(join(L.stubs, 'docker'), DOCKER);
  return L;
}

function step(L: StepLayout, env: Record<string, string> = {}) {
  return spawnSync('sh', ['-s'], {
    input: readFileSync(STEP, 'utf8'),
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      ...process.env,
      PATH: `${L.stubs}:${process.env.PATH ?? ''}`,
      MODE: 'deploy',                                      // vitest itself exports MODE=test: the step reads MODE from the environment
      SD: L.sd,
      HM_NOW: '1200',
      MIN_FREE_DOCKER_MB: '1',
      MIN_FREE_RAM_MB: '1',
      HEALTH_TRIES: '2',
      HEALTH_POLL_S: '0',
      RUN_TRIES: '3',
      POLL_S: '0',
      STUB_LOG: L.log,
      STUB_DOCKER_ROOT: join(L.root, 'docker-root'),
      STUB_STATE_SRC: L.state,
      STUB_SEC_SRC: L.secrets,
      STUB_BC: L.bc,
      STUB_MANIFEST: L.manifest,
      ...env,
    },
  });
}

const deploy = (L: StepLayout, env: Record<string, string> = {}) => step(L, { SHA: 'abc1234', COPY: BACKEND, ...env });
const out = (r: { stdout: string; stderr: string }) => `${r.stdout}\n${r.stderr}`;
const dockerLog = (L: StepLayout) => (existsSync(L.log) ? readFileSync(L.log, 'utf8') : '');
/** Docker calls that are neither `inspect` nor `info` (the only things a step that stops early may do). */
const dockerChanges = (L: StepLayout) => dockerLog(L).split('\n').filter((l) => l && !/^docker (inspect|info) /.test(l));

/** Path -> sha256 and mode of every file under `dir` (to prove that a directory was not touched). */
function snapshot(dir: string): Record<string, string> {
  const res: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else res[p.slice(dir.length)] = `${createHash('sha256').update(readFileSync(p)).digest('hex')} ${(st.mode & 0o777).toString(8)}`;
    }
  };
  walk(dir);
  return res;
}

describe('krok 10 (drill): źródło skryptu i warunki wstępne', () => {
  it('wczytanie z DRILL_SOURCE_ONLY nie uruchamia niczego (ani dockera)', () => {
    const L = stepLayout();
    const res = spawnSync('sh', ['-c', '. "$1" && type deploy >/dev/null && type check_sandbox >/dev/null && echo loaded', 'x', STEP], {
      encoding: 'utf8', env: { ...process.env, PATH: `${L.stubs}:${process.env.PATH ?? ''}`, DRILL_SOURCE_ONLY: '1', STUB_LOG: L.log },
    });
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout.trim()).toBe('loaded');
    expect(dockerLog(L)).toBe('');
  });

  it('nie czyta sekretów: żadne cat/odczyt plików z secrets/, tylko testy -s i ścieżki (jedyny wyjątek: has_url_line, cichy grep -q na pliku z adresem pingu)', () => {
    const code = readFileSync(STEP, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    expect(code).not.toMatch(/\bcat\b[^\n]*\$(\{)?(sec_src|pass_file|hc_file)/);
    expect(code).not.toMatch(/<\s*"?\$(\{)?(sec_src|pass_file|hc_file)/);
    expect(code).not.toMatch(/\.\s+"?\$(\{)?(sec_src|pass_file)/);
    expect(code).not.toMatch(/rm\s+-[a-z]*r[a-z]*f?\s+"?\$(\{)?(BC|sec_src|state_src)/);
    expect(code).toContain('main </dev/null');
    // CONTRACT CHANGE (N8): the one look into a secret file: quiet (-q), no value kept, only for the ping address, and only through has_url_line
    expect(code).toContain('has_url_line() { grep -qE \'^[[:space:]]*[^#[:space:]]\' "$1" 2>/dev/null; }');
    expect(code.split('\n').filter((l) => /\bgrep\b/.test(l) && /\$\{?(sec_src|pass_file|hc_file)\b/.test(l))).toEqual([]);
    const calls = code.split('\n').filter((l) => /\bhas_url_line "/.test(l));
    expect(calls).toHaveLength(2);
    for (const l of calls) expect(l).toMatch(/has_url_line "\$sec_src\/(hc\.drill\.url|healthchecks\.restore\.url)"/);
  });

  it.each(['0050', '0059', '0100', '0129', '0130'])('okno nocnej kopii (%s): deploy zatrzymuje się przed jakąkolwiek zmianą', (hm) => {
    const L = stepLayout();
    const res = deploy(L, { HM_NOW: hm });
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('STOP: jest');
    expect(res.stdout).toContain('00:50-01:30');
    expect(existsSync(L.dd)).toBe(false);
    expect(dockerChanges(L)).toEqual([]);
  });

  it.each(['0049', '0131', '0600', '2359'])('poza oknem (%s) deploy idzie dalej (zatrzymuje go dopiero próg wolnego miejsca)', (hm) => {
    const L = stepLayout();
    const res = deploy(L, { HM_NOW: hm, MIN_FREE_DOCKER_MB: '999999999' });
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('STOP: za mało miejsca dla dockera');
    expect(res.stdout).not.toContain('okno nocnej kopii');
  });

  it('MODE=run w oknie nocnej kopii: STOP bez uruchamiania drilla', () => {
    const L = stepLayout();
    const res = step(L, { MODE: 'run', HM_NOW: '0100' });
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('STOP: jest 0100');
    expect(dockerLog(L)).not.toContain('exec -d');
  });

  it('wymaga SHA (7 znaków szesnastkowych) i COPY', () => {
    const L = stepLayout();
    const noSha = step(L, { COPY: BACKEND });
    expect(noSha.status).not.toBe(0);
    expect(out(noSha)).toMatch(/SHA/);
    const noCopy = step(L, { SHA: 'abc1234' });
    expect(noCopy.status).not.toBe(0);
    expect(out(noCopy)).toMatch(/COPY/);
    for (const sha of ['ZZZZZZZ', 'abc123', 'abc12345', 'ABC1234']) {
      const r = deploy(L, { SHA: sha });
      expect(r.status, sha).toBe(1);
      expect(r.stdout, sha).toMatch(/STOP: SHA ma mieć 7 znaków/);
    }
    expect(dockerLog(L)).toBe('');
  });

  it.each([
    ['COPY bez plików drilla', { COPY: '__EMPTY__' }, undefined, /STOP: brak .*Dockerfile\.drill/],
    ['kontener kopii nie działa', { STUB_BCT_STATE: 'exited' }, undefined, /STOP: kontener glucohost-backup nie działa/],
    ['brak rclone.conf', {}, { rclone: false }, /STOP: brak secrets\/rclone\.conf/],
    ['brak restic.drill.pass (restic.pass kopii jest, ale drill go nie dostaje)', {}, { drillPass: 'none' as const }, /STOP: brak secrets\/restic\.drill\.pass \(albo pusty\).*nie kopiuj restic\.pass/],
    ['pusty restic.drill.pass', {}, { drillPass: 'empty' as const }, /STOP: brak secrets\/restic\.drill\.pass \(albo pusty\)/],
    ['za mało miejsca dla dockera', { MIN_FREE_DOCKER_MB: '999999999' }, undefined, /STOP: za mało miejsca dla dockera/],
    ['za mało wolnej pamięci', { MIN_FREE_RAM_MB: '999999999' }, undefined, /STOP: za mało wolnej pamięci/],
  ] as Array<[string, Record<string, string>, Parameters<typeof stepLayout>[0], RegExp]>)('STOP bez żadnej zmiany: %s', (_name, env, opts, msg) => {
    const L = stepLayout(opts);
    const empty = mkdtempSync(join(tmpdir(), 'gh-drill-empty-'));
    const before = { bc: snapshot(L.bc), sec: snapshot(L.secrets) };
    const res = deploy(L, Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v === '__EMPTY__' ? empty : v])));
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toMatch(msg);
    expect(dockerChanges(L)).toEqual([]);
    expect(snapshot(L.bc)).toEqual(before.bc);
    expect(snapshot(L.secrets)).toEqual(before.sec);
    expect(out(res)).not.toContain(CANARY);
    expect(existsSync(L.dd), 'not even an empty directory of the drill is left behind').toBe(false);
  });
});

describe('krok 10 (drill): wdrożenie', () => {
  const ENV_KEYS = ['DRILL_STATE_DIR', 'DRILL_PASS_FILE', 'DRILL_RCLONE_CONF', 'DRILL_HC_FILE', 'DRILL_MEM', 'DRILL_TMPFS_MB'];

  it('kopiuje pliki, zapisuje .env (same ścieżki, tryb 600), buduje, sprawdza obraz, uruchamia i sprawdza piaskownicę; hasło to restic.drill.pass, mimo że obok leży restic.pass kopii', () => {
    const L = stepLayout({ hc: true });
    expect(existsSync(join(L.secrets, 'restic.pass')), 'as on the NAS: the backup container has its own restic.pass next to it').toBe(true);
    const before = { bc: snapshot(L.bc), sec: snapshot(L.secrets), state: snapshot(L.state) };
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('hasło drilla: secrets/restic.drill.pass');
    expect(res.stdout).toContain('jest secrets/hc.drill.url');
    expect(res.stdout).toContain('=== KROK 10 ZAKOŃCZONY');
    expect(res.stdout).toMatch(/piaskownica: tmpfs w \/drill i \/ctl\/private, brak \/backup, docker\.sock i restic\.pass/);
    expect(res.stdout).not.toMatch(/shared|wspóln/i);
    // files of the drill, with the executable bit on the scripts
    for (const f of ['Dockerfile.drill', 'docker-compose.drill.yml', '.dockerignore', 'scripts/restore-drill-local.sh', 'scripts/drill-verify.mjs', 'scripts/entrypoint.drill.sh']) {
      expect(existsSync(join(L.dd, f)), f).toBe(true);
    }
    expect(statSync(join(L.dd, 'scripts/restore-drill-local.sh')).mode & 0o777).toBe(0o755);
    expect(statSync(join(L.dd, 'scripts/drill-verify.mjs')).mode & 0o777).toBe(0o755);
    // .env: paths and resources only
    const env = readFileSync(join(L.dd, '.env'), 'utf8');
    expect(statSync(join(L.dd, '.env')).mode & 0o777).toBe(0o600);
    expect(env.split('\n').filter(Boolean).map((l) => l.split('=')[0])).toEqual(ENV_KEYS);
    expect(env).toContain(`DRILL_STATE_DIR=${L.state}\n`);
    expect(env).toContain(`DRILL_PASS_FILE=${join(L.secrets, 'restic.drill.pass')}\n`);
    expect(env).toContain(`DRILL_RCLONE_CONF=${join(L.secrets, 'rclone.conf')}\n`);
    expect(env).toContain(`DRILL_HC_FILE=${join(L.secrets, 'hc.drill.url')}\n`);
    expect(env, 'the backup container\'s password file is nowhere in what the drill is given').not.toMatch(/restic\.pass/);
    expect(env).not.toContain('PASSWORD_SOURCE');
    expect(readFileSync(join(L.dd, 'docker-compose.drill.yml'), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')).not.toMatch(/restic\.pass/);
    expect(env).toContain('DRILL_MEM=1536m\n');
    expect(env).toContain('DRILL_TMPFS_MB=1024\n');
    // nothing but the drill changed: not the backup container's directory, not secrets/, not state/
    expect(snapshot(L.bc)).toEqual(before.bc);
    expect(snapshot(L.secrets)).toEqual(before.sec);
    expect(snapshot(L.state)).toEqual(before.state);
    // docker: only the drill's compose and image; the backup container is only inspected
    const log = dockerLog(L).trim().split('\n');
    expect(log).toContain(`docker compose -f ${L.dd}/docker-compose.drill.yml build drill`);
    expect(log).toContain(`docker compose -f ${L.dd}/docker-compose.drill.yml up -d drill`);
    expect(log.findIndex((l) => l.includes(' build drill'))).toBeLessThan(log.findIndex((l) => l.startsWith('docker run ')));
    expect(log.findIndex((l) => l.startsWith('docker run '))).toBeLessThan(log.findIndex((l) => l.includes(' up -d drill')));
    expect(log.some((l) => /^docker run .* glucohost-drill:restic-0\.19\.1 /.test(l) && l.includes('--network none'))).toBe(true);
    expect(log.filter((l) => l.includes(BCT)).every((l) => l.startsWith(`docker inspect ${BCT} `))).toBe(true);
    expect(log.filter((l) => /^docker (stop|rm|kill|restart|rmi|volume|network|system|prune|cp|commit|tag|push|pull)\b/.test(l))).toEqual([]);
    expect(out(res)).not.toContain(CANARY);
  });

  it('bez hc.drill.url: plik pingu zastępczy leży w katalogu drilla, nie w secrets/, a secrets/ zostaje nietknięty', () => {
    const L = stepLayout();
    const before = snapshot(L.secrets);
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('brak secrets/hc.drill.url: drill nie pinguje');
    const env = readFileSync(join(L.dd, '.env'), 'utf8');
    expect(env).toContain(`DRILL_PASS_FILE=${join(L.secrets, 'restic.drill.pass')}\n`);
    expect(env).toContain(`DRILL_HC_FILE=${join(L.dd, 'hc.drill.url.empty')}\n`);
    expect(statSync(join(L.dd, 'hc.drill.url.empty')).size).toBe(0);
    expect(snapshot(L.secrets)).toEqual(before);
    expect(out(res)).not.toContain(CANARY);
  });

  it('adres pingu pod starszą nazwą healthchecks.restore.url jest źródłem montowania (kontener widzi go jako hc.drill.url); plik zostaje nietknięty i nigdy nie jest wypisywany', () => {
    const L = stepLayout();
    writeFileSync(join(L.secrets, 'healthchecks.restore.url'), `https://hc.example.test/ping/${CANARY}-legacy\n`, { mode: 0o600 });
    const before = snapshot(L.secrets);
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('jest secrets/healthchecks.restore.url (starsza nazwa');
    const env = readFileSync(join(L.dd, '.env'), 'utf8');
    expect(env).toContain(`DRILL_HC_FILE=${join(L.secrets, 'healthchecks.restore.url')}\n`);
    expect(existsSync(join(L.dd, 'hc.drill.url.empty')), 'no placeholder next to a real file').toBe(false);
    expect(snapshot(L.secrets), 'the file of the owner is not touched, truncated included').toEqual(before);
    expect(readFileSync(join(L.secrets, 'healthchecks.restore.url'), 'utf8')).toContain(CANARY);
    expect(out(res)).not.toContain(CANARY);
    // restic.pass of the backup container is still nowhere in what the drill is given
    expect(env).not.toMatch(/restic\.pass/);
  });

  it('hc.drill.url wygrywa ze starszą nazwą, gdy są oba pliki; pusty hc.drill.url nie liczy się i daje starszą nazwę', () => {
    const L = stepLayout({ hc: true });
    writeFileSync(join(L.secrets, 'healthchecks.restore.url'), `https://hc.example.test/ping/${CANARY}-legacy\n`, { mode: 0o600 });
    expect(deploy(L).status).toBe(0);
    expect(readFileSync(join(L.dd, '.env'), 'utf8')).toContain(`DRILL_HC_FILE=${join(L.secrets, 'hc.drill.url')}\n`);
    const E = stepLayout();
    writeFileSync(join(E.secrets, 'hc.drill.url'), '', { mode: 0o600 });
    writeFileSync(join(E.secrets, 'healthchecks.restore.url'), `https://hc.example.test/ping/${CANARY}-legacy\n`, { mode: 0o600 });
    expect(deploy(E).status).toBe(0);
    expect(readFileSync(join(E.dd, '.env'), 'utf8')).toContain(`DRILL_HC_FILE=${join(E.secrets, 'healthchecks.restore.url')}\n`);
  });

  const TEMPLATE_ONLY = "# Dead-man's-switch ping after each good restore drill (healthchecks.io style).\n# (chmod 600): ONE line, the ping URL of the check.\n   # an indented comment\n\n";

  it('hc.drill.url z samymi komentarzami (skopiowany szablon) nie przesłania starszej nazwy healthchecks.restore.url: drill pinguje; pliki nietknięte i nie wypisane', () => {
    const L = stepLayout();
    writeFileSync(join(L.secrets, 'hc.drill.url'), TEMPLATE_ONLY, { mode: 0o600 });
    writeFileSync(join(L.secrets, 'healthchecks.restore.url'), `https://hc.example.test/ping/${CANARY}-legacy\n`, { mode: 0o600 });
    const before = snapshot(L.secrets);
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('jest secrets/healthchecks.restore.url (starsza nazwa');
    expect(readFileSync(join(L.dd, '.env'), 'utf8')).toContain(`DRILL_HC_FILE=${join(L.secrets, 'healthchecks.restore.url')}\n`);
    expect(existsSync(join(L.dd, 'hc.drill.url.empty')), 'no placeholder next to a real address').toBe(false);
    expect(snapshot(L.secrets)).toEqual(before);
    expect(out(res)).not.toContain(CANARY);
  });

  it('hc.drill.url z samymi komentarzami i bez starszej nazwy: drill nie pinguje (pusty plik zastępczy), komunikat mówi, że w pliku nie ma adresu, a plik właściciela zostaje', () => {
    const L = stepLayout();
    writeFileSync(join(L.secrets, 'hc.drill.url'), TEMPLATE_ONLY, { mode: 0o600 });
    const before = snapshot(L.secrets);
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('secrets/hc.drill.url nie ma linii z adresem');
    expect(res.stdout).toContain('drill nie pinguje');
    expect(readFileSync(join(L.dd, '.env'), 'utf8')).toContain(`DRILL_HC_FILE=${join(L.dd, 'hc.drill.url.empty')}\n`);
    expect(statSync(join(L.dd, 'hc.drill.url.empty')).size).toBe(0);
    expect(snapshot(L.secrets), 'the template of the owner is not truncated or replaced').toEqual(before);
  });

  it('hc.drill.url z adresem po komentarzach liczy się (pierwsza linia, która nie jest komentarzem), także gdy obok jest starsza nazwa', () => {
    const L = stepLayout();
    writeFileSync(join(L.secrets, 'hc.drill.url'), `${TEMPLATE_ONLY}https://hc.example.test/ping/${CANARY}-new\n`, { mode: 0o600 });
    writeFileSync(join(L.secrets, 'healthchecks.restore.url'), `https://hc.example.test/ping/${CANARY}-legacy\n`, { mode: 0o600 });
    const res = deploy(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('jest secrets/hc.drill.url');
    expect(res.stdout).not.toContain('starsza nazwa');
    expect(readFileSync(join(L.dd, '.env'), 'utf8')).toContain(`DRILL_HC_FILE=${join(L.secrets, 'hc.drill.url')}\n`);
    expect(out(res)).not.toContain(CANARY);
  });

  it('bez restic.drill.pass deploy się zatrzymuje (STOP), nawet gdy restic.pass kopii jest: nie ma już trybu wspólnego hasła, a nic nie zostaje zmienione', () => {
    const L = stepLayout({ drillPass: 'none' });
    const res = deploy(L);
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('STOP: brak secrets/restic.drill.pass');
    expect(res.stdout).not.toContain('=== 10/2');
    expect(res.stdout).not.toMatch(/shared|wspóln/i);
    expect(existsSync(L.dd)).toBe(false);
    expect(dockerChanges(L)).toEqual([]);
    expect(out(res)).not.toContain(CANARY);
  });

  it('zasoby z DRILL_MEM i DRILL_TMPFS_MB trafiają do .env', () => {
    const L = stepLayout();
    expect(deploy(L, { DRILL_MEM: '2g', DRILL_TMPFS_MB: '2048' }).status).toBe(0);
    const env = readFileSync(join(L.dd, '.env'), 'utf8');
    expect(env).toContain('DRILL_MEM=2g\n');
    expect(env).toContain('DRILL_TMPFS_MB=2048\n');
  });

  it('nieudana budowa albo kontrola obrazu: STOP (kod 1) i kontener nie jest uruchamiany', () => {
    for (const [env, msg] of [[{ STUB_BUILD_RC: '1' }, /STOP: budowa nieudana/], [{ STUB_RUN_RC: '1' }, /STOP: kontrola obrazu nieudana/]] as Array<[Record<string, string>, RegExp]>) {
      const L = stepLayout();
      const res = deploy(L, env);
      expect(res.status, out(res)).toBe(1);
      expect(res.stdout).toMatch(msg);
      expect(dockerLog(L)).not.toContain(' up -d drill');
    }
  });

  it.each([
    ['compose up kończy się błędem', { STUB_UP_RC: '1' }, /compose up zakończył się kodem 1.*MODE=rollback/s],
    ['kontener nie jest healthy', { STUB_HEALTH: 'starting' }, /nie jest healthy.*MODE=rollback/s],
    ['kontener widzi /backup', { STUB_CT_MOUNTS: '/ctl/state /backup' }, /widzi dysk kopii/],
    ['kontener widzi docker.sock', { STUB_CT_MOUNTS: '/ctl/state /var/run/docker.sock' }, /widzi dysk kopii albo docker\.sock/],
    ['zamontowany cały secrets/', { STUB_CT_MOUNTS: '/ctl/state /run/secrets' }, /cały katalog secrets\/ jest zamontowany/],
    ['kontener nie jest 1000:100', { STUB_CT_USER: 'root' }, /nie działa jako 1000:100/],
    ['system plików zapisywalny', { STUB_CT_RO: 'false' }, /nie jest tylko do odczytu/],
    ['/drill nie jest tmpfs', { STUB_FS: 'overlay' }, /\/drill nie jest tmpfs/],
    ['w kontenerze istnieje /backup', { STUB_BACKUP_PRESENT: '1' }, /w kontenerze istnieje \/backup/],
    ['restic.pass kopii zamontowany w kontenerze', { STUB_CT_MOUNTS: '/ctl/state /run/secrets/restic.pass' }, /jest zamontowany restic\.pass \(ma być tylko restic\.drill\.pass\)/],
    ['restic.pass kopii jako źródło montowania pod nazwą restic.drill.pass', { STUB_CT_SOURCES: '/nas/state /nas/secrets/restic.pass' }, /jest zamontowany restic\.pass \(ma być tylko restic\.drill\.pass\)/],
    ['w kontenerze istnieje /run/secrets/restic.pass', { STUB_RESTIC_PASS_PRESENT: '1' }, /w kontenerze istnieje \/run\/secrets\/restic\.pass/],
  ] as Array<[string, Record<string, string>, RegExp]>)('po wdrożeniu coś nie działa (kod 2, podpowiedź cofnięcia): %s', (_name, env, msg) => {
    const L = stepLayout();
    const res = deploy(L, env);
    expect(res.status, out(res)).toBe(2);
    expect(res.stdout).toMatch(msg);
    expect(res.stdout).toContain('MODE=rollback');
  });
});

describe('krok 10 (drill): verify, run i rollback', () => {
  it('MODE=verify tylko czyta: stan, piaskownica i wynik ostatniego drilla; nic nie buduje ani nie uruchamia', () => {
    const L = stepLayout();
    writeFileSync(L.manifest, `${JSON.stringify({
      version: 1,
      drills: [{ started_utc: '2026-10-05T06:00:00Z', finished_utc: '2026-10-05T06:04:00Z', outcome: 'ok', failure_class: null, duration_s: 240, source: 'offsite', password_source: 'separate' }],
      last_restore_test: { status: 'ok', outcome: 'ok', source: 'offsite', snapshot_id: 'c0ffee00', instance_ref: 'deadbeef', duration_s: 240 },
      components: { restore_test: { status: 'ok', last_ok_utc: '2026-10-05T06:04:00Z', detail: null } },
    })}\n`);
    const res = step(L, { MODE: 'verify' });
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('kontener: running / healthy');
    expect(res.stdout).toContain('piaskownica: tmpfs w /drill i /ctl/private');
    expect(res.stdout).toContain('liczba prób: 1; ostatnia: ok klasa=- czas=240 s hasło=separate koniec=2026-10-05T06:04:00Z');
    expect(res.stdout).toContain('last_restore_test: ok źródło=offsite migawka=c0ffee00 instancja=deadbeef czas=240 s');
    expect(res.stdout).toContain('komponent restore_test: ok (ostatni ok: 2026-10-05T06:04:00Z)');
    expect(dockerLog(L)).not.toMatch(/compose|docker run|exec -d/);
  });

  it('MODE=verify zgłasza restic.pass w kontenerze drilla jako błąd piaskownicy (tylko odczyt, nic nie zmienia)', () => {
    const L = stepLayout();
    const res = step(L, { MODE: 'verify', STUB_CT_MOUNTS: '/ctl/state /run/secrets/restic.pass' });
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('BŁĄD: w kontenerze drilla jest zamontowany restic.pass');
    expect(res.stdout).toContain('UWAGA: piaskownica niezgodna z założeniami');
    expect(dockerLog(L)).not.toMatch(/compose|docker run|exec -d/);
  });

  it('MODE=verify bez kontenera drilla: STOP z podpowiedzią', () => {
    const L = stepLayout();
    const res = step(L, { MODE: 'verify', STUB_CT_ABSENT: '1' });
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('kontener glucohost-drill nie istnieje');
  });

  it.each([
    ['ok', 0, /drill zakończony po \d+ s/],
    ['failed', 2, /Wynik inny niż ok/],
    ['inconclusive', 2, /Wynik inny niż ok/],
  ])('MODE=run: jeden drill w kontenerze, czeka na nowy wpis w drills[] (%s)', (outcome, code, msg) => {
    const L = stepLayout();
    const res = step(L, { MODE: 'run', STUB_DRILL_OUTCOME: outcome });
    expect(res.status, out(res)).toBe(code);
    expect(res.stdout).toMatch(msg);
    expect(dockerLog(L).match(/^docker exec -d glucohost-drill \/app\/restore-drill-local\.sh$/gm)).toHaveLength(1);
    expect(dockerLog(L)).not.toMatch(/compose|docker run/);
  });

  it('MODE=run: drill nie zapisał wyniku w czasie oczekiwania (kod 3, wskazówka MODE=verify)', () => {
    const L = stepLayout();
    const res = step(L, { MODE: 'run', STUB_DRILL_NOWRITE: '1' });
    expect(res.status, out(res)).toBe(3);
    expect(res.stdout).toContain('MODE=verify');
  });

  it('MODE=rollback: zatrzymuje tylko kontener drilla (compose down w jego katalogu); kontener kopii, jego pliki i secrets/ nietknięte', () => {
    const L = stepLayout();
    expect(deploy(L).status).toBe(0);
    const before = { bc: snapshot(L.bc), sec: snapshot(L.secrets) };
    const res = step(L, { MODE: 'rollback' });
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('ROLLBACK ZAKOŃCZONY');
    const log = dockerLog(L);
    expect(log).toContain(`docker compose -f ${L.dd}/docker-compose.drill.yml down`);
    expect(snapshot(L.bc)).toEqual(before.bc);
    expect(snapshot(L.secrets)).toEqual(before.sec);
    expect(log.split('\n').filter((l) => /^docker (stop|rm|kill|restart|rmi)\b/.test(l))).toEqual([]);
    expect(existsSync(join(L.dd, '.env')), 'files of the drill stay (a new deploy overwrites them)').toBe(true);
  });

  it('MODE=rollback bez wdrożenia: STOP; nieznany MODE: STOP', () => {
    const L = stepLayout();
    const res = step(L, { MODE: 'rollback' });
    expect(res.status, out(res)).toBe(1);
    expect(res.stdout).toContain('nie ma czego cofać');
    const bad = step(L, { MODE: 'cokolwiek' });
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('MODE ma być jednym z');
  });
});
