import { spawn } from 'node:child_process';
import type { Ctx } from '../ctx.js';
import { DAY_MS } from '../domain/time.js';
import { audit } from '../services/audit.js';
import { decryptBackup, encryptBackup, sha256 } from './crypto.js';

/** Źródło danych tenanta: produkcja = mongodump/mongorestore, test = fake. */
export interface TenantDumper {
  dump(i: { db: string; user: string; password: string }): Promise<Buffer>;
  restore(i: { targetUri: string; db: string; data: Buffer }): Promise<void>;
}

export const backupKey = (instanceId: string, at: Date) => `backups/${instanceId}/${at.toISOString().replace(/[:.]/g, '-')}.archive.enc`;

export interface BackupReport {
  created: number;
  skipped: number;
  pruned: number;
  failed: Array<{ instanceId: string; error: string }>;
}

/**
 * Nocny backup per klient. Instancje `running`: zawsze nowy dump. Instancje `stopped` (zawieszone): dane się nie zmieniają –
 * dump tylko jeśli brak jakiegokolwiek backupu. Retencja: kasujemy kopie starsze niż N dni, ALE ZAWSZE zostaje najnowsza kopia
 * każdej instancji (zawieszenie nie może skasować ostatniej kopii – „dane i backupy zostają”).
 */
export async function runBackups(ctx: Ctx, dumper: TenantDumper): Promise<BackupReport> {
  const rep: BackupReport = { created: 0, skipped: 0, pruned: 0, failed: [] };
  const now = ctx.clock.now();
  const insts = (
    await ctx.db.query(`SELECT * FROM instances WHERE status IN ('running','stopped') AND mongo_db IS NOT NULL AND host_id=$1 ORDER BY id`, [ctx.config.hostId])
  ).rows;
  for (const i of insts) {
    try {
      if (i.status === 'stopped') {
        const has = await ctx.db.query('SELECT 1 FROM backups WHERE instance_id=$1 LIMIT 1', [i.id]);
        if (has.rowCount) {
          rep.skipped++;
          continue;
        }
      }
      const pass = ctx.secretBox.decrypt(i.mongo_password_enc, `instances.mongo_password:${i.id}`);
      const plain = await dumper.dump({ db: i.mongo_db, user: i.mongo_user, password: pass });
      const enc = await encryptBackup(plain, ctx.config.backupPassphrase);
      const key = backupKey(i.id, now);
      await ctx.storage.put(key, enc);
      await ctx.db.query(
        `INSERT INTO backups(instance_id, account_id, object_key, size_bytes, sha256, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (object_key) DO NOTHING`,
        [i.id, i.account_id, key, enc.length, sha256(plain), now],
      );
      rep.created++;
    } catch (e) {
      rep.failed.push({ instanceId: i.id, error: (e as Error).message });
    }
  }
  rep.pruned = await pruneBackups(ctx);
  await audit(ctx.db, now, { actorType: 'system', action: 'backup.run', meta: { created: rep.created, skipped: rep.skipped, pruned: rep.pruned, failed: rep.failed.length } });
  return rep;
}

export async function pruneBackups(ctx: Ctx): Promise<number> {
  const cutoff = new Date(ctx.clock.now().getTime() - ctx.config.backupRetentionDays * DAY_MS);
  const old = (
    await ctx.db.query(
      `SELECT b.id, b.object_key FROM backups b
        WHERE b.created_at < $1
          AND EXISTS (SELECT 1 FROM backups n WHERE n.instance_id=b.instance_id AND n.created_at > b.created_at)  -- zawsze zostaje najnowsza
        ORDER BY b.created_at`,
      [cutoff],
    )
  ).rows;
  for (const b of old) {
    await ctx.storage.delete(b.object_key);
    await ctx.db.query('DELETE FROM backups WHERE id=$1', [b.id]);
  }
  return old.length;
}

/** Test restore: odszyfruj, zweryfikuj sha256, odtwórz na CZYSTEJ instancji (targetUri) – nigdy na produkcyjnym Mongo. */
export async function restoreTest(ctx: Ctx, dumper: TenantDumper, backupId: string, targetUri: string) {
  const b = (await ctx.db.query('SELECT b.*, i.mongo_db FROM backups b JOIN instances i ON i.id=b.instance_id WHERE b.id=$1', [backupId])).rows[0];
  if (!b) throw new Error('no such backup');
  if (targetUri === ctx.config.mongoAdminUri) throw new Error('refusing to restore into the production Mongo');
  const enc = await ctx.storage.get(b.object_key);
  const plain = await decryptBackup(enc, ctx.config.backupPassphrase);
  if (sha256(plain) !== b.sha256) throw new Error('checksum mismatch – backup is corrupted or key is wrong');
  await dumper.restore({ targetUri, db: b.mongo_db, data: plain });
  await ctx.db.query('UPDATE backups SET restore_tested_at=$2 WHERE id=$1', [backupId, ctx.clock.now()]);
  return { ok: true as const, bytes: plain.length };
}

/** Produkcyjny dumper: mongodump --archive --gzip (hasło przez stdin-config nie jest wspierane => przez URI w env, nie w argv). */
export class MongodumpDumper implements TenantDumper {
  constructor(private host: string) {}
  private run(cmd: string, args: string[], input?: Buffer, env: Record<string, string> = {}): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { env: { PATH: process.env.PATH, ...env } });
      const out: Buffer[] = [];
      const err: Buffer[] = [];
      p.stdout.on('data', (d) => out.push(d));
      p.stderr.on('data', (d) => err.push(d));
      p.on('error', reject);
      p.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited ${c}: ${Buffer.concat(err).toString().slice(-300)}`))));
      if (input) p.stdin.end(input);
      else p.stdin.end();
    });
  }
  dump(i: { db: string; user: string; password: string }) {
    // mongodump czyta URI z --config (plik) albo --uri; używamy --uri z hasłem w env GH_URI przez `sh -c`, by nie trafiło do argv
    const uri = `mongodb://${encodeURIComponent(i.user)}:${encodeURIComponent(i.password)}@${this.host}/${i.db}?authSource=${i.db}`;
    return this.run('sh', ['-c', 'exec mongodump --uri "$GH_URI" --archive --gzip --quiet'], undefined, { GH_URI: uri });
  }
  async restore(i: { targetUri: string; db: string; data: Buffer }) {
    await this.run('sh', ['-c', 'exec mongorestore --uri "$GH_URI" --archive --gzip --drop --quiet'], i.data, { GH_URI: i.targetUri });
  }
}
