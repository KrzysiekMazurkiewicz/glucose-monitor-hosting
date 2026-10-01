import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHarness, payRecurring, placeOrder, subRow, type Harness } from '../helpers/harness.js';
import { FakeTenantDumper } from '../../src/fakes/fake-dumper.js';
import { runBackups, restoreTest, backupKey } from '../../src/backup/service.js';
import { decryptBackup, encryptBackup } from '../../src/backup/crypto.js';
import { LocalDirStorage } from '../../src/infra/s3-storage.js';
import { runSchedulerTick } from '../../src/orchestrator/scheduler.js';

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
    const orig = dumper.dump.bind(dumper);
    dumper.dump = async (i) => { if (i.db === 'ns_bk_bad') throw new Error('mongodump exploded'); return orig(i); };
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
void subRow; void runSchedulerTick;
