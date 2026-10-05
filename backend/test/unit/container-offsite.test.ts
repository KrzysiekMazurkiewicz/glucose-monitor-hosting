import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANARY,
  SCRIPTS,
  SNAP_A,
  SNAP_B,
  assertNoSecrets,
  envOf,
  layout,
  run,
  sourceCommon,
  stubLog,
  treeText,
  type Layout,
} from '../helpers/backup-container.js';

/*
 * Off-site helpers of the backup container (scripts/common.sh): hc_ping, offsite_classify, offsite_kind, plus the contract of the
 * failure-injecting stubs (restic, rclone, curl) that the later off-site tests build on.
 */

const HC_URL = `https://hc.example.test/ping/${CANARY}`;
const HC_URL_DRILL = `https://hc.example.test/ping/drill-${CANARY}`;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

/** Content of a file the stubs leave in stub-state (null when no stub ever wrote it). */
const stubFile = (L: Layout, name: string): string | null => {
  const p = join(L.stubState, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : null;
};

/** Environment for calling a stub directly (the test process carries the canary secrets that common.sh would unset). */
const stubEnv = (L: Layout, extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env = envOf(L, extra);
  delete env.RESTIC_PASSWORD;
  delete env.PGPASSWORD;
  return env;
};
const stub = (L: Layout, name: string, args: string[], extra: Record<string, string> = {}) =>
  spawnSync(join(L.stubs, name), args, { env: stubEnv(L, extra), encoding: 'utf8' });

const setLastErr = (L: Layout, text: string) => writeFileSync(join(L.ctl, 'private', 'last.err'), text);
const classify = (L: Layout, rc = '') => sourceCommon(L, 'offsite_classify "$2"', {}, [rc]).stdout;
const kind = (L: Layout, extra: Record<string, string> = {}) => sourceCommon(L, 'offsite_kind', extra).stdout.trim();
const leftovers = (L: Layout) => readdirSync(join(L.ctl, 'private')).filter((n) => n.startsWith('hc.'));

describe('hc_ping: dead-man\'s-switch ping', () => {
  it('goes through a curl -K config file: the URL never reaches argv, env, log, manifest or leftovers', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      const res = sourceCommon(L, 'hc_ping copy; echo "rc=$?"');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('rc=0');
      expect(stubFile(L, 'curl.calls')).toBe('called\n');
      expect(stubFile(L, 'curl.k')).toBe('K\n');
      expect(stubFile(L, 'curl.cfg-mode')?.trim()).toBe('600');
      expect(stubFile(L, 'curl.cfg-has-url')?.trim()).toBe('1');
      expect(stubFile(L, 'curl.url-sha')?.trim()).toBe(sha256(`${HC_URL}\n`));
      const log = stubLog(L);
      expect(log).toMatch(/^-fsS -m 15 --retry 2 -o \/dev\/null -K \S+$/m);
      expect(log).not.toContain('://');
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${log}\n${treeText(join(L.ctl, 'state'))}\n${treeText(join(L.ctl, 'private'))}`, 'hc_ping');
      expect(leftovers(L)).toEqual([]);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('does nothing without a usable URL file: missing, blank, not http(s), quote or backslash, bad check name', () => {
    const L = layout();
    try {
      const ping = (name: string) => sourceCommon(L, 'hc_ping "$2"; echo "rc=$?"', {}, [name]);
      const urlFile = join(L.secrets, 'hc.copy.url');
      const cases: [string, string | null, RegExp | null][] = [
        ['no file', null, null],
        ['blank file', '\n  \n', null],
        ['not http(s)', 'ftp://hc.example.test/x\n', /does not hold an http\(s\) URL/],
        ['quote in the URL', 'https://hc.example.test/a"b\n', /quote or a backslash/],
        ['backslash in the URL', 'https://hc.example.test/a\\b\n', /quote or a backslash/],
      ];
      for (const [what, content, logLine] of cases) {
        if (content === null) rmSync(urlFile, { force: true });
        else writeFileSync(urlFile, content, { mode: 0o600 });
        const r = ping('copy');
        expect(r.status, what).toBe(0);
        expect(r.stdout, what).toContain('rc=0');
        if (logLine) expect(r.stdout, what).toMatch(logLine);
        expect(r.stdout, `${what}: the URL is never echoed`).not.toContain('example.test');
      }
      writeFileSync(urlFile, `${HC_URL}\n`, { mode: 0o600 });
      for (const bad of ['', '../copy', 'Copy', 'co py', 'copy;id']) {
        const r = ping(bad);
        expect(r.stdout, JSON.stringify(bad)).toContain('bad check name');
        expect(r.stdout, JSON.stringify(bad)).toContain('rc=0');
      }
      expect(stubFile(L, 'curl.calls')).toBeNull();
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('a failing curl is logged by exit code only and never fails the caller', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'hc.drill.url'), `${HC_URL_DRILL}\n`, { mode: 0o600 });
      const res = sourceCommon(L, 'hc_ping drill; echo "rc=$?"', { STUB_CURL_FAIL: '7' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('hc_ping[drill]: failed (curl exit 7)');
      expect(res.stdout).toContain('rc=0');
      expect(stubFile(L, 'curl.url-sha')?.trim()).toBe(sha256(`${HC_URL_DRILL}\n`));
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}`, 'hc_ping failure');
      expect(leftovers(L)).toEqual([]);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  // root ignores directory permissions, so the test is meaningless there
  it.skipIf(process.getuid?.() === 0)('an unwritable private/ directory is logged and never fails the caller; curl is not called', () => {
    const L = layout();
    const priv = join(L.ctl, 'private');
    try {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      chmodSync(priv, 0o500);
      const res = sourceCommon(L, 'hc_ping copy; echo "rc=$?"');
      expect(res.stdout).toContain('hc_ping[copy]: cannot create the curl config file');
      expect(res.stdout).toContain('rc=0');
      expect(res.stdout).not.toContain('example.test');
      expect(stubFile(L, 'curl.calls')).toBeNull();
    } finally {
      chmodSync(priv, 0o700);
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('copy and drill read their own URL files', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      writeFileSync(join(L.secrets, 'hc.drill.url'), `${HC_URL_DRILL}\n`, { mode: 0o600 });
      const res = sourceCommon(L, 'hc_ping copy; hc_ping drill');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(stubFile(L, 'curl.url-sha')?.trim().split('\n')).toEqual([sha256(`${HC_URL}\n`), sha256(`${HC_URL_DRILL}\n`)]);
      expect(leftovers(L)).toEqual([]);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('offsite_classify: class of the last off-site failure', () => {
  it('maps every known error text to its class and prints the class only', () => {
    const L = layout();
    try {
      const cases: [string, string][] = [
        ['Fatal: couldn\'t fetch token: invalid_grant: Token has been expired or revoked.', 'auth_expired'],
        ['Get "https://www.googleapis.com/drive/v3/about": oauth2: cannot fetch token: 400 Bad Request', 'auth_expired'],
        ['googleapi: Error 401: Invalid Credentials, authError', 'auth_expired'],
        ['HTTP error 401 (401 Unauthorized)', 'auth_expired'],
        ['googleapi: Error 403: The user\'s Drive storage quota has been exceeded., storageQuotaExceeded', 'quota_exceeded'],
        ['googleapi: Error 403: Rate Limit Exceeded, rateLimitExceeded', 'rate_limited'],
        ['googleapi: Error 403: User Rate Limit Exceeded. Rate of requests for user exceed configured project quota, userRateLimitExceeded', 'rate_limited'],
        ['googleapi: Error 429: Too Many Requests', 'rate_limited'],
        ['googleapi: Error 403: The download quota for this file has been exceeded., downloadQuotaExceeded', 'rate_limited'],
        ['Get "https://www.googleapis.com/drive/v3/files": dial tcp: lookup www.googleapis.com: no such host', 'network'],
        ['read tcp 10.0.0.2:50000->142.250.0.1:443: i/o timeout', 'network'],
        ['net/http: TLS handshake timeout', 'network'],
        ['write tcp 10.0.0.2:50000->142.250.0.1:443: connection reset by peer', 'network'],
        ['Fatal: something we have never seen', 'unknown'],
      ];
      for (const [text, expected] of cases) {
        setLastErr(L, `${text} token=${CANARY}\n`);
        const r = sourceCommon(L, 'offsite_classify "$2"', {}, ['']);
        expect(r.status, text).toBe(0);
        expect(r.stdout, text).toBe(`${expected}\n`);
        expect(r.stderr, text).toBe('');
      }
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('looks only at the tail of last.err and treats a missing file as unknown', () => {
    const L = layout();
    try {
      setLastErr(L, `invalid_grant\n${'x'.repeat(7000)}\n`);
      expect(classify(L)).toBe('unknown\n');
      setLastErr(L, `${'x'.repeat(7000)}\ninvalid_grant\n`);
      expect(classify(L)).toBe('auth_expired\n');
      setLastErr(L, '');
      expect(classify(L)).toBe('unknown\n');
      rmSync(join(L.ctl, 'private', 'last.err'));
      expect(classify(L)).toBe('unknown\n');
      expect(classify(L, '124')).toBe('timeout\n');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('uses the exit code: 12 is a wrong password, 124 a timeout, and a definitive cause in the log still wins over 124', () => {
    const L = layout();
    try {
      setLastErr(L, 'dial tcp: lookup www.googleapis.com: no such host\n');
      expect(classify(L, '12')).toBe('repo_password\n');
      expect(classify(L, '124')).toBe('timeout\n');
      expect(classify(L, '1')).toBe('network\n');
      setLastErr(L, 'couldn\'t fetch token: invalid_grant\n');
      expect(classify(L, '124')).toBe('auth_expired\n');
      expect(classify(L, '12')).toBe('repo_password\n');
      setLastErr(L, 'storageQuotaExceeded\n');
      expect(classify(L, '124')).toBe('quota_exceeded\n');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('offsite_kind: which off-site backend is configured', () => {
  it('derives the kind from the prefix of REPO_B', () => {
    const L = layout();
    try {
      expect(kind(L)).toBe('rclone');
      expect(kind(L, { REPO_B: 's3:https://s3.example.test/bucket/restic' })).toBe('s3');
      expect(kind(L, { REPO_B: '' })).toBe('none');
      expect(kind(L, { REPO_B: '/mnt/other/restic' })).toBe('none');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('offsite.env wins over the environment and REPO_B, is parsed (never sourced) and its last assignment wins', () => {
    const L = layout();
    try {
      const f = join(L.secrets, 'offsite.env');
      writeFileSync(f, 'OFFSITE_KIND=s3\n');
      expect(kind(L)).toBe('s3');
      writeFileSync(f, '# comment\nexport OFFSITE_KIND="rclone"   # Drive\n');
      expect(kind(L, { REPO_B: 's3:https://s3.example.test/bucket/restic' })).toBe('rclone');
      writeFileSync(f, 'OFFSITE_KIND=s3\nOFFSITE_KIND=rclone\n');
      expect(kind(L)).toBe('rclone');
      writeFileSync(f, 'OFFSITE_KIND= S3 \n');
      expect(kind(L)).toBe('s3');
      writeFileSync(f, 'OFFSITE_KIND=s3\n');
      expect(kind(L, { OFFSITE_KIND: 'rclone' })).toBe('s3');
      const marker = join(L.root, 'sourced');
      writeFileSync(f, `OFFSITE_KIND=rclone\ntouch ${marker}\n$(touch ${marker})\n`);
      expect(kind(L)).toBe('rclone');
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('an unknown explicit value is invalid, an empty one falls through, the environment variable works without the file', () => {
    const L = layout();
    try {
      const f = join(L.secrets, 'offsite.env');
      writeFileSync(f, 'OFFSITE_KIND=ftp\n');
      expect(kind(L)).toBe('invalid');
      writeFileSync(f, 'OFFSITE_KIND=\n');
      expect(kind(L)).toBe('rclone');
      rmSync(f);
      expect(kind(L, { OFFSITE_KIND: 's3' })).toBe('s3');
      expect(kind(L, { OFFSITE_KIND: 'gdrive' })).toBe('invalid');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('Drive trash stays on', () => {
  it('no script calls rclone cleanup or turns the trash off, and a full backup run never calls cleanup', () => {
    const files = readdirSync(SCRIPTS).filter((n) => statSync(join(SCRIPTS, n)).isFile());
    expect(files).toContain('backup.sh');
    for (const name of files) {
      const code = readFileSync(join(SCRIPTS, name), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
      expect(code, name).not.toMatch(/\brclone\b[^\n]*\bcleanup\b/);
      expect(code, name).not.toMatch(/use[-_]trash[\s=:]+(false|0|no)\b/i);
    }
    const L = layout();
    try {
      const ok = run(L, 'backup.sh', ['scheduled']);
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      expect(existsSync(join(L.stubState, 'rclone-cleanup-called'))).toBe(false);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});

describe('stubs: failure injection (the contract the off-site and drill tests build on)', () => {
  it('restic copy with STUB_COPY_FAIL fails with a text that offsite_classify maps to the intended class', () => {
    const L = layout();
    try {
      const expected: Record<string, string> = { auth: 'auth_expired', quota: 'quota_exceeded', rate: 'rate_limited', net: 'network' };
      for (const [mode, cls] of Object.entries(expected)) {
        const r = stub(L, 'restic', ['-r', 'rclone:gdrive:glucohost-restic', 'copy', '--from-repo', join(L.disk, 'restic')], { STUB_COPY_FAIL: mode });
        expect(r.status, mode).toBe(1);
        setLastErr(L, r.stderr);
        expect(classify(L, String(r.status)), mode).toBe(`${cls}\n`);
      }
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('restic copy with STUB_COPY_FAIL=sleep hangs until timeout kills it: exit 124 means class timeout', () => {
    const L = layout();
    try {
      const r = spawnSync('timeout', ['-s', 'INT', '-k', '5', '1', join(L.stubs, 'restic'), '-r', 'rclone:gdrive:x', 'copy'], {
        env: stubEnv(L, { STUB_COPY_FAIL: 'sleep', STUB_COPY_SLEEP_S: '30' }),
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(r.status).toBe(124);
      expect(classify(L, '124')).toBe('timeout\n');
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('rclone about answers ok, nototal and auth (also after global flags); cleanup leaves a marker', () => {
    const L = layout();
    try {
      const marker = join(L.stubState, 'rclone-cleanup-called');
      const ok = stub(L, 'rclone', ['--config', '/nowhere/rclone.conf', 'about', 'gdrive:', '--json']);
      expect(ok.status).toBe(0);
      expect(JSON.parse(ok.stdout)).toMatchObject({ total: 5497558138880, free: 5497258138880, used: 300000000, trashed: 1000 });
      const nt = stub(L, 'rclone', ['about', 'gdrive:', '--json'], { STUB_ABOUT: 'nototal' });
      expect(JSON.parse(nt.stdout)).toEqual({ used: 300000000, trashed: 0, other: 0 });
      const au = stub(L, 'rclone', ['about', 'gdrive:', '--json'], { STUB_ABOUT: 'auth' });
      expect(au.status).toBe(1);
      setLastErr(L, au.stderr);
      expect(classify(L)).toBe('auth_expired\n');
      expect(existsSync(marker)).toBe(false);
      stub(L, 'rclone', ['cleanup', 'gdrive:']);
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });

  it('restic: s3: and rclone: repos are the off-site one; selective copy; forget --dry-run --json; stats; unlock; listing failure', () => {
    const L = layout();
    try {
      const aList = [
        { id: SNAP_A, short_id: SNAP_A.slice(0, 8), time: '2026-10-04T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 10 } },
        { id: SNAP_B, short_id: SNAP_B.slice(0, 8), time: '2026-10-03T01:00:00.123456789+00:00', tags: ['daily'], summary: { total_bytes_processed: 11 } },
      ];
      writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify(aList));
      const A = join(L.disk, 'restic');
      const S3 = 's3:https://s3.example.test/bucket/restic';
      const GD = 'rclone:gdrive:glucohost-restic';
      const restic = (args: string[], extra: Record<string, string> = {}) => stub(L, 'restic', args, extra);
      const originals = (repo: string) => (JSON.parse(restic(['-r', repo, 'snapshots', '--json']).stdout) as { original: string }[]).map((s) => s.original);

      expect(originals(S3)).toEqual([]);
      expect(restic(['-r', S3, 'copy', '--from-repo', A, SNAP_A]).status).toBe(0);
      expect(originals(S3)).toEqual([SNAP_A]);
      expect(restic(['-r', GD, 'copy', '--from-repo', A, SNAP_B]).status).toBe(0);
      expect(originals(GD)).toEqual([SNAP_A, SNAP_B]);
      expect((JSON.parse(restic(['-r', A, 'snapshots', '--json']).stdout) as unknown[]).length).toBe(2);

      const dry = (repo: string) => JSON.parse(restic([
        '-r', repo, 'forget', '--dry-run', '--no-lock', '--json', '--host', 'glucohost-backup', '--group-by', 'host',
        '--keep-daily', '14', '--keep-weekly', '4', '--keep-monthly', '3',
      ]).stdout) as { keep: { id: string }[] }[];
      expect(dry(A)[0]!.keep.map((s) => s.id)).toEqual([SNAP_A, SNAP_B]);
      writeFileSync(join(L.stubState, 'forget-keep.json'), JSON.stringify([aList[0]]));
      expect(dry(A)[0]!.keep.map((s) => s.id)).toEqual([SNAP_A]);
      expect(restic(['-r', A, 'forget', '--host', 'glucohost-backup', '--group-by', 'host', '--keep-daily', '7']).stdout).toBe('');

      expect(JSON.parse(restic(['-r', S3, 'stats', '--mode', 'raw-data', '--json'], { STUB_STATS_BYTES: '123456' }).stdout)).toMatchObject({ total_size: 123456 });
      expect(restic(['-r', S3, 'unlock']).status).toBe(0);

      expect(restic(['-r', S3, 'snapshots', '--json'], { STUB_B_LIST_FAIL: '1' }).status).toBe(1);
      expect(restic(['-r', GD, 'snapshots', '--json'], { STUB_B_LIST_FAIL: '1' }).status).toBe(1);
      expect(restic(['-r', A, 'snapshots', '--json'], { STUB_B_LIST_FAIL: '1' }).status).toBe(0);
    } finally {
      rmSync(L.root, { recursive: true, force: true });
    }
  });
});
