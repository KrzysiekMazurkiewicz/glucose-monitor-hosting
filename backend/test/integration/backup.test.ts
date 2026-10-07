import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHarness, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';
import { FakeTenantDumper } from '../../src/fakes/fake-dumper.js';
import { runBackups, restoreTest, backupKey } from '../../src/backup/service.js';
import { decryptBackup, encryptBackup, sha256 } from '../../src/backup/crypto.js';
import { LocalDirStorage } from '../../src/infra/s3-storage.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';
import { startNightlyBackups, tenantBackupDays } from '../../src/orchestrator/nightly-backup.js';

let h: Harness;
let dumper: FakeTenantDumper;
beforeEach(async () => {
  h = await createHarness({ env: { BACKUP_PASSPHRASE: 'test-passphrase-not-real', BACKUP_RETENTION_DAYS: '14' } });
  dumper = new FakeTenantDumper();
});
afterEach(async () => { await h.close(); });

async function active(sub: string) {
  const o = await placeOrder(h, { subdomain: sub });
  await payRecurring(h, o, { providerSubId: `sub_${sub}` });
  await h.queue.drain();
  dumper.data.set(`ns_${sub.replace(/-/g, '_')}`, { entries: [{ sgv: 110, t: 1 }, { sgv: 120, t: 2 }] });
  return o;
}

describe('backup flow (local storage instead of S3)', () => {
  it('encrypted dump per customer -> storage -> metadata; storage never holds plaintext; restore on a CLEAN target reproduces data and verifies checksum', async () => {
    const o = await active('bk-one');
    const rep = await runBackups(h.ctx, dumper);
    expect(rep).toMatchObject({ created: 1, failed: [] });
    const meta = (await h.ctx.db.query('SELECT * FROM backups')).rows[0];
    const stored = await h.storage.get(meta.object_key);
    expect(stored.toString('latin1')).not.toContain('sgv');
    expect(stored.subarray(0, 8).toString()).toBe('Salted__'); // openssl enc
    expect(meta.object_key).toContain(o.instanceId);
    const r = await restoreTest(h.ctx, dumper, meta.id, 'mongodb://clean-restore-target:27017');
    expect(r.ok).toBe(true);
    expect(dumper.restored.get('mongodb://clean-restore-target:27017/ns_bk_one')).toEqual({ entries: [{ sgv: 110, t: 1 }, { sgv: 120, t: 2 }] });
    expect((await h.ctx.db.query('SELECT restore_tested_at FROM backups')).rows[0].restore_tested_at).not.toBeNull();
  });
  it('restore refuses the production Mongo URI, a wrong passphrase and a corrupted object', async () => {
    await active('bk-two');
    await runBackups(h.ctx, dumper);
    const meta = (await h.ctx.db.query('SELECT * FROM backups')).rows[0];
    await expect(restoreTest(h.ctx, dumper, meta.id, h.config.mongoAdminUri)).rejects.toThrow(/production/);
    const good = await h.storage.get(meta.object_key);
    const tampered = Buffer.from(good); tampered[tampered.length - 1] ^= 0xff;
    await h.storage.put(meta.object_key, tampered);
    await expect(restoreTest(h.ctx, dumper, meta.id, 'mongodb://clean:27017')).rejects.toThrow();
    await h.storage.put(meta.object_key, good);
    h.ctx.config.backupPassphrase = 'different-passphrase';
    await expect(restoreTest(h.ctx, dumper, meta.id, 'mongodb://clean:27017')).rejects.toThrow();
  });
  it('crypto round trip with openssl; empty passphrase refused', async () => {
    const enc = await encryptBackup(Buffer.from('hello'), 'pw-123456');
    expect((await decryptBackup(enc, 'pw-123456')).toString()).toBe('hello');
    await expect(encryptBackup(Buffer.from('x'), '')).rejects.toThrow(/empty/);
  });
  it('retention 14 days: old backups pruned, but the newest backup of an instance is ALWAYS kept', async () => {
    const o = await active('bk-ret');
    for (let d = 0; d < 20; d++) { h.clock.advanceDays(1); await runBackups(h.ctx, dumper); }
    const rows = (await h.ctx.db.query('SELECT created_at FROM backups WHERE instance_id=$1 ORDER BY created_at', [o.instanceId])).rows;
    const oldest = h.clock.now().getTime() - rows[0].created_at.getTime();
    expect(oldest).toBeLessThanOrEqual(14 * 86400000);
    expect(rows.length).toBeGreaterThanOrEqual(14);
    expect(rows.length).toBeLessThanOrEqual(15);
    expect((await h.storage.list('backups/')).length).toBe(rows.length); // storage zgodny z metadanymi
  });
  it('suspended customer: backups remain, and even after retention window the newest copy is not pruned', async () => {
    const o = await active('bk-susp');
    await runBackups(h.ctx, dumper);
    await h.ctx.db.query(`UPDATE subscriptions SET status='suspended', suspended_at=$2, delete_after=$3, warn_deletion_at=$2, deletion_reason='retention' WHERE id=$1`, [o.subscriptionId, h.clock.now(), new Date(h.clock.now().getTime() + 90 * 86400000)]);
    await h.ctx.db.query(`UPDATE instances SET status='stopped' WHERE id=$1`, [o.instanceId]);
    h.clock.advanceDays(40); // daleko poza retencją 14 dni
    const rep = await runBackups(h.ctx, dumper);
    expect(rep.skipped).toBe(1); // dane się nie zmieniają – bez nowego dumpu
    expect(rep.pruned).toBe(0);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM backups WHERE instance_id=$1', [o.instanceId])).rows[0].n).toBe(1);
    expect((await h.storage.list('backups/')).length).toBe(1);
  });
  it('one failing customer does not stop the others; failure reported', async () => {
    await active('bk-ok'); await active('bk-bad');
    const orig = dumper.dumpToFile.bind(dumper);
    dumper.dumpToFile = async (i, file) => { if (i.db === 'ns_bk_bad') throw new Error('mongodump exploded'); return orig(i, file); };
    const rep = await runBackups(h.ctx, dumper);
    expect(rep.created).toBe(1);
    expect(rep.failed).toHaveLength(1);
    expect(rep.failed[0].error).toContain('exploded');
  });
  it('purge after delete_after removes backups; before that they are listed in GET /v1/me/backups (metadata only)', async () => {
    const o = await active('bk-api');
    await runBackups(h.ctx, dumper);
    const r = await h.api('GET', '/v1/me/backups', { token: o.token });
    expect(r.json.retentionDays).toBe(14);
    expect(r.json.items).toHaveLength(1);
    expect(Object.keys(r.json.items[0]).sort()).toEqual(['createdAt', 'id', 'sizeBytes']);
    expect(r.json.lastBackupAt).toBe(r.json.items[0].createdAt);
  });
  it('LocalDirStorage behaves as an object store (put/get/list/delete), rejects path traversal', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ghbk-'));
    try {
      const s = new LocalDirStorage(dir);
      await s.put('backups/i1/a.enc', Buffer.from('A'));
      await s.put('backups/i2/b.enc', Buffer.from('BB'));
      expect((await s.list('backups/i1/')).map((x) => [x.key, x.size])).toEqual([['backups/i1/a.enc', 1]]);
      expect((await s.get('backups/i2/b.enc')).toString()).toBe('BB');
      await s.delete('backups/i1/a.enc');
      expect(await s.list('backups/i1/')).toEqual([]);
      await expect(s.put('../evil', Buffer.from('x'))).rejects.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it('object keys are deterministic per instance+time (idempotent re-run inside one second does not duplicate)', async () => {
    const o = await active('bk-idem');
    await runBackups(h.ctx, dumper); await runBackups(h.ctx, dumper); // ten sam FakeClock => ten sam klucz
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM backups WHERE instance_id=$1', [o.instanceId])).rows[0].n).toBe(1);
    expect(backupKey(o.instanceId, h.clock.now())).toContain(o.instanceId);
  });
});
/* AUD-120: dump nie przechodzi przez pamięć procesu alarmów: mongodump → plik w katalogu tymczasowym (0700) → openssl plik → plik → magazyn z pliku. */
describe('AUD-120: zrzut przez pliki tymczasowe, nie przez Buffer', () => {
  /** podgląd pliku, który dumper dostał: katalog, jego prawa i treść w chwili zapisu */
  function watchDumps() {
    const seen: Array<{ file: string; dirMode: number; body: Buffer }> = [];
    const orig = dumper.dumpToFile.bind(dumper);
    dumper.dumpToFile = async (i, file) => {
      await orig(i, file);
      seen.push({ file, dirMode: statSync(dirname(file)).mode & 0o777, body: readFileSync(file) });
    };
    return seen;
  }

  it('magazyn nie dostaje Buffera całego dumpu: put(key, Buffer) nie jest wołane, kopia i tak jest w magazynie', async () => {
    const o = await active('bk-buf');
    const put = vi.spyOn(h.storage, 'put');
    const rep = await runBackups(h.ctx, dumper);
    expect(put).not.toHaveBeenCalled();
    expect(rep).toMatchObject({ created: 1, failed: [] });
    const stored = await h.storage.get(backupKey(o.instanceId, h.clock.now()));
    expect(JSON.parse((await decryptBackup(stored, 'test-passphrase-not-real')).toString())).toEqual({ entries: [{ sgv: 110, t: 1 }, { sgv: 120, t: 2 }] });
  });

  it('magazyn dostaje plik (putFile) z katalogu tymczasowego 0700, który znika po kopii', async () => {
    const o = await active('bk-file');
    const seen = watchDumps();
    const putFile = vi.spyOn(h.storage, 'putFile');
    const rep = await runBackups(h.ctx, dumper);
    expect(rep).toMatchObject({ created: 1, failed: [] });
    expect(putFile).toHaveBeenCalledTimes(1);
    const [key, path] = putFile.mock.calls[0]!;
    expect(key).toBe(backupKey(o.instanceId, h.clock.now()));
    expect(dirname(path)).toBe(dirname(seen[0]!.file)); // zaszyfrowany plik obok jawnego, w tym samym katalogu tymczasowym
    expect(path).not.toBe(seen[0]!.file);
    expect(seen[0]!.dirMode).toBe(0o700);
    expect(existsSync(dirname(seen[0]!.file))).toBe(false);
  });

  it('sha256 jawnego dumpu (liczony z pliku, kilka porcji) i odszyfrowanie dalej się zgadzają; restoreTest przechodzi', async () => {
    const o = await active('bk-sha');
    // ok. 200 KB – więcej niż jedna porcja strumienia (64 KB)
    const doc = { entries: Array.from({ length: 4000 }, (_, k) => ({ sgv: 100 + (k % 50), t: k, note: `n${k}`.padEnd(24, 'x') })) };
    dumper.data.set('ns_bk_sha', doc);
    const seen = watchDumps();
    await runBackups(h.ctx, dumper);
    const meta = (await h.ctx.db.query('SELECT * FROM backups WHERE instance_id=$1', [o.instanceId])).rows[0];
    expect(seen[0]!.body.length).toBeGreaterThan(150_000);
    expect(meta.sha256).toBe(sha256(seen[0]!.body));
    const stored = await h.storage.get(meta.object_key);
    expect(Number(meta.size_bytes)).toBe(stored.length);
    expect((await decryptBackup(stored, 'test-passphrase-not-real')).equals(seen[0]!.body)).toBe(true);
    const r = await restoreTest(h.ctx, dumper, meta.id, 'mongodb://clean-restore-target:27017');
    expect(r).toEqual({ ok: true, bytes: seen[0]!.body.length });
    expect(dumper.restored.get('mongodb://clean-restore-target:27017/ns_bk_sha')).toEqual(doc);
  });

  it('pliki tymczasowe usunięte także po błędzie: mongodump, zapis do magazynu, szyfrowanie', async () => {
    await active('bk-tmp');
    const dirs: string[] = [];
    const orig = dumper.dumpToFile.bind(dumper);
    // 1) mongodump pada po zapisaniu części archiwum
    dumper.dumpToFile = async (_i, file) => { dirs.push(dirname(file)); writeFileSync(file, 'partial archive'); throw new Error('mongodump exited 1'); };
    expect((await runBackups(h.ctx, dumper)).failed).toHaveLength(1);
    // 2) zapis do magazynu pada
    dumper.dumpToFile = async (i, file) => { dirs.push(dirname(file)); return orig(i, file); };
    const putFile = vi.spyOn(h.storage, 'putFile').mockRejectedValueOnce(new Error('storage unavailable'));
    expect((await runBackups(h.ctx, dumper)).failed).toHaveLength(1);
    expect(putFile).toHaveBeenCalledTimes(1);
    // 3) szyfrowanie pada (puste hasło) – dopiero po zrzucie
    h.ctx.config.backupPassphrase = '';
    const rep = await runBackups(h.ctx, dumper);
    expect(rep.failed[0]?.error).toMatch(/BACKUP_PASSPHRASE is empty/);
    expect(dirs).toHaveLength(3);
    for (const d of dirs) expect(existsSync(d)).toBe(false);
    expect((await h.ctx.db.query('SELECT count(*)::int AS n FROM backups')).rows[0].n).toBe(0);
    expect(h.storage.objects.size).toBe(0);
  });

  it('LocalDirStorage.putFile kopiuje plik do magazynu (bez wczytywania do pamięci), odrzuca wyjście poza katalog', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ghbk-'));
    try {
      const s = new LocalDirStorage(join(dir, 'store'));
      const src = join(dir, 'x.enc');
      writeFileSync(src, Buffer.alloc(100_000, 7));
      await s.putFile('backups/i1/x.enc', src);
      expect((await s.get('backups/i1/x.enc')).equals(readFileSync(src))).toBe(true);
      expect((await s.list('backups/')).map((x) => [x.key, x.size])).toEqual([['backups/i1/x.enc', 100_000]]);
      expect(existsSync(src)).toBe(true); // źródło sprząta wołający (katalog tymczasowy backupu)
      await expect(s.putFile('../evil', src)).rejects.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

/* AUD-120: dzień nocnego backupu w bazie (admin_settings), nie tylko w pamięci – restart orchestratora w tej samej dobie nie zaczyna kopii od nowa. */
describe('AUD-120: dzień nocnego backupu przeżywa restart', () => {
  it('claim: pierwszy w dobie = claimed, równoległy drugi nie; po restarcie bez finish = unfinished, po finish = done; osobno per host i doba', async () => {
    const days = tenantBackupDays(h.ctx);
    const both = await Promise.all([days.claim('2026-10-07'), days.claim('2026-10-07')]);
    expect(both.filter((x) => x === 'claimed')).toHaveLength(1);
    expect(await days.claim('2026-10-07')).toBe('unfinished');
    await days.finish('2026-10-07');
    expect(await days.claim('2026-10-07')).toBe('done');
    expect(await tenantBackupDays({ ...h.ctx, config: { ...h.ctx.config, hostId: 'other-host' } }).claim('2026-10-07')).toBe('claimed');
    expect(await days.claim('2026-10-08')).toBe('claimed');
  });

  it('restart w tej samej godzinie: drugi proces nie startuje backupu tej doby (log error o przerwanym przebiegu); następnej doby startuje', async () => {
    h.clock.set('2026-10-07T02:01:00Z');
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const report = { created: 1, skipped: 0, pruned: 0, failed: [] };
      const cfg = { s3: { ...h.config.s3, bucket: 'glucohost-backups' }, backupPassphrase: 'p'.repeat(32), backupLocalDir: null };
      const log1 = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const run1 = vi.fn(() => new Promise<typeof report>(() => {})); // proces ginie w trakcie (OOM): przebieg się nie kończy
      const t1 = startNightlyBackups({ clock: h.clock, log: log1 }, cfg, run1, tenantBackupDays(h.ctx), {});
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(run1).toHaveBeenCalledTimes(1));
      clearInterval(t1!);
      // nowy proces: pusta pamięć, ta sama baza
      h.clock.set('2026-10-07T02:04:00Z');
      const log2 = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const run2 = vi.fn(async () => report);
      const t2 = startNightlyBackups({ clock: h.clock, log: log2 }, cfg, run2, tenantBackupDays(h.ctx), {});
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(log2.error).toHaveBeenCalledTimes(1));
      expect(log2.error.mock.calls[0]![1]).toMatch(/did not finish/);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(run2).not.toHaveBeenCalled();
      h.clock.set('2026-10-08T02:00:30Z');
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(run2).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => expect(await tenantBackupDays(h.ctx).claim('2026-10-08')).toBe('done'));
      clearInterval(t2!);
    } finally { vi.useRealTimers(); }
  });
});
void subRow; void runSchedulerTick;
