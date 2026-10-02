/*
 * BuildRunner: most między dyspozytorem (orchestrator) a hostem budowania. API/orchestrator NIGDY nie dotyka dockera ani docker.sock –
 * wykonuje je proces hosta (QNAP) na podstawie plików w vaultcie (SpoolBuildRunner). Protokół: docs/AAPS-BUILDER.md.
 *
 * Klucz podpisu: host dochodzi do etapu podpisu, zapisuje `signing` i czeka na `<key_dir>/READY`. Dopiero wtedy API odszyfrowuje klucz
 * i zapisuje go do `<key_dir>` (0700, pliki 0600, tmpfs hosta): keystore.p12, alias, storepass, keypass, na końcu READY. Skrypt podpisu kasuje katalog (--wipe-key-dir).
 */
import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Vault, assertUuid, type HostStatus, type JobSpec } from './vault.js';

export interface KeyMaterial { p12: Buffer; alias: string; storePass: string; keyPass: string }

export interface BuildRunner {
  readonly kind: 'spool' | 'fake';
  /** czy można przyjmować zlecenia (vault zapisywalny itd.); false => 503 builder_unavailable przy tworzeniu zlecenia */
  available(): Promise<{ ok: boolean; reason?: string }>;
  submit(job: JobSpec): Promise<void>;
  hasJob(buildId: string): Promise<boolean>;
  /** status zgłoszony przez host; null = host jeszcze nie podjął zlecenia */
  poll(buildId: string): Promise<HostStatus | null>;
  cancel(buildId: string): Promise<void>;
  provideKey(buildId: string, key: KeyMaterial): Promise<void>;
  keyDirExists(buildId: string): Promise<boolean>;
  /** best effort: nadpisuje zerami i kasuje katalog klucza */
  wipeKeyDir(buildId: string): Promise<void>;
  /** kasuje pliki zlecenia, katalog roboczy i katalog klucza (nie rusza gotowego APK) */
  cleanup(buildId: string): Promise<void>;
  keyDirBase(): string;
}

export class SpoolBuildRunner implements BuildRunner {
  readonly kind: 'spool' | 'fake' = 'spool';
  private readonly keyBase: string;
  constructor(protected readonly vault: Vault, keyBase: string) { this.keyBase = resolve(keyBase); }

  keyDirBase(): string { return this.keyBase; }
  protected keyDir(buildId: string): string { return join(this.keyBase, assertUuid(buildId, 'build id')); }

  async available(): Promise<{ ok: boolean; reason?: string }> {
    try {
      await this.vault.ensure();
      const probe = join(this.vault.root, 'jobs', `.probe-${randomBytes(4).toString('hex')}`);
      await writeFile(probe, 'x');
      await rm(probe, { force: true });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: `vault not writable: ${(e as NodeJS.ErrnoException).code ?? 'error'}` };
    }
  }
  async submit(job: JobSpec): Promise<void> { await this.vault.ensure(); await this.vault.writeJob(job); }
  hasJob(buildId: string): Promise<boolean> { return this.vault.jobExists(buildId); }
  poll(buildId: string): Promise<HostStatus | null> { return this.vault.readStatus(buildId); }
  cancel(buildId: string): Promise<void> { return this.vault.requestCancel(buildId); }

  async provideKey(buildId: string, key: KeyMaterial): Promise<void> {
    const dir = this.keyDir(buildId);
    await mkdir(this.keyBase, { recursive: true, mode: 0o700 });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700);
    const put = (name: string, data: string | Buffer) => writeFile(join(dir, name), data, { mode: 0o600 });
    try {
      await put('keystore.p12', key.p12);
      await put('alias', key.alias);
      await put('storepass', key.storePass);
      await put('keypass', key.keyPass);
      await put('READY', '');
    } catch (e) {
      await this.wipeKeyDir(buildId);
      throw e;
    }
  }

  async keyDirExists(buildId: string): Promise<boolean> {
    try { await stat(this.keyDir(buildId)); return true; } catch { return false; }
  }

  async wipeKeyDir(buildId: string): Promise<void> {
    const dir = this.keyDir(buildId);
    try {
      for (const f of await readdir(dir)) {
        const p = join(dir, f);
        const st = await stat(p).catch(() => null);
        if (st?.isFile() && st.size > 0 && st.size < 1_000_000) await writeFile(p, Buffer.alloc(st.size)).catch(() => {});
      }
    } catch { /* katalogu nie ma */ }
    await rm(dir, { recursive: true, force: true });
  }

  async cleanup(buildId: string): Promise<void> {
    await this.vault.removeJob(buildId);
    await this.vault.rmRel(`work/${assertUuid(buildId, 'build id')}`);
    await this.wipeKeyDir(buildId);
  }

  /** do testów i narzędzi: odczyt pliku z katalogu klucza */
  async readKeyFile(buildId: string, name: string): Promise<string> { return readFile(join(this.keyDir(buildId), name), 'utf8'); }
}
