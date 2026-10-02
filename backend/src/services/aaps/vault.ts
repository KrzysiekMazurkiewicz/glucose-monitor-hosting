/*
 * Vault: katalog z plikami APK i zleceniami dla hosta budowania. Ścieżki budujemy WYŁĄCZNIE z UUID sprawdzonych regexem; przed odczytem/zapisem
 * sprawdzamy realpath (symlink wskazujący poza vault nie przejdzie). Zapisy przez plik tymczasowy + rename (host nigdy nie widzi pół pliku).
 *
 *   <root>/jobs/<build>.json      zlecenie {build_id, account_id, tag, repo} (BEZ haseł)
 *   <root>/jobs/<build>.status    pisze host: pierwsza linia `<queued|building|signing|done|failed> [kod]` (75 = za mało RAM → ponów)
 *   <root>/jobs/<build>.cancel    prosi hosta o przerwanie
 *   <root>/apk/<account>/<build>/ unsigned.apk, build-info.txt, build.log (host) → po podpisie app.apk + app.apk.sha256 (API)
 *   <root>/work/<build>/          katalog roboczy hosta (kasowany po buildzie)
 */
import { randomBytes } from 'node:crypto';
import { createReadStream, type ReadStream } from 'node:fs';
import { mkdir, readFile, realpath, rename, rm, stat, statfs, writeFile, readdir, lstat } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const TAG_RE = /^\d+\.\d+\.\d+(\.\d+)?([-.][0-9A-Za-z.]+)?$/;

export class VaultError extends Error {}

export interface JobSpec { build_id: string; account_id: string; tag: string; repo: string }
export type HostState = 'queued' | 'building' | 'signing' | 'done' | 'failed';
export interface HostStatus { state: HostState; code: number | null; raw: string }

export function assertUuid(v: string, what: string): string {
  if (!UUID_RE.test(v)) throw new VaultError(`invalid ${what}`);
  return v;
}

export class Vault {
  readonly root: string;
  constructor(root: string) { this.root = resolve(root); }

  jobPath(buildId: string, ext: 'json' | 'status' | 'cancel'): string { return join(this.root, 'jobs', `${assertUuid(buildId, 'build id')}.${ext}`); }
  buildDir(accountId: string, buildId: string): string { return join(this.root, 'apk', assertUuid(accountId, 'account id'), assertUuid(buildId, 'build id')); }
  workDir(buildId: string): string { return join(this.root, 'work', assertUuid(buildId, 'build id')); }
  relBuildDir(accountId: string, buildId: string): string { return `apk/${assertUuid(accountId, 'account id')}/${assertUuid(buildId, 'build id')}`; }
  relAccountDir(accountId: string): string { return `apk/${assertUuid(accountId, 'account id')}`; }

  async ensure(): Promise<void> {
    for (const d of ['jobs', 'apk', 'work']) await mkdir(join(this.root, d), { recursive: true, mode: 0o750 });
  }

  /** realpath ścieżki musi leżeć w realpath(root); brak pliku => null */
  async safeReal(p: string): Promise<string | null> {
    let rp: string;
    try { rp = await realpath(p); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
    const root = await realpath(this.root);
    if (rp !== root && !rp.startsWith(root + sep)) throw new VaultError('path escapes the vault');
    return rp;
  }

  async atomicWrite(path: string, data: string | Buffer, mode = 0o640): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o750 });
    const tmp = `${path}.tmp-${randomBytes(6).toString('hex')}`;
    await writeFile(tmp, data, { mode });
    await rename(tmp, path);
  }

  async writeJob(job: JobSpec): Promise<void> {
    assertUuid(job.account_id, 'account id');
    if (!TAG_RE.test(job.tag)) throw new VaultError('invalid tag');
    await this.atomicWrite(this.jobPath(job.build_id, 'json'), JSON.stringify(job));
  }
  async jobExists(buildId: string): Promise<boolean> { return (await this.safeReal(this.jobPath(buildId, 'json'))) !== null; }

  async readStatus(buildId: string): Promise<HostStatus | null> {
    const p = await this.safeReal(this.jobPath(buildId, 'status'));
    if (!p) return null;
    const first = ((await readFile(p, 'utf8')).split('\n')[0] ?? '').trim();
    const m = /^(queued|building|signing|done|failed)(?:\s+(-?\d+))?$/.exec(first);
    if (!m) return null; // niepełny/nieznany zapis traktujemy jak brak (host dopisze poprawny)
    return { state: m[1] as HostState, code: m[2] !== undefined ? Number(m[2]) : null, raw: first };
  }

  async requestCancel(buildId: string): Promise<void> { await this.atomicWrite(this.jobPath(buildId, 'cancel'), 'cancel\n'); }

  /** usuwa pliki zlecenia (json/status/cancel) */
  async removeJob(buildId: string): Promise<void> {
    for (const ext of ['json', 'status', 'cancel'] as const) await rm(this.jobPath(buildId, ext), { force: true });
  }

  async rmRel(rel: string): Promise<void> {
    if (!/^(apk\/[0-9a-f-]{36}(\/[0-9a-f-]{36})?|work\/[0-9a-f-]{36})$/.test(rel)) throw new VaultError('invalid relative path');
    const parts = rel.split('/');
    for (const part of parts.slice(1)) assertUuid(part, 'path component');
    const abs = join(this.root, rel);
    const real = await this.safeReal(abs).catch(() => { throw new VaultError('refusing to delete outside the vault'); });
    if (real === null) return;
    // nie podążamy za symlinkiem: usuwamy sam link, nie jego cel
    if ((await lstat(abs)).isSymbolicLink()) { await rm(abs, { force: true }); return; }
    await rm(real, { recursive: true, force: true });
  }
  async removeBuild(accountId: string, buildId: string): Promise<void> {
    await this.rmRel(this.relBuildDir(accountId, buildId));
    await this.rmRel(`work/${assertUuid(buildId, 'build id')}`);
  }

  async freeBytes(): Promise<number> {
    const s = await statfs(this.root);
    return Number(s.bavail) * Number(s.bsize);
  }

  /** otwiera app.apk do streamowania (po sprawdzeniu realpath i rozmiaru) */
  async openApk(accountId: string, buildId: string): Promise<{ stream: ReadStream; size: number } | null> {
    const p = await this.safeReal(join(this.buildDir(accountId, buildId), 'app.apk'));
    if (!p) return null;
    const st = await stat(p);
    if (!st.isFile()) return null;
    return { stream: createReadStream(p), size: st.size };
  }

  async listBuildDirs(): Promise<{ account: string; build: string; path: string; mtimeMs: number }[]> {
    const out: { account: string; build: string; path: string; mtimeMs: number }[] = [];
    const base = join(this.root, 'apk');
    for (const acc of await readdir(base).catch(() => [])) {
      if (!UUID_RE.test(acc)) continue;
      for (const b of await readdir(join(base, acc)).catch(() => [])) {
        if (!UUID_RE.test(b)) continue;
        const st = await lstat(join(base, acc, b)).catch(() => null);
        if (st) out.push({ account: acc, build: b, path: join(base, acc, b), mtimeMs: st.mtimeMs });
      }
    }
    return out;
  }
  async listNames(sub: 'jobs' | 'work'): Promise<{ name: string; mtimeMs: number }[]> {
    const out: { name: string; mtimeMs: number }[] = [];
    for (const n of await readdir(join(this.root, sub)).catch(() => [])) {
      const st = await lstat(join(this.root, sub, n)).catch(() => null);
      if (st) out.push({ name: n, mtimeMs: st.mtimeMs });
    }
    return out;
  }
  async rmAbs(abs: string): Promise<void> {
    const r = resolve(abs);
    if (!r.startsWith(this.root + sep)) throw new VaultError('refusing to delete outside the vault');
    await rm(r, { recursive: true, force: true });
  }
}
