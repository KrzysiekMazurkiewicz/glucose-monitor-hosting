import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Ctx } from '../../src/ctx.js';
import { HOST_ALERT_CODES } from '../../src/backup/host-attention.js';
import { hostBackupPanelAccepts } from '../../src/backup/host-manifest.js';
import { listHostBackups } from '../../src/backup/host-requests.js';
import { CANARY, SNAP_A, assertNoSecrets, layout, readManifest, run, stubLog, treeText, writeExec, type Layout } from '../helpers/backup-container.js';
import { drillLayout, resticCalls, runDrill } from '../helpers/drill-container.js';

/*
 * Contract between the backup container and the API. The scripts (backup.sh, offsite.sh and restore-drill-local.sh) were written separately from
 * the code that reads their manifest (host-manifest.ts, host-attention.ts, host-requests.ts); this test runs the REAL scripts against the stubs of
 * the tools, feeds the manifest they leave behind to the REAL `listHostBackups` (strict Ajv on the way in, `hostBackupPanelAccepts` on the way out)
 * and checks what the admin console would be told: components, gaps of "ready to restore" and the alerts of "needs attention".
 * A rename or a changed value on either side shows up here, not on the NAS.
 */

// Every test runs real scripts (bash, jq, flock) against stubs: on a slow or busy machine one of them can take well over the default 30 s.
vi.setConfig({ testTimeout: 120_000 });

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const HOUR_MS = 3_600_000;
const GIB = 1024 ** 3;
const HC_URL = `https://hc.example.test/ping/${CANARY}`;
// outside the night window 00:15-01:40: offsite.sh and the manual run read the clock from HM_NOW, so no test depends on the time of day
const CLOCK = { HM_NOW: '1200' };
const REAL_TIMEOUT = spawnSync('bash', ['-c', 'command -v timeout'], { encoding: 'utf8' }).stdout.trim();

type Panel = Awaited<ReturnType<typeof listHostBackups>>;

const withLayout = async (fn: (L: Layout) => Promise<void> | void) => {
  const L = layout();
  try {
    await fn(L);
  } finally {
    rmSync(L.root, { recursive: true, force: true });
  }
};

/** The answer of GET /v1/admin/backups for the manifest of this layout; `hoursLater` moves the clock of the API only. */
async function panelOf(L: Layout, hoursLater = 0): Promise<Panel> {
  const ctx = {
    config: { hostBackup: { manifestPath: join(L.ctl, 'state', 'manifest.json'), requestsDir: join(L.ctl, 'requests'), alertEmail: null } },
    clock: { now: () => new Date(Date.now() + hoursLater * HOUR_MS) },
  } as unknown as Ctx;
  const panel = await listHostBackups(ctx);
  expect(hostBackupPanelAccepts(JSON.parse(JSON.stringify(panel))), 'the panel answer matches the schema in openapi.yaml').toBe(true);
  assertNoSecrets(JSON.stringify(panel), 'panel answer');
  return panel;
}

const gaps = (p: Panel) => p.disasterRecovery.missing.map((g) => g.code);
const alertCodes = (p: Panel) => p.alerts.map((a) => a.code);
const comp = (p: Panel, code: string) => p.components.find((c) => c.code === code)!;
const offsiteTarget = (p: Panel) => p.backups[0]!.targets.find((t) => t.name === 'offsite')?.status;
const alertOf = (p: Panel, code: string) => p.alerts.find((a) => a.code === code);

const agoIso = (hours: number) => new Date(Date.now() - hours * HOUR_MS).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** Edits state/manifest.json in place (what the container and the drill container would have written by then). */
const patchManifest = (L: Layout, fn: (m: Record<string, unknown>) => void) => {
  const path = join(L.ctl, 'state', 'manifest.json');
  const m = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
  fn(m);
  writeFileSync(path, JSON.stringify(m));
};
const alarmsOf = (L: Layout) => readManifest<{ alarms: string[] }>(L).alarms;
/** runs[] of the manifest: what each night ended with, newest last. The API does not show it; it counts "partial" nights from it. */
const runsOf = (L: Layout) => readManifest<{ runs: { kind: string; started_utc: string | null; finished_utc: string | null; status: string; offsite: string }[] }>(L).runs;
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
/** What repository B holds: snapshots copied from A (the `original` is the id they have in A). */
const setB = (L: Layout, originals: { snap: ReturnType<typeof snapOf>; id: string }[]) =>
  writeFileSync(join(L.stubState, 'snap-b.json'), JSON.stringify(originals.map(({ snap, id }) => ({ ...snap, id, short_id: id.slice(0, 8), original: snap.id }))));

const writeHc = (L: Layout) => writeFileSync(join(L.secrets, 'hc.copy.url'), `${HC_URL}\n`, { mode: 0o600 });
const pings = (L: Layout) => {
  const f = join(L.stubState, 'curl.calls');
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).length : 0;
};
const dropB = (L: Layout) => rmSync(join(L.stubState, 'snap-b.json'), { force: true });

const nightly = (L: Layout, extra: Record<string, string> = {}) => {
  const res = run(L, 'backup.sh', ['scheduled'], { ...CLOCK, ...extra });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  return res;
};
const manualRun = (L: Layout, extra: Record<string, string> = {}) => {
  const res = run(L, 'backup.sh', ['manual'], { ...CLOCK, ...extra });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  return res;
};
const sync = (L: Layout, extra: Record<string, string> = {}) => {
  const res = run(L, 'offsite.sh', ['sync'], { ...CLOCK, ...extra });
  expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
  return res;
};
const noSecretsIn = (L: Layout, res: { stdout: string; stderr: string }, where: string) =>
  assertNoSecrets(`${res.stdout}\n${res.stderr}\n${stubLog(L)}\n${treeText(join(L.ctl, 'state'))}`, where);

/** Every `timeout` of the scripts lasts 2 s here (the real ones last minutes to hours). */
const shortTimeouts = (L: Layout) => writeExec(join(L.stubs, 'timeout'), `#!/bin/bash
# the limit of the whole backup run (backup.sh around itself, AUD-124) keeps its real length; only the calls inside get 2 s
for a in "$@"; do case "$a" in */backup.sh) exec ${REAL_TIMEOUT} "$@" ;; esac; done
while [ "$#" -gt 0 ]; do case "$1" in -s|-k) shift 2 ;; -*) shift ;; *) break ;; esac; done
shift
exec ${REAL_TIMEOUT} -s INT -k 2 2 "$@"
`);

describe('a good night', () => {
  it('leaves a manifest the API accepts: the off-device copy is ok, start and success pings, nothing on the attention list', async () => {
    await withLayout(async (L) => {
      writeHc(L);
      const res = nightly(L);
      const p = await panelOf(L);

      expect(p.stale).toBe(false);
      expect(p.last_run).toMatchObject({ status: 'ok' });
      expect(p.storage).toEqual({ external_disk: 'ok', offsite: 'ok' });
      expect(p.components.map((c) => [c.code, c.status])).toEqual([
        ['postgres', 'ok'], ['mongo', 'ok'], ['config', 'ok'], ['local_disk', 'ok'], ['offsite', 'ok'], ['restore_test', 'never_run'],
      ]);
      expect(comp(p, 'offsite').last_ok_utc).toMatch(ISO);
      expect(p.offsite).toMatchObject({ kind: 'rclone', label: 'Google Drive', failure_class: null, retention: 'ok' });
      expect(p.offsite!.snapshots).toBeGreaterThanOrEqual(1);
      expect(p.offsite!.last_attempt_utc).toMatch(ISO);
      expect(p.offsite!.last_duration_s).toBeGreaterThanOrEqual(0);
      expect(p.offsite!.quota_total_bytes).toBeGreaterThan(0);
      expect(p.offsite!.quota_used_bytes).toBeGreaterThan(0);
      expect(p.offsite!.repo_bytes).toBeGreaterThan(0);
      expect(p.backups[0]!.targets).toEqual([{ name: 'external_disk', status: 'ok', error: null }, { name: 'offsite', status: 'ok', error: null }]);
      expect(p.backups[0]!.status).toBe('ok');
      const runs = runsOf(L);
      expect(runs).toHaveLength(1);
      expect(runs[runs.length - 1]).toMatchObject({ status: 'ok', offsite: 'ok' });
      expect(runs[0]!.kind).toMatch(/^(daily|weekly|monthly)$/);
      expect(runs[0]!.started_utc).toMatch(ISO);
      expect(runs[0]!.finished_utc).toMatch(ISO);
      // only the restore test is missing: no gap and no alert is about the off-device copy
      expect(gaps(p)).toEqual(['restore_test_never_run']);
      expect(p.disasterRecovery.ready).toBe(false);
      expect(p.alerts).toEqual([]);
      expect(pings(L)).toBe(2);
      noSecretsIn(L, res, 'good night');
    });
  });
});

describe('a night without the off-device copy', () => {
  it('expired Drive login: partial run, its own class, gap and critical alert, start and fail pings', async () => {
    await withLayout(async (L) => {
      writeHc(L);
      const res = nightly(L, { STUB_COPY_FAIL: 'auth' });
      const p = await panelOf(L);

      expect(p.last_run).toMatchObject({ status: 'partial' });
      expect(p.offsite).toMatchObject({ kind: 'rclone', failure_class: 'auth_expired' });
      expect(comp(p, 'offsite')).toMatchObject({ status: 'error', last_ok_utc: null });
      expect(gaps(p)).toEqual(['offsite_auth_expired', 'restore_test_never_run']);
      expect(p.alerts).toEqual([expect.objectContaining({
        code: 'offsite_auth_expired', severity: 'critical', title_key: 'host_backup.alert.offsite_auth_expired', href: '/admin/backups', params: {},
      })]);
      expect(Date.parse(alertOf(p, 'offsite_auth_expired')!.since_utc)).toBe(Date.parse(p.offsite!.last_attempt_utc!));
      expect(p.backups[0]!.status).toBe('partial');
      expect(offsiteTarget(p)).toBe('missing');
      const runs = runsOf(L);
      expect(runs[runs.length - 1]).toMatchObject({ status: 'partial', offsite: 'error' });
      expect(pings(L)).toBe(2);
      noSecretsIn(L, res, 'expired login');
    });
  });

  const CLASSES = [
    { mode: 'quota', cls: 'quota_exceeded', gap: 'offsite_quota', alerts: ['offsite_quota'] },
    { mode: 'rate', cls: 'rate_limited', gap: 'offsite_failed', alerts: [] },
    { mode: 'net', cls: 'network', gap: 'offsite_failed', alerts: [] },
  ];
  for (const c of CLASSES) {
    it(`${c.cls}: the class reaches the panel, the gap is ${c.gap}, alerts: ${c.alerts.join(', ') || 'none'}`, async () => {
      await withLayout(async (L) => {
        const res = nightly(L, { STUB_COPY_FAIL: c.mode });
        const p = await panelOf(L);
        expect(p.last_run).toMatchObject({ status: 'partial' });
        expect(p.offsite).toMatchObject({ failure_class: c.cls });
        expect(comp(p, 'offsite')).toMatchObject({ status: 'error', last_ok_utc: null });
        expect(gaps(p)[0]).toBe(c.gap);
        expect(alertCodes(p)).toEqual(c.alerts);
        // a full Drive is critical at once (the upload hit the limit): the percent is unknown, so no params
        if (c.mode === 'quota') expect(alertOf(p, 'offsite_quota')).toMatchObject({ severity: 'critical', params: {} });
        noSecretsIn(L, res, c.cls);
      });
    });
  }

  it('timeout: a copy that hangs is stopped, class timeout, the gap is the generic one', async () => {
    await withLayout(async (L) => {
      shortTimeouts(L);
      const res = nightly(L, { STUB_COPY_FAIL: 'sleep', STUB_COPY_SLEEP_S: '30' });
      const p = await panelOf(L);
      expect(p.last_run).toMatchObject({ status: 'partial' });
      expect(p.offsite).toMatchObject({ failure_class: 'timeout' });
      expect(gaps(p)[0]).toBe('offsite_failed');
      expect(alertCodes(p)).toEqual([]);
      noSecretsIn(L, res, 'timeout');
    });
  });

  it('link down while listing the off-device repository: class network, storage and target say error', async () => {
    await withLayout(async (L) => {
      const res = nightly(L, { STUB_B_LIST_FAIL: '1' });
      const p = await panelOf(L);
      expect(p.offsite).toMatchObject({ failure_class: 'network' });
      expect(p.storage).toEqual({ external_disk: 'ok', offsite: 'error' });
      expect(offsiteTarget(p)).toBe('error');
      expect(gaps(p)[0]).toBe('offsite_failed');
      noSecretsIn(L, res, 'listing failed');
    });
  });

  it('two nights in a row end partial: warning offsite_partial_2n; a manual run in between does not count; a good night clears it', async () => {
    await withLayout(async (L) => {
      nightly(L, { STUB_COPY_FAIL: 'net' });
      let p = await panelOf(L);
      expect(alertCodes(p)).toEqual([]);

      // a manual run that copies fine is not a night: it neither breaks nor adds to the count
      manualRun(L);
      dropB(L);
      nightly(L, { STUB_COPY_FAIL: 'net' });
      p = await panelOf(L);
      const kinds = readManifest<{ runs: { kind: string; status: string; offsite: string }[] }>(L).runs;
      expect(kinds.map((r) => [r.kind === 'manual' ? 'manual' : 'night', r.status, r.offsite])).toEqual([['night', 'partial', 'error'], ['manual', 'ok', 'ok'], ['night', 'partial', 'error']]);
      expect(p.alerts).toEqual([expect.objectContaining({ code: 'offsite_partial_2n', severity: 'warning', params: { nights: 2 } })]);

      dropB(L);
      nightly(L);
      p = await panelOf(L);
      expect(alertCodes(p)).toEqual([]);
      expect(comp(p, 'offsite').status).toBe('ok');
    });
  });

  it('the hourly catch-up repairs it: component ok again with a new last_ok_utc, the night keeps its own record, start and fail then start and success', async () => {
    await withLayout(async (L) => {
      writeHc(L);
      nightly(L, { STUB_COPY_FAIL: 'net' });
      const before = readManifest<{ runs: unknown[] }>(L).runs;
      expect(pings(L)).toBe(2);

      const res = sync(L);
      const p = await panelOf(L);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'ok' });
      expect(comp(p, 'offsite').last_ok_utc).toMatch(ISO);
      expect(p.offsite).toMatchObject({ failure_class: null });
      expect(gaps(p)).toEqual(['restore_test_never_run']);
      expect(p.alerts).toEqual([]);
      expect(p.backups[0]!.status).toBe('ok');
      expect(offsiteTarget(p)).toBe('ok');
      // what the night ended with is history ("partial" counts for the two-nights rule): the catch-up must not rewrite it
      expect(readManifest<{ runs: unknown[] }>(L).runs).toEqual(before);
      expect(p.last_run).toMatchObject({ status: 'partial' });
      expect(pings(L)).toBe(4);
      noSecretsIn(L, res, 'catch-up');
    });
  });
});

describe('time and size thresholds', () => {
  it('26 hours without a new copy: gap offsite_stale and the critical alerts, but not a minute earlier than the rule says', async () => {
    await withLayout(async (L) => {
      nightly(L);
      expect(alertCodes(await panelOf(L, 25))).toEqual([]);
      const late = await panelOf(L, 27);
      expect(late.stale).toBe(true);
      expect(alertCodes(late)).toEqual(['backup_stale', 'no_offsite_26h']);
      expect(late.alerts.map((a) => a.severity)).toEqual(['critical', 'critical']);
      expect(alertOf(late, 'no_offsite_26h')!.params).toEqual({ hours: 27 });
      expect(gaps(late)).toContain('offsite_stale');
    });
  });

  it('quota: nothing up to 80%, a warning above it, critical (and a gap) from 95%; the hourly probe feeds it', async () => {
    await withLayout(async (L) => {
      nightly(L);
      const probe = async (pct: number) => {
        sync(L, { STUB_ABOUT_USED_PCT: String(pct) });
        return panelOf(L);
      };
      let p = await probe(80);
      expect(p.offsite).toMatchObject({ quota_total_bytes: 1_000_000_000, quota_used_bytes: 800_000_000 });
      expect(alertCodes(p)).toEqual([]);
      expect(gaps(p)).toEqual(['restore_test_never_run']);

      p = await probe(85);
      expect(p.alerts).toEqual([expect.objectContaining({ code: 'offsite_quota', severity: 'warning', params: { pct: 85, used_bytes: 850_000_000, total_bytes: 1_000_000_000 } })]);
      expect(gaps(p)).toEqual(['restore_test_never_run']);

      p = await probe(94);
      expect(alertOf(p, 'offsite_quota')).toMatchObject({ severity: 'warning' });

      p = await probe(95);
      expect(alertOf(p, 'offsite_quota')).toMatchObject({ severity: 'critical', params: { pct: 95 } });
      expect(gaps(p)).toEqual(['offsite_quota', 'restore_test_never_run']);

      // the account without a limit tells no total: no percent, so no alert and no gap
      p = await (async () => {
        sync(L, { STUB_ABOUT: 'nototal' });
        return panelOf(L);
      })();
      expect(p.offsite).toMatchObject({ quota_total_bytes: null, quota_used_bytes: null });
      expect(alertCodes(p)).toEqual([]);
    });
  });

  it('repository size: the container writes bytes, the alert starts above 10 GiB and not at it', async () => {
    await withLayout(async (L) => {
      nightly(L, { STUB_STATS_BYTES: String(10 * GIB) });
      const p = await panelOf(L);
      expect(p.offsite).toMatchObject({ repo_bytes: 10 * GIB });
      expect(alertCodes(p)).toEqual([]);
    });
    await withLayout(async (L) => {
      nightly(L, { STUB_STATS_BYTES: String(10 * GIB + 1) });
      const p = await panelOf(L);
      expect(p.alerts).toEqual([expect.objectContaining({ code: 'offsite_repo_large', severity: 'warning', params: { repo_bytes: 10 * GIB + 1, limit_bytes: 10 * GIB } })]);
    });
  });
});

describe('the copy is off, or not supported yet', () => {
  it('no rclone.conf: the component is disabled, the panel says "not configured" and still knows the target (kind, label), the local night stays ok', async () => {
    await withLayout(async (L) => {
      rmSync(join(L.secrets, 'rclone.conf'));
      writeHc(L);
      const res = nightly(L);
      // the container writes the target and nothing measured: the panel can say "Google Drive is not connected yet"
      expect(readManifest<{ offsite: Record<string, unknown> }>(L).offsite).toEqual({
        kind: 'rclone', label: 'Google Drive', snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null,
        quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null, since_utc: null,
      });
      const p = await panelOf(L);
      expect(p.last_run).toMatchObject({ status: 'ok' });
      expect(comp(p, 'offsite')).toMatchObject({ status: 'disabled', last_ok_utc: null });
      expect(p.offsite).toMatchObject({
        kind: 'rclone', label: 'Google Drive', snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null,
        quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null,
      });
      expect(p.storage).toEqual({ external_disk: 'ok', offsite: 'not_configured' });
      expect(offsiteTarget(p)).toBe('unverified');
      expect(gaps(p)).toEqual(['offsite_not_configured', 'restore_test_never_run']);
      expect(p.alerts).toEqual([]);
      expect(pings(L)).toBe(0);
      noSecretsIn(L, res, 'copy off');
    });
  });

  it('a copy that worked and is then switched off (rclone.conf removed): kind and label stay, every number measured before is gone', async () => {
    await withLayout(async (L) => {
      nightly(L);
      expect((await panelOf(L)).offsite).toMatchObject({ kind: 'rclone', label: 'Google Drive', snapshots: 1, retention: 'ok' });
      rmSync(join(L.secrets, 'rclone.conf'));
      sync(L);
      const p = await panelOf(L);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'disabled', last_ok_utc: null });
      expect(p.offsite).toMatchObject({
        kind: 'rclone', label: 'Google Drive', snapshots: null, last_attempt_utc: null, quota_used_bytes: null, quota_total_bytes: null, repo_bytes: null, retention: null,
      });
      expect(gaps(p)).toEqual(['offsite_not_configured', 'restore_test_never_run']);
      expect(p.alerts).toEqual([]);
    });
  });

  it('REPO_B of the s3 kind: the container reports unsupported_kind without touching B; the panel shows the generic gap and the kind', async () => {
    await withLayout(async (L) => {
      const res = nightly(L, { REPO_B: 's3:https://s3.example.test/bucket/restic' });
      const p = await panelOf(L);
      expect(p.last_run).toMatchObject({ status: 'partial' });
      expect(comp(p, 'offsite').status).toBe('error');
      expect(p.offsite).toMatchObject({ kind: 's3', label: 'S3', failure_class: 'unsupported_kind' });
      expect(gaps(p)[0]).toBe('offsite_failed');
      expect(alertCodes(p)).toEqual([]);
      const restic = stubLog(L).split('\n').filter((l) => l.startsWith('-r '));
      const onB = restic.filter((l) => l.startsWith('-r s3:') || l.startsWith('-r rclone:'));
      expect(onB).toEqual([]);
      // control: the local backup did call restic (on A), so the empty list for B is not an artefact of the log format
      expect(restic.length).toBeGreaterThan(0);
      expect(runsOf(L)[0]).toMatchObject({ status: 'partial', offsite: 'error' });
      noSecretsIn(L, res, 's3');
    });
  });
});

describe('a manifest written before the rename', () => {
  it('google_drive in components, storage and targets is still read as the off-device copy', async () => {
    await withLayout(async (L) => {
      const at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      const ok = { status: 'ok', last_ok_utc: at, detail: null };
      const old = {
        version: 1,
        generated_at: at,
        storage: { external_disk: 'ok', google_drive: 'ok' },
        backups: [{ id: SNAP_A.slice(0, 8), sha256: SNAP_A, time_utc: at, kind: 'daily', tags: ['daily'], size_bytes: 4096, targets: { external_disk: 'ok', google_drive: 'ok' }, error: null }],
        last_run: { kind: 'daily', started_utc: at, finished_utc: at, duration_s: 12, status: 'ok', stage: 'done', error: null, snapshot_id: SNAP_A.slice(0, 8), snapshot_sha256: SNAP_A, repo_b: 'ok' },
        last_restore_test: null,
        last_request: null,
        alarms: [],
        errors: [],
        components: {
          postgres: ok, mongo: ok, config: ok, local_disk: ok,
          google_drive: { status: 'ok', last_ok_utc: at, detail: 'kopia restic na Google Drive' },
          restore_test: { status: 'never_run', last_ok_utc: null, detail: null },
        },
      };
      writeFileSync(join(L.ctl, 'state', 'manifest.json'), JSON.stringify(old));
      const p = await panelOf(L);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'ok', last_ok_utc: at });
      expect(p.storage).toEqual({ external_disk: 'ok', offsite: 'ok' });
      expect(offsiteTarget(p)).toBe('ok');
      // no `offsite` object, but the legacy key still names the store (K8: the panel shows "Google Drive" until the container is updated)
      expect(p.offsite).toEqual({
        kind: 'rclone', label: 'Google Drive', snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null,
        quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null,
      });
      expect(gaps(p)).toEqual(['restore_test_never_run']);
      expect(p.alerts).toEqual([]);
    });
  });
});

describe('ready to restore: the container writes the night, the drill container writes the test, the API decides', () => {
  /** A night from the backup container and a drill from the drill container on the same manifest, as they share state/ on the NAS. */
  async function nightThenDrill(extraDrill: Record<string, string> = {}) {
    const B = layout();
    const D = drillLayout();
    try {
      nightly(B);
      writeFileSync(join(D.ctl, 'state', 'manifest.json'), readFileSync(join(B.ctl, 'state', 'manifest.json'), 'utf8'));
      const res = runDrill(D, [], extraDrill);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      return { D, B };
    } catch (e) {
      rmSync(B.root, { recursive: true, force: true });
      rmSync(D.root, { recursive: true, force: true });
      throw e;
    }
  }
  const cleanup = (...ls: Layout[]) => ls.forEach((l) => rmSync(l.root, { recursive: true, force: true }));

  it('a fresh good copy and a good drill from it: ready, with the source and the password source on the panel', async () => {
    const { D, B } = await nightThenDrill();
    try {
      const p = await panelOf(D);
      expect(p.disasterRecovery).toEqual({ ready: true, missing: [] });
      expect(p.last_restore_test).toMatchObject({ ok: true, outcome: 'ok', source: 'offsite', password_source: 'separate' });
      expect(p.last_restore_test.snapshot).toMatch(/^[0-9a-f]{8}$/);
      expect(p.last_restore_test.instance_ref).toMatch(/^[0-9a-f]{8}$/);
      expect(comp(p, 'restore_test')).toMatchObject({ status: 'ok' });
      expect(p.alerts).toEqual([]);
      expect(p.offsite).toMatchObject({ kind: 'rclone' });
    } finally {
      cleanup(D, B);
    }
  });

  it('a failed result next to a component that still says ok (a drill killed between its two writes) is not ready: restore_test_failed next to the critical restore_drill_failed', async () => {
    const { D, B } = await nightThenDrill();
    try {
      expect((await panelOf(D)).disasterRecovery).toEqual({ ready: true, missing: [] });
      // the drill wrote its result as failed, and died before it could change the component entry
      patchManifest(D, (m) => {
        Object.assign(m.last_restore_test as object, { status: 'error', outcome: 'failed', failure_class: 'restore_error' });
      });
      const p = await panelOf(D);
      expect(comp(p, 'restore_test')).toMatchObject({ status: 'ok' });
      expect(p.last_restore_test).toMatchObject({ ok: false, outcome: 'failed', source: 'offsite' });
      expect(p.disasterRecovery.ready).toBe(false);
      expect(gaps(p)).toEqual(['restore_test_failed']);
      expect(alertOf(p, 'restore_drill_failed')).toMatchObject({ severity: 'critical', params: { failure_class: 'restore_error' } });
    } finally {
      cleanup(D, B);
    }
  });

  it('after a rollback of the container the older code writes google_drive next to the stale offsite entry: the live one counts, so no false offsite_stale and no no_offsite_26h', async () => {
    const { D, B } = await nightThenDrill();
    try {
      // the entry of the newer container stopped changing 30 h ago; the older container keeps writing google_drive
      patchManifest(D, (m) => {
        const c = m.components as Record<string, Record<string, unknown>>;
        c.offsite = { ...c.offsite, status: 'ok', last_ok_utc: agoIso(30) };
        c.google_drive = { status: 'ok', last_ok_utc: agoIso(1), detail: 'snapshot restic na Drive' };
      });
      const p = await panelOf(D);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'ok', detail: 'snapshot restic na Drive' });
      expect(gaps(p)).toEqual([]);
      expect(alertCodes(p)).not.toContain('no_offsite_26h');
      expect(p.disasterRecovery.ready).toBe(true);
      // the other way round: the newer container is alive and the older key is a leftover
      patchManifest(D, (m) => {
        const c = m.components as Record<string, Record<string, unknown>>;
        c.offsite = { ...c.offsite, status: 'ok', last_ok_utc: agoIso(1), detail: 'snapshots copied to the off-site repository' };
        c.google_drive = { status: 'ok', last_ok_utc: agoIso(30), detail: 'leftover' };
      });
      expect(comp(await panelOf(D), 'offsite')).toMatchObject({ detail: 'snapshots copied to the off-site repository' });
    } finally {
      cleanup(D, B);
    }
  });

  it('the readiness expires: a drill older than 8 days no longer counts, a week-old one still does', async () => {
    const { D, B } = await nightThenDrill();
    try {
      // only the API's clock moves (the manifest stays as the containers left it), so the copy ages along with the drill: other gaps are expected
      const week = await panelOf(D, 7 * 24);
      expect(gaps(week)).not.toContain('restore_test_stale');
      expect(alertCodes(week)).not.toContain('restore_drill_stale');
      const old = await panelOf(D, 9 * 24);
      expect(gaps(old)).toContain('restore_test_stale');
      expect(old.disasterRecovery.ready).toBe(false);
      expect(alertOf(old, 'restore_drill_stale')).toMatchObject({ severity: 'warning', params: { days: 9 } });
    } finally {
      cleanup(D, B);
    }
  });

  it('the drill has a password file of its own (password_source is always "separate"); without it the drill reads nothing, claims nothing and readiness stays as it was', async () => {
    const { D, B } = await nightThenDrill();
    try {
      const p = await panelOf(D);
      expect(p.last_restore_test).toMatchObject({ outcome: 'ok', source: 'offsite', password_source: 'separate' });
      expect(p.disasterRecovery.ready).toBe(true);

      // the file is gone (deleted, or never typed in): not_configured, not a single call on the copy, and no result of its own
      rmSync(join(D.secrets, 'restic.drill.pass'));
      const calls = resticCalls(D).length;
      const res = runDrill(D);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(2);
      expect(resticCalls(D)).toHaveLength(calls);
      const after = await panelOf(D);
      expect(after.disasterRecovery.ready).toBe(true);
      expect(after.last_restore_test).toMatchObject({
        outcome: 'ok', password_source: 'separate', last_attempt: { outcome: 'inconclusive', failure_class: 'not_configured' },
      });
    } finally {
      cleanup(D, B);
    }
  });

  it('a restore result without a source never counts as ready', async () => {
    const { D, B } = await nightThenDrill();
    try {
      expect((await panelOf(D)).disasterRecovery.ready).toBe(true);
      patchManifest(D, (m) => {
        const r = m.last_restore_test as Record<string, unknown>;
        delete r.source;
      });
      const old = await panelOf(D);
      expect(old.disasterRecovery.ready).toBe(false);
      expect(gaps(old)).toEqual(['restore_test_not_offsite']);
    } finally {
      cleanup(D, B);
    }
  });

  it('inconclusive attempts do not take readiness away; the second one in a row raises an amber alert; a failed one is critical', async () => {
    const { D, B } = await nightThenDrill();
    try {
      let res = runDrill(D, [], { STUB_FAIL: 'auth' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(2);
      let p = await panelOf(D);
      expect(p.disasterRecovery.ready).toBe(true);
      expect(p.last_restore_test).toMatchObject({ outcome: 'ok', last_attempt: { outcome: 'inconclusive', failure_class: 'auth_expired' } });
      expect(alertCodes(p)).toEqual([]);

      res = runDrill(D, [], { STUB_FAIL: 'auth' });
      expect(res.status).toBe(2);
      p = await panelOf(D);
      expect(p.disasterRecovery.ready).toBe(true);
      expect(p.alerts).toEqual([expect.objectContaining({ code: 'restore_drill_inconclusive', severity: 'warning', params: { count: 2, failure_class: 'auth_expired' } })]);

      res = runDrill(D, [], { STUB_FAIL: 'pw' });
      expect(res.status).toBe(1);
      p = await panelOf(D);
      expect(p.disasterRecovery.ready).toBe(false);
      expect(gaps(p)).toEqual(['restore_test_failed']);
      expect(p.last_restore_test).toMatchObject({ ok: false, outcome: 'failed', failure_class: 'password_wrong', source: 'offsite' });
      expect(p.alerts).toEqual([expect.objectContaining({ code: 'restore_drill_failed', severity: 'critical', params: { failure_class: 'password_wrong' } })]);
      // a failed drill is a result for the panel, not a fault of the backup container: its health check stays green (step 08 needs "healthy")
      expect(run(D, 'healthcheck.sh').status).toBe(0);
    } finally {
      cleanup(D, B);
    }
  });

  // One channel for a failed drill: the API (alert restore_drill_failed and its mail). A failed drill writes last_restore_test.status = "error", which
  // the old alarm of alarm.sh used to turn into a second mail (every 6 h) for the same event; that alarm is gone, as it is for the off-device alarms.
  it('a failed drill is reported once: by the API alert, not by a second alarm of alarm.sh', async () => {
    const { D, B } = await nightThenDrill();
    try {
      expect(runDrill(D, [], { STUB_FAIL: 'pw' }).status).toBe(1);
      // the manifest is one file on the NAS: what the drill container wrote is what the backup container reads at its next hourly alarm.sh
      writeFileSync(join(B.ctl, 'state', 'manifest.json'), readFileSync(join(D.ctl, 'state', 'manifest.json'), 'utf8'));
      // the container could mail if it wanted to: everything its mail path needs is there (dry run: it says what it would send, sends nothing)
      writeFileSync(join(B.secrets, 'alert.to'), 'ops@example.test\n', { mode: 0o600 });
      writeFileSync(join(B.secrets, 'resend.key'), 're_test_not_a_secret\n', { mode: 0o600 });
      const res = run(B, 'alarm.sh', [], { ...CLOCK, ALARM_DRY_RUN: '1' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(alarmsOf(B)).toEqual([]);
      expect(`${res.stdout}\n${res.stderr}`).not.toContain('restore_test_failed');
      expect(`${res.stdout}\n${res.stderr}`).not.toMatch(/ALARM\[/);
      expect(alertCodes(await panelOf(B))).toEqual(['restore_drill_failed']);
    } finally {
      cleanup(D, B);
    }
  });

  it('an old integrity check (restore-test.sh) writes elsewhere and never makes the environment ready', async () => {
    await withLayout(async (L) => {
      nightly(L);
      const res = run(L, 'restore-test.sh', [], { ...CLOCK, STUB_RESTORE_FILES: '1', STUB_LS_STACK: '1', STUB_PSQL_COUNTS: 'public.instances\\t2\\n' });
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      expect(readManifest<{ last_integrity_check: { status: string } }>(L).last_integrity_check.status).toBe('ok');
      // the check passed, yet the API still sees the restore test as "never run": only the drill can make the environment ready
      const p = await panelOf(L);
      expect(comp(p, 'restore_test').status).toBe('never_run');
      expect(p.last_restore_test).toMatchObject({ ok: null, outcome: null, source: null });
      expect(p.disasterRecovery.ready).toBe(false);
      expect(gaps(p)).toEqual(['restore_test_never_run']);
    });
  });
});

describe('what the panel shows for the snapshots B lacks', () => {
  it('after a copy every snapshot of A has an off-device target (B keeps more than A, so none is left out)', async () => {
    await withLayout(async (L) => {
      const all = [1, 2, 3, 4, 5].map((n) => snapOf(n, 6 - n));
      setA(L, all);
      sync(L);
      const p = await panelOf(L);
      expect(p.backups.map((b) => b.id)).toEqual(all.map((s) => s.short_id));
      expect(p.backups.map((b) => b.targets.map((t) => `${t.name}:${t.status}`))).toEqual(all.map(() => ['external_disk:ok', 'offsite:ok']));
      expect(p.backups.map((b) => b.status)).toEqual(all.map(() => 'ok'));
      expect(p.offsite).toMatchObject({ snapshots: 5 });
    });
  });

  it('a snapshot B lacks is shown as missing (the backup is partial), never hidden: the Drive refuses and only the older ones are in B', async () => {
    await withLayout(async (L) => {
      const all = [1, 2, 3].map((n) => snapOf(n, 4 - n));
      setA(L, all);
      setB(L, [{ snap: all[1]!, id: 'a'.repeat(64) }, { snap: all[2]!, id: 'b'.repeat(64) }]);
      sync(L, { STUB_COPY_FAIL: 'net' });
      const p = await panelOf(L);
      expect(p.backups.map((b) => b.targets.map((t) => `${t.name}:${t.status}`))).toEqual([
        ['external_disk:ok', 'offsite:missing'],
        ['external_disk:ok', 'offsite:ok'],
        ['external_disk:ok', 'offsite:ok'],
      ]);
      expect(p.backups.map((b) => b.status)).toEqual(['partial', 'ok', 'ok']);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'error' });
      expect(p.offsite).toMatchObject({ failure_class: 'network' });
    });
  });
});

describe('alarms[] of the container and alerts[] of the API', () => {
  it('name the same problems the same way, and every off-device alarm name is a code the API knows', async () => {
    const names: string[] = [];
    await withLayout(async (L) => {
      nightly(L, { STUB_COPY_FAIL: 'auth' });
      expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
      const p = await panelOf(L);
      expect(alarmsOf(L)).toEqual(['offsite_auth_expired']);
      expect(alertCodes(p)).toEqual(['offsite_auth_expired']);
      names.push(...alarmsOf(L));
    });
    await withLayout(async (L) => {
      nightly(L);
      sync(L, { STUB_ABOUT_USED_PCT: '85' });
      expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
      const p = await panelOf(L);
      expect(alarmsOf(L)).toEqual(['offsite_quota']);
      expect(alertCodes(p)).toEqual(['offsite_quota']);
      names.push(...alarmsOf(L));
    });
    await withLayout(async (L) => {
      nightly(L, { STUB_STATS_BYTES: String(11 * GIB) });
      expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
      const p = await panelOf(L);
      expect(alarmsOf(L)).toEqual(['offsite_repo_large']);
      expect(alertCodes(p)).toEqual(['offsite_repo_large']);
      names.push(...alarmsOf(L));
    });
    await withLayout(async (L) => {
      nightly(L);
      expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
      const p = await panelOf(L);
      expect(alarmsOf(L)).toEqual([]);
      expect(p.alerts).toEqual([]);
    });
    for (const n of names) expect(HOST_ALERT_CODES as readonly string[], n).toContain(n);
  });

  // The owner asked for the quota alarm "above 80%": the name in alarms[] (alarm.sh) and the alert of the API use the same strict limit.
  it('exactly 80% of the quota is neither an alarm nor an alert, 81% is both', async () => {
    for (const [pct, expected] of [['80', []], ['81', ['offsite_quota']]] as const) {
      await withLayout(async (L) => {
        nightly(L);
        sync(L, { STUB_ABOUT_USED_PCT: pct });
        expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
        const p = await panelOf(L);
        expect(alarmsOf(L), `${pct}%`).toEqual(expected);
        expect(alertCodes(p), `${pct}%`).toEqual(expected);
      });
    }
  });

  // A copy that has NEVER succeeded keeps failing (network, rate limit, timeout, ...) and the container retries it every hour, so its latest attempt
  // is always recent. The 26 h therefore count from the moment the container first saw the copy configured: it writes that moment once into
  // offsite.since_utc (state/offsite_first_seen) and the API uses it when there is no last_ok_utc, so the owner gets the critical alert and its mail.
  it('a copy that never succeeded still gets no_offsite_26h: the 26 h count from the moment it was first seen configured', async () => {
    await withLayout(async (L) => {
      nightly(L, { STUB_COPY_FAIL: 'net' });
      // the copy was first seen 30 h ago; every later run only reads that moment, it never writes a newer one
      const seen = Math.floor(Date.now() / 1000) - 30 * 3600;
      writeFileSync(join(L.ctl, 'state', 'offsite_first_seen'), String(seen));
      nightly(L, { STUB_COPY_FAIL: 'net' });
      expect(readManifest<{ offsite: { since_utc: string } }>(L).offsite.since_utc).toBe(new Date(seen * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'));
      expect(run(L, 'alarm.sh', [], CLOCK).status).toBe(0);
      const p = await panelOf(L);
      expect(comp(p, 'offsite')).toMatchObject({ status: 'error', last_ok_utc: null });
      expect(alarmsOf(L)).toContain('no_offsite_26h');
      // critical first; the two failed nights are the warning that was there before
      expect(alertCodes(p)).toEqual(['no_offsite_26h', 'offsite_partial_2n']);
      expect(alertOf(p, 'no_offsite_26h')).toMatchObject({ severity: 'critical', params: { hours: 30 } });
      // the hourly retries refresh the latest attempt, never the moment of the first sight
      const first = readManifest<{ offsite: { since_utc: string } }>(L).offsite.since_utc;
      sync(L, { STUB_COPY_FAIL: 'net' });
      expect(readManifest<{ offsite: { since_utc: string } }>(L).offsite.since_utc).toBe(first);
    });
  });
});

describe('the health check of the backup container', () => {
  it('stays green for a partial night and goes red only when the local backup itself failed', async () => {
    await withLayout(async (L) => {
      nightly(L, { STUB_COPY_FAIL: 'auth' });
      expect(run(L, 'healthcheck.sh').status).toBe(0);
    });
    await withLayout(async (L) => {
      writeFileSync(join(L.stubState, 'fail-backup'), '');
      expect(run(L, 'backup.sh', ['scheduled'], CLOCK).status).not.toBe(0);
      expect(run(L, 'healthcheck.sh').status).not.toBe(0);
    });
  });
});

describe('allow-new-repo: the container and the API agree that the 26 h clock restarts', () => {
  it('after the folder of B was lost for good and a new repository was allowed, no_offsite_26h does not fire on the old moments (last_ok_utc, since_utc)', async () => {
    await withLayout(async (L) => {
      nightly(L);
      // the state of a copy that worked for weeks, then lost B: the last good copy and the first-seen moment are days old
      patchManifest(L, (m) => {
        const c = m.components as Record<string, Record<string, unknown>>;
        c.offsite = { status: 'error', last_ok_utc: agoIso(60), detail: 'Off-site repository missing on the Drive; nothing was written. Restore it from the trash or allow a new one (OFFSITE-GOOGLE-DRIVE.md)' };
        m.offsite = { ...(m.offsite as object), since_utc: agoIso(24 * 30), failure_class: 'repo_missing', last_attempt_utc: agoIso(1) };
      });
      const lost = await panelOf(L);
      expect(alertCodes(lost)).toContain('no_offsite_26h');
      expect(gaps(lost)).toContain('offsite_failed');

      const res = run(L, 'offsite.sh', ['allow-new-repo'], CLOCK);
      expect(res.status, `${res.stdout}\n${res.stderr}`).toBe(0);
      const after = await panelOf(L);
      expect(comp(after, 'offsite')).toMatchObject({ status: 'never_run', last_ok_utc: null });
      expect(alertCodes(after)).not.toContain('no_offsite_26h');
      expect(gaps(after)).toContain('offsite_never_run');
      // the clock does run: a day and a bit later, with no copy in between, the alert is back
      expect(alertCodes(await panelOf(L, 27))).toContain('no_offsite_26h');
    });
  });
});
