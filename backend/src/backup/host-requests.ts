import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { audit } from '../services/audit.js';
import { ProblemError } from '../services/errors.js';
import {
  BACKUP_ID_RE,
  assessDisasterRecovery,
  isHostBackupStale,
  keepsHostBackup,
  legacyOffsite,
  mapBackup,
  mapComponents,
  mapDrills,
  mapLastRequest,
  mapLastRun,
  mapOffsite,
  mapRestore,
  mapStorage,
  offsiteNotConfigured,
  readHostManifest,
  type DiskManifest,
  type PanelPending,
} from './host-manifest.js';
import { assessHostAlerts } from './host-attention.js';

export const RUN_COOLDOWN_MS = 5 * 60 * 1000;
const NAME_RE = /^(?:run-now|delete-[A-Za-z0-9_-]{1,64})\.json$/;
const DELETE_NAME = /^delete-([A-Za-z0-9_-]{1,64})\.json$/;

export function hostBackupConfigured(ctx: Ctx): boolean {
  return Boolean(ctx.config.hostBackup.manifestPath && ctx.config.hostBackup.requestsDir);
}

function notConfigured(): never {
  throw new ProblemError(503, 'backup_not_configured', 'Host backup panel is not configured');
}

function requestsUnavailable(): never {
  throw new ProblemError(503, 'backup_not_configured', 'Backup requests directory is not available');
}

/** Nazwa zlecenia jest allowlistą; surowe id z URL nigdy nie wchodzi do ścieżki bez tego sprawdzenia. */
export function safeRequestPath(dir: string, name: string): string {
  if (!NAME_RE.test(name) || name !== basename(name)) throw new ProblemError(500, 'internal_error', 'Backup request name was rejected');
  const root = resolve(dir);
  const dest = resolve(root, name);
  const rel = relative(root, dest);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.includes(sep)) {
    throw new ProblemError(500, 'internal_error', 'Backup request name was rejected');
  }
  return dest;
}

export async function atomicWriteNewFile(dest: string, body: string): Promise<void> {
  const dir = dirname(dest);
  const base = basename(dest);
  const tmp = join(dir, `.${base}.${randomBytes(8).toString('hex')}.tmp`);
  const fh = await open(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  try {
    await fh.writeFile(body);
    await fh.chmod(0o600);
    await fh.datasync();
  } catch (e) {
    await fh.close().catch(() => {});
    await rm(tmp, { force: true });
    throw e;
  }
  await fh.close();
  try {
    await rename(tmp, dest);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

async function ensureRequestsDir(ctx: Ctx): Promise<string> {
  const dir = ctx.config.hostBackup.requestsDir;
  if (!dir || !ctx.config.hostBackup.manifestPath) notConfigured();
  try {
    const st = await stat(dir);
    if (!st.isDirectory()) requestsUnavailable();
  } catch {
    requestsUnavailable();
  }
  return dir!;
}

async function loadManifest(ctx: Ctx): Promise<DiskManifest> {
  const path = ctx.config.hostBackup.manifestPath;
  if (!path) notConfigured();
  return readHostManifest(path);
}

/** Zwykły plik (nie symlink). QNAP symlink odrzuca; API też go nie traktuje jako zlecenia. */
async function regularFile(path: string): Promise<{ mtimeMs: number } | null> {
  try {
    const st = await lstat(path);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return { mtimeMs: st.mtimeMs };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** Stan „oczekuje” = plik leży. Treści nie czytamy (QNAP ją ignoruje i kasuje plik przy odczycie). */
export async function pendingFromDir(dir: string): Promise<PanelPending[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: PanelPending[] = [];
  for (const name of names) {
    const del = DELETE_NAME.exec(name);
    if (name !== 'run-now.json' && !del) continue;
    const file = await regularFile(join(dir, name));
    if (!file) continue;
    out.push({
      type: name === 'run-now.json' ? 'run_now' : 'delete',
      backup_id: del ? del[1]! : null,
      requested_at: new Date(file.mtimeMs).toISOString(),
    });
  }
  out.sort((a, b) => a.type === b.type ? (a.backup_id ?? '').localeCompare(b.backup_id ?? '') : a.type === 'run_now' ? -1 : 1);
  return out;
}

function latestRunMs(m: DiskManifest, runFileMs: number | null): number | null {
  const times: number[] = [];
  if (runFileMs != null) times.push(runFileMs);
  if (m.last_request?.type === 'run_now') {
    const t = Date.parse(m.last_request.time_utc ?? '');
    if (Number.isFinite(t)) times.push(t);
  }
  const started = Date.parse(m.last_run?.started_utc ?? '');
  if (Number.isFinite(started)) times.push(started);
  return times.length ? Math.max(...times) : null;
}

export async function listHostBackups(ctx: Ctx) {
  if (!hostBackupConfigured(ctx)) notConfigured();
  const m = await loadManifest(ctx);
  const dir = await ensureRequestsDir(ctx);
  const now = ctx.clock.now();
  const offsiteExpectedMissing = offsiteNotConfigured(m);
  const backups = m.backups.map((b) => mapBackup(b, offsiteExpectedMissing)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const components = mapComponents(m.components);
  // a manifest from an older container has no `offsite` object: the panel still names its store from the legacy `google_drive` key
  const offsite = mapOffsite(m.offsite) ?? legacyOffsite(m);
  const lastRestoreTest = mapRestore(m.last_restore_test, mapDrills(m.drills));
  return {
    configured: true as const,
    updated_at: m.generated_at ?? null,
    stale: isHostBackupStale(m, now),
    last_restore_test: lastRestoreTest,
    backups,
    pending_requests: await pendingFromDir(dir),
    last_run: mapLastRun(m.last_run),
    last_request: mapLastRequest(m.last_request),
    storage: mapStorage(m.storage),
    components,
    disasterRecovery: assessDisasterRecovery(components, now, { restore: lastRestoreTest, offsite }),
    offsite,
    alerts: assessHostAlerts(m, now),
  };
}

export async function requestHostBackupRun(ctx: Ctx, adminId: string): Promise<{ requested_at: string }> {
  if (!hostBackupConfigured(ctx)) notConfigured();
  const dir = await ensureRequestsDir(ctx);
  const dest = safeRequestPath(dir, 'run-now.json');
  const existing = await regularFile(dest);
  if (existing) return { requested_at: new Date(existing.mtimeMs).toISOString() };
  const manifest = await loadManifest(ctx);
  const now = ctx.clock.now();
  if (manifest.last_run?.status === 'running') {
    throw new ProblemError(429, 'backup_run_too_soon', 'A backup run is already in progress', { retryAfterSeconds: Math.ceil(RUN_COOLDOWN_MS / 1000) });
  }
  const last = latestRunMs(manifest, null);
  if (last !== null && now.getTime() - last < RUN_COOLDOWN_MS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((RUN_COOLDOWN_MS - (now.getTime() - last)) / 1000));
    throw new ProblemError(429, 'backup_run_too_soon', 'A backup run was requested less than 5 minutes ago', { retryAfterSeconds });
  }
  const requested_at = now.toISOString();
  await atomicWriteNewFile(dest, JSON.stringify({ type: 'run_now', backup_id: null, requested_at }));
  await utimes(dest, now, now);
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.backup.run_requested', entityType: 'backup_request', entityId: 'run_now',
    meta: { requestedAt: requested_at },
  });
  return { requested_at };
}

/** Szereguje nakładające się DELETE: inaczej dwa żądania widzą ten sam manifest i oba zapiszą plik. */
const DELETE_LOCK = 'host-backup:delete';

/** Tylko testy: pauza wewnątrz blokady, po odczycie zleceń, a przed zapisem pliku. */
let beforeDeleteWrite: (() => Promise<void>) | undefined;
export function setHostBackupDeletePauseForTests(fn: (() => Promise<void>) | undefined): void {
  beforeDeleteWrite = fn;
}

async function withDeleteLock<T>(ctx: Ctx, fn: () => Promise<T>): Promise<T> {
  const client = await ctx.db.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [DELETE_LOCK]);
    try {
      return await fn();
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [DELETE_LOCK]);
    }
  } finally {
    client.release();
  }
}

export async function requestHostBackupDelete(ctx: Ctx, adminId: string, rawId: string): Promise<{ requested_at: string }> {
  if (!hostBackupConfigured(ctx)) notConfigured();
  if (typeof rawId !== 'string' || !BACKUP_ID_RE.test(rawId)) throw new ProblemError(404, 'backup_not_found', 'Backup not found');
  return withDeleteLock(ctx, () => requestHostBackupDeleteLocked(ctx, adminId, rawId));
}

async function requestHostBackupDeleteLocked(ctx: Ctx, adminId: string, rawId: string): Promise<{ requested_at: string }> {
  const dir = await ensureRequestsDir(ctx);
  const dest = safeRequestPath(dir, `delete-${rawId}.json`);
  const manifest = await loadManifest(ctx);
  const offsiteExpectedMissing = offsiteNotConfigured(manifest);
  const mapped = manifest.backups.filter((b) => b.id === rawId).map((b) => mapBackup(b, offsiteExpectedMissing));
  if (mapped.length === 0) throw new ProblemError(404, 'backup_not_found', 'Backup not found');
  const existing = await regularFile(dest);
  if (existing) return { requested_at: new Date(existing.mtimeMs).toISOString() };
  // zlecenia usunięcia czekające w katalogu: manifest jeszcze ich nie odzwierciedla, a QNAP je wykona
  const pendingDelete = new Set((await pendingFromDir(dir)).flatMap((p) => (p.type === 'delete' && p.backup_id ? [p.backup_id] : [])));
  if (beforeDeleteWrite) await beforeDeleteWrite();
  const kept = manifest.backups.map((b) => mapBackup(b, offsiteExpectedMissing)).filter((b) => keepsHostBackup(b) && !pendingDelete.has(b.id));
  if (mapped.some(keepsHostBackup) && kept.length <= 1) {
    throw new ProblemError(409, 'last_ok_backup', 'Refusing to delete the only successful backup');
  }
  const now = ctx.clock.now();
  const requested_at = now.toISOString();
  await atomicWriteNewFile(dest, JSON.stringify({ type: 'delete', backup_id: rawId, requested_at }));
  await utimes(dest, now, now);
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.backup.delete_requested', entityType: 'host_backup', entityId: rawId,
    meta: { requestedAt: requested_at },
  });
  return { requested_at };
}
