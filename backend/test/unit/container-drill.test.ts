import type { SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { assessDisasterRecovery, mapComponents, mapDrills, mapRestore, readHostManifest, restoreTestFailed } from '../../src/backup/host-manifest.js';
import { CANARY, CONTAINER, SCRIPTS, run, stubLog, treeText, writeExec } from '../helpers/backup-container.js';
import {
  DRILL_HC_URL,
    DRILL_SNAP,
  alive,
  assertDrillProtocol,
  assertNoDrillSecrets,
  drillEnvStaging,
  drillExtra,
  drillLayout,
  drillManifest,
  resticCalls,
  resticOp,
  runDrill,
  seedManifest,
  spawnDrill,
  stubPid,
  waitFor,
  type DrillLayout,
} from '../helpers/drill-container.js';

/*
 * Restore drill from the off-device copy (scripts/restore-drill-local.sh in the container glucohost-drill), run against stubs of restic and of the
 * throw-away Postgres and mongod. restore-drill-crypto.test.ts keeps drill-verify.mjs in step with SecretBox; the real tools run in drill-e2e-smoke.sh.
 */

// Every test runs the real drill script (bash, jq, flock, stubbed servers): on a slow or busy machine one of them can take well over the default 30 s.
vi.setConfig({ testTimeout: 120_000 });

const out = (res: { stdout: string; stderr: string }) => `${res.stdout}\n${res.stderr}`;
const files = (dir: string): string[] => (existsSync(dir) ? (readdirSync(dir, { recursive: true }) as string[]).filter((f) => statSync(join(dir, f)).isFile()) : []);
/** Everything the drill leaves where a person or the panel could read it (state, scratch of the scripts common with the backup container, the tmpfs stand-in). */
const leftovers = (L: DrillLayout) => `${treeText(join(L.ctl, 'state'))}\n${treeText(join(L.ctl, 'private'))}\n${treeText(L.drill)}`;
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const put = (L: DrillLayout, name: string, body: string) => writeFileSync(join(L.stubState, name), body);
const stubFile = (L: DrillLayout, name: string) => (existsSync(join(L.stubState, name)) ? readFileSync(join(L.stubState, name), 'utf8') : null);
const stateFile = (L: DrillLayout, name: string) => (existsSync(join(L.ctl, 'state', name)) ? readFileSync(join(L.ctl, 'state', name), 'utf8') : null);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const release = (L: DrillLayout) => put(L, 'release', '');
const OUTCOME_EXIT = { ok: 0, failed: 1, inconclusive: 2 } as const;
type Run = Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr'>;

/** One finished run: exit code, the last drills[] entry, the RESULT line, the protocol of the tools, no secrets anywhere, a clean sandbox. */
function expectDrill(L: DrillLayout, res: Run, outcome: keyof typeof OUTCOME_EXIT, cls: string | null) {
  const text = out(res);
  expect(res.status, text).toBe(OUTCOME_EXIT[outcome]);
  const m = drillManifest(L);
  expect(m.drills.at(-1), text).toMatchObject({ outcome, failure_class: cls, source: 'offsite' });
  expect(res.stdout).toContain(`RESULT outcome=${outcome} class=${cls ?? 'none'}`);
  assertDrillProtocol(L);
  assertNoDrillSecrets(L, `${text}\n${leftovers(L)}`, `${outcome}/${cls}`);
  expect(readdirSync(L.drill), 'the tmpfs stand-in is empty again').toEqual([]);
  expect(files(join(L.ctl, 'private')), 'no scratch file is left').toEqual([]);
  const pg = stubFile(L, 'pg.running');
  expect(pg, 'the throw-away Postgres is stopped').toBeNull();
  const mongo = stubPid(L, 'mongod.pid');
  if (mongo) expect(alive(mongo), 'the throw-away mongod is stopped').toBe(false);
  return m;
}

describe('drill z kopii poza urządzeniem: przebieg OK', () => {
  it('odtwarza ostatnią migawkę, sprawdza dane i zapisuje wynik zgodny z manifestem panelu', async () => {
    const L = drillLayout();
    const res = runDrill(L);
    const m = expectDrill(L, res, 'ok', null);
    const r = m.last_restore_test;
    expect(r).toMatchObject({
      status: 'ok', message: 'ok', outcome: 'ok', failure_class: null, source: 'offsite', password_source: 'separate',
      snapshot_id: DRILL_SNAP.slice(0, 8), snapshot_time_utc: '2026-10-04T23:05:11Z',
    });
    expect(r?.instance_ref).toMatch(/^[0-9a-f]{8}$/);
    expect(L.instances.filter((i) => i.archive).map((i) => i.ref)).toContain(r?.instance_ref);
    expect(r?.checks).toMatchObject({
      pg_tables: 2, pg_tables_restored: 2, pg_rows: 6, entries_read: 10, secrets_checked: 4, secrets_ok: 4, vault_files: 1, password_source: 'separate',
    });
    expect(r?.started_utc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(r?.finished_utc).toBe(r?.time_utc);
    expect(r?.duration_s).toBeGreaterThanOrEqual(0);
    expect(m.drills).toHaveLength(1);
    expect(m.drills[0]).toMatchObject({ outcome: 'ok', failure_class: null, source: 'offsite', password_source: 'separate' });
    expect(m.components.restore_test).toMatchObject({ status: 'ok', detail: 'restore drill passed (off-device copy)' });
    expect(m.components.restore_test?.last_ok_utc).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);

    // the same file passes the schema of the API and the panel mapping ("ready to restore" needs source offsite and a fresh OK)
    const hm = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
    const restore = mapRestore(hm.last_restore_test, mapDrills(hm.drills));
    expect(restore).toMatchObject({ ok: true, outcome: 'ok', source: 'offsite', password_source: 'separate', snapshot: DRILL_SNAP.slice(0, 8) });
    expect(restoreTestFailed(hm)).toBe(false);
    const comps = mapComponents(hm.components).filter((c) => c.code === 'restore_test');
    expect(assessDisasterRecovery(comps, new Date(), { restore })).toEqual({ ready: true, missing: [] });
  });

  it('czyta tylko kopię poza urządzeniem (B): --no-lock, hasło z pliku, brak repozytorium na dysku, minimalny zakres odtwarzania', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    const calls = resticCalls(L);
    expect(calls.map(resticOp)).toEqual(['snapshots', 'ls', 'ls', 'ls', 'restore', 'restore', 'restore']);
    const pass = join(L.secrets, 'restic.drill.pass');
    for (const c of calls) {
      expect(c, c).toMatch(new RegExp(`^-r rclone:gdrive:glucohost-restic --password-file ${pass} --no-lock --cache-dir ${L.drill}/run/cache `));
      expect(c).not.toContain(L.disk);
      expect(c).not.toMatch(/ (backup|forget|prune|check|unlock|init|copy|rebuild-index|repair) /);
    }
    expect(calls[0]).toMatch(/ snapshots --host glucohost-backup --json$/);
    const restores = calls.filter((c) => resticOp(c) === 'restore');
    // 1) dump, row counts and configuration only (not the Mongo archives); 2) the vault without APK files; 3) ONE archive: that of the picked instance
    expect(restores[0]).toContain(` restore ${DRILL_SNAP}:/ctl/work/staging --target ${L.drill}/run/out --include /postgres.dump --include /pg_row_counts.tsv --include /config`);
    expect(restores[0]).not.toContain('mongo-');
    expect(restores[1]).toContain(` restore ${DRILL_SNAP}:/src/vault --target ${L.drill}/run/vault --exclude *.apk`);
    expect(restores[2]).toMatch(new RegExp(` restore ${DRILL_SNAP}:/ctl/work/staging --target ${L.drill}/run/mongo/in --include /mongo-ns_testkid_(one|two)\\.archive$`));
    // the estimate runs BEFORE the first restore
    const ops = calls.map(resticOp);
    expect(ops.indexOf('restore')).toBeGreaterThan(ops.lastIndexOf('ls'));
    assertDrillProtocol(L);
  });

  it('wybiera ostatnią migawkę po czasie (nie po kolejności listy) i działa na jej pełnym identyfikatorze', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    for (const c of resticCalls(L).filter((x) => resticOp(x) !== 'snapshots')) expect(c, c).toContain(DRILL_SNAP);
    expect(drillManifest(L).last_restore_test?.snapshot_id).toBe(DRILL_SNAP.slice(0, 8));
  });

  it('tymczasowe serwery: Postgres tylko przez gniazdo, mongod tylko na loopbacku, dane i logi w katalogu tmpfs', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    const log = stubLog(L);
    expect(log).toContain(`-D ${L.drill}/run/pg/pgdata`);
    expect(log).toMatch(/listen_addresses='' -c unix_socket_directories=.*\/run\/pg\/sock/);
    expect(log).toMatch(new RegExp(`--dbpath ${L.drill}/run/mongo/db --bind_ip 127\\.0\\.0\\.1 --port 27018 `));
    expect(log).toContain(`--logpath ${L.drill}/run/mongo/mongod.log`);
    expect(log).toMatch(/--host 127\.0\.0\.1 --port 27018 --archive=.*\/run\/mongo\/in\/mongo-ns_testkid_(one|two)\.archive --quiet/);
    expect(log).toContain('--no-owner --no-privileges -d restored --exit-on-error');
  });

  it('odczyt 10 wpisów zwraca same liczniki: zapytanie nie wypisuje wartości, a wynik nie zawiera nazwy bazy', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    const q = stubFile(L, 'q.js') ?? '';
    expect(q).toContain('.limit(10)');
    expect(q).toContain('{ date: 1 }');                                      // only the timestamp is read from each entry
    expect(q).toContain('print(JSON.stringify({ n: docs.length, shape_ok:'); // the only output: a count and a flag
    expect(q).not.toMatch(/printjson|console\.log|print\(docs|print\(JSON\.stringify\(docs/);
    expect(res.stdout).toContain('phase mongo: read 10 entries');
    assertNoDrillSecrets(L, `${out(res)}\n${leftovers(L)}`, 'entries');
  });

  it('do bazy zapytań trafiają sekrety tylko wybranej instancji (i kont admina), nigdy innych', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    const picked = L.instances.find((i) => i.ref === drillManifest(L).last_restore_test?.instance_ref);
    expect(picked).toBeDefined();
    expect((stubFile(L, 'psql.secret-ids') ?? '').trim().split('\n')).toEqual([picked?.id, picked?.id]);
  });
});

describe('drill: wyniki failed i inconclusive (wątpliwość to zawsze inconclusive)', () => {
  interface Case {
    name: string;
    outcome: 'failed' | 'inconclusive';
    cls: string;
    extra?: Record<string, string>;
    setup?: (L: DrillLayout) => void;
    check?: (L: DrillLayout) => void;
  }
  const noRestore = (L: DrillLayout) => expect(resticCalls(L).filter((c) => resticOp(c) === 'restore'), 'nothing was downloaded').toEqual([]);
  const mongoRestoreCalls = (L: DrillLayout) => stubLog(L).split('\n').filter((l) => l.includes('--archive='));
  const CASES: Case[] = [
    { name: 'hasło restic nie otwiera kopii (kod 12)', outcome: 'failed', cls: 'password_wrong', extra: { STUB_FAIL: 'pw' }, check: (L) => expect(resticCalls(L).map(resticOp)).toEqual(['snapshots']) },
    { name: 'token Drive wygasł (OAuth w trybie Testing)', outcome: 'inconclusive', cls: 'auth_expired', extra: { STUB_FAIL: 'auth' } },
    { name: 'Drive nieosiągalny (brak sieci)', outcome: 'inconclusive', cls: 'drive_unreachable', extra: { STUB_FAIL: 'net' } },
    { name: 'limit zapytań Drive', outcome: 'inconclusive', cls: 'drive_unreachable', extra: { STUB_FAIL: 'rate' } },
    { name: 'repozytorium nie istnieje (kod 10)', outcome: 'failed', cls: 'no_snapshot', extra: { STUB_FAIL: 'norepo' } },
    { name: 'pusta lista migawek', outcome: 'failed', cls: 'no_snapshot', extra: { STUB_SNAP: 'empty' } },
    { name: 'nierozpoznany błąd restic', outcome: 'inconclusive', cls: 'tool_error', extra: { STUB_FAIL: 'odd' } },
    { name: 'błąd integralności przy odtwarzaniu', outcome: 'failed', cls: 'restore_error', extra: { STUB_FAIL: 'integrity', STUB_FAIL_ON: 'restore-staging' } },
    { name: 'sieć zerwana w trakcie odtwarzania', outcome: 'inconclusive', cls: 'drive_unreachable', extra: { STUB_FAIL: 'net', STUB_FAIL_ON: 'restore-staging' } },
    { name: 'katalog roboczy nieobecny w migawce', outcome: 'failed', cls: 'restore_error', extra: { STUB_FAIL: 'missing', STUB_FAIL_ON: 'restore-staging' } },
    { name: 'vault nieobecny w migawce', outcome: 'failed', cls: 'config_incomplete', extra: { STUB_FAIL: 'missing', STUB_FAIL_ON: 'restore-vault' } },
    { name: 'katalog stosu nieobecny w migawce', outcome: 'failed', cls: 'config_incomplete', extra: { STUB_LS_STACK: 'none' }, check: noRestore },
    { name: 'migawka bez zrzutu Postgresa', outcome: 'failed', cls: 'restore_error', extra: { STUB_LS: 'nodump' }, check: noRestore },
    { name: 'migawka bez archiwów Mongo', outcome: 'failed', cls: 'restore_error', extra: { STUB_LS: 'noarchive' }, check: noRestore },
    { name: 'zrzut Postgresa nie został odtworzony', outcome: 'failed', cls: 'restore_error', extra: { STUB_NODUMP: '1' } },
    { name: 'brak .env.testmode po odtworzeniu', outcome: 'failed', cls: 'config_incomplete', extra: { STUB_NOTESTMODE: '1' } },
    {
      name: '.env.staging bez ENCRYPTION_KEY', outcome: 'failed', cls: 'config_incomplete',
      setup: (L) => put(L, 'env.staging', 'POSTGRES_PASSWORD=pgpw-test-marker\nMONGO_INITDB_ROOT_PASSWORD=mongopw-test-marker\nREDIS_PASSWORD=redispw-test-marker\n'),
    },
    {
      name: '.env.staging bez hasła Redis', outcome: 'failed', cls: 'config_incomplete',
      setup: (L) => put(L, 'env.staging', `${drillEnvStaging('x').split('\n').filter((l) => !l.startsWith('REDIS_PASSWORD')).join('\n')}`),
    },
    { name: 'pg_restore kończy się błędem', outcome: 'failed', cls: 'pg_restore_error', extra: { STUB_PGRESTORE_FAIL: '1' } },
    { name: 'tymczasowy Postgres nie startuje', outcome: 'inconclusive', cls: 'tool_error', extra: { STUB_PGCTL_FAIL: '1' } },
    { name: 'po odtworzeniu jest mniej wierszy niż w zrzucie liczności', outcome: 'failed', cls: 'count_mismatch', setup: (L) => put(L, 'restored_counts', 'public.accounts\t3\npublic.instances\t2\n') },
    { name: 'po odtworzeniu brakuje tabeli', outcome: 'failed', cls: 'count_mismatch', setup: (L) => put(L, 'restored_counts', 'public.accounts\t3\n') },
    { name: 'zapytanie o liczności nie działa', outcome: 'failed', cls: 'pg_restore_error', extra: { STUB_PSQL_FAIL: 'counts' } },
    { name: 'zapytanie o instancje nie działa', outcome: 'failed', cls: 'pg_restore_error', extra: { STUB_PSQL_FAIL: 'candidates' } },
    { name: 'brak działających instancji', outcome: 'inconclusive', cls: 'no_running_instance', setup: (L) => put(L, 'instances.tsv', '') },
    { name: 'żadna działająca instancja nie ma archiwum w migawce', outcome: 'inconclusive', cls: 'no_running_instance', setup: (L) => put(L, 'archives.txt', 'ns_other_one\n') },
    { name: 'tymczasowy mongod nie startuje', outcome: 'inconclusive', cls: 'tool_error', extra: { STUB_MONGOD_FAIL: '1' } },
    { name: 'mongorestore kończy się błędem', outcome: 'failed', cls: 'mongo_restore_error', extra: { STUB_MONGORESTORE_FAIL: '1' } },
    { name: 'odczyt wpisów kończy się błędem', outcome: 'failed', cls: 'mongo_read_failed', extra: { STUB_ENTRIES: 'fail' } },
    { name: 'wpisy w złym kształcie (brak daty)', outcome: 'failed', cls: 'mongo_read_failed', extra: { STUB_ENTRIES: 'bad' } },
    { name: 'wszystkie instancje bez wpisów', outcome: 'inconclusive', cls: 'mongo_empty', extra: { STUB_ENTRIES: '0' }, check: (L) => expect(mongoRestoreCalls(L)).toHaveLength(2) },
    { name: 'ENCRYPTION_KEY z odtworzonego .env nie odszyfrowuje próbek', outcome: 'failed', cls: 'decrypt_failed', setup: (L) => put(L, 'env.staging', drillEnvStaging(generateKeyB64())) },
    {
      name: 'uszkodzony szyfrogram TOTP admina', outcome: 'failed', cls: 'decrypt_failed',
      setup: (L) => put(L, 'secrets.totp.jsonl', (stubFile(L, 'secrets.totp.jsonl') ?? '').replace(/"blob":"v1:(.)/g, (_m, c: string) => `"blob":"v1:${c === 'A' ? 'B' : 'A'}`)),
    },
    { name: 'za mało wolnej pamięci hosta', outcome: 'inconclusive', cls: 'resource', extra: { DRILL_MEM_AVAILABLE_MB: '100' }, check: (L) => expect(resticCalls(L)).toEqual([]) },
    { name: 'zrzut Postgresa za duży dla tmpfs (szacunek przed pobraniem)', outcome: 'inconclusive', cls: 'too_large', extra: { STUB_DUMP_BYTES: '400000000' }, check: noRestore },
    { name: 'archiwum Mongo za duże dla tmpfs', outcome: 'inconclusive', cls: 'too_large', extra: { STUB_ARCHIVE_BYTES: '400000000' }, check: noRestore },
    { name: 'budżet tmpfs zmniejszony w .env drilla', outcome: 'inconclusive', cls: 'too_large', extra: { DRILL_TMPFS_MB: '300' }, check: noRestore },
  ];

  it.each(CASES)('$name', async (c) => {
    const L = drillLayout();
    c.setup?.(L);
    const res = runDrill(L, [], c.extra);
    const m = expectDrill(L, res, c.outcome, c.cls);
    if (c.outcome === 'failed') {
      // a conclusive failure is the last restore test: status error (the old enum), class, and the component shows it
      expect(m.last_restore_test).toMatchObject({ status: 'error', message: c.cls, outcome: 'failed', failure_class: c.cls, source: 'offsite' });
      expect(m.components.restore_test).toMatchObject({ status: 'error', last_ok_utc: null, detail: `restore drill failed: ${c.cls}` });
      const hm = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
      expect(restoreTestFailed(hm)).toBe(true);
      expect(mapRestore(hm.last_restore_test, mapDrills(hm.drills))).toMatchObject({ ok: false, outcome: 'failed', failure_class: c.cls });
    } else {
      // an inconclusive attempt only goes to drills[]: it never becomes "the last restore test" and never marks the copy as bad
      expect(m.last_restore_test).toBeNull();
      expect(m.components.restore_test?.status).toBe('never_run');
      const hm = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
      expect(restoreTestFailed(hm)).toBe(false);
      expect(mapRestore(hm.last_restore_test, mapDrills(hm.drills)).last_attempt).toMatchObject({ outcome: 'inconclusive', failure_class: c.cls });
    }
    c.check?.(L);
  });

  it('inconclusive nie kasuje ostatniego dobrego wyniku, a failed po OK zostawia czas ostatniego OK', () => {
    const L = drillLayout();
    expect(runDrill(L).status).toBe(0);
    const good = drillManifest(L);
    const lastOk = good.components.restore_test?.last_ok_utc;
    const r = runDrill(L, [], { STUB_FAIL: 'auth' });
    const m = expectDrill(L, r, 'inconclusive', 'auth_expired');
    expect(m.last_restore_test).toEqual(good.last_restore_test);
    expect(m.components.restore_test).toEqual(good.components.restore_test);
    expect(m.drills.map((d) => d.outcome)).toEqual(['ok', 'inconclusive']);
    const f = runDrill(L, [], { STUB_FAIL: 'pw' });
    const m2 = expectDrill(L, f, 'failed', 'password_wrong');
    expect(m2.last_restore_test).toMatchObject({ status: 'error', failure_class: 'password_wrong' });
    expect(m2.components.restore_test).toMatchObject({ status: 'error', last_ok_utc: lastOk });
    expect(m2.drills.map((d) => d.outcome)).toEqual(['ok', 'inconclusive', 'failed']);
  });

  it('drills[] trzyma ostatnie 14 prób (najnowsza na końcu)', () => {
    const L = drillLayout();
    const old = Array.from({ length: 14 }, (_v, i) => ({
      started_utc: iso(30 - i), finished_utc: iso(30 - i), outcome: 'inconclusive', failure_class: 'drive_unreachable', duration_s: i, source: 'offsite', password_source: 'separate',
    }));
    seedManifest(L, { drills: old });
    expect(runDrill(L).status).toBe(0);
    const d = drillManifest(L).drills;
    expect(d).toHaveLength(14);
    expect(d[0]?.duration_s).toBe(1);
    expect(d.at(-1)).toMatchObject({ outcome: 'ok' });
  });
});

describe('drill: piaskownica i warunki startu (fail closed)', () => {
  it('odmawia, gdy widzi dysk kopii (/backup): not_configured i żadnego wywołania restic', () => {
    const L = drillLayout();
    const res = runDrill(L, [], { DRILL_FORBID_DIR: L.disk });
    expectDrill(L, res, 'inconclusive', 'not_configured');
    expect(resticCalls(L)).toEqual([]);
  });

  it('odmawia, gdy katalog roboczy nie jest tmpfs (stat zwraca overlay): tmpfs_required i nic nie jest zapisane', () => {
    const L = drillLayout();
    writeExec(join(L.stubs, 'stat'), `#!/bin/bash
case " $* " in *" -f "*) echo overlay; exit 0 ;; esac
exec /usr/bin/stat "$@"
`);
    const res = runDrill(L, [], { DRILL_FS_CHECK: '1' });
    expectDrill(L, res, 'inconclusive', 'tmpfs_required');
    expect(resticCalls(L)).toEqual([]);
    expect(stubLog(L)).not.toMatch(/initdb|mongod|pg_ctl/);
  });

  it('na tmpfs przebiega normalnie (kontrola nie jest pomijana w zwykłym przebiegu)', () => {
    const L = drillLayout();
    writeExec(join(L.stubs, 'stat'), `#!/bin/bash
case " $* " in *" -f "*) echo tmpfs; exit 0 ;; esac
exec /usr/bin/stat "$@"
`);
    const res = runDrill(L, [], { DRILL_FS_CHECK: '1' });
    expectDrill(L, res, 'ok', null);
  });

  it.each([
    ['brak pliku z hasłem', (L: DrillLayout) => rmSync(join(L.secrets, 'restic.drill.pass')), {}],
    ['plik z hasłem zawiera tylko białe znaki', (L: DrillLayout) => writeFileSync(join(L.secrets, 'restic.drill.pass'), '  \n'), {}],
    ['brak rclone.conf', (L: DrillLayout) => rmSync(join(L.secrets, 'rclone.conf')), {}],
    ['REPO_B puste', () => undefined, { REPO_B: '' }],
    ['REPO_B to lokalne repozytorium na dysku', () => undefined, { REPO_B: '/backup/restic' }],
    ['kopia poza urządzeniem to s3 (faza 1 czyta tylko rclone)', () => undefined, { REPO_B: 's3:s3.example.test/bucket', OFFSITE_KIND: 's3' }],
  ] as Array<[string, (L: DrillLayout) => unknown, Record<string, string>]>)('%s: not_configured bez dotykania kopii', (_name, setup, extra) => {
    const L = drillLayout();
    setup(L);
    const res = runDrill(L, [], extra);
    expectDrill(L, res, 'inconclusive', 'not_configured');
    expect(resticCalls(L)).toEqual([]);
  });

  it.each([
    ['restic.pass kontenera kopii leży w secrets/ obok restic.drill.pass', (L: DrillLayout) => writeFileSync(join(L.secrets, 'restic.pass'), `${CANARY}-backup\n`, { mode: 0o600 })],
    [
      'restic.pass jest, a restic.drill.pass nie (hasło kopii nie zastępuje hasła drilla)',
      (L: DrillLayout) => {
        rmSync(join(L.secrets, 'restic.drill.pass'));
        writeFileSync(join(L.secrets, 'restic.pass'), `${CANARY}-backup\n`, { mode: 0o600 });
      },
    ],
  ] as Array<[string, (L: DrillLayout) => unknown]>)('%s: not_configured, hasło kopii nie jest używane, nic nie jest odtwarzane', (_name, setup) => {
    const L = drillLayout();
    setup(L);
    const res = runDrill(L);
    expectDrill(L, res, 'inconclusive', 'not_configured');
    expect(resticCalls(L)).toEqual([]);
    expect(stubLog(L)).not.toMatch(/initdb|mongod|pg_ctl|restic\.pass/);
    expect(readdirSync(L.drill)).toEqual([]);
  });

  it('plik z hasłem o innej nazwie niż restic.drill.pass nie jest przyjmowany, nawet niepusty: not_configured', () => {
    const L = drillLayout();
    writeFileSync(join(L.secrets, 'other.pass'), `${CANARY}\n`, { mode: 0o600 });
    const res = runDrill(L, [], { RESTIC_PASSWORD_FILE: join(L.secrets, 'other.pass') });
    expectDrill(L, res, 'inconclusive', 'not_configured');
    expect(resticCalls(L)).toEqual([]);
  });

  it('w secrets/ drilla są tylko restic.drill.pass i rclone.conf (opcjonalnie hc.drill.url): reszta sekretów kopii nie jest mu potrzebna', () => {
    const L = drillLayout();
    expect(readdirSync(L.secrets).sort()).toEqual(['rclone.conf', 'restic.drill.pass']);
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    expect(stubLog(L)).not.toMatch(/pgpass|mongo\.pass|restic\.pass/);
  });
});

describe('drill: rotacja instancji i odniesienie instance_ref', () => {
  const picks = (L: DrillLayout) => (stateFile(L, 'drill-picked') ?? '').split('\n').filter(Boolean);
  const refOfRun = (L: DrillLayout) => drillManifest(L).last_restore_test?.instance_ref;

  it('nie powtarza niedawno wylosowanej instancji: dwie kandydatki wypadają na przemian', () => {
    const L = drillLayout();
    const [a, b] = [L.instances[0]?.ref ?? '', L.instances[1]?.ref ?? ''];
    writeFileSync(join(L.ctl, 'state', 'drill-picked'), `${a}\n`);
    const seen: Array<string | null | undefined> = [];
    for (let i = 0; i < 4; i++) {
      const res = runDrill(L);
      expect(res.status, out(res)).toBe(0);
      seen.push(refOfRun(L));
    }
    expect(seen).toEqual([b, a, b, a]);
    for (const p of picks(L)) expect(p).toMatch(/^[0-9a-f]{8}$/);
  });

  it('zapisuje tylko 8-znakowe odniesienia i trzyma najwyżej DRILL_PICK_KEEP ostatnich', () => {
    const L = drillLayout();
    for (let i = 0; i < 5; i++) expect(runDrill(L, [], { DRILL_PICK_KEEP: '3' }).status).toBe(0);
    const p = picks(L);
    expect(p.length).toBeGreaterThan(0);
    expect(p.length).toBeLessThanOrEqual(3);
    for (const x of p) expect(x).toMatch(/^[0-9a-f]{8}$/);
    expect(stateFile(L, 'drill-picked')).not.toMatch(/ns_|-/);
  });

  it('jedna kandydatka jest wybierana także wtedy, gdy była ostatnia (zawsze zostaje wybór)', () => {
    const L = drillLayout();
    put(L, 'archives.txt', 'ns_testkid_one\n');
    const only = L.instances[0]?.ref;
    writeFileSync(join(L.ctl, 'state', 'drill-picked'), `${only}\n${only}\n`);
    for (let i = 0; i < 2; i++) {
      expect(runDrill(L).status).toBe(0);
      expect(refOfRun(L)).toBe(only);
    }
  });

  it('instancja bez wpisów: losuje następną (obie trafiają do rotacji), wynik z tej, która miała wpisy', () => {
    const L = drillLayout();
    const res = runDrill(L, [], { STUB_ENTRIES_SEQ: '0,7' });
    expect(res.status, out(res)).toBe(0);
    const m = drillManifest(L);
    expect(m.last_restore_test?.checks).toMatchObject({ entries_read: 7 });
    const p = picks(L);
    expect(p).toHaveLength(2);
    expect(new Set(p).size).toBe(2);
    expect(m.last_restore_test?.instance_ref).toBe(p[1]);
    expect(res.stdout).toContain('no entries in this instance, trying another');
  });

  it('instance_ref to 8 znaków sha256 identyfikatora, a sekrety do sprawdzenia dotyczą tej samej instancji', () => {
    const L = drillLayout();
    expect(runDrill(L).status).toBe(0);
    const ref = drillManifest(L).last_restore_test?.instance_ref;
    const hit = L.instances.find((i) => i.ref === ref);
    expect(hit).toBeDefined();
    expect(sha256(hit?.id ?? '').slice(0, 8)).toBe(ref);
  });
});

describe('drill: sprzątanie, limit czasu, sygnały i blokada', () => {
  it('po błędzie przy działającym mongod: serwery zatrzymane, tmpfs puste, w state tylko pliki drilla', () => {
    const L = drillLayout();
    const res = runDrill(L, [], { STUB_MONGORESTORE_FAIL: '1' });
    expectDrill(L, res, 'failed', 'mongo_restore_error');
    expect(stubPid(L, 'mongod.pid'), 'mongod had been started').not.toBeNull();
    expect(readdirSync(join(L.ctl, 'state')).sort()).toEqual(['drill-last-attempt', 'drill-picked', 'drill.lock', 'manifest.json', 'manifest.lock']);
  });

  it('limit czasu: inconclusive/timeout zapisuje etap zewnętrzny, serwery i tmpfs sprzątnięte', async () => {
    const L = drillLayout();
    const p = spawnDrill(L, [], { STUB_HOLD: 'mongosh', DRILL_TIMEOUT_S: '10' });
    try {
      await waitFor('mongosh holds', () => stubPid(L, 'inner.pid') !== null && stubPid(L, 'mongod.pid') !== null, 9_000);
      const r = await p.done;
      const m = expectDrill(L, { status: r.code, stdout: r.stdout, stderr: r.stderr }, 'inconclusive', 'timeout');
      expect(m.last_restore_test).toBeNull();
      expect(stubPid(L, 'mongod.pid'), 'mongod had been started').not.toBeNull();
    } finally {
      release(L);
      p.killGroup();
    }
  }, 60_000);

  it('SIGTERM dla etapu wewnętrznego: porządki w trapie i wpis inconclusive/interrupted', async () => {
    const L = drillLayout();
    const p = spawnDrill(L, [], { STUB_HOLD: 'mongosh' });
    try {
      await waitFor('mongosh holds', () => stubPid(L, 'inner.pid') !== null && stubPid(L, 'mongod.pid') !== null);
      process.kill(stubPid(L, 'inner.pid') as number, 'SIGTERM');
      release(L);
      const r = await p.done;
      const m = expectDrill(L, { status: r.code, stdout: r.stdout, stderr: r.stderr }, 'inconclusive', 'interrupted');
      expect(m.last_restore_test).toBeNull();
    } finally {
      release(L);
      p.killGroup();
    }
  }, 60_000);

  it('twarde zabicie etapu wewnętrznego (SIGKILL): etap zewnętrzny zatrzymuje serwery tego przebiegu i czyści tmpfs', async () => {
    const L = drillLayout();
    const p = spawnDrill(L, [], { STUB_HOLD: 'mongosh' });
    try {
      await waitFor('mongosh holds', () => stubPid(L, 'inner.pid') !== null && stubPid(L, 'mongod.pid') !== null);
      const mongod = stubPid(L, 'mongod.pid') as number;
      expect(alive(mongod)).toBe(true);
      process.kill(stubPid(L, 'inner.pid') as number, 'SIGKILL');
      // the killed stage cannot clean up: it is the outer stage that stops the mongod of this run (found by name and by the run directory)
      await waitFor('the leftover mongod of the killed run is stopped', () => !alive(mongod));
      release(L);                                                       // the orphaned tool of the killed stage ends (it holds the pipes of the test)
      const r = await p.done;
      expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(2);
      expect(readdirSync(L.drill)).toEqual([]);
      const m = drillManifest(L);
      expect(m.drills.at(-1)).toMatchObject({ outcome: 'inconclusive', failure_class: 'timeout' });
      expect(m.last_restore_test).toBeNull();
      assertNoDrillSecrets(L, `${r.stdout}\n${r.stderr}\n${leftovers(L)}`, 'hard kill');
    } finally {
      release(L);
      p.killGroup();
    }
  }, 60_000);

  it('drugi drill obok trwającego: nie startuje (blokada), nic nie zapisuje; pierwszy kończy się normalnie', async () => {
    const L = drillLayout();
    const p = spawnDrill(L, [], { STUB_HOLD: 'mongosh' });
    try {
      await waitFor('mongosh holds', () => stubPid(L, 'inner.pid') !== null);
      const second = runDrill(L);
      expect(second.status, out(second)).toBe(0);
      expect(second.stdout).toContain('another drill is running - skipping');
      expect(existsSync(join(L.ctl, 'state', 'manifest.json')) ? (drillManifest(L).drills ?? []) : []).toEqual([]);
      release(L);
      const r = await p.done;
      expect(r.code, `${r.stdout}\n${r.stderr}`).toBe(0);
      expect(drillManifest(L).drills).toHaveLength(1);
    } finally {
      release(L);
      p.killGroup();
    }
  }, 60_000);
});

describe('drill: --if-due (harmonogram bez ludzi)', () => {
  const lastTest = (status: 'ok' | 'error', daysAgo: number, source = 'offsite') => ({
    last_restore_test: {
      status, time_utc: iso(daysAgo), message: status === 'ok' ? 'ok' : 'restore_error', started_utc: iso(daysAgo), finished_utc: iso(daysAgo), source,
      outcome: status === 'ok' ? 'ok' : 'failed',
    },
  });
  const attempt = (L: DrillLayout, hoursAgo: number) => writeFileSync(join(L.ctl, 'state', 'drill-last-attempt'), `${Math.floor(Date.now() / 1000) - hoursAgo * 3600}\n`);
  const ran = (res: Run) => res.stdout.includes('RESULT outcome=');

  it('bez żadnego wyniku jest należny i biegnie', () => {
    const L = drillLayout();
    const res = runDrill(L, ['--if-due']);
    expectDrill(L, res, 'ok', null);
  });

  it('świeży OK z kopii poza urządzeniem (2 dni): nienależny, bez dotykania kopii', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('ok', 2));
    const res = runDrill(L, ['--if-due']);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toContain('not due');
    expect(ran(res)).toBe(false);
    expect(resticCalls(L)).toEqual([]);
    expect(drillManifest(L).drills ?? []).toEqual([]);
    expect(stateFile(L, 'drill-last-attempt')).toBeNull();
  });

  it('OK starszy niż 6 dni: należny', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('ok', 7));
    const res = runDrill(L, ['--if-due']);
    expectDrill(L, res, 'ok', null);
  });

  it('ostatni rozstrzygający wynik to porażka: ponowienie następnego dnia (próba sprzed 20 h)', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('error', 1));
    attempt(L, 20);
    expect(ran(runDrill(L, ['--if-due']))).toBe(true);
  });

  it('OK, który nie czytał kopii poza urządzeniem (source local albo brak): należny', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('ok', 1, 'local'));
    expect(ran(runDrill(L, ['--if-due']))).toBe(true);
    const L2 = drillLayout();
    seedManifest(L2, { last_restore_test: { status: 'ok', time_utc: iso(1), message: 'ok' } });
    expect(ran(runDrill(L2, ['--if-due']))).toBe(true);
  });

  it('nigdy dwa razy w ciągu 18 h: po porażce i próbie sprzed 2 h nienależny, po 19 h należny', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('error', 1));
    attempt(L, 2);
    const early = runDrill(L, ['--if-due']);
    expect(early.status, out(early)).toBe(0);
    expect(ran(early)).toBe(false);
    expect(resticCalls(L)).toEqual([]);
    attempt(L, 19);
    expect(ran(runDrill(L, ['--if-due']))).toBe(true);
  });

  it('ręczne uruchomienie (bez --if-due) ignoruje terminarz', () => {
    const L = drillLayout();
    seedManifest(L, lastTest('ok', 0));
    attempt(L, 0);
    expect(ran(runDrill(L))).toBe(true);
  });

  it('po udanym przebiegu kolejne --if-due nic nie robi', () => {
    const L = drillLayout();
    expect(runDrill(L, ['--if-due']).status).toBe(0);
    const calls = resticCalls(L).length;
    const again = runDrill(L, ['--if-due']);
    expect(again.stdout).toContain('not due');
    expect(resticCalls(L)).toHaveLength(calls);
    expect(drillManifest(L).drills).toHaveLength(1);
  });

  it('nieznany argument kończy się kodem 2 bez uruchamiania drilla', () => {
    const L = drillLayout();
    const res = runDrill(L, ['--now']);
    expect(res.status).toBe(2);
    expect(resticCalls(L)).toEqual([]);
  });
});

describe('drill: ping healthchecks (martwy przełącznik) poza argv', () => {
  const pingFile = (L: DrillLayout) => writeFileSync(join(L.secrets, 'hc.drill.url'), `${DRILL_HC_URL}\n`, { mode: 0o600 });

  it('po OK ping start i sukces z pliku konfiguracyjnego curl (-K, tryb 600): adres nie trafia do argv, env, logu ani manifestu', () => {
    const L = drillLayout();
    pingFile(L);
    const res = runDrill(L);
    expectDrill(L, res, 'ok', null);
    expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');
    expect(stubFile(L, 'curl.k')).toBe('K\nK\n');
    expect(stubFile(L, 'curl.cfg-mode')?.trim()).toBe('600');
    expect(stubFile(L, 'curl.cfg-has-url')?.trim()).toBe('1');
    expect(stubFile(L, 'curl.url-sha')?.trim().split('\n')).toEqual([
      sha256(`${DRILL_HC_URL}/start\n`),
      sha256(`${DRILL_HC_URL}\n`),
    ]);
    expect(`${out(res)}\n${stubLog(L)}\n${leftovers(L)}`).not.toContain(CANARY);
  });

  it('po wyniku failed ping start i fail; adres nie trafia do stdout, logu ani manifestu', () => {
    const L = drillLayout();
    pingFile(L);
    const res = runDrill(L, [], { STUB_FAIL: 'pw' });
    expect(res.status, out(res)).not.toBe(0);
    expect(res.stdout).toContain('RESULT outcome=failed');
    expect(stubFile(L, 'curl.calls')).toBe('called\ncalled\n');
    expect(stubFile(L, 'curl.url-sha')?.trim().split('\n')).toEqual([
      sha256(`${DRILL_HC_URL}/start\n`),
      sha256(`${DRILL_HC_URL}/fail\n`),
    ]);
    const manifest = readFileSync(join(L.ctl, 'state', 'manifest.json'), 'utf8');
    expect(`${out(res)}\n${stubLog(L)}\n${manifest}`).not.toContain(DRILL_HC_URL);
    expect(`${out(res)}\n${stubLog(L)}\n${manifest}`).not.toContain('hc.example.test');
    expect(`${out(res)}\n${stubLog(L)}\n${manifest}`).not.toContain(CANARY);
  });

  it('po wyniku inconclusive tylko ping start (bramka przeszła, bez /fail)', () => {
    const L = drillLayout();
    pingFile(L);
    const res = runDrill(L, [], { STUB_FAIL: 'auth' });
    expect(res.status, out(res)).not.toBe(0);
    expect(res.stdout).toContain('RESULT outcome=inconclusive');
    expect(stubFile(L, 'curl.calls')).toBe('called\n');
    expect(stubFile(L, 'curl.url-sha')?.trim()).toBe(sha256(`${DRILL_HC_URL}/start\n`));
    expect(`${out(res)}\n${stubLog(L)}`).not.toContain(CANARY);
    expect(`${out(res)}\n${stubLog(L)}`).not.toContain('hc.example.test');
  });

  it('bez pliku hc.drill.url drill działa i nie pinguje', () => {
    const L = drillLayout();
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    expect(stubFile(L, 'curl.calls')).toBeNull();
  });

  it('nieudany ping nie zmienia wyniku drilla', () => {
    const L = drillLayout();
    pingFile(L);
    const res = runDrill(L, [], { STUB_CURL_FAIL: '7' });
    expectDrill(L, res, 'ok', null);
    expect(res.stdout).toContain('hc_ping[drill]: failed (curl exit 7)');
    expect(`${out(res)}\n${stubLog(L)}`).not.toContain(CANARY);
  });
});

describe('drill: źródło hasła (password_source) jest zawsze separate', () => {
  it.each(['shared', '', 'cokolwiek'])('DRILL_PASSWORD_SOURCE=%j w środowisku nic nie zmienia (dawnego przełącznika już nie ma): wynik, próba i checks niosą "separate"', async (given) => {
    const L = drillLayout();
    const res = runDrill(L, [], { DRILL_PASSWORD_SOURCE: given });
    const m = expectDrill(L, res, 'ok', null);
    expect(m.last_restore_test).toMatchObject({ password_source: 'separate' });
    expect(m.last_restore_test?.checks).toMatchObject({ password_source: 'separate' });
    expect(m.drills.at(-1)).toMatchObject({ password_source: 'separate' });
    const hm = await readHostManifest(join(L.ctl, 'state', 'manifest.json'));
    expect(mapRestore(hm.last_restore_test, mapDrills(hm.drills)).password_source).toBe('separate');
  });

  it('wynik rozstrzygający (failed) i próba bez wyniku (inconclusive, także not_configured) też niosą "separate"', () => {
    const L = drillLayout();
    const bad = runDrill(L, [], { STUB_FAIL: 'pw' });
    const m = expectDrill(L, bad, 'failed', 'password_wrong');
    expect(m.last_restore_test).toMatchObject({ password_source: 'separate' });
    expect(m.last_restore_test?.checks).toMatchObject({ password_source: 'separate' });
    const inc = runDrill(L, [], { STUB_FAIL: 'auth' });
    expectDrill(L, inc, 'inconclusive', 'auth_expired');
    rmSync(join(L.secrets, 'restic.drill.pass'));
    const none = runDrill(L);
    const all = expectDrill(L, none, 'inconclusive', 'not_configured').drills;
    expect(all.map((d) => d.outcome)).toEqual(['failed', 'inconclusive', 'inconclusive']);
    for (const d of all) expect(d, `${d.outcome}/${d.failure_class}`).toMatchObject({ password_source: 'separate' });
  });
});

describe('kontener drilla: entrypoint i healthcheck', () => {
  const stubSupercronic = (L: DrillLayout) => writeExec(join(L.stubs, 'supercronic'), '#!/bin/bash\nprintf \'%s\\n\' "supercronic $*" >> "${STUB_LOG:?}"\nexit 0\n');
  const overlay = (L: DrillLayout) => writeExec(join(L.stubs, 'stat'), '#!/bin/bash\ncase " $* " in *" -f "*) echo overlay; exit 0 ;; esac\nexec /usr/bin/stat "$@"\n');
  const entry = (L: DrillLayout, extra: Record<string, string> = {}) => run(L, 'entrypoint.drill.sh', [], drillExtra(L, extra), 30_000);

  it('startuje: zapisuje wersje narzędzi i źródło hasła, tworzy manifest i oddaje sterowanie supercronic z crontab.drill', () => {
    const L = drillLayout();
    stubSupercronic(L);
    const res = entry(L);
    expect(res.status, out(res)).toBe(0);
    expect(res.stdout).toMatch(/start: TZ=Europe\/Warsaw restic=0\.19\.1 rclone=v1\.75\.1 mongod=v7\.0\.43 node=v\d+\.\d+\.\d+ password_source=separate tmpfs_mb=1024/);
    expect(stubLog(L)).toMatch(/^supercronic -passthrough-logs .*\/scripts\/crontab\.drill$/m);
    expect(existsSync(join(L.ctl, 'state', 'manifest.json'))).toBe(true);
  });

  it.each([
    ['brak pliku z hasłem', (L: DrillLayout) => rmSync(join(L.secrets, 'restic.drill.pass')), {}, /FATAL: the restic password file is missing or empty/],
    ['widoczny dysk kopii', () => undefined, { DRILL_FORBID_DIR: '__DISK__' }, /FATAL: the backup disk is mounted/],
    [
      'widoczny restic.pass kontenera kopii',
      (L: DrillLayout) => writeFileSync(join(L.secrets, 'restic.pass'), `${CANARY}-backup\n`, { mode: 0o600 }),
      {},
      /FATAL: the drill container must have its own restic\.drill\.pass and never the restic\.pass of the backup container/,
    ],
    ['katalog roboczy nie jest tmpfs', (L: DrillLayout) => overlay(L), { DRILL_FS_CHECK: '1' }, /FATAL: .* is not a tmpfs/],
  ] as Array<[string, (L: DrillLayout) => unknown, Record<string, string>, RegExp]>)('odmawia startu: %s', (_name, setup, extra, msg) => {
    const L = drillLayout();
    stubSupercronic(L);
    setup(L);
    const res = entry(L, Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, v === '__DISK__' ? L.disk : v])));
    expect(res.status).toBe(1);
    expect(out(res)).toMatch(msg);
    expect(stubLog(L)).not.toContain('supercronic');
  });

  it('healthcheck drilla: zdrowy przy działającym schedulerze i nienaruszonej piaskownicy, niezdrowy przy dysku kopii albo braku tmpfs', () => {
    const L = drillLayout();
    writeExec(join(L.stubs, 'pgrep'), '#!/bin/bash\nexit 0\n');
    const health = (extra: Record<string, string> = {}) => run(L, 'healthcheck.drill.sh', [], drillExtra(L, extra), 15_000).status;
    expect(health()).toBe(0);
    expect(health({ DRILL_FORBID_DIR: L.disk })).toBe(1);
    writeExec(join(L.stubs, 'pgrep'), '#!/bin/bash\nexit 1\n');
    expect(health()).toBe(1);
    writeExec(join(L.stubs, 'pgrep'), '#!/bin/bash\nexit 0\n');
    overlay(L);
    expect(health({ DRILL_FS_CHECK: '1' })).toBe(1);
    // restic.pass of the backup container must not be visible in the drill container either
    expect(health()).toBe(0);
    writeFileSync(join(L.secrets, 'restic.pass'), `${CANARY}-backup\n`, { mode: 0o600 });
    expect(health()).toBe(1);
  });

  it('nieudany drill NIE robi niezdrowym kontenera kopii (to wynik w manifeście), awaria ostatniego przebiegu kopii nadal tak', () => {
    const L = drillLayout();
    seedManifest(L, { last_restore_test: { status: 'error', time_utc: iso(0), message: 'password_wrong', outcome: 'failed', source: 'offsite' } });
    expect(run(L, 'healthcheck.sh').status).toBe(0);
    seedManifest(L, { last_run: { status: 'error', kind: 'daily', time_utc: iso(0) } });
    expect(run(L, 'healthcheck.sh').status).not.toBe(0);
  });
});

describe('kontener drilla: pliki wdrożeniowe (compose, obraz, harmonogram)', () => {
  const read = (name: string) => readFileSync(join(CONTAINER, name), 'utf8');
  const noComments = (text: string) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

  it('compose: osobny projekt i kontener, bez dysku kopii, docker.sock, źródeł i całego secrets/; jedyny zapisywalny zasób hosta to state/', () => {
    const doc = parse(read('docker-compose.drill.yml')) as {
      name: string;
      services: Record<string, {
        container_name: string; read_only: boolean; user: string; cap_drop: string[]; security_opt: string[]; mem_limit: string; cpus: string;
        tmpfs: string[]; volumes: Array<{ type: string; source: string; target: string; read_only?: boolean }>; networks: string[];
        environment: Record<string, string>;
      }>;
      networks: Record<string, unknown>;
    };
    expect(doc.name).toBe('glucohost-drill');
    expect(Object.keys(doc.services)).toEqual(['drill']);
    const d = doc.services.drill!;
    expect(d.container_name).toBe('glucohost-drill');
    expect(d).toMatchObject({ read_only: true, user: '1000:100', cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'] });
    expect(d.mem_limit).toMatch(/DRILL_MEM/);
    expect(d.cpus).toMatch(/DRILL_CPUS/);
    expect(d.tmpfs.some((t) => t.startsWith('/drill:size='))).toBe(true);
    expect(d.tmpfs.some((t) => t.startsWith('/ctl/private:'))).toBe(true);
    expect(d.tmpfs.some((t) => t.startsWith('/var/lib/postgresql/data:'))).toBe(true);
    const rw = d.volumes.filter((v) => !v.read_only);
    expect(rw.map((v) => v.target)).toEqual(['/ctl/state']);
    expect(d.volumes.map((v) => v.target).sort()).toEqual(['/ctl/state', '/run/secrets/hc.drill.url', '/run/secrets/rclone.conf', '/run/secrets/restic.drill.pass']);
    const text = noComments(read('docker-compose.drill.yml'));
    expect(text).not.toMatch(/\/backup|docker\.sock|\/src\/|restic\.pass|privileged|network_mode|pid:/);
    expect(Object.keys(doc.networks)).toEqual(['egress']);
    expect(d.networks).toEqual(['egress']);
    expect(d.environment.RESTIC_PASSWORD_FILE).toBe('/run/secrets/restic.drill.pass');
    // the one password file is the drill's own, whose host path 10-drill.sh puts into .env (DRILL_PASS_FILE); there is no source switch any more
    expect(d.volumes.find((v) => v.target === '/run/secrets/restic.drill.pass')).toMatchObject({ source: expect.stringContaining('DRILL_PASS_FILE') as string, read_only: true });
    expect(Object.keys(d.environment)).not.toContain('DRILL_PASSWORD_SOURCE');
    expect(text).not.toContain('DRILL_PASSWORD_SOURCE');
  });

  it('żaden plik drilla nie zna trybu wspólnego hasła: hasło to zawsze restic.drill.pass, a password_source jest stałą "separate"', () => {
    const stepPath = join(CONTAINER, '..', '..', '..', 'deploy', 'release', '10-drill.sh');
    const code = (path: string) => noComments(readFileSync(path, 'utf8')).split('\n').map((l) => l.replace(/\s#.*$/, '')).join('\n');
    const files: Array<[string, string]> = ['docker-compose.drill.yml', 'scripts/drill-lib.sh', 'scripts/restore-drill-local.sh', 'scripts/entrypoint.drill.sh', 'scripts/healthcheck.drill.sh', 'scripts/drill-e2e-smoke.sh']
      .map((name): [string, string] => [name, join(CONTAINER, name)]);
    files.push(['10-drill.sh', stepPath]);
    for (const [name, path] of files) expect(code(path), name).not.toMatch(/\bshared\b|\$\{?DRILL_PASSWORD_SOURCE:?[-=?]|pass_source/);
    // 10-drill.sh and the compose file do not know the old switch at all; the library sets the constant and never reads it from the environment
    for (const name of ['docker-compose.drill.yml']) expect(read(name)).not.toContain('DRILL_PASSWORD_SOURCE');
    expect(readFileSync(stepPath, 'utf8')).not.toContain('DRILL_PASSWORD_SOURCE');
    expect(readFileSync(join(SCRIPTS, 'drill-lib.sh'), 'utf8')).toMatch(/^DRILL_PASSWORD_SOURCE=separate$/m);
    const doc = read('DRILL.md');
    expect(doc).toContain('secrets/restic.drill.pass');
    expect(doc).toMatch(/wymagany/);
    expect(doc).not.toMatch(/shared|wspólne hasło|hasło wspólne/i);
  });

  it('obraz: wszystko przypięte skrótami, użytkownik 1000:100, healthcheck i entrypoint drilla, skrypty z katalogu scripts/', () => {
    const f = read('Dockerfile.drill');
    expect(f).toMatch(/^ARG NODE_IMAGE=node:24\.21\.0-bookworm-slim@sha256:[0-9a-f]{64}$/m);
    expect(f).toMatch(/^FROM postgres:16\.14-bookworm@sha256:[0-9a-f]{64}$/m);
    expect(f).toMatch(/^FROM --platform=linux\/amd64 \$\{NODE_IMAGE\} AS nodebin$/m);
    for (const k of ['RESTIC', 'RCLONE', 'SUPERCRONIC', 'MONGO_TOOLS', 'MONGOSH', 'MONGOD']) {
      expect(f, k).toMatch(new RegExp(`^ARG ${k}_SHA256=[0-9a-f]{64}$`, 'm'));
      expect(f, k).toContain(`\${${k}_SHA256}`);
    }
    // the same pins as the backup image (restic, rclone, supercronic, tools, mongosh)
    const base = read('Dockerfile');
    for (const k of ['RESTIC', 'RCLONE', 'SUPERCRONIC', 'MONGO_TOOLS', 'MONGOSH']) {
      const pin = (t: string) => new RegExp(`^ARG ${k}_SHA256=([0-9a-f]{64})$`, 'm').exec(t)?.[1];
      expect(pin(f), k).toBe(pin(base));
    }
    expect(f).toMatch(/MONGOD_VERSION=7\.0\.43/);
    expect(f).toContain('USER 1000:100');
    expect(f).toContain('HEALTHCHECK');
    expect(f).toContain('healthcheck.drill.sh');
    expect(f).toContain('ENTRYPOINT ["/app/entrypoint.drill.sh"]');
    expect(f).toContain('COPY scripts/ /app/');
    expect(noComments(f)).not.toMatch(/docker\.sock|docker-ce|docker\.io|\/backup/);
  });

  it('crontab drilla: codziennie o 06:00 z --if-due, poza oknem nocnej kopii (00:50-01:30)', () => {
    const cron = noComments(readFileSync(join(SCRIPTS, 'crontab.drill'), 'utf8')).trim();
    expect(cron).toBe('0 6 * * * /app/restore-drill-local.sh --if-due');
  });

  it('skrypty drilla wołają restic tylko do odczytu (snapshots, ls, restore) i tylko przez rd (B, --no-lock), nigdy ra/rb ani repozytorium A', () => {
    for (const name of ['restore-drill-local.sh', 'drill-lib.sh', 'entrypoint.drill.sh', 'healthcheck.drill.sh']) {
      const code = readFileSync(join(SCRIPTS, name), 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s#.*$/, '')).join('\n');
      const subs = [...code.matchAll(/(?:^|[;(|&`])\s*(?:rd|restic)\s+([a-z][a-z-]*)/gm)].map((m) => m[1]);
      for (const s of subs) expect(['snapshots', 'ls', 'restore', 'version'], `${name}: restic ${s}`).toContain(s);
      expect(code, name).not.toMatch(/(^|[\s;(|&`])(ra|rb)\s/m);
      expect(code, name).not.toMatch(/rclone\s+(cleanup|delete|purge|sync|copy|move)/);
      expect(code, name).not.toMatch(/use-trash=false|\$BACKUP_DIR|REPO_A/);
    }
    expect(readFileSync(join(SCRIPTS, 'drill-lib.sh'), 'utf8')).toMatch(/restic -r "\$REPO_B" --password-file "\$DRILL_PASS_FILE" --no-lock --cache-dir "\$DRILL_CACHE" "\$@"/);
  });
});

describe('drill: pingi przed bramką i TMPDIR poza /ctl/private', () => {
  const pingFile = (L: DrillLayout) => writeFileSync(join(L.secrets, 'hc.drill.url'), `${DRILL_HC_URL}\n`, { mode: 0o600 });

  it('inconclusive przed bramką nie wysyła /start, /fail ani sukcesu', () => {
    const cases: { name: string; extra: Record<string, string>; prep?: (L: DrillLayout) => void; cls: string }[] = [
      { name: 'za mało pamięci', extra: { DRILL_MEM_AVAILABLE_MB: '100' }, cls: 'resource' },
      { name: 'brak hasła', extra: {}, prep: (L) => rmSync(join(L.secrets, 'restic.drill.pass')), cls: 'not_configured' },
    ];
    for (const c of cases) {
      const L = drillLayout();
      pingFile(L);
      c.prep?.(L);
      const res = runDrill(L, [], c.extra);
      expect(res.status, c.name).toBe(2);
      expect(res.stdout, c.name).toContain(`RESULT outcome=inconclusive class=${c.cls}`);
      expect(stubFile(L, 'curl.calls'), c.name).toBeNull();
      expect(stubFile(L, 'curl.url-sha'), c.name).toBeNull();
      expect(`${out(res)}\n${stubLog(L)}`, c.name).not.toContain('hc.example.test');
      expect(`${out(res)}\n${stubLog(L)}`, c.name).not.toContain(CANARY);
    }
  });

  it('timeout po bramce zostawia tylko /start: brak /fail i brak sukcesu, check nie dostaje zielonego pingu', async () => {
    const L = drillLayout();
    pingFile(L);
    const p = spawnDrill(L, [], { STUB_HOLD: 'mongosh', DRILL_TIMEOUT_S: '8' });
    try {
      await waitFor('mongosh holds', () => stubPid(L, 'inner.pid') !== null && stubPid(L, 'mongod.pid') !== null, 9_000);
      const r = await p.done;
      expectDrill(L, { status: r.code, stdout: r.stdout, stderr: r.stderr }, 'inconclusive', 'timeout');
      expect(stubFile(L, 'curl.calls')).toBe('called\n');
      expect(stubFile(L, 'curl.url-sha')?.trim()).toBe(sha256(`${DRILL_HC_URL}/start\n`));
      expect(stubFile(L, 'curl.url-sha')).not.toContain(sha256(`${DRILL_HC_URL}/fail\n`));
      expect(stubFile(L, 'curl.url-sha')).not.toContain(sha256(`${DRILL_HC_URL}\n`));
      expect(`${r.stdout}\n${r.stderr}\n${stubLog(L)}`).not.toContain('hc.example.test');
    } finally {
      release(L);
      p.killGroup();
    }
  }, 60_000);

  it('restic drilla dostaje TMPDIR=$DRILL_RUN/tmp z prawami 700 i nie pisze paczek do /ctl/private', () => {
    const L = drillLayout();
    const real = join(L.stubs, 'restic.real');
    renameSync(join(L.stubs, 'restic'), real);
    writeExec(join(L.stubs, 'restic'), `#!/bin/bash
if [ -n "\${TMPDIR:-}" ]; then
  printf '%s\\n' "$TMPDIR" >> "\${STUB_STATE:?}/drill-tmpdir"
  stat -c %a "$TMPDIR" >> "\${STUB_STATE:?}/drill-tmpdir-mode"
  : > "$TMPDIR/qa-pack"
fi
exec ${JSON.stringify(real)} "$@"
`);
    const res = runDrill(L);
    expect(res.status, out(res)).toBe(0);
    const want = join(L.drill, 'run', 'tmp');
    const seen = stubFile(L, 'drill-tmpdir')?.replace(/\n$/, '').split('\n') ?? [];
    expect(seen.length).toBeGreaterThan(0);
    for (const line of seen) expect(line).toBe(want);
    const modes = stubFile(L, 'drill-tmpdir-mode')?.replace(/\n$/, '').split('\n') ?? [];
    for (const mode of modes) expect(mode).toBe('700');
    expect(existsSync(join(L.drill, 'run'))).toBe(false);
    const privTmp = join(L.ctl, 'private', 'tmp');
    expect(want.startsWith(privTmp)).toBe(false);
    if (existsSync(privTmp)) expect(readdirSync(privTmp)).not.toContain('qa-pack');
  });
});
