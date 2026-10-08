import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Ctx } from '../ctx.js';
import { DAY_MS } from '../domain/time.js';
import { audit } from '../services/audit.js';
import { decryptBackup, encryptBackupFile, sha256, sha256File } from './crypto.js';

/** Źródło danych tenanta: produkcja = mongodump/mongorestore, test = fake. */
export interface TenantDumper {
  /** Zrzut bazy do pliku `out` (nie do pamięci procesu – AUD-120). */
  dumpToFile(i: { db: string; user: string; password: string }, out: string): Promise<void>;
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
 * Dump idzie przez pliki, nie przez pamięć (działa w procesie alarmów z mem_limit, AUD-120): mongodump → plik w katalogu z mkdtemp
 * (0700, w os.tmpdir(), czyli TMPDIR) → openssl plik → plik → magazyn z pliku; sha256 jawnego dumpu liczony strumieniem z pliku.
 * Na dysku naraz najwyżej jedna instancja (jawny + zaszyfrowany); katalog znika po każdej instancji, także po błędzie.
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
      const dir = await mkdtemp(join(tmpdir(), 'gh-backup-')); // mkdtemp: tryb 0700
      try {
        const plain = join(dir, 'dump.archive');
        const enc = join(dir, 'dump.archive.enc');
        await dumper.dumpToFile({ db: i.mongo_db, user: i.mongo_user, password: pass }, plain);
        const digest = await sha256File(plain);
        await encryptBackupFile(plain, enc, ctx.config.backupPassphrase);
        const { size } = await stat(enc);
        const key = backupKey(i.id, now);
        await ctx.storage.putFile(key, enc);
        await ctx.db.query(
          `INSERT INTO backups(instance_id, account_id, object_key, size_bytes, sha256, created_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (object_key) DO NOTHING`,
          [i.id, i.account_id, key, size, digest, now],
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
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

/**
 * Test restore: odszyfruj, zweryfikuj sha256, odtwórz na CZYSTEJ instancji (targetUri) – nigdy na produkcyjnym Mongo.
 * Zostaje na Bufferze (cała kopia w pamięci): woła go tylko ręczny skrypt `scripts/restore-test.ts` w osobnym procesie, nie orchestrator.
 */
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

/**
 * `sh -c`: $1 to plik konfiguracyjny, dalej nazwa narzędzia i jego argumenty.
 * Hasło jest już w pliku. trap kasuje go przy wyjściu (także po błędzie narzędzia).
 */
const MONGO_TOOL_SH = `
set -eu
cfg=$1
trap 'rm -f "$cfg"' EXIT
chmod 600 "$cfg"
shift
tool=$1
shift
"$tool" --config="$cfg" "$@"
`.trim();

/** Produkcyjny dumper: mongodump/mongorestore --archive --gzip. URI z hasłem jest w pliku --config (tryb 0600), usuwany w trap. */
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
  private withConfig(uri: string, bin: string, args: string[], input?: Buffer): Promise<Buffer> {
    const dir = mkdtempSync(join(tmpdir(), 'gh-mongo-'));
    const cfg = join(dir, 'mongo.yml');
    try {
      writeFileSync(cfg, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 });
      chmodSync(cfg, 0o600);
    } catch (e) {
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return this.run('sh', ['-c', MONGO_TOOL_SH, 'mongo', cfg, bin, ...args], input).finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
  }
  /** `--archive=<plik>`: mongodump pisze archiwum prosto do pliku, stdout zostaje pusty (nic nie zbiera się w pamięci). */
  async dumpToFile(i: { db: string; user: string; password: string }, out: string) {
    const uri = `mongodb://${encodeURIComponent(i.user)}:${encodeURIComponent(i.password)}@${this.host}/${i.db}?authSource=${i.db}`;
    await this.withConfig(uri, 'mongodump', [`--archive=${out}`, '--gzip', '--quiet']);
  }
  async restore(i: { targetUri: string; db: string; data: Buffer }) {
    await this.withConfig(i.targetUri, 'mongorestore', ['--archive', '--gzip', '--drop', '--quiet'], i.data);
  }
}
