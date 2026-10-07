import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CANARY,
  CONTAINER,
  SCRIPTS,
  SNAP_A,
  SNAP_B,
  assertNoSecrets,
  envOf,
  layout,
  readManifest,
  run,
  sourceCommon,
  stubLog,
  treeText,
  writeExec,
  type Layout,
} from '../helpers/backup-container.js';

/*
 * Off-site part of the backup container. First the helpers of scripts/common.sh (hc_ping, offsite_classify, offsite_kind) and the contract of
 * the failure-injecting stubs (restic, rclone, curl); then scripts/offsite.sh and its callers (backup.sh, requests.sh, alarm.sh) run for real
 * against those stubs: the copy A -> B, B's own (wider) retention, failure classes, token check, runs[], alarm names, the crontab.
 */

// The off-site job refuses to start a copy shortly before the nightly backup (00:15): the scripts read the clock from HM_NOW when it is set,
// so that no test depends on the time of day it happens to run at.
process.env.HM_NOW = '1200';

// Every test runs real scripts (bash, jq, flock) against stubs: on a slow or busy machine one of them can take well over the default 30 s.
vi.setConfig({ testTimeout: 120_000 });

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
/** manifest.offsite while the copy is off: only what the target is (kind and label), everything else null, so the panel can say what is missing. */
const offsiteOff = (kind: string | null, label: string | null) => ({
  kind, label, snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null, quota_total_bytes: null,
  quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null, since_utc: null,
});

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

  it('start, fail and success build the ping URL from the base, and a bad signal does not call curl', () => {
    const L = layout();
    try {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      const res = sourceCommon(L, 'hc_ping copy start; hc_ping copy fail; hc_ping copy success; hc_ping copy bogus; echo "rc=$?"');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('rc=0');
      expect(res.stdout).toContain('bad signal');
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\ncalled\n');
      expect(stubFile(L, 'curl.url-sha')?.trim().split('\n')).toEqual([
        sha256(`${HC_URL}/start\n`),
        sha256(`${HC_URL}/fail\n`),
        sha256(`${HC_URL}\n`),
      ]);
      expect(`${res.stdout}\n${res.stderr}`, 'a bad signal does not echo the URL').not.toContain('example.test');
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}`, 'hc_ping signals');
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

  it('the older names of an existing set-up are the fallback (healthchecks.daily.url for copy, healthchecks.restore.url for drill); the new names win; the URL still never leaves the curl config file', () => {
    const L = layout();
    try {
      const OLD_COPY = `https://hc.example.test/ping/old-copy-${CANARY}`;
      const OLD_DRILL = `https://hc.example.test/ping/old-drill-${CANARY}`;
      const urlShas = () => stubFile(L, 'curl.url-sha')?.trim().split('\n') ?? [];
      const reset = () => { rmSync(join(L.stubState, 'curl.url-sha'), { force: true }); rmSync(join(L.stubState, 'curl.calls'), { force: true }); };
      writeFileSync(join(L.secrets, 'healthchecks.daily.url'), `${OLD_COPY}\n`, { mode: 0o600 });
      writeFileSync(join(L.secrets, 'healthchecks.restore.url'), `${OLD_DRILL}\n`, { mode: 0o600 });
      const res = sourceCommon(L, 'hc_ping copy; hc_ping drill; echo "rc=$?"');
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('rc=0');
      expect(urlShas()).toEqual([sha256(`${OLD_COPY}\n`), sha256(`${OLD_DRILL}\n`)]);
      expect(stubFile(L, 'curl.cfg-mode')?.trim()).toBe('600');
      expect(stubLog(L)).not.toContain('://');
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}\n${treeText(join(L.ctl, 'private'))}`, 'hc_ping, older names');
      expect(leftovers(L)).toEqual([]);

      // the new name wins when both exist
      reset();
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      expect(sourceCommon(L, 'hc_ping copy').status).toBe(0);
      expect(urlShas()).toEqual([sha256(`${HC_URL}\n`)]);

      // a template copied as it is (comments only) holds no URL line and does not hide the older file
      reset();
      writeFileSync(join(L.secrets, 'hc.copy.url'), '# Dead-man\'s-switch ping (template, no URL yet)\n# ONE line, the ping URL of the check.\n', { mode: 0o600 });
      expect(sourceCommon(L, 'hc_ping copy').status).toBe(0);
      expect(urlShas()).toEqual([sha256(`${OLD_COPY}\n`)]);

      // a file that holds something else than an http(s) URL is reported, not skipped in favour of the older one
      reset();
      writeFileSync(join(L.secrets, 'hc.copy.url'), 'ftp://hc.example.test/x\n', { mode: 0o600 });
      const bad = sourceCommon(L, 'hc_ping copy; echo "rc=$?"');
      expect(bad.stdout).toMatch(/does not hold an http\(s\) URL/);
      expect(bad.stdout).toContain('rc=0');
      expect(stubFile(L, 'curl.calls')).toBeNull();

      // the names do not cross: the copy file is no ping of the drill and the other way round
      reset();
      rmSync(join(L.secrets, 'hc.copy.url'));
      rmSync(join(L.secrets, 'healthchecks.restore.url'));
      expect(sourceCommon(L, 'hc_ping drill').status).toBe(0);
      expect(stubFile(L, 'curl.calls')).toBeNull();
      expect(res.stdout).not.toContain('example.test');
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

  it('137 (`timeout` had to KILL the command after the grace period of its -k) is a timeout too, with the same precedence as 124', () => {
    const L = layout();
    try {
      setLastErr(L, '');
      expect(classify(L, '137')).toBe('timeout\n');
      expect(classify(L, '124')).toBe('timeout\n');
      for (const rc of ['1', '2', '130', '136', '138']) expect(classify(L, rc), rc).toBe('unknown\n');
      setLastErr(L, 'dial tcp: lookup www.googleapis.com: no such host\n');
      expect(classify(L, '137')).toBe('timeout\n');
      expect(classify(L, '1')).toBe('network\n');
      setLastErr(L, 'couldn\'t fetch token: invalid_grant\n');
      expect(classify(L, '137')).toBe('auth_expired\n');
      setLastErr(L, 'storageQuotaExceeded\n');
      expect(classify(L, '137')).toBe('quota_exceeded\n');
      expect(classify(L, '12')).toBe('repo_password\n');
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

  it('restic: s3: and rclone: repos are the off-site one; copy of given snapshot ids; forget; stats; unlock; listing failure', () => {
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

// ---------------------------------------------------------------------------------------------------------------------------------
// offsite.sh and the off-site part of backup.sh / requests.sh / alarm.sh (the stubs keep the Drive away; the real scripts run)
// ---------------------------------------------------------------------------------------------------------------------------------

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const REAL_TIMEOUT = spawnSync('bash', ['-c', 'command -v timeout'], { encoding: 'utf8' }).stdout.trim();

interface Component { status: string; last_ok_utc: string | null; detail: string | null }
interface RunEntry { kind: string; started_utc: string | null; finished_utc: string | null; status: string; offsite: string }
interface OffsiteDetails {
  kind: string | null;
  label: string | null;
  snapshots?: number;
  since_utc?: string | null;
  last_attempt_utc?: string;
  last_duration_s?: number;
  quota_total_bytes?: number | null;
  quota_used_bytes?: number | null;
  quota_trashed_bytes?: number | null;
  repo_bytes?: number;
  failure_class?: string | null;
  retention?: string;
}
interface Mf {
  generated_at: string | null;
  storage: { external_disk?: string; offsite?: string; google_drive?: string } | null;
  backups: { id: string; sha256: string; targets: Record<string, string> }[];
  last_run: { kind: string; started_utc: string; finished_utc: string | null; status: string; stage?: string; error: string | null; repo_b?: string } | null;
  runs: RunEntry[];
  alarms: string[];
  components: Record<string, Component>;
  offsite: OffsiteDetails | null;
}

const mf = (L: Layout) => readManifest<Mf>(L);
const manifestPath = (L: Layout) => join(L.ctl, 'state', 'manifest.json');
const withLayout = (fn: (L: Layout) => void) => {
  const L = layout();
  try {
    fn(L);
  } finally {
    rmSync(L.root, { recursive: true, force: true });
  }
};

/** Every restic call the stubs saw (one line each: its arguments), and the ones that went to the off-site repository B. */
const resticCalls = (L: Layout) => stubLog(L).split('\n').filter((l) => l.startsWith('-r '));
const onB = (L: Layout) => resticCalls(L).filter((l) => l.startsWith('-r rclone:') || l.startsWith('-r s3:'));
const RESTIC_SUBS = ['cat', 'snapshots', 'unlock', 'copy', 'stats', 'forget', 'prune', 'init', 'ls', 'restore', 'check'];
const subOf = (line: string) => line.split(' ').slice(4).find((w) => RESTIC_SUBS.includes(w)) ?? '?';
const subsOnB = (L: Layout) => onB(L).map(subOf);
const resetLog = (L: Layout) => writeFileSync(join(L.stubState, 'log'), '');

const snapId = (n: number) => String(n).repeat(64);
const snapOf = (n: number, day: number) => ({
  id: snapId(n),
  short_id: snapId(n).slice(0, 8),
  time: `2026-10-${String(day).padStart(2, '0')}T01:00:00.123456789+00:00`,
  tags: ['daily'],
  summary: { total_bytes_processed: 10 },
});
/** What repository A holds. */
const setA = (L: Layout, snaps: unknown[]) => writeFileSync(join(L.stubState, 'snap-a.json'), JSON.stringify(snaps));

/** The skeleton of the container with the given top-level keys replaced (`components` entries are merged one by one). */
const seedManifest = (L: Layout, patch: Record<string, unknown> = {}) => {
  const base = JSON.parse(readFileSync(join(CONTAINER, 'manifest.json'), 'utf8')) as Record<string, unknown> & { components: Record<string, unknown> };
  const { components, ...rest } = patch as { components?: Record<string, unknown> } & Record<string, unknown>;
  writeFileSync(manifestPath(L), JSON.stringify({ ...base, ...rest, components: { ...base.components, ...(components ?? {}) } }));
};

/** A shell snippet in front of the restic stub: it sees the arguments ("$@") and may record something or exit before the stub runs. */
const wrapRestic = (L: Layout, body: string) => {
  renameSync(join(L.stubs, 'restic'), join(L.stubs, 'restic.real'));
  writeExec(join(L.stubs, 'restic'), `#!/bin/bash\n${body}\nexec "${join(L.stubs, 'restic.real')}" "$@"\n`);
};
/** Bash condition: the call goes to the off-site repository B and runs the restic subcommand `sub` (and `also`, another [[ ]] test). */
const toB = (sub: string, also?: string) => `${['[[ "$2" == rclone:*', `" $* " == *" ${sub} "*`, ...(also ? [also] : [])].join(' && ')} ]]`;
const failWhen = (cond: string, code: number, text: string) =>
  `if ${cond}; then printf '%s\\n' "$*" >> "$STUB_LOG"; echo ${JSON.stringify(text)} >&2; exit ${code}; fi`;
/** Every `timeout` of the scripts lasts 2 s here (the real ones last minutes to hours). */
const shortTimeouts = (L: Layout) => writeExec(join(L.stubs, 'timeout'), `#!/bin/bash
# the limit of the whole backup run (backup.sh around itself, AUD-124) keeps its real length; only the calls inside get 2 s
for a in "$@"; do case "$a" in */backup.sh) exec ${REAL_TIMEOUT} "$@" ;; esac; done
while [ "$#" -gt 0 ]; do case "$1" in -s|-k) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
exec ${REAL_TIMEOUT} -s INT -k 2 2 "$@"
`);
/** Holds run.lock for `seconds` and returns once it really is held. */
const holdLock = (L: Layout, seconds: number) => {
  const lock = join(L.ctl, 'state', 'run.lock');
  const child = spawn('flock', ['-n', lock, 'sleep', String(seconds)], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    if (spawnSync('flock', ['-n', '-E', '86', lock, 'true']).status === 86) break;
    spawnSync('sleep', ['0.05']);
  }
  return child;
};
const sourceOffsite = (L: Layout, snippet: string, extra: Record<string, string> = {}, args: string[] = []) =>
  spawnSync('bash', ['-c', `. "$1"\n${snippet}`, 'probe', join(SCRIPTS, 'offsite.sh'), ...args], { env: envOf(L, extra), encoding: 'utf8' });
const sync = (L: Layout, extra: Record<string, string> = {}) => run(L, 'offsite.sh', ['sync'], { HM_NOW: '1200', ...extra });
const snapId1 = snapId(1);

describe('backup.sh: nightly copy to the off-site repository (B)', () => {
  it('copies the new snapshot, records account, size and run, pings start and success, and calls B exactly as planned', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.last_run).toMatchObject({ status: 'ok', stage: 'done', repo_b: 'ok' });
      expect(m.components.offsite).toMatchObject({ status: 'ok', detail: 'snapshots copied to the off-site repository' });
      expect(m.components.offsite.last_ok_utc).toMatch(ISO);
      expect(m.components).not.toHaveProperty('google_drive');
      expect(m.storage).toEqual({ external_disk: 'ok', offsite: 'ok' });
      expect(m.backups[0]!.targets).toEqual({ external_disk: 'ok', offsite: 'ok' });
      expect(m.offsite).toMatchObject({
        kind: 'rclone', label: 'Google Drive', snapshots: 1, failure_class: null, retention: 'ok', repo_bytes: 4096,
        quota_total_bytes: 5497558138880, quota_used_bytes: 300000000, quota_trashed_bytes: 1000,
      });
      expect(m.offsite!.last_attempt_utc).toMatch(ISO);
      expect(Number.isInteger(m.offsite!.last_duration_s)).toBe(true);
      expect(m.runs).toEqual([{ kind: m.last_run!.kind, started_utc: m.last_run!.started_utc, finished_utc: m.last_run!.finished_utc, status: 'ok', offsite: 'ok' }]);

      // B is called exactly as planned: no prune, no check, no init; reads take no lock, writes are throttled
      expect(subsOnB(L)).toEqual(['cat', 'snapshots', 'unlock', 'copy', 'snapshots', 'stats', 'forget', 'snapshots']);
      const calls = onB(L);
      const copy = calls.find((l) => subOf(l) === 'copy')!;
      expect(copy).toContain(` --limit-upload 2048 copy --from-repo ${join(L.disk, 'restic')} --from-password-file ${join(L.secrets, 'restic.pass')} ${SNAP_A}`);
      expect(copy.endsWith(SNAP_A)).toBe(true);
      for (const l of calls.filter((x) => ['snapshots', 'cat', 'stats', 'ls'].includes(subOf(x)))) expect(l, l).toContain(' --no-lock ');
      for (const l of calls.filter((x) => ['copy', 'forget', 'unlock', 'prune', 'init'].includes(subOf(x)))) expect(l, l).not.toContain('--no-lock');
      const forget = calls.find((l) => subOf(l) === 'forget')!;
      // B keeps 30 daily and 12 monthly (no weekly): wider than the 7 / 4 / 6 of A, so it never forgets what A still holds
      expect(forget).toContain(' forget --host glucohost-backup --group-by host --keep-daily 30 --keep-weekly 0 --keep-monthly 12');
      expect(forget).not.toContain('--prune');
      // which snapshots to copy follows from the two listings (A, B): nothing is asked of restic's retention logic, no dry run anywhere
      expect(resticCalls(L).filter((l) => l.includes('--dry-run'))).toEqual([]);
      expect(stubLog(L)).toContain('about gdrive: --json');
      expect(existsSync(join(L.stubState, 'rclone-cleanup-called'))).toBe(false);
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');
      expect(stubFile(L, 'curl.url-sha')?.trim().split('\n')).toEqual([sha256(`${HC_URL}/start\n`), sha256(`${HC_URL}\n`)]);
      expect(leftovers(L)).toEqual([]);
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_ok'))).toBe(true);
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen'))).toBe(true);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, 'nightly off-site copy');
    });
  });

  it('a failed copy never fails the local backup: the run is partial, the class is recorded, no retention, start and fail pings', () => {
    const cases: [string, string][] = [['auth', 'auth_expired'], ['quota', 'quota_exceeded'], ['rate', 'rate_limited'], ['net', 'network']];
    for (const [mode, cls] of cases) {
      withLayout((L) => {
        writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
        const res = run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: mode });
        expect(res.status, `${mode}: ${res.stdout}\n${res.stderr}`).toBe(0);
        const m = mf(L);
        expect(m.last_run, mode).toMatchObject({ status: 'partial', stage: 'done', repo_b: 'error' });
        expect(m.last_run!.error, mode).toContain(`off-site copy failed (${cls})`);
        expect(m.components.local_disk, mode).toMatchObject({ status: 'ok' });
        expect(m.components.offsite, mode).toMatchObject({ status: 'error', last_ok_utc: null });
        // a fixed sentence per class: no path, no text taken from the tool's log
        const detail = m.components.offsite.detail ?? '';
        expect(detail, mode).not.toBe('');
        expect(detail.length, mode).toBeLessThanOrEqual(200);
        expect(detail, mode).not.toMatch(/\/|invalid_grant|googleapi|dial tcp|has been exceeded/);
        expect(m.offsite, mode).toMatchObject({ kind: 'rclone', failure_class: cls });
        expect(m.runs, mode).toEqual([expect.objectContaining({ status: 'partial', offsite: 'error' })]);
        expect(m.storage, mode).toEqual({ external_disk: 'ok', offsite: 'ok' });
        expect(m.backups[0]!.targets, mode).toEqual({ external_disk: 'ok', offsite: 'missing' });
        expect(subsOnB(L), mode).not.toContain('forget');
        expect(stubFile(L, 'curl.calls'), mode).toBe('called\ncalled\n');
        expect(stubFile(L, 'curl.url-sha')?.trim().split('\n'), mode).toEqual([sha256(`${HC_URL}/start\n`), sha256(`${HC_URL}/fail\n`)]);
        assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, `failed copy ${mode}`);
        expect(`${res.stdout}\n${treeText(join(L.ctl, 'state'))}`, mode).not.toContain('hc.example.test');
        expect(`${res.stdout}\n${treeText(join(L.ctl, 'state'))}`, mode).not.toMatch(/invalid_grant|googleapi|www\.googleapis/);
      });
    }
  });

  it('a failure after a success keeps the time of the last good copy', () => {
    withLayout((L) => {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const first = mf(L).components.offsite;
      expect(first).toMatchObject({ status: 'ok' });
      expect(first.last_ok_utc).toMatch(ISO);
      // B has lost its copy, so the next night has to copy again, and the Drive refuses
      rmSync(join(L.stubState, 'snap-b.json'));
      const res = run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'auth' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.components.offsite).toMatchObject({ status: 'error', last_ok_utc: first.last_ok_utc });
      expect(m.offsite).toMatchObject({ failure_class: 'auth_expired', retention: 'ok' });
      expect(m.runs.map((r) => [r.status, r.offsite])).toEqual([['ok', 'ok'], ['partial', 'error']]);
    });
  });

  it('since_utc: the moment the copy was first seen configured; the nightly run writes it, no later attempt refreshes it', () => {
    withLayout((L) => {
      expect(run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'net' }).status).toBe(0);
      const seenFile = join(L.ctl, 'state', 'offsite_first_seen');
      // the nightly run itself created the moment (no hourly job was needed) and the manifest carries it as an ISO time
      const seen = Number(readFileSync(seenFile, 'utf8').trim());
      expect(Number.isInteger(seen)).toBe(true);
      const iso = new Date(seen * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
      expect(mf(L).offsite).toMatchObject({ kind: 'rclone', since_utc: iso, failure_class: 'network' });
      // later attempts (the next night, then an hourly retry) refresh last_attempt_utc, never since_utc and never the state file
      const before = readFileSync(seenFile, 'utf8');
      expect(run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'net' }).status).toBe(0);
      expect(run(L, 'offsite.sh', ['sync'], { STUB_COPY_FAIL: 'net' }).status).toBe(0);
      expect(readFileSync(seenFile, 'utf8')).toBe(before);
      expect(mf(L).offsite).toMatchObject({ since_utc: iso, failure_class: 'network' });
      // a good copy does not erase it either (the API uses it only while there is no last_ok_utc)
      expect(run(L, 'offsite.sh', ['sync']).status).toBe(0);
      expect(mf(L).components.offsite.status).toBe('ok');
      expect(mf(L).offsite).toMatchObject({ since_utc: iso, failure_class: null });
    });
  });

  it('since_utc: an hourly job that is the first to see the configured copy writes it too, and an unconfigured copy has none', () => {
    withLayout((L) => {
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen'))).toBe(false);
      expect(run(L, 'offsite.sh', ['sync']).status).toBe(0);
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen'))).toBe(true);
      expect(mf(L).offsite?.since_utc).toMatch(ISO);
    });
    withLayout((L) => {
      rmSync(join(L.secrets, 'rclone.conf'));
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen'))).toBe(false);
      expect(mf(L).offsite).toEqual(offsiteOff('rclone', 'Google Drive'));
    });
  });

  it('a listing of B that fails (link down) is a network error and an error target for the panel', () => {
    withLayout((L) => {
      const res = run(L, 'backup.sh', ['scheduled'], { STUB_B_LIST_FAIL: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.last_run).toMatchObject({ status: 'partial', repo_b: 'error' });
      expect(m.offsite).toMatchObject({ failure_class: 'network' });
      expect(m.storage).toEqual({ external_disk: 'ok', offsite: 'error' });
      expect(m.backups[0]!.targets).toEqual({ external_disk: 'ok', offsite: 'error' });
      expect(subsOnB(L)).not.toContain('copy');
    });
  });

  it('a manual run copies too but applies no retention to B; the nightly one applies B\'s own (offsite.env) and a failure of it is only a warning', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'offsite.env'), 'KEEP_B_DAILY=20\nKEEP_B_WEEKLY=5\nKEEP_B_MONTHLY=2\n');
      expect(run(L, 'backup.sh', ['manual']).status).toBe(0);
      expect(subsOnB(L)).toContain('copy');
      expect(subsOnB(L)).not.toContain('forget');
      expect(mf(L).offsite).not.toHaveProperty('retention');
      const copied = mf(L).components.offsite.last_ok_utc;
      expect(copied).toMatch(ISO);

      resetLog(L);
      wrapRestic(L, failWhen(toB('forget'), 1, 'Fatal: dial tcp: lookup www.googleapis.com: no such host'));
      const night = run(L, 'backup.sh', ['scheduled']);
      expect(night.status, `${night.stdout}\n${night.stderr}`).toBe(0);
      const forget = onB(L).find((l) => subOf(l) === 'forget')!;
      expect(forget).toContain(' forget --host glucohost-backup --group-by host --keep-daily 20 --keep-weekly 5 --keep-monthly 2');
      expect(night.stdout, '2 monthly are fewer than the 6 of A: a warning in the log, not an error').toContain('WARNING offsite: the off-site retention');
      const m = mf(L);
      expect(m.offsite).toMatchObject({ retention: 'error', failure_class: null });
      expect(m.components.offsite).toMatchObject({ status: 'ok', last_ok_utc: copied });
      expect(m.last_run).toMatchObject({ status: 'ok' });
      expect(m.last_run!.error).toContain('retention of the off-site repository failed');
      expect(m.runs.at(-1)).toMatchObject({ status: 'ok', offsite: 'ok' });
    });
  });

  it('a retention value that is not a number stops the run before anything is sent', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'offsite.env'), 'KEEP_B_DAILY=many\n');
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status).not.toBe(0);
      const m = mf(L);
      expect(m.last_run).toMatchObject({ status: 'error', stage: 'config', error: 'zła retencja' });
      expect(m.runs).toEqual([expect.objectContaining({ status: 'error', offsite: 'error' })]);
      expect(resticCalls(L)).toEqual([]);
      // the catch-up and the prune refuse it too, with a line in the log and without touching a repository
      const hourly = sync(L);
      expect(hourly.status, `${hourly.stdout}\n${hourly.stderr}`).toBe(0);
      expect(hourly.stdout).toContain('a retention setting is not a number');
      const weekly = run(L, 'offsite.sh', ['prune']);
      expect(weekly.status, `${weekly.stdout}\n${weekly.stderr}`).toBe(0);
      expect(weekly.stdout).toContain('a retention setting is not a number');
      expect(resticCalls(L)).toEqual([]);
    });
  });

  it('a copy that hangs is stopped by timeout: class timeout, nothing counted as copied, the run is partial', () => {
    withLayout((L) => {
      shortTimeouts(L);
      const t0 = Date.now();
      const res = run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'sleep', STUB_COPY_SLEEP_S: '30' }, 60000);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(Date.now() - t0).toBeLessThan(25000);
      const m = mf(L);
      expect(m.last_run).toMatchObject({ status: 'partial', repo_b: 'error' });
      expect(m.components.offsite).toMatchObject({ status: 'error', last_ok_utc: null });
      expect(m.offsite).toMatchObject({ failure_class: 'timeout' });
      expect(subsOnB(L)).not.toContain('forget');
    });
  });

  it('a listing of A that fails is an error of class unknown: nothing is copied', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      wrapRestic(L, failWhen('[[ "$2" != rclone:* && " $* " == *" snapshots "* ]]', 1, 'Fatal: unable to open repository'));
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.components.offsite.status).toBe('error');
      expect(m.offsite).toMatchObject({ failure_class: 'unknown' });
      expect(subsOnB(L)).not.toContain('copy');
    });
  });
});

describe('offsite.sh sync: hourly catch-up and token check', () => {
  it('catches up after a failed night, pings start and fail then start and success, and leaves the night\'s own run entry alone', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      expect(run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'net' }).status).toBe(0);
      expect(mf(L).components.offsite.status).toBe('error');
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');
      const night = mf(L).runs;

      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.components.offsite).toMatchObject({ status: 'ok', detail: 'snapshots copied to the off-site repository' });
      expect(m.components.offsite.last_ok_utc).toMatch(ISO);
      expect(m.offsite).toMatchObject({ failure_class: null, snapshots: 1 });
      expect(m.storage).toEqual({ external_disk: 'ok', offsite: 'ok' });
      expect(m.backups[0]!.targets).toEqual({ external_disk: 'ok', offsite: 'ok' });
      // what the night ended with stays what it was: that is what "partial two nights in a row" counts
      expect(m.runs).toEqual(night);
      expect(m.runs[0]).toMatchObject({ status: 'partial', offsite: 'error' });
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\ncalled\ncalled\n');
      expect(leftovers(L)).toEqual([]);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, 'catch-up');
    });
  });

  it('copies every snapshot B lacks and nothing else: each snapshot of A has an off-site target, and a second run copies nothing', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
      const all = [1, 2, 3, 4, 5].map((n) => snapOf(n, 6 - n));
      setA(L, all);
      const first = sync(L);
      expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0);
      const copies = onB(L).filter((l) => subOf(l) === 'copy');
      expect(copies).toHaveLength(1);
      expect(copies[0]!.split(' ').slice(-5)).toEqual([1, 2, 3, 4, 5].map(snapId));
      const m = mf(L);
      expect(m.backups.map((b) => b.targets)).toEqual(Array.from({ length: 5 }, () => ({ external_disk: 'ok', offsite: 'ok' })));
      expect(m.offsite).toMatchObject({ snapshots: 5 });
      expect(m.components.offsite.status).toBe('ok');
      expect(m.runs).toEqual([]);
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');
      // no dry run on A, no retention logic of restic involved in the choice
      expect(resticCalls(L).filter((l) => l.includes('--dry-run'))).toEqual([]);

      resetLog(L);
      const second = sync(L);
      expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
      expect(subsOnB(L)).toEqual(['cat', 'snapshots', 'snapshots']);
      expect(stubLog(L)).toContain('about gdrive: --json');
      // nothing to copy: the start/success pair from the first sync stays, and no third ping is added
      expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');

      // a new snapshot in A: only that one is copied (the others are in B, found by their original id)
      resetLog(L);
      setA(L, [...all, snapOf(6, 6)]);
      const third = sync(L);
      expect(third.status, `${third.stdout}\n${third.stderr}`).toBe(0);
      const next = onB(L).filter((l) => subOf(l) === 'copy');
      expect(next).toHaveLength(1);
      expect(next[0]!.endsWith(` ${join(L.secrets, 'restic.pass')} ${snapId(6)}`)).toBe(true);
      expect(mf(L).offsite).toMatchObject({ snapshots: 6 });
    });
  });

  it('with nothing to copy it only probes the account: an expired token shows at once and clears when it is renewed', () => {
    withLayout((L) => {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const good = mf(L).components.offsite;
      resetLog(L);

      const expired = sync(L, { STUB_ABOUT: 'auth' });
      expect(expired.status, `${expired.stdout}\n${expired.stderr}`).toBe(0);
      let m = mf(L);
      expect(m.components.offsite).toMatchObject({ status: 'error', last_ok_utc: good.last_ok_utc });
      expect(m.offsite).toMatchObject({ failure_class: 'auth_expired' });
      expect(subsOnB(L)).not.toContain('copy');
      expect(subsOnB(L)).not.toContain('forget');

      const renewed = sync(L);
      expect(renewed.status, `${renewed.stdout}\n${renewed.stderr}`).toBe(0);
      m = mf(L);
      // an error that is over is not a new success: last_ok_utc is still the time of the last real copy
      expect(m.components.offsite).toMatchObject({ status: 'ok', last_ok_utc: good.last_ok_utc, detail: null });
      expect(m.offsite).toMatchObject({ failure_class: null, quota_total_bytes: 5497558138880 });

      // an account without a total (unlimited): the quota stays unknown, nothing else changes
      expect(sync(L, { STUB_ABOUT: 'nototal' }).status).toBe(0);
      expect(mf(L).offsite).toMatchObject({ quota_total_bytes: null, quota_used_bytes: null, quota_trashed_bytes: 0 });
      expect(mf(L).components.offsite.status).toBe('ok');
    });
  });

  it('a component that never ran becomes ok once B is seen up to date (a copy made by an older version)', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      writeFileSync(join(L.stubState, 'snap-b.json'), JSON.stringify([{ ...snapOf(1, 5), id: SNAP_B, short_id: SNAP_B.slice(0, 8), original: snapId1 }]));
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(subsOnB(L)).not.toContain('copy');
      expect(mf(L).components.offsite).toMatchObject({ status: 'ok', detail: 'the off-site repository is up to date' });
      expect(mf(L).components.offsite.last_ok_utc).toMatch(ISO);
    });
  });

  it('stays out of the night window 00:15-01:40 and starts right outside it', () => {
    withLayout((L) => {
      for (const hm of ['0015', '0100', '0140']) {
        const r = sync(L, { HM_NOW: hm });
        expect(r.status, hm).toBe(0);
        expect(r.stdout, hm).toContain('night window');
      }
      expect(resticCalls(L)).toEqual([]);
      expect(existsSync(manifestPath(L))).toBe(false);
      for (const hm of ['0000', '0014', '0141', '2359']) {
        const r = sync(L, { HM_NOW: hm });
        expect(r.status, hm).toBe(0);
        expect(r.stdout, hm).not.toContain('night window');
      }
      expect(stubLog(L)).toContain('about gdrive:');
      expect(sourceOffsite(L, 'offsite_in_night_window && echo in || echo out', { HM_NOW: '0141' }).stdout.trim()).toBe('out');
    });
  });

  it('limits one copy: 3 h by default, never past 00:15 outside the nightly run, and refuses a start with under 2 minutes left', () => {
    withLayout((L) => {
      const secs = (mode: string, hm: string, extra: Record<string, string> = {}) =>
        sourceOffsite(L, 'offsite_copy_deadline_s "$2"', { HM_NOW: hm, ...extra }, [mode]).stdout.trim();
      expect(secs('scheduled', '2330')).toBe('10800');
      expect(secs('cli', '2330')).toBe('2700');
      expect(secs('manual', '0010')).toBe('300');
      expect(secs('cli', '1200')).toBe('10800');
      expect(secs('scheduled', '1200', { OFFSITE_TIMEOUT_S: '600' })).toBe('600');
      expect(secs('scheduled', '1200', { OFFSITE_TIMEOUT_S: 'junk' })).toBe('10800');

      setA(L, [snapOf(1, 5)]);
      const tooLate = sync(L, { HM_NOW: '0014' });
      expect(tooLate.status, `${tooLate.stdout}\n${tooLate.stderr}`).toBe(0);
      expect(tooLate.stdout).toContain('too close to the night window');
      expect(subsOnB(L)).not.toContain('copy');
      expect(mf(L).offsite).toMatchObject({ failure_class: 'timeout' });
      expect(mf(L).components.offsite.status).toBe('error');

      const inTime = sync(L, { HM_NOW: '0010' });
      expect(inTime.status, `${inTime.stdout}\n${inTime.stderr}`).toBe(0);
      expect(subsOnB(L)).toContain('copy');
      expect(mf(L).components.offsite.status).toBe('ok');
    });
  });

  it('waits for run.lock for OFFSITE_LOCK_WAIT_S and gives up quietly when it must not wait', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      const busy = holdLock(L, 3);
      try {
        const skipped = sync(L, { OFFSITE_LOCK_WAIT_S: '0' });
        expect(skipped.status, `${skipped.stdout}\n${skipped.stderr}`).toBe(0);
        expect(skipped.stdout).toContain('another job holds run.lock; skipped');
        expect(resticCalls(L)).toEqual([]);
        // the same holder, but this time the run waits until it lets go
        const waited = sync(L, { OFFSITE_LOCK_WAIT_S: '20' });
        expect(waited.status, `${waited.stdout}\n${waited.stderr}`).toBe(0);
        expect(subsOnB(L)).toContain('copy');
        expect(mf(L).components.offsite.status).toBe('ok');
      } finally {
        busy.kill();
      }
    });
  });
});

describe('offsite.sh: first use of B and the failures that must not be "fixed" with an init', () => {
  const missingB = failWhen(toB('cat', '! -f "$STUB_STATE/b-initialised"'), 10, 'Fatal: unable to open config file: file does not exist');
  const markInit = `if ${toB('init')}; then : > "$STUB_STATE/b-initialised"; fi`;

  it('creates B with the chunker parameters of A only when it is really missing (exit 10), then copies', () => {
    withLayout((L) => {
      wrapRestic(L, `${missingB}\n${markInit}`);
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(subsOnB(L).slice(0, 5)).toEqual(['cat', 'init', 'snapshots', 'unlock', 'copy']);
      const init = onB(L).find((l) => subOf(l) === 'init')!;
      expect(init).toContain(` --limit-upload 2048 init --from-repo ${join(L.disk, 'restic')} --from-password-file ${join(L.secrets, 'restic.pass')} --copy-chunker-params`);
      expect(mf(L).components.offsite.status).toBe('ok');
      expect(subsOnB(L).filter((s) => s === 'init')).toHaveLength(1);
    });
  });

  it('an expired token or a wrong password on the very first look is reported as such and nothing is created', () => {
    const cases: [number, string, string][] = [
      [1, 'Fatal: couldn\'t fetch token: invalid_grant: Token has been expired or revoked.', 'auth_expired'],
      [12, 'Fatal: wrong password or no key found', 'repo_password'],
      [1, 'Fatal: googleapi: Error 403: The user\'s Drive storage quota has been exceeded., storageQuotaExceeded', 'quota_exceeded'],
    ];
    for (const [code, text, cls] of cases) {
      withLayout((L) => {
        wrapRestic(L, failWhen(toB('cat'), code, text));
        const res = run(L, 'backup.sh', ['scheduled']);
        expect(res.status, `${cls}: ${res.stdout}\n${res.stderr}`).toBe(0);
        expect(mf(L).last_run, cls).toMatchObject({ status: 'partial', repo_b: 'error' });
        expect(mf(L).offsite, cls).toMatchObject({ failure_class: cls });
        expect(subsOnB(L), cls).not.toContain('init');
        expect(subsOnB(L), cls).not.toContain('copy');
        expect(res.stdout, cls).not.toMatch(/invalid_grant|wrong password/);
      });
    }
  });

  const LAST_OK = '2026-10-04T01:05:00Z';
  const seedGoodCopy = (L: Layout) => seedManifest(L, { components: { offsite: { status: 'ok', last_ok_utc: LAST_OK, detail: 'snapshots copied to the off-site repository' } } });

  it('B existed and is gone (exit 10 after a good copy): repo_missing, nothing is created or copied, last_ok_utc stays; allow-new-repo is the deliberate way out', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      seedGoodCopy(L);
      wrapRestic(L, `${missingB}\n${markInit}`);
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      for (const sub of ['init', 'copy', 'forget', 'prune']) expect(subsOnB(L), sub).not.toContain(sub);
      expect(mf(L).last_run).toMatchObject({ status: 'partial', repo_b: 'error' });
      expect(mf(L).components.offsite).toMatchObject({ status: 'error', last_ok_utc: LAST_OK });
      expect(mf(L).offsite).toMatchObject({ failure_class: 'repo_missing' });
      expect(res.stdout).not.toContain('initialising the off-site repository');

      // the hourly retry says the same and still writes nothing
      const again = sync(L);
      expect(again.status, `${again.stdout}\n${again.stderr}`).toBe(0);
      for (const sub of ['init', 'copy', 'forget', 'prune']) expect(subsOnB(L), sub).not.toContain(sub);
      expect(mf(L).offsite).toMatchObject({ failure_class: 'repo_missing' });

      // the operator says so on purpose: the component starts again from "never run" and the next sync creates the repository
      const allowed = run(L, 'offsite.sh', ['allow-new-repo']);
      expect(allowed.status, `${allowed.stdout}\n${allowed.stderr}`).toBe(0);
      expect(allowed.stdout).toContain('creates a NEW repository');
      expect(mf(L).components.offsite).toMatchObject({ status: 'never_run', last_ok_utc: null });
      expect(mf(L).offsite).toMatchObject({ failure_class: null });
      expect(subsOnB(L)).not.toContain('init');
      const created = sync(L);
      expect(created.status, `${created.stdout}\n${created.stderr}`).toBe(0);
      expect(subsOnB(L).filter((x) => x === 'init')).toHaveLength(1);
      expect(subsOnB(L)).toContain('copy');
      expect(mf(L).components.offsite).toMatchObject({ status: 'ok' });
      expect(mf(L).components.offsite.last_ok_utc).toMatch(ISO);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${again.stdout}\n${allowed.stdout}\n${created.stdout}`, 'repo_missing');
    });
  });

  it('a failure that cannot be recognised after a good copy is not "fixed" with an init either', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      seedGoodCopy(L);
      wrapRestic(L, failWhen(toB('cat'), 1, 'Fatal: something odd the scripts have never seen'));
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(subsOnB(L)).not.toContain('init');
      expect(subsOnB(L)).not.toContain('copy');
      expect(mf(L).components.offsite).toMatchObject({ status: 'error', last_ok_utc: LAST_OK });
      expect(mf(L).offsite).toMatchObject({ failure_class: 'unknown' });
    });
  });

  it('check says that B is MISSING when a copy used to succeed, and allow-new-repo refuses while the off-site copy is off', () => {
    withLayout((L) => {
      seedGoodCopy(L);
      wrapRestic(L, failWhen(toB('cat'), 10, 'Fatal: unable to open config file: file does not exist'));
      const check = run(L, 'offsite.sh', ['check']);
      expect(check.status).toBe(1);
      expect(check.stdout).toContain('repository: MISSING on the Drive although a copy succeeded before');
      expect(check.stdout).toContain('offsite.sh allow-new-repo');
      assertNoSecrets(`${check.stdout}\n${check.stderr}`, 'check');

      rmSync(join(L.secrets, 'rclone.conf'));
      const off = run(L, 'offsite.sh', ['allow-new-repo']);
      expect(off.status).toBe(1);
      expect(off.stderr).toContain('the off-site copy is off (rclone.conf missing)');
      expect(mf(L).components.offsite).toMatchObject({ status: 'ok', last_ok_utc: LAST_OK });
    });
  });

  it('allow-new-repo restarts the 26 h clock at once: manifest.offsite.since_utc becomes the new first-seen moment, not the old one', () => {
    withLayout((L) => {
      const oldSince = '2026-10-01T10:00:00Z';
      seedManifest(L, {
        components: { offsite: { status: 'error', last_ok_utc: LAST_OK, detail: 'x' } },
        offsite: { kind: 'rclone', label: 'Google Drive', since_utc: oldSince, failure_class: 'repo_missing', last_attempt_utc: '2026-10-04T12:00:00Z' },
      });
      writeFileSync(join(L.ctl, 'state', 'offsite_first_seen'), String(Date.parse(oldSince) / 1000));
      const t0 = Date.now();
      const res = run(L, 'offsite.sh', ['allow-new-repo']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const since = mf(L).offsite!.since_utc!;
      expect(since).toMatch(ISO);
      expect(Date.parse(since)).toBeGreaterThanOrEqual(t0 - 2000);
      expect(Date.parse(since)).toBeLessThanOrEqual(Date.now() + 2000);
      expect(mf(L).offsite).toMatchObject({ kind: 'rclone', label: 'Google Drive', failure_class: null });
      expect(mf(L).components.offsite).toMatchObject({ status: 'never_run', last_ok_utc: null });
      // the file the next sync reads agrees with the manifest
      expect(Number(readFileSync(join(L.ctl, 'state', 'offsite_first_seen'), 'utf8').trim()) * 1000).toBeGreaterThanOrEqual(t0 - 2000);
      assertNoSecrets(`${res.stdout}\n${res.stderr}`, 'allow-new-repo');
    });
  });
});

describe('offsite.sh: the calls on B that only read have a limit of their own', () => {
  /** A restic that hangs on the given subcommand of B (the call is logged first, so the test can see it was made). */
  const hang = (sub: string) => `if ${toB(sub)}; then printf '%s\\n' "$*" >> "$STUB_LOG"; exec sleep 30; fi`;
  const lockFree = (L: Layout) => spawnSync('flock', ['-n', join(L.ctl, 'state', 'run.lock'), 'true']).status === 0;

  it('a hanging cat or snapshots ends as the class timeout, writes nothing to B and leaves run.lock free', () => {
    for (const sub of ['cat', 'snapshots']) {
      withLayout((L) => {
        setA(L, [snapOf(1, 5)]);
        shortTimeouts(L);
        wrapRestic(L, hang(sub));
        const t0 = Date.now();
        const res = sync(L);
        expect(res.status, `${sub}: ${res.stdout}\n${res.stderr}`).toBe(0);
        expect(Date.now() - t0, sub).toBeLessThan(40_000);
        expect(mf(L).components.offsite, sub).toMatchObject({ status: 'error' });
        expect(mf(L).offsite, sub).toMatchObject({ failure_class: 'timeout' });
        expect(subsOnB(L), sub).toContain(sub);
        for (const w of ['init', 'copy', 'forget', 'prune']) expect(subsOnB(L), `${sub}: ${w}`).not.toContain(w);
        expect(lockFree(L), `${sub}: run.lock is free again`).toBe(true);
      });
    }
  });

  it('a hanging init on the first use is the class timeout too, not unknown', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      shortTimeouts(L);
      wrapRestic(L, `${failWhen(toB('cat'), 10, 'Fatal: unable to open config file: file does not exist')}\n${hang('init')}`);
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(subsOnB(L)).toContain('init');
      expect(subsOnB(L)).not.toContain('copy');
      expect(mf(L).offsite).toMatchObject({ failure_class: 'timeout' });
      expect(lockFree(L)).toBe(true);
    });
  });

  it('a read that `timeout` had to KILL (exit 137 after the grace period) is the class timeout as well, and on the very first use it does not fall through to an init', () => {
    withLayout((L) => {
      setA(L, [snapOf(1, 5)]);
      // every `timeout` of the scripts reports the KILL
      writeExec(join(L.stubs, 'timeout'), '#!/bin/bash\nexit 137\n');
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).components.offsite).toMatchObject({ status: 'error' });
      expect(mf(L).offsite).toMatchObject({ failure_class: 'timeout' });
      expect(subsOnB(L)).toEqual([]);
    });
  });

  it('the first init of B has a limit of its own, OFFSITE_INIT_TIMEOUT_S (default 900 s, 0 = none, a bad value means 900), longer than the 300 s of the other small calls', () => {
    withLayout((L) => {
      const initLimit = (extra: Record<string, string> = {}) => sourceOffsite(L, 'offsite_init_timeout', extra).stdout.trim();
      expect(initLimit()).toBe('900');
      expect(initLimit({ OFFSITE_INIT_TIMEOUT_S: '1200' })).toBe('1200');
      expect(initLimit({ OFFSITE_INIT_TIMEOUT_S: '0' })).toBe('0');
      for (const bad of ['', 'long', '-1', '2.5']) expect(initLimit({ OFFSITE_INIT_TIMEOUT_S: bad }), JSON.stringify(bad)).toBe('900');

      // what init really gets: the argument of `timeout` (a stub that records its command line, then runs the command)
      writeExec(join(L.stubs, 'timeout'), `#!/bin/bash
printf '%s\\n' "$*" >> "$STUB_STATE/timeout.args"
while [ "$#" -gt 0 ]; do case "$1" in -s|-k) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
exec "$@"
`);
      setA(L, [snapOf(1, 5)]);
      const missingB = failWhen(toB('cat', '! -f "$STUB_STATE/b-initialised"'), 10, 'Fatal: unable to open config file: file does not exist');
      wrapRestic(L, `${missingB}\nif ${toB('init')}; then : > "$STUB_STATE/b-initialised"; fi`);
      const lines = () => (stubFile(L, 'timeout.args') ?? '').split('\n').filter((l) => l.includes(' restic -r '));
      const first = (sub: string) => lines().find((l) => new RegExp(` ${sub}( |$)`).test(l)) ?? '';
      expect(sync(L).status).toBe(0);
      expect(subsOnB(L)).toContain('init');
      expect(first('init'), lines().join('\n')).toMatch(/^-s INT -k 5m 900 env /);
      expect(first('cat')).toMatch(/^-s INT -k 5m 300 env /);
      expect(first('snapshots')).toMatch(/^-s INT -k 5m 300 env /);
      expect(first('copy')).toMatch(/^-s INT -k 5m \d+ env /);

      // the setting reaches it, and 0 means no `timeout` around init at all (B is gone again and a new one is allowed on purpose: after a good copy
      // a missing B is repo_missing, never an init)
      const again = () => {
        rmSync(join(L.stubState, 'b-initialised'));
        expect(run(L, 'offsite.sh', ['allow-new-repo']).status).toBe(0);
        rmSync(join(L.stubState, 'timeout.args'), { force: true });
      };
      again();
      expect(sync(L, { OFFSITE_INIT_TIMEOUT_S: '1200' }).status).toBe(0);
      expect(first('init'), lines().join('\n')).toMatch(/^-s INT -k 5m 1200 env /);
      again();
      expect(sync(L, { OFFSITE_INIT_TIMEOUT_S: '0' }).status).toBe(0);
      expect(subsOnB(L).filter((x) => x === 'init')).toHaveLength(3);
      expect(first('init'), 'no timeout wrapper for init').toBe('');
      expect(first('cat')).toMatch(/^-s INT -k 5m 300 env /);

      // documented where the owner looks: the README of the container and the (commented) example of offsite.env
      const readme = readFileSync(join(CONTAINER, 'README.md'), 'utf8');
      expect(readme).toContain('`OFFSITE_INIT_TIMEOUT_S` (domyślnie 900 s');
      expect(readFileSync(join(CONTAINER, 'secrets.example/offsite.env.example'), 'utf8')).toMatch(/^# OFFSITE_INIT_TIMEOUT_S=900$/m);
    });
  });

  it('the limit is OFFSITE_CALL_TIMEOUT_S (default 300 s, 0 = none, a bad value means 300); copy and prune keep limits of their own', () => {
    withLayout((L) => {
      const limit = (extra: Record<string, string> = {}) => sourceCommon(L, 'rb_call_timeout', extra).stdout.trim();
      expect(limit()).toBe('300');
      expect(limit({ OFFSITE_CALL_TIMEOUT_S: '45' })).toBe('45');
      expect(limit({ OFFSITE_CALL_TIMEOUT_S: '0' })).toBe('0');
      for (const bad of ['', 'soon', '-5', '1.5']) expect(limit({ OFFSITE_CALL_TIMEOUT_S: bad }), JSON.stringify(bad)).toBe('300');

      // what the calls really get: the argument of `timeout` (a stub that records its command line, then runs the command)
      writeExec(join(L.stubs, 'timeout'), `#!/bin/bash
printf '%s\\n' "$*" >> "$STUB_STATE/timeout.args"
while [ "$#" -gt 0 ]; do case "$1" in -s|-k) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
exec "$@"
`);
      setA(L, [snapOf(1, 5)]);
      expect(sync(L, { OFFSITE_CALL_TIMEOUT_S: '45' }).status).toBe(0);
      const lines = (stubFile(L, 'timeout.args') ?? '').split('\n').filter((l) => l.includes(' restic -r '));
      const first = (sub: string) => lines.find((l) => new RegExp(` ${sub}( |$)`).test(l)) ?? '';
      expect(first('cat'), lines.join('\n')).toMatch(/^-s INT -k 5m 45 env /);
      expect(first('snapshots')).toMatch(/^-s INT -k 5m 45 env /);
      expect(first('unlock')).toMatch(/^-s INT -k 5m 45 env /);
      expect(first('copy')).toMatch(/^-s INT -k 5m \d+ env /);
      expect(first('copy')).not.toMatch(/ 45 env /);
    });
  });
});

describe('offsite.sh: tuning of the transfer', () => {
  it('restic builds its temp packs on the disk of the container (private/tmp), not in the 64 MB /tmp tmpfs, and uploads over two connections', () => {
    withLayout((L) => {
      const repoA = join(L.disk, 'restic');
      wrapRestic(L, `if ${toB('copy')}; then printf '%s' "$TMPDIR" > "$STUB_STATE/tmpdir"; fi
if [ "$2" = ${JSON.stringify(repoA)} ]; then printf '%s\\n' "$TMPDIR" >> "$STUB_STATE/tmpdir-a"; fi`);
      renameSync(join(L.stubs, 'rclone'), join(L.stubs, 'rclone.real'));
      writeExec(join(L.stubs, 'rclone'), `#!/bin/bash
if [ "$1" = about ]; then printf '%s' "$TMPDIR" > "$STUB_STATE/rclone-tmpdir"; fi
exec ${JSON.stringify(join(L.stubs, 'rclone.real'))} "$@"
`);
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const tmp = join(L.ctl, 'private', 'tmp');
      expect(stubFile(L, 'tmpdir')).toBe(tmp);
      expect(existsSync(tmp)).toBe(true);
      const seenA = stubFile(L, 'tmpdir-a');
      expect(seenA, 'a restic call to repository A').not.toBeNull();
      for (const line of seenA!.replace(/\n$/, '').split('\n')) expect(line).toBe(tmp);
      expect(stubFile(L, 'rclone-tmpdir')).toBe(tmp);
      for (const l of onB(L)) expect(l, l).toContain(' -o rclone.connections=2 ');
      expect(onB(L).find((l) => subOf(l) === 'copy')).toContain(' -o rclone.connections=2 --limit-upload 2048 copy ');
      // repository A uses the same private/tmp as the copy to B; it does not get the off-site connection setting
      for (const l of resticCalls(L).filter((x) => x.startsWith(`-r ${repoA} `))) expect(l, l).not.toContain('rclone.connections');

      writeFileSync(join(L.secrets, 'offsite.env'), 'OFFSITE_CONNECTIONS=4\n');
      rmSync(join(L.stubState, 'snap-b.json'));
      resetLog(L);
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      expect(onB(L).find((l) => subOf(l) === 'copy')).toContain(' -o rclone.connections=4 ');

      for (const bad of ['0', 'many', '']) {
        writeFileSync(join(L.secrets, 'offsite.env'), `OFFSITE_CONNECTIONS=${bad}\n`);
        rmSync(join(L.stubState, 'snap-b.json'));
        resetLog(L);
        expect(run(L, 'backup.sh', ['scheduled']).status, bad).toBe(0);
        expect(onB(L).find((l) => subOf(l) === 'copy'), bad).toContain(' -o rclone.connections=2 ');
      }
    });
  });

  it('temp packs older than two hours (left by a killed copy or prune) are removed at the start of a sync and of a prune; younger files and other names stay', () => {
    withLayout((L) => {
      const tmp = join(L.ctl, 'private', 'tmp');
      mkdirSync(tmp, { recursive: true });
      const old = new Date(Date.now() - 3 * 3600 * 1000);
      const plant = () => {
        for (const [name, when] of [['restic-temp-pack-111', old], ['restic-temp-pack-222', new Date()], ['unrelated-333', old]] as const) {
          writeFileSync(join(tmp, name), 'x');
          utimesSync(join(tmp, name), when, when);
        }
      };
      plant();
      setA(L, [snapOf(1, 5)]);
      expect(sync(L).status).toBe(0);
      expect(readdirSync(tmp).sort()).toEqual(['restic-temp-pack-222', 'unrelated-333']);
      plant();
      const pruned = run(L, 'offsite.sh', ['prune']);
      expect(pruned.status, `${pruned.stdout}\n${pruned.stderr}`).toBe(0);
      expect(readdirSync(tmp).sort()).toEqual(['restic-temp-pack-222', 'unrelated-333']);
    });
  });

  it('every write to B is throttled and kept inside the Drive limits, and the trash stays on whatever offsite.env says', () => {
    withLayout((L) => {
      wrapRestic(L, `if ${toB('copy')}; then env | grep '^RCLONE_' | grep -v '^RCLONE_CONFIG=' | LC_ALL=C sort > "$STUB_STATE/rclone-env"; fi`);
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      expect(stubFile(L, 'rclone-env')).toBe([
        'RCLONE_DRIVE_CHUNK_SIZE=32M',
        'RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT=true',
        'RCLONE_DRIVE_USE_TRASH=true',
        'RCLONE_FAST_LIST=true',
        'RCLONE_TPSLIMIT=8',
        '',
      ].join('\n'));
      expect(onB(L).find((l) => subOf(l) === 'copy')).toContain(' --limit-upload 2048 ');

      writeFileSync(join(L.secrets, 'offsite.env'), [
        'OFFSITE_LIMIT_UPLOAD_KIB=0', 'RCLONE_TPSLIMIT=4', 'RCLONE_DRIVE_CHUNK_SIZE=64M', 'RCLONE_FAST_LIST=false',
        'RCLONE_DRIVE_USE_TRASH=false', 'RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT=false', '',
      ].join('\n'));
      rmSync(join(L.stubState, 'snap-b.json'));
      rmSync(join(L.stubState, 'rclone-env'));
      resetLog(L);
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      expect(stubFile(L, 'rclone-env')).toBe([
        'RCLONE_DRIVE_CHUNK_SIZE=64M',
        'RCLONE_DRIVE_STOP_ON_UPLOAD_LIMIT=false',
        'RCLONE_DRIVE_USE_TRASH=true',
        'RCLONE_FAST_LIST=false',
        'RCLONE_TPSLIMIT=4',
        '',
      ].join('\n'));
      expect(onB(L).find((l) => subOf(l) === 'copy')).not.toContain('--limit-upload');

      writeFileSync(join(L.secrets, 'offsite.env'), 'OFFSITE_LIMIT_UPLOAD_KIB=fast\n');
      rmSync(join(L.stubState, 'snap-b.json'));
      resetLog(L);
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      expect(onB(L).find((l) => subOf(l) === 'copy')).toContain(' --limit-upload 2048 ');
    });
  });
});

describe('offsite.sh: B keeps more than A, and says so in the log when it does not', () => {
  const WARN = 'WARNING offsite: the off-site retention (KEEP_B_*) is narrower than the local one';
  const keeps = (L: Layout, extra: Record<string, string> = {}) =>
    sourceCommon(L, 'echo "$KEEP_DAILY/$KEEP_WEEKLY/$KEEP_MONTHLY $KEEP_B_DAILY/$KEEP_B_WEEKLY/$KEEP_B_MONTHLY"', extra).stdout.trim();

  it('defaults: A keeps 7/4/6, B keeps 30 daily and 12 monthly and no weekly; offsite.env wins over the environment', () => {
    withLayout((L) => {
      expect(keeps(L)).toBe('7/4/6 30/0/12');
      expect(keeps(L, { KEEP_B_DAILY: '40' })).toBe('7/4/6 40/0/12');
      writeFileSync(join(L.secrets, 'offsite.env'), 'KEEP_B_DAILY=35\nKEEP_B_WEEKLY=2\nKEEP_B_MONTHLY=24\n');
      expect(keeps(L, { KEEP_B_DAILY: '40' })).toBe('7/4/6 35/2/24');
    });
  });

  it.each([
    ['the defaults (30 daily, 12 monthly)', '', false],
    ['B equal to A (7/4/6)', 'KEEP_B_DAILY=7\nKEEP_B_WEEKLY=4\nKEEP_B_MONTHLY=6\n', false],
    ['28 daily reach as far back as the weeklies of A', 'KEEP_B_DAILY=28\n', false],
    ['monthly equal to A', 'KEEP_B_MONTHLY=6\n', false],
    ['27 daily and no weekly stop short of the weeklies of A', 'KEEP_B_DAILY=27\n', true],
    ['fewer dailies than A', 'KEEP_B_DAILY=5\nKEEP_B_WEEKLY=4\n', true],
    ['the old narrow policy 14/4/3', 'KEEP_B_DAILY=14\nKEEP_B_WEEKLY=4\nKEEP_B_MONTHLY=3\n', true],
    ['fewer monthlies than A', 'KEEP_B_MONTHLY=5\n', true],
  ])('%s: the warning is %s', (_name, env, warns) => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'offsite.env'), env);
      const hourly = sync(L);
      expect(hourly.status, `${hourly.stdout}\n${hourly.stderr}`).toBe(0);
      expect(hourly.stdout.includes(WARN)).toBe(warns);
      const night = run(L, 'backup.sh', ['scheduled']);
      expect(night.status, `${night.stdout}\n${night.stderr}`).toBe(0);
      expect(night.stdout.includes(WARN)).toBe(warns);
      // only a line in the log: the copy, the run and the manifest are as good as without it (the run is ok, its error text does not mention it)
      const m = mf(L);
      expect(m.components.offsite.status).toBe('ok');
      expect(m.last_run).toMatchObject({ status: 'ok' });
      expect(m.last_run!.error ?? '').not.toMatch(/retention|narrower|WARNING/i);
      expect(m.offsite).toMatchObject({ failure_class: null });
      expect(JSON.stringify(m)).not.toContain('narrower');
    });
  });

  it('says nothing while the copy is off, and prune (it copies nothing) does not repeat it', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'offsite.env'), 'KEEP_B_DAILY=3\nKEEP_B_MONTHLY=1\n');
      const prune = run(L, 'offsite.sh', ['prune']);
      expect(prune.status, `${prune.stdout}\n${prune.stderr}`).toBe(0);
      expect(prune.stdout).not.toContain(WARN);
      rmSync(join(L.secrets, 'rclone.conf'));
      const off = sync(L);
      expect(off.status, `${off.stdout}\n${off.stderr}`).toBe(0);
      expect(off.stdout).not.toContain(WARN);
    });
  });

  it('is described in the container README, and no selective copy (policy ids, a dry run on A, policy_eval_failed) is left anywhere', () => {
    const readme = readFileSync(join(CONTAINER, 'README.md'), 'utf8');
    for (const word of ['30 dziennych', '12 miesięcznych', 'WARNING offsite', 'SZERSZA']) expect(readme, word).toContain(word);
    for (const rel of ['scripts/common.sh', 'scripts/offsite.sh', 'scripts/backup.sh', 'README.md', 'secrets.example/offsite.env.example']) {
      expect(readFileSync(join(CONTAINER, rel), 'utf8'), rel).not.toMatch(/policy_eval_failed|offsite_policy_ids|--dry-run|selective/i);
    }
    expect(readFileSync(join(CONTAINER, 'secrets.example/offsite.env.example'), 'utf8')).toMatch(/^KEEP_B_DAILY=30\nKEEP_B_WEEKLY=0\nKEEP_B_MONTHLY=12$/m);
  });
});

describe('offsite.sh: kinds and the off switch', () => {
  it('without rclone.conf, with an empty or foreign REPO_B or an invalid kind the copy is disabled: no call on B, the local run is ok', () => {
    // `kind` and `label` are what manifest.offsite keeps while the copy is off (so the panel can say "Google Drive is not connected yet")
    const cases: { name: string; prep?: (L: Layout) => void; extra?: Record<string, string>; detail: string; kind: string | null; label: string | null }[] = [
      { name: 'no rclone.conf', prep: (L) => rmSync(join(L.secrets, 'rclone.conf')), detail: 'rclone.conf missing', kind: 'rclone', label: 'Google Drive' },
      { name: 'empty REPO_B', extra: { REPO_B: '' }, detail: 'REPO_B is empty', kind: null, label: null },
      { name: 'local path', extra: { REPO_B: '/mnt/other/restic' }, detail: 'REPO_B is not an rclone remote', kind: null, label: null },
      {
        name: 'invalid kind', prep: (L) => writeFileSync(join(L.secrets, 'offsite.env'), 'OFFSITE_KIND=ftp\n'),
        detail: 'OFFSITE_KIND must be rclone or s3', kind: null, label: 'Google Drive',
      },
    ];
    for (const c of cases) {
      withLayout((L) => {
        writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
        c.prep?.(L);
        const res = run(L, 'backup.sh', ['scheduled'], c.extra);
        expect(res.status, `${c.name}: ${res.stdout}\n${res.stderr}`).toBe(0);
        const m = mf(L);
        expect(m.last_run, c.name).toMatchObject({ status: 'ok', repo_b: 'disabled' });
        expect(m.components.offsite, c.name).toEqual({ status: 'disabled', last_ok_utc: null, detail: c.detail });
        expect(m.offsite, c.name).toEqual(offsiteOff(c.kind, c.label));
        expect(m.storage, c.name).toEqual({ external_disk: 'ok', offsite: 'not_configured' });
        expect(m.runs, c.name).toEqual([expect.objectContaining({ status: 'ok', offsite: 'disabled' })]);
        for (const l of resticCalls(L)) expect(l.startsWith(`-r ${join(L.disk, 'restic')} `), `${c.name}: ${l}`).toBe(true);
        expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen')), c.name).toBe(false);
        expect(stubFile(L, 'curl.calls'), `${c.name}: nothing was copied, so no ping`).toBeNull();
      });
    }
  });

  it('the hourly job with the copy off just records that it is off', () => {
    withLayout((L) => {
      rmSync(join(L.secrets, 'rclone.conf'));
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).components.offsite).toEqual({ status: 'disabled', last_ok_utc: null, detail: 'rclone.conf missing' });
      expect(mf(L).offsite).toEqual(offsiteOff('rclone', 'Google Drive'));
      expect(resticCalls(L).filter((l) => !l.startsWith(`-r ${join(L.disk, 'restic')} `))).toEqual([]);
      expect(existsSync(join(L.ctl, 'state', 'offsite_first_seen'))).toBe(false);
    });
  });

  it('s3 is recognised but not supported yet: an error with its own class, nothing is sent, the local run is partial', () => {
    withLayout((L) => {
      const res = run(L, 'backup.sh', ['scheduled'], { REPO_B: 's3:https://s3.example.test/bucket/restic' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const m = mf(L);
      expect(m.last_run).toMatchObject({ status: 'partial', repo_b: 'error' });
      expect(m.components.offsite).toMatchObject({ status: 'error', detail: 'S3 offsite is not supported yet (phase 2)' });
      expect(m.offsite).toMatchObject({ kind: 's3', label: 'S3', failure_class: 'unsupported_kind' });
      expect(m.runs).toEqual([expect.objectContaining({ status: 'partial', offsite: 'error' })]);
      expect(onB(L)).toEqual([]);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, 's3');
    });
  });

  it('offsite.env wins over the environment: label, retention and limits; the label keeps its inner spaces', () => {
    withLayout((L) => {
      const cfg = (key: string, extra: Record<string, string> = {}) => sourceCommon(L, `offsite_cfg ${key} dflt`, extra).stdout.trim();
      expect(cfg('OFFSITE_LABEL')).toBe('dflt');
      expect(cfg('OFFSITE_LABEL', { OFFSITE_LABEL: 'From env' })).toBe('From env');
      writeFileSync(join(L.secrets, 'offsite.env'), '# c\r\nexport OFFSITE_LABEL="Google Drive (home)"   # shown in the panel\r\nOFFSITE_LABEL_OTHER=x\r\n');
      expect(cfg('OFFSITE_LABEL', { OFFSITE_LABEL: 'From env' })).toBe('Google Drive (home)');
      expect(cfg('OFFSITE_LABEL_OTHER')).toBe('x');
      expect(sourceCommon(L, 'offsite_label').stdout.trim()).toBe('Google Drive (home)');
      writeFileSync(join(L.secrets, 'offsite.env'), "OFFSITE_LABEL='Dysk A'\nOFFSITE_LABEL=\n");
      expect(sourceCommon(L, 'offsite_label').stdout.trim()).toBe('Google Drive');
    });
  });
});

describe('offsite.sh prune and check', () => {
  it('prune: unlock, prune, then the size of B and the quota; the copy itself is not touched', () => {
    withLayout((L) => {
      const res = run(L, 'offsite.sh', ['prune'], { STUB_STATS_BYTES: '123456789' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(subsOnB(L)).toEqual(['unlock', 'prune', 'stats']);
      const prune = onB(L).find((l) => subOf(l) === 'prune')!;
      expect(prune).toContain(' --limit-upload 2048 prune');
      expect(prune).not.toContain('--keep');
      const m = mf(L);
      expect(m.offsite).toMatchObject({ repo_bytes: 123456789, quota_total_bytes: 5497558138880, quota_used_bytes: 300000000, quota_trashed_bytes: 1000 });
      expect(m.components.offsite.status).toBe('never_run');
      expect(existsSync(join(L.stubState, 'rclone-cleanup-called'))).toBe(false);
      assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, 'prune');
    });
  });

  it('prune that fails only marks the retention: components.offsite and its last_ok_utc stay, the job still ends with 0', () => {
    withLayout((L) => {
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const before = mf(L).components.offsite;
      wrapRestic(L, failWhen(toB('prune'), 1, 'Fatal: dial tcp: lookup www.googleapis.com: no such host'));
      resetLog(L);
      const res = run(L, 'offsite.sh', ['prune']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('prune failed (class=network)');
      expect(subsOnB(L)).toEqual(['unlock', 'prune']);
      const m = mf(L);
      expect(m.offsite).toMatchObject({ retention: 'error' });
      expect(m.components.offsite).toEqual(before);
    });
  });

  it('prune without the off-site copy does nothing', () => {
    withLayout((L) => {
      rmSync(join(L.secrets, 'rclone.conf'));
      const res = run(L, 'offsite.sh', ['prune']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('nothing to prune');
      expect(resticCalls(L)).toEqual([]);
    });
  });

  it('check says what an operator needs and never a secret', () => {
    withLayout((L) => {
      const ok = run(L, 'offsite.sh', ['check']);
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      expect(ok.stdout).toBe([
        'kind: rclone',
        'label: Google Drive',
        'account: ok (total=5497558138880 used=300000000 trashed=1000 bytes; null = unknown)',
        'repository: reachable (0 snapshots of this host)',
        '',
      ].join('\n'));

      const expired = run(L, 'offsite.sh', ['check'], { STUB_ABOUT: 'auth' });
      expect(expired.status).toBe(1);
      expect(expired.stdout).toContain('account: failed (class=auth_expired)');

      wrapRestic(L, failWhen(toB('cat'), 10, 'Fatal: unable to open config file: file does not exist'));
      const none = run(L, 'offsite.sh', ['check']);
      expect(none.status).toBe(1);
      expect(none.stdout).toContain('repository: not reachable or not initialised yet');

      const s3 = run(L, 'offsite.sh', ['check'], { REPO_B: 's3:https://s3.example.test/bucket/restic' });
      expect(s3.status).toBe(1);
      expect(s3.stdout).toContain('kind: s3');
      expect(s3.stdout).toContain('S3 offsite is not supported yet (phase 2)');

      rmSync(join(L.secrets, 'rclone.conf'));
      const off = run(L, 'offsite.sh', ['check']);
      expect(off.status).toBe(1);
      expect(off.stdout).toContain('off-site copy: off (rclone.conf missing)');
      for (const r of [ok, expired, none, s3, off]) assertNoSecrets(`${r.stdout}\n${r.stderr}`, 'check');
    });
  });

  it('an unknown command prints the usage and exits with 2', () => {
    withLayout((L) => {
      const res = run(L, 'offsite.sh', ['nonsense']);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain('usage: offsite.sh sync | prune | check');
      expect(resticCalls(L)).toEqual([]);
    });
  });
});

describe('alarm.sh: off-site alarm names (the mail comes from the API, not from here)', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const names = (L: Layout, patch: Record<string, unknown>, extra: Record<string, string> = {}) => {
    seedManifest(L, patch);
    const r = run(L, 'alarm.sh', [], extra);
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
    return mf(L).alarms;
  };
  const comp = (status: string, lastOk: string | null) => ({ components: { offsite: { status, last_ok_utc: lastOk, detail: null } } });

  it('lists exactly what is wrong, in a fixed order', () => {
    withLayout((L) => {
      expect(names(L, {})).toEqual([]); // configured, nothing yet: counted from the first time the copy was seen
      expect(names(L, comp('ok', hoursAgo(2)))).toEqual([]);
      expect(names(L, comp('ok', hoursAgo(30)))).toEqual(['no_offsite_26h']);
      expect(names(L, { ...comp('error', hoursAgo(2)), offsite: { failure_class: 'auth_expired' } })).toEqual(['offsite_auth_expired']);
      expect(names(L, { ...comp('error', hoursAgo(2)), offsite: { failure_class: 'network' } })).toEqual([]);
      // an error class of an earlier failure does not count once the component is ok again
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { failure_class: 'auth_expired' } })).toEqual([]);
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { quota_total_bytes: 1000, quota_used_bytes: 799 } })).toEqual([]);
      // "above 80%", strictly: exactly 80% is no alarm yet (the API alerts at the same limit)
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { quota_total_bytes: 1000, quota_used_bytes: 800 } })).toEqual([]);
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { quota_total_bytes: 1000, quota_used_bytes: 801 } })).toEqual(['offsite_quota']);
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { quota_total_bytes: null, quota_used_bytes: null } })).toEqual([]);
      const GiB = 1024 ** 3;
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { repo_bytes: 10 * GiB } })).toEqual([]);
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { repo_bytes: 10 * GiB + 1 } })).toEqual(['offsite_repo_large']);
      // the limit is a constant shared with the API: the old OFFSITE_REPO_WARN_GB setting is not read any more
      expect(names(L, { ...comp('ok', hoursAgo(2)), offsite: { repo_bytes: 2 * GiB } }, { OFFSITE_REPO_WARN_GB: '1' })).toEqual([]);
      expect(names(L, {
        ...comp('error', hoursAgo(30)),
        offsite: { failure_class: 'auth_expired', quota_total_bytes: 100, quota_used_bytes: 99, repo_bytes: 11 * GiB },
      })).toEqual(['no_offsite_26h', 'offsite_auth_expired', 'offsite_quota', 'offsite_repo_large']);
    });
  });

  it('before the first good copy the 26 h count from the first time the copy was seen configured', () => {
    withLayout((L) => {
      seedManifest(L, {});
      writeFileSync(join(L.ctl, 'state', 'offsite_first_seen'), `${Math.floor(Date.now() / 1000) - 30 * 3600}\n`);
      expect(run(L, 'alarm.sh').status).toBe(0);
      expect(mf(L).alarms).toEqual(['no_offsite_26h']);
    });
  });

  it('has no alarm of its own for a failed restore drill: the API alerts and mails once, even when the container could send mail', () => {
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
      writeFileSync(join(L.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
      seedManifest(L, {
        ...comp('ok', hoursAgo(2)),
        last_restore_test: { status: 'error', time_utc: hoursAgo(1), message: 'password_wrong', outcome: 'failed', source: 'offsite' },
      });
      const res = run(L, 'alarm.sh', [], { ALARM_DRY_RUN: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).alarms).toEqual([]);
      expect(`${res.stdout}\n${res.stderr}`).not.toMatch(/restore_test_failed|ALARM\[/);
      expect(stubFile(L, 'curl.calls')).toBeNull();
      expect(readdirSync(join(L.ctl, 'state')).filter((n) => n.startsWith('alarm-'))).toEqual([]);
    });
  });

  it('says nothing about the off-site copy when it is off, and sends no mail about it when it is on', () => {
    withLayout((L) => {
      const stale = { ...comp('error', hoursAgo(30)), offsite: { failure_class: 'auth_expired', quota_total_bytes: 100, quota_used_bytes: 99, repo_bytes: 11 * 1024 ** 3 } };
      rmSync(join(L.secrets, 'rclone.conf'));
      expect(names(L, stale)).toEqual([]);
      expect(names(L, stale, { REPO_B: 's3:https://s3.example.test/bucket/restic' })).toEqual([]);

      writeFileSync(join(L.secrets, 'rclone.conf'), '[gdrive]\ntype = drive\ntoken = rclone-token-marker\n');
      writeFileSync(join(L.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
      writeFileSync(join(L.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
      seedManifest(L, stale);
      const res = run(L, 'alarm.sh', [], { ALARM_DRY_RUN: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).alarms).toEqual(['no_offsite_26h', 'offsite_auth_expired', 'offsite_quota', 'offsite_repo_large']);
      expect(`${res.stdout}\n${res.stderr}`).not.toMatch(/ALARM\[(no_offsite_26h|offsite_)/);
      expect(stubFile(L, 'curl.calls')).toBeNull();
      expect(readdirSync(join(L.ctl, 'state')).filter((n) => n.startsWith('alarm-'))).toEqual([]);
    });
  });
});

describe('manifest: runs[], the skeleton and the upgrade from the old name', () => {
  it('container/manifest.json is exactly what manifest_init writes', () => {
    withLayout((L) => {
      const res = sourceCommon(L, 'manifest_init');
      expect(res.status, res.stderr).toBe(0);
      expect(readManifest(L)).toEqual(JSON.parse(readFileSync(join(CONTAINER, 'manifest.json'), 'utf8')));
    });
  });

  it('keeps the latest 14 runs, newest last', () => {
    withLayout((L) => {
      const runs = Array.from({ length: 14 }, (_, i) => ({
        kind: 'daily', started_utc: `2026-09-${String(10 + i)}T01:00:00Z`, finished_utc: `2026-09-${String(10 + i)}T01:05:00Z`, status: 'ok', offsite: 'ok',
      }));
      seedManifest(L, { runs });
      expect(run(L, 'backup.sh', ['scheduled']).status).toBe(0);
      const m = mf(L);
      expect(m.runs).toHaveLength(14);
      expect(m.runs[0]!.started_utc).toBe('2026-09-11T01:00:00Z');
      expect(m.runs[13]!.started_utc).toBe(m.last_run!.started_utc);
      expect(m.runs[13]).toMatchObject({ status: 'ok', offsite: 'ok' });
    });
  });

  const variants = [
    { name: 'copy on', off: false, expected: 'error' },
    { name: 'copy off', off: true, expected: 'disabled' },
  ];

  it('a run that failed before the copy is recorded as an error run: the off-site part is error, or disabled when the copy is off', () => {
    for (const v of variants) {
      withLayout((L) => {
        if (v.off) rmSync(join(L.secrets, 'rclone.conf'));
        writeFileSync(join(L.stubState, 'fail-backup'), '1');
        const res = run(L, 'backup.sh', ['scheduled']);
        expect(res.status, v.name).not.toBe(0);
        const m = mf(L);
        expect(m.runs, v.name).toHaveLength(1);
        expect(m.runs[0], v.name).toMatchObject({ status: 'error', offsite: v.expected });
        expect(m.runs[0]!.started_utc, v.name).toMatch(ISO);
        expect(m.runs[0]!.finished_utc, v.name).toMatch(ISO);
      });
    }
  });

  it('an interrupted run is recorded as an error run by the next start', () => {
    for (const v of variants) {
      withLayout((L) => {
        if (v.off) rmSync(join(L.secrets, 'rclone.conf'));
        seedManifest(L, { last_run: { kind: 'weekly', started_utc: '2026-10-04T01:00:00Z', finished_utc: null, status: 'running', stage: 'start', error: null } });
        const res = run(L, 'requests.sh');
        expect(res.status, `${v.name}: ${res.stdout}\n${res.stderr}`).toBe(0);
        const m = mf(L);
        expect(m.last_run, v.name).toMatchObject({ status: 'error', kind: 'weekly' });
        expect(m.runs, v.name).toEqual([
          { kind: 'weekly', started_utc: '2026-10-04T01:00:00Z', finished_utc: expect.stringMatching(ISO) as string, status: 'error', offsite: v.expected },
        ]);
      });
    }
  });

  it('writing offsite drops the legacy google_drive name everywhere, so the panel never sees both', () => {
    withLayout((L) => {
      seedManifest(L, {
        storage: { external_disk: 'ok', google_drive: 'ok' },
        backups: [{ id: SNAP_A.slice(0, 8), sha256: SNAP_A, time_utc: '2026-10-04T01:00:00Z', kind: 'daily', targets: { external_disk: 'ok', google_drive: 'ok' } }],
        components: { google_drive: { status: 'ok', last_ok_utc: '2026-10-04T01:05:00Z', detail: null }, offsite: undefined },
      });
      const before = JSON.parse(readFileSync(manifestPath(L), 'utf8')) as Mf;
      expect(JSON.stringify(before)).toContain('google_drive');
      expect(before.components).not.toHaveProperty('offsite');
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readFileSync(manifestPath(L), 'utf8')).not.toContain('google_drive');
      expect(mf(L).components.offsite.status).toBe('ok');
    });
  });
});

describe('container scripts: static checks of the off-site wiring', () => {
  it('every script parses (bash -n) and offsite.sh is a script with its three commands', () => {
    const names = readdirSync(SCRIPTS).filter((n) => n.endsWith('.sh'));
    expect(names).toContain('offsite.sh');
    for (const name of names) {
      const r = spawnSync('bash', ['-n', join(SCRIPTS, name)], { encoding: 'utf8' });
      expect(r.status, `${name}: ${r.stderr}`).toBe(0);
    }
    const src = readFileSync(join(SCRIPTS, 'offsite.sh'), 'utf8');
    for (const word of ['sync)', 'prune)', 'check)']) expect(src).toContain(word);
  });

  it('crontab: catch-up and weekly prune are scheduled, and only the nightly backup lives in the night window 00:15-01:40', () => {
    const entries = readFileSync(join(SCRIPTS, 'crontab'), 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => ({ when: l.split(/\s+/).slice(0, 5), cmd: l.split(/\s+/).slice(5).join(' ') }));
    const find = (cmd: string) => entries.find((e) => e.cmd === cmd);
    expect(find('/app/backup.sh scheduled')?.when.join(' ')).toBe('0 1 * * *');
    expect(find('/app/offsite.sh sync')?.when.join(' ')).toBe('35 2-23 * * *');
    expect(find('/app/offsite.sh prune')?.when.join(' ')).toBe('30 3 * * 0');
    expect(find('/app/restore-test.sh')?.when.join(' ')).toBe('30 5 * * 0');
    expect(find('/app/requests.sh')?.when.join(' ')).toBe('* * * * *');
    for (const e of entries) {
      const script = e.cmd.split(' ')[0]!.replace('/app/', '');
      expect(existsSync(join(SCRIPTS, script)), e.cmd).toBe(true);
    }
    const inWindow = (h: number, m: number) => h * 60 + m >= 15 && h * 60 + m <= 100; // 00:15-01:40
    for (const e of entries) {
      const [min, hour] = e.when;
      if (!/^\d+$/.test(min!) || hour === '*') continue; // every minute / every hour: light jobs
      const [from, to] = hour!.includes('-') ? hour!.split('-').map(Number) : [Number(hour), Number(hour)];
      for (let h = from!; h <= to!; h++) {
        if (e.cmd === '/app/backup.sh scheduled') continue;
        expect(inWindow(h, Number(min)), `${e.cmd} at ${h}:${min}`).toBe(false);
      }
    }
    // the weekly prune (at most 90 minutes) is over before the Sunday integrity check
    expect(3 * 60 + 30 + 90).toBeLessThanOrEqual(5 * 60 + 30);
  });

  it('templates: the new settings files exist, hold only comments or known keys, and no URL or token', () => {
    const dir = join(CONTAINER, 'secrets.example');
    for (const name of ['hc.copy.url.example', 'hc.drill.url.example']) {
      const body = readFileSync(join(dir, name), 'utf8');
      expect(body.split('\n').filter((l) => l.trim() && !l.startsWith('#')), name).toEqual([]);
      expect(body, name).not.toMatch(/https?:\/\/[^\s]*\w/);
    }
    const env = readFileSync(join(dir, 'offsite.env.example'), 'utf8');
    const keys = env.split('\n').filter((l) => /^[A-Z_]+=/.test(l)).map((l) => l.split('=')[0]);
    expect(keys).toEqual([
      'OFFSITE_KIND', 'OFFSITE_LABEL', 'KEEP_B_DAILY', 'KEEP_B_WEEKLY', 'KEEP_B_MONTHLY',
      'OFFSITE_LIMIT_UPLOAD_KIB', 'OFFSITE_TIMEOUT_S', 'OFFSITE_LOCK_WAIT_S',
    ]);
    expect(env.split('\n').filter((l) => l.trim() && !l.startsWith('#')).join('\n')).not.toMatch(/token|secret|password|https?:\/\//i);
    expect(env).not.toMatch(/https?:\/\//i);
    // copied verbatim, the template is read as written and says what the code does by default
    withLayout((L) => {
      writeFileSync(join(L.secrets, 'offsite.env'), env);
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).offsite).toMatchObject({ kind: 'rclone', label: 'Google Drive', failure_class: null, retention: 'ok' });
      expect(onB(L).find((l) => subOf(l) === 'forget')).toContain(' --keep-daily 30 --keep-weekly 0 --keep-monthly 12');
      expect(`${res.stdout}\n${res.stderr}`, 'the template is wider than A: no warning').not.toContain('WARNING');
      expect(onB(L).find((l) => subOf(l) === 'copy')).toContain(' --limit-upload 2048 ');
    });
  });

  it('the container README documents the new files, jobs and the rule that nobody cleans the Drive trash', () => {
    const readme = readFileSync(join(CONTAINER, 'README.md'), 'utf8');
    for (const word of ['offsite.sh', 'offsite.env', 'hc.copy.url', 'hc.drill.url', 'runs[]', 'rclone cleanup', 'auth_expired', 'KEEP_B']) {
      expect(readme, word).toContain(word);
    }
  });
});

describe('qa: pingi, TMPDIR i curl przy padzie healthchecks', () => {
  const hashes = (L: Layout) => stubFile(L, 'curl.url-sha')?.trim().split('\n') ?? [];
  const writeHc = (L: Layout) => writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });

  it('private/tmp jest tworzony, gdy go nie ma, i ma prawa 700', () => {
    withLayout((L) => {
      const tmp = join(L.ctl, 'private', 'tmp');
      rmSync(tmp, { recursive: true, force: true });
      const res = run(L, 'backup.sh', ['scheduled']);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(existsSync(tmp)).toBe(true);
      const mode = statSync(tmp).mode & 0o777;
      expect(mode, `private/tmp mode is ${mode.toString(8)}`).toBe(0o700);
    });
  });

  it('brak globalnego TMPDIR, a offsite_clean_tmp odtwarza skasowany private/tmp', () => {
    withLayout((L) => {
      const shell = sourceCommon(L, 'printf %s "${TMPDIR-unset}"');
      expect(shell.status, shell.stderr).toBe(0);
      expect(shell.stdout).toBe('unset');
      const again = sourceOffsite(L, 'rm -rf "$PRIVATE/tmp"; offsite_clean_tmp; if [ -d "$PRIVATE/tmp" ]; then echo recreated; fi');
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout.trim()).toBe('recreated');
    });
  });

  it('pad curla (także timeout 28) nie wywala kopii: sukces zostaje ok, porażka zostaje partial', () => {
    withLayout((L) => {
      writeHc(L);
      const ok = run(L, 'backup.sh', ['scheduled'], { STUB_CURL_FAIL: '28' });
      expect(ok.status, `${ok.stdout}\n${ok.stderr}`).toBe(0);
      expect(ok.stdout).toContain('hc_ping[copy]: failed (curl exit 28)');
      expect(mf(L).last_run).toMatchObject({ status: 'ok' });
      expect(mf(L).components.offsite.status).toBe('ok');
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/start\n`), sha256(`${HC_URL}\n`)]);
      expect(`${ok.stdout}\n${ok.stderr}`).not.toContain('example.test');
    });
    withLayout((L) => {
      writeHc(L);
      const bad = run(L, 'backup.sh', ['scheduled'], { STUB_COPY_FAIL: 'net', STUB_CURL_FAIL: '7' });
      expect(bad.status, `${bad.stdout}\n${bad.stderr}`).toBe(0);
      expect(bad.stdout).toContain('hc_ping[copy]: failed (curl exit 7)');
      expect(mf(L).last_run).toMatchObject({ status: 'partial' });
      expect(mf(L).offsite).toMatchObject({ failure_class: 'network' });
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/start\n`), sha256(`${HC_URL}/fail\n`)]);
      expect(`${bad.stdout}\n${bad.stderr}`).not.toContain('example.test');
    });
  });

  it('wyłączona kopia przy godzinnym dosyłaniu, z plikiem hc, nie pinguje i nie alarmuje', () => {
    withLayout((L) => {
      writeHc(L);
      rmSync(join(L.secrets, 'rclone.conf'));
      const res = sync(L);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).components.offsite).toMatchObject({ status: 'disabled' });
      expect(stubFile(L, 'curl.calls')).toBeNull();
      expect(`${res.stdout}\n${res.stderr}`).not.toMatch(/ALARM\[/);
    });
  });

  it('s3 (nie wyłączone) wysyła samo /fail, bez /start i bez sukcesu', () => {
    withLayout((L) => {
      writeHc(L);
      const res = run(L, 'backup.sh', ['scheduled'], { REPO_B: 's3:https://s3.example.test/bucket/restic' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(mf(L).offsite).toMatchObject({ failure_class: 'unsupported_kind' });
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/fail\n`)]);
      expect(`${res.stdout}\n${res.stderr}`).not.toContain(HC_URL);
    });
  });

  it('przy nic do skopiowania wygąsły token to samo /fail; odnowienie bez nowej migawki nie wysyła sukcesu', () => {
    withLayout((L) => {
      writeHc(L);
      const snap = snapOf(1, 5);
      setA(L, [snap]);
      writeFileSync(join(L.stubState, 'snap-b.json'), JSON.stringify([snap]));
      const expired = sync(L, { STUB_ABOUT: 'auth' });
      expect(expired.status, `${expired.stdout}\n${expired.stderr}`).toBe(0);
      expect(mf(L).offsite).toMatchObject({ failure_class: 'auth_expired' });
      expect(subsOnB(L)).not.toContain('copy');
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/fail\n`)]);
      const renewed = sync(L);
      expect(renewed.status, `${renewed.stdout}\n${renewed.stderr}`).toBe(0);
      expect(mf(L).components.offsite.status).toBe('ok');
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/fail\n`)]);
      expect(`${expired.stdout}\n${renewed.stdout}`).not.toContain('example.test');
    });
  });

  it('dwa godzinne dosyłania, które padają na copy, dają start+fail dwa razy, nie jedno /fail', () => {
    withLayout((L) => {
      writeHc(L);
      setA(L, [snapOf(1, 5)]);
      const first = sync(L, { STUB_COPY_FAIL: 'net' });
      const second = sync(L, { STUB_COPY_FAIL: 'net' });
      expect(first.status, first.stderr).toBe(0);
      expect(second.status, second.stderr).toBe(0);
      expect(hashes(L)).toEqual([
        sha256(`${HC_URL}/start\n`),
        sha256(`${HC_URL}/fail\n`),
        sha256(`${HC_URL}/start\n`),
        sha256(`${HC_URL}/fail\n`),
      ]);
    });
  });

  it('xtrace pokazuje curl tylko z -K: adres nie jest w argv curla', () => {
    withLayout((L) => {
      writeHc(L);
      const res = spawnSync('bash', ['-x', '-c', '. "$1"\nhc_ping copy fail\necho rc=$?', 'probe', join(SCRIPTS, 'common.sh')], {
        env: envOf(L),
        encoding: 'utf8',
      });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain('rc=0');
      const curlLines = res.stderr.split('\n').filter((l) => /^\+ curl /.test(l));
      expect(curlLines.length).toBeGreaterThan(0);
      for (const line of curlLines) {
        expect(line, line).toContain(' -K ');
        expect(line, line).not.toContain('example.test');
        expect(line, line).not.toContain(CANARY);
      }
      expect(stubLog(L)).toMatch(/^-fsS -m 15 --retry 2 -o \/dev\/null -K \S+$/m);
      expect(stubLog(L)).not.toContain('://');
      expect(hashes(L)).toEqual([sha256(`${HC_URL}/fail\n`)]);
      expect(leftovers(L)).toEqual([]);
    });
  });
});
