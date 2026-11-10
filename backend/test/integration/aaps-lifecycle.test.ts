import { existsSync, readFileSync } from 'node:fs';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { aapsHousekeeping, nightlyCleanup } from '../../src/services/aaps/cleanup.js';
import { buildAapsDeps } from '../../src/services/aaps/deps.js';
import { Vault, VaultError } from '../../src/services/aaps/vault.js';
import { VersionSourceError } from '../../src/services/aaps/versions.js';
import { buildRow, postBuild, refreshToken, runToEnd, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });
const count = async (f: AapsFixture, sql: string, p: unknown[] = []) => Number((await f.h.ctx.db.query(sql, p)).rows[0].n);
const old = async (path: string, h: AapsFixture['h'], hoursAgo = 3) => { const d = new Date(h.clock.now().getTime() - hoursAgo * 3_600_000); await utimes(path, d, d); };

describe('AAPS: wygasanie plików i sprzątanie nocne', () => {
  it('plik wygasa po AAPS_FILE_DAYS: nocne sprzątanie (po 04:00 Warszawa) oznacza go jako usunięty i kasuje z dysku; pobranie → 404; stan nie pokazuje pliku', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f); await runToEnd(h);
    const dir = h.aaps.vault.buildDir(f.accountId, c.json.id);
    expect(existsSync(join(dir, 'app.apk'))).toBe(true);
    h.clock.set('2026-02-14T01:30:00.000Z'); // +30 dni, 02:30 – jeszcze przed 04:00
    expect((await aapsHousekeeping(h.ctx)).nightly).toBeNull();
    h.clock.set('2026-02-14T03:30:00.000Z'); // 04:30
    await refreshToken(f);
    const rep = await aapsHousekeeping(h.ctx);
    expect(rep.nightly?.filesExpired).toBe(1);
    expect(existsSync(dir)).toBe(false);
    expect((await buildRow(h, c.json.id)).file_deleted_at).not.toBeNull();
    expect((await h.api('POST', `/v1/me/aaps/builds/${c.json.id}/download`, { token: f.token })).status).toBe(404);
    expect((await h.api('GET', '/v1/me/aaps', { token: f.token })).json.files).toEqual([]);
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_file_cleanup')).toBe(0);
    expect((await aapsHousekeeping(h.ctx)).nightly).toBeNull(); // raz dziennie
  });

  it('nocne sprzątanie usuwa osierocone katalogi APK, stare joby/work; świeże i aktywne zostawia; katalog z gotowym plikiem zostaje', async () => {
    f = await setup();
    const { h } = f;
    const v = h.aaps.vault;
    await v.ensure();
    const keep = await postBuild(f); await runToEnd(h);
    const orphan = v.buildDir(randomUUID(), randomUUID());
    await mkdir(orphan, { recursive: true }); await writeFile(join(orphan, 'app.apk'), 'x'); await old(orphan, h);
    const fresh = v.buildDir(randomUUID(), randomUUID());
    await mkdir(fresh, { recursive: true });
    const staleWork = v.workDir(randomUUID()); await mkdir(staleWork, { recursive: true }); await old(staleWork, h);
    const jobId = randomUUID();
    const staleJob = v.jobPath(jobId, 'status'); await writeFile(staleJob, 'failed 1\n'); await old(staleJob, h);
    const r = await nightlyCleanup(h.ctx);
    expect(r).toMatchObject({ orphanDirs: 1, staleWork: 1, staleJobs: 1 });
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(staleWork)).toBe(false);
    expect(existsSync(staleJob)).toBe(false);
    expect(existsSync(v.buildDir(f.accountId, keep.json.id))).toBe(true);
  });

  it('siatka bezpieczeństwa: stary katalog klucza bez trwającego budowania jest wycierany przy każdym tiku; świeży (w trakcie zapisu) zostaje', async () => {
    f = await setup();
    const { h } = f;
    const base = h.aaps.runner.keyDirBase();
    const stale = join(base, randomUUID()), fresh = join(base, randomUUID());
    for (const d of [stale, fresh]) { await mkdir(d, { recursive: true }); await writeFile(join(d, 'storepass'), 'sekret'); }
    await old(stale, h, 1);
    const rep = await aapsHousekeeping(h.ctx);
    expect(rep.keyDirsWiped).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it('scheduler wywołuje dyspozytora i sprzątanie (rep.aaps) i potrafi doprowadzić zlecenie do końca', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    const rep = await runSchedulerTick(h.ctx);
    expect((rep as any).aaps.dispatcher.started).toBe(c.json.id);
    for (let i = 0; i < 3; i++) { await h.aaps.runner.host.runAll(); await runSchedulerTick(h.ctx); }
    expect((await buildRow(h, c.json.id)).status).toBe('done');
  });
});

describe('AAPS: usunięcie konta/osoby (purge) – RODO', () => {
  it('purge subskrypcji kasuje klucze (DEK), zlecenia, tokeny i pliki; pliki także ponowieniem, gdy kasowanie z dysku się nie powiodło', async () => {
    f = await setup();
    const { h, token } = f;
    const c = await postBuild(f); await runToEnd(h);
    await h.api('POST', `/v1/me/aaps/builds/${c.json.id}/download`, { token });
    const dir = h.aaps.vault.buildDir(f.accountId, c.json.id);
    expect(existsSync(dir)).toBe(true);
    // symulacja awarii dysku: kasowanie po commicie się nie uda → zostaje wiersz w aaps_file_cleanup
    const real = h.aaps.vault.rmRel.bind(h.aaps.vault);
    h.aaps.vault.rmRel = async () => { throw new Error('EIO'); };
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [f.subscriptionId, h.clock.now()]);
    expect(await purgeSubscription(h.ctx, f.subscriptionId)).toBe('deleted');
    for (const t of ['aaps_keys', 'aaps_builds', 'aaps_download_tokens']) expect(await count(f, `SELECT count(*) AS n FROM ${t} WHERE account_id=$1`, [f.accountId]), t).toBe(0);
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_file_cleanup')).toBeGreaterThan(0);
    expect(existsSync(dir)).toBe(true);
    h.aaps.vault.rmRel = real;
    const rep = await aapsHousekeeping(h.ctx);
    expect(rep.cleanupRetried).toBeGreaterThan(0);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(h.aaps.vault.root, 'apk', f.accountId))).toBe(false);
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_file_cleanup')).toBe(0);
  });

  it('purge trwającego zlecenia przerywa je u hosta i wyciera katalog klucza', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    await runToEnd(h).catch(() => {});
    // nowe zlecenie w trakcie
    const d = await postBuild(f);
    const { aapsDispatcherTick } = await import('../../src/services/aaps/dispatcher.js');
    await aapsDispatcherTick(h.ctx);
    await h.aaps.runner.host.step(); await h.aaps.runner.host.step();
    await aapsDispatcherTick(h.ctx);
    expect(await h.aaps.runner.keyDirExists(d.json.id)).toBe(true);
    await h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [f.subscriptionId, h.clock.now()]);
    await purgeSubscription(h.ctx, f.subscriptionId);
    expect(await h.aaps.runner.keyDirExists(d.json.id)).toBe(false);
    expect(await h.aaps.vault.jobExists(d.json.id)).toBe(false);
    void c;
  });
});

describe('AAPS: vault – ścieżki i symlinki', () => {
  it('identyfikatory tylko jako UUID; ścieżki względne spoza apk/ i work/ odrzucone; ../ nie ucieka', async () => {
    f = await setup();
    const v = f.h.aaps.vault;
    expect(() => v.jobPath('../../etc/passwd', 'json')).toThrow(VaultError);
    expect(() => v.buildDir('..', randomUUID())).toThrow(VaultError);
    expect(() => v.workDir('x/y')).toThrow(VaultError);
    for (const rel of ['../x', 'apk', 'apk/../..', '/etc', 'jobs/abc', `apk/${randomUUID()}/../../x`, 'work/../apk']) await expect(v.rmRel(rel), rel).rejects.toThrow(VaultError);
    await expect(v.writeJob({ build_id: randomUUID(), account_id: randomUUID(), tag: '../../x', repo: 'a/b', image: 'glucohost-apk-builder:aaps-3.4' })).rejects.toThrow(VaultError);
    await expect(v.writeJob({ build_id: randomUUID(), account_id: randomUUID(), tag: '3.4.2.0 && rm', repo: 'a/b', image: 'glucohost-apk-builder:aaps-3.4' })).rejects.toThrow(VaultError);
    await expect(() => v.rmAbs('/etc/passwd')).rejects.toThrow(VaultError);
  });

  it('symlink w katalogu zlecenia wskazujący poza vault: safeReal rzuca, pobranie nie wycieka pliku, kasowanie nie rusza celu', async () => {
    f = await setup();
    const { h } = f;
    const v = h.aaps.vault;
    const c = await postBuild(f); await runToEnd(h);
    const dir = v.buildDir(f.accountId, c.json.id);
    const secret = join(h.aaps.dir, '..', `secret-${randomUUID()}.txt`);
    await writeFile(secret, 'TAJNE');
    const { rm, symlink } = await import('node:fs/promises');
    await rm(join(dir, 'app.apk'));
    await symlink(secret, join(dir, 'app.apk'));
    await expect(v.openApk(f.accountId, c.json.id)).rejects.toThrow(VaultError);
    const dl = await h.api('POST', `/v1/me/aaps/builds/${c.json.id}/download`, { token: f.token });
    expect(dl.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(dl.json)).not.toContain('TAJNE');
    await v.rmRel(v.relBuildDir(f.accountId, c.json.id));
    expect(readFileSync(secret, 'utf8')).toBe('TAJNE');
    await rm(secret, { force: true });
  });

  it('Vault.freeBytes zwraca liczbę dodatnią; atomicWrite nie zostawia plików tymczasowych', async () => {
    f = await setup();
    const v: Vault = f.h.aaps.vault;
    expect(await v.freeBytes()).toBeGreaterThan(0);
    const p = v.jobPath(randomUUID(), 'status');
    await v.atomicWrite(p, 'queued\n');
    expect((await v.listNames('jobs')).filter((n) => n.name.includes('.tmp-'))).toEqual([]);
  });
});

describe('AAPS: lista wersji', () => {
  it('lista z kanałami (stable/old), bez za starych i bez nie-wersji; GET szybki z cache (jedno wywołanie źródła w TTL)', async () => {
    f = await setup({ AAPS_MIN_VERSION: '3.3.0.0' });
    const { h, token } = f;
    h.aaps.versions.calls = 0;
    const a = await h.api('GET', '/v1/me/aaps/versions', { token });
    expect(a.json.versions.map((v: any) => [v.version, v.channel])).toEqual([
      ['3.4.2.0', 'stable'], ['3.4.1.0', 'old'], ['3.3.2.0', 'old'],
      ['3.3.2.1', 'old'], ['3.2.0.4', 'old'], ['2.8.2.1', 'old'], ['2.6.2', 'old'],
    ]);
    const strict = await (await import('../helpers/aaps.js')).setup();
    try { expect((await strict.h.api('GET', '/v1/me/aaps/versions', { token: strict.token })).json.versions.map((v: any) => v.version)).toEqual(['3.4.2.0', '3.3.2.1', '3.2.0.4', '2.8.2.1', '2.6.2']); } finally { await strict.h.close(); }
    await h.api('GET', '/v1/me/aaps/versions', { token });
    expect(h.aaps.versions.calls).toBeLessThanOrEqual(1);
  });

  it('Android 11 buduje 3.3.2.1; para 3.4 z Androidem 11 jest odrzucana', async () => {
    // Domyślna mapa obrazów ma tylko 3.4. Ten test sprawdza dopasowanie telefonu, więc starsze linie dostają własne obrazy.
    f = await setup({ AAPS_BUILDER_IMAGES: '3.4=glucohost-apk-builder:aaps-3.4,3.3=glucohost-apk-builder:aaps-3.3,3.2=glucohost-apk-builder:aaps-3.2,2.8=glucohost-apk-builder:aaps-2.8,2.6=glucohost-apk-builder:aaps-2.6' });
    const bad = await postBuild(f, { android: '11', version: '3.4.2.0' });
    expect(bad.status).toBe(422);
    expect(bad.json.errors[0].field).toBe('android');
    const ok = await postBuild(f, { android: '9-10', version: '3.2.0.4' });
    expect(ok.status).toBe(201);
    expect(ok.json.version).toBe('3.2.0.4');
    expect((await f.h.ctx.db.query('SELECT android FROM aaps_builds WHERE id=$1', [ok.json.id])).rows[0].android).toBe('9-10');
    await f.h.ctx.db.query(`UPDATE aaps_builds SET status='canceled' WHERE id=$1`, [ok.json.id]);
    const eight = await postBuild(f, { android: '8', version: '2.8.2.1' });
    expect(eight.status).toBe(201);
    await f.h.ctx.db.query(`UPDATE aaps_builds SET status='canceled' WHERE id=$1`, [eight.json.id]);
    const seven = await postBuild(f, { android: '7', version: '2.6.2' });
    expect(seven.status).toBe(201);
    expect(seven.json.version).toBe('2.6.2');
  });

  it('ręczne odświeżenie: pierwsze działa, drugie w 5 min → 429 refresh_throttled z Retry-After, po 5 min znów działa', async () => {
    f = await setup();
    const { h, token } = f;
    const a = await h.api('POST', '/v1/me/aaps/versions/refresh', { token });
    expect(a.status).toBe(200);
    const b = await h.api('POST', '/v1/me/aaps/versions/refresh', { token });
    expect(b.status).toBe(429);
    expect(b.json.code).toBe('refresh_throttled');
    expect(Number(b.headers['retry-after'])).toBeGreaterThan(0);
    h.clock.advance(5 * 60_000 + 1000);
    expect((await h.api('POST', '/v1/me/aaps/versions/refresh', { token: await h.tokenFor(f.accountId) })).status).toBe(200);
  });

  it('awaria GitHuba: po TTL zwracana jest ostatnia znana lista; bez żadnej listy 503 versions_unavailable (zlecenie → 503 builder_unavailable)', async () => {
    f = await setup({ AAPS_MIN_VERSION: '3.3.0.0' });
    const { h } = f;
    await h.api('GET', '/v1/me/aaps/versions', { token: f.token });
    h.aaps.versions.failWith = new VersionSourceError('rate limited', true);
    h.clock.advance(20 * 60_000); // po TTL (15 min)
    const t = await h.tokenFor(f.accountId);
    const stale = await h.api('GET', '/v1/me/aaps/versions', { token: t });
    expect(stale.status).toBe(200);
    expect(stale.json.versions.length).toBe(7);
    await h.ctx.db.query(`DELETE FROM aaps_settings WHERE key='versions'`);
    expect((await h.api('GET', '/v1/me/aaps/versions', { token: t })).json.code).toBe('versions_unavailable');
    expect((await h.api('GET', '/v1/me/aaps/versions', { token: t })).status).toBe(503);
    f.token = t;
    const r = await postBuild(f);
    expect(r.status).toBe(503);
    expect(r.json.code).toBe('builder_unavailable');
  });

  it('dane z sieci nie trafiają do cache w surowej postaci: tagi o złym kształcie odpadają', async () => {
    f = await setup();
    const { h } = f;
    h.aaps.versions.tags = [{ tag: '3.4.2.0', releasedAt: 'nie-data', note: 'x'.repeat(5000) }, { tag: '3.4.2.0$(id)', releasedAt: null, note: '' }, { tag: '3.4.2.0/../x', releasedAt: null, note: '' }];
    const r = await h.api('POST', '/v1/me/aaps/versions/refresh', { token: f.token });
    expect(r.json.versions.map((v: any) => v.version)).toEqual(['3.4.2.0', '3.3.2.1', '3.2.0.4', '2.8.2.1', '2.6.2']);
    expect(r.json.versions[0].releasedAt).toBeNull();
    expect(r.json.versions[0].note.length).toBeLessThanOrEqual(300);
  });
});

describe('AAPS: konfiguracja i bezpieczeństwo wdrożenia', () => {
  it('atrapa runnera jest odrzucana w produkcji (AAPS_RUNNER=fake + builder włączony), chyba że ALLOW_FAKES_IN_PRODUCTION; runner spool wymaga AAPS_KEY_DIR', async () => {
    f = await setup();
    const base = f.h.config;
    expect(() => buildAapsDeps({ ...base, env: 'production', allowFakesInProduction: false, aaps: { ...base.aaps, enabled: true, runner: 'fake' } })).toThrow(/fake/);
    expect(() => buildAapsDeps({ ...base, env: 'production', allowFakesInProduction: true, aaps: { ...base.aaps, enabled: true, runner: 'fake' } })).not.toThrow();
    expect(() => buildAapsDeps({ ...base, env: 'production', allowFakesInProduction: false, aaps: { ...base.aaps, enabled: false, runner: 'fake' } })).not.toThrow();
    expect(() => buildAapsDeps({ ...base, aaps: { ...base.aaps, runner: 'spool', keyDir: '' } })).toThrow(/AAPS_KEY_DIR/);
    expect(buildAapsDeps({ ...base, aaps: { ...base.aaps, runner: 'spool', keyDir: join(base.aaps.vaultDir, 'k') } }).runner.kind).toBe('spool');
  });

  it('protokół spool: plik zlecenia zawiera build_id/account_id/tag/repo/image (bez wariantu, klucza i haseł); klucz przekazany dopiero w `signing` w 4 plikach + READY', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    await (await import('../../src/services/aaps/dispatcher.js')).aapsDispatcherTick(h.ctx);
    const job = JSON.parse(readFileSync(h.aaps.vault.jobPath(c.json.id, 'json'), 'utf8'));
    expect(Object.keys(job).sort()).toEqual(['account_id', 'build_id', 'image', 'repo', 'tag']);
    expect(job).toMatchObject({ build_id: c.json.id, account_id: f.accountId, tag: '3.4.2.0', image: 'glucohost-apk-builder:aaps-3.4' });
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false);
    await h.aaps.runner.host.step(); await h.aaps.runner.host.step();
    expect(await h.aaps.runner.keyDirExists(c.json.id)).toBe(false); // jeszcze `signing` nie zaobserwowane przez API
    await (await import('../../src/services/aaps/dispatcher.js')).aapsDispatcherTick(h.ctx);
    const kd = join(h.aaps.runner.keyDirBase(), c.json.id);
    for (const n of ['keystore.p12', 'alias', 'storepass', 'keypass', 'READY']) expect(existsSync(join(kd, n)), n).toBe(true);
  });

  it('dev-runtime / harness: dwa równoległe procesy dyspozytora (osobne tiki) nie uruchamiają dwóch budowań', async () => {
    f = await setup();
    const { h } = f;
    await postBuild(f);
    const { aapsDispatcherTick } = await import('../../src/services/aaps/dispatcher.js');
    const rs = await Promise.all(Array.from({ length: 6 }, () => aapsDispatcherTick(h.ctx)));
    expect(rs.filter((r) => r.started).length).toBe(1);
    expect(await count(f, `SELECT count(*) AS n FROM aaps_builds WHERE status='building'`)).toBe(1);
  });
});
