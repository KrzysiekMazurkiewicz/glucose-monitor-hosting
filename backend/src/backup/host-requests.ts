import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Ctx } from '../ctx.js';
import { audit } from '../services/audit.js';
import { ProblemError } from '../services/errors.js';
import {
  BACKUP_ID_RE,
  googleDriveNotConfigured,
  isHostBackupStale,
  isIsoUtc,
  keepsHostBackup,
  publicStorage,
  readHostManifest,
  toPublicBackup,
  type HostBackupManifest,
  type HostBackupPending,
} from './host-manifest.js';
import { z } from 'zod';

export const RUN_COOLDOWN_MS = 5 * 60 * 1000;
const REQUEST_MAX_BYTES = 64 * 1024;
const NAME_RE = /^(?:run-now|delete-[A-Za-z0-9_-]{1,64})\.json$/;

export function hostBackupConfigured(ctx: Ctx): boolean {
  return Boolean(ctx.config.hostBackup.manifestPath && ctx.config.hostBackup.requestsDir);
}

function notConfigured(): never {
  throw new ProblemError(503, 'backup_not_configured', 'Host backup panel is not configured');
}

function requestsUnavailable(): never {
  throw new ProblemError(503, 'backup_not_configured', 'Backup requests directory is not available');
}

function badRequestFile(): never {
  throw new ProblemError(500, 'internal_error', 'Backup request file is unreadable');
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

const requestSchema = z.object({
  type: z.enum(['run_now', 'delete']),
  backup_id: z.union([z.string().regex(BACKUP_ID_RE), z.null()]),
  requested_at: z.string().refine(isIsoUtc),
}).strict();

type RequestBody = z.infer<typeof requestSchema>;

async function readRequestFile(dest: string): Promise<RequestBody | null> {
  let st;
  try {
    st = await lstat(dest);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw badRequestFile();
  }
  // Symlink zastępujemy (rename), zamiast czytać cel poza katalogiem zleceń.
  if (st.isSymbolicLink()) return null;
  if (!st.isFile() || st.size > REQUEST_MAX_BYTES) throw badRequestFile();
  let raw: string;
  try {
    const fh = await open(dest, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      raw = await fh.readFile({ encoding: 'utf8' });
    } finally {
      await fh.close();
    }
  } catch {
    throw badRequestFile();
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw badRequestFile();
  }
  const parsed = requestSchema.safeParse(data);
  if (!parsed.success) throw badRequestFile();
  return parsed.data;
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

async function loadManifest(ctx: Ctx): Promise<HostBackupManifest> {
  const path = ctx.config.hostBackup.manifestPath;
  if (!path) notConfigured();
  return readHostManifest(path);
}

function latestRunAt(m: HostBackupManifest): number | null {
  let max: number | null = null;
  for (const p of m.pending_requests) {
    if (p.type !== 'run_now') continue;
    const t = Date.parse(p.requested_at);
    if (!Number.isFinite(t)) continue;
    if (max === null || t > max) max = t;
  }
  return max;
}

export async function listHostBackups(ctx: Ctx) {
  if (!hostBackupConfigured(ctx)) notConfigured();
  const m = await loadManifest(ctx);
  const now = ctx.clock.now();
  const driveExpectedMissing = googleDriveNotConfigured(m);
  const backups = m.backups.map((b) => toPublicBackup(b, driveExpectedMissing)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const pending_requests: HostBackupPending[] = m.pending_requests.map((p) => ({
    type: p.type,
    backup_id: p.backup_id,
    requested_at: p.requested_at,
  }));
  const storage = publicStorage(m);
  return {
    configured: true as const,
    updated_at: m.updated_at,
    stale: isHostBackupStale(m, now),
    last_restore_test: { at: m.last_restore_test.at, ok: m.last_restore_test.ok, detail: m.last_restore_test.detail },
    backups,
    pending_requests,
    ...(storage ? { storage } : {}),
  };
}

export async function requestHostBackupRun(ctx: Ctx, adminId: string): Promise<{ requested_at: string }> {
  if (!hostBackupConfigured(ctx)) notConfigured();
  const dir = await ensureRequestsDir(ctx);
  const dest = safeRequestPath(dir, 'run-now.json');
  const existing = await readRequestFile(dest);
  if (existing) {
    if (existing.type !== 'run_now' || existing.backup_id !== null) badRequestFile();
    return { requested_at: existing.requested_at };
  }
  const manifest = await loadManifest(ctx);
  const now = ctx.clock.now();
  const last = latestRunAt(manifest);
  if (last !== null && now.getTime() - last < RUN_COOLDOWN_MS) {
    const retryAfterSeconds = Math.max(1, Math.ceil((RUN_COOLDOWN_MS - (now.getTime() - last)) / 1000));
    throw new ProblemError(429, 'backup_run_too_soon', 'A backup run was requested less than 5 minutes ago', { retryAfterSeconds });
  }
  const requested_at = now.toISOString();
  await atomicWriteNewFile(dest, JSON.stringify({ type: 'run_now', backup_id: null, requested_at }));
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.backup.run_requested', entityType: 'backup_request', entityId: 'run_now',
    meta: { requestedAt: requested_at },
  });
  return { requested_at };
}

export async function requestHostBackupDelete(ctx: Ctx, adminId: string, rawId: string): Promise<{ requested_at: string }> {
  if (!hostBackupConfigured(ctx)) notConfigured();
  if (typeof rawId !== 'string' || !BACKUP_ID_RE.test(rawId)) throw new ProblemError(404, 'backup_not_found', 'Backup not found');
  const dir = await ensureRequestsDir(ctx);
  const dest = safeRequestPath(dir, `delete-${rawId}.json`);
  const manifest = await loadManifest(ctx);
  const matches = manifest.backups.filter((b) => b.id === rawId);
  if (matches.length === 0) throw new ProblemError(404, 'backup_not_found', 'Backup not found');
  const existing = await readRequestFile(dest);
  if (existing) {
    if (existing.type !== 'delete' || existing.backup_id !== rawId) badRequestFile();
    return { requested_at: existing.requested_at };
  }
  const kept = manifest.backups.filter(keepsHostBackup);
  if (matches.some(keepsHostBackup) && kept.length <= 1) {
    throw new ProblemError(409, 'last_ok_backup', 'Refusing to delete the only successful backup');
  }
  const now = ctx.clock.now();
  const requested_at = now.toISOString();
  await atomicWriteNewFile(dest, JSON.stringify({ type: 'delete', backup_id: rawId, requested_at }));
  await audit(ctx.db, now, {
    actorType: 'admin', actorId: adminId, action: 'admin.backup.delete_requested', entityType: 'host_backup', entityId: rawId,
    meta: { requestedAt: requested_at },
  });
  return { requested_at };
}
