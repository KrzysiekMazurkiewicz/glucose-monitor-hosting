import { existsSync, readFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Ajv, type ValidateFunction } from 'ajv';
import { parse } from 'yaml';
import { ProblemError } from '../services/errors.js';

/** Świeżość kopii: starsze niż 26 h (równo 26 h jeszcze nie jest stale). */
export const STALE_AFTER_MS = 26 * 60 * 60 * 1000;
export const ERROR_MAX_CHARS = 200;
export const BACKUP_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MANIFEST_MAX_BYTES = 2 * 1024 * 1024;
const ISO_UTC = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/;

export type HostBackupTargetStatus = 'ok' | 'error' | 'missing' | 'unverified';

export interface HostBackupTarget {
  name: 'external_disk' | 'google_drive';
  status: HostBackupTargetStatus;
  error: string | null;
}

export interface HostBackup {
  id: string;
  created_at: string;
  kind: 'daily' | 'weekly' | 'monthly';
  size_bytes: number;
  sha256: string;
  status: 'ok' | 'partial' | 'error';
  error: string | null;
  targets: HostBackupTarget[];
}

export interface HostBackupPending {
  type: 'run_now' | 'delete';
  backup_id: string | null;
  requested_at: string;
}

export interface HostRestoreTest {
  at: string | null;
  ok: boolean | null;
  detail: string | null;
}

export interface HostBackupManifest {
  updated_at: string;
  last_restore_test: HostRestoreTest;
  backups: HostBackup[];
  pending_requests: HostBackupPending[];
  /** Pole skryptu QNAP. `google_drive: 'not_configured'` = brak celu nie jest błędem. */
  storage?: { google_drive?: unknown; external_disk?: unknown };
}

/** Kalendarzowo poprawny znacznik ISO-8601 w UTC z sufiksem Z (bez offsetu). */
export function isIsoUtc(s: string): boolean {
  const m = ISO_UTC.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const h = Number(m[4]);
  const mi = Number(m[5]);
  const se = Number(m[6]);
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || se > 59) return false;
  const frac = m[7] ?? '';
  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, se, ms));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d
    && dt.getUTCHours() === h && dt.getUTCMinutes() === mi && dt.getUTCSeconds() === se;
}

/** `storage.google_drive === not_configured` (kontrakt QNAP). Inne kształty pola nie wywracają manifestu. */
export function googleDriveNotConfigured(m: { storage?: unknown }): boolean {
  const storage = m.storage;
  if (!storage || typeof storage !== 'object') return false;
  return (storage as { google_drive?: unknown }).google_drive === 'not_configured';
}

const STORAGE_TOKEN = /^[a-z0-9_]{1,40}$/;

/** Do odpowiedzi HTTP tylko krótkie tokeny stanu, nigdy treść błędu ze skryptu. */
export function publicStorage(m: { storage?: unknown }): { external_disk?: string; google_drive?: string } | undefined {
  const storage = m.storage;
  if (!storage || typeof storage !== 'object') return undefined;
  const raw = storage as { external_disk?: unknown; google_drive?: unknown };
  const out: { external_disk?: string; google_drive?: string } = {};
  if (typeof raw.external_disk === 'string' && STORAGE_TOKEN.test(raw.external_disk)) out.external_disk = raw.external_disk;
  if (typeof raw.google_drive === 'string' && STORAGE_TOKEN.test(raw.google_drive)) out.google_drive = raw.google_drive;
  return out.external_disk || out.google_drive ? out : undefined;
}

/**
 * `stale`, gdy manifest jest starszy niż 26 h albo nie ma backupu `ok`/`partial` z tego okna
 * z celem `ok`. Liczą się wyłącznie cele `ok`. `unverified` oraz `missing` przy
 * `storage.google_drive=not_configured` nie są sukcesem i nie są błędem.
 */
export function isHostBackupStale(m: HostBackupManifest, now: Date): boolean {
  const nowMs = now.getTime();
  if (nowMs - Date.parse(m.updated_at) > STALE_AFTER_MS) return true;
  const fresh = m.backups.some((b) =>
    (b.status === 'ok' || b.status === 'partial')
    && nowMs - Date.parse(b.created_at) <= STALE_AFTER_MS
    && b.targets.some((t) => t.status === 'ok'),
  );
  return !fresh;
}

/** Kopia, której nie wolno skasować, gdy jest ostatnia: status `ok` albo `partial` z celem `ok`. */
export function keepsHostBackup(b: HostBackup): boolean {
  if (b.status === 'ok') return true;
  return b.status === 'partial' && b.targets.some((t) => t.status === 'ok');
}

/** Skrócenie do 200 znaków (punkty kodu), bez dopisywania treści. */
export function clipError(s: string | null): string | null {
  if (s === null) return null;
  const chars = Array.from(s);
  return chars.length <= ERROR_MAX_CHARS ? s : chars.slice(0, ERROR_MAX_CHARS).join('');
}

export function toPublicBackup(b: HostBackup, googleDriveExpectedMissing: boolean): HostBackup {
  return {
    id: b.id,
    created_at: b.created_at,
    kind: b.kind,
    size_bytes: b.size_bytes,
    sha256: b.sha256,
    status: b.status,
    error: clipError(b.error),
    targets: b.targets.map((t) => {
      const expected = googleDriveExpectedMissing && t.name === 'google_drive' && t.status === 'missing';
      return {
        name: t.name,
        status: expected ? 'unverified' as const : t.status,
        error: expected ? null : clipError(t.error),
      };
    }),
  };
}

const SCHEMA_BASE = 'https://glucohost.example/schemas/';

function locateOpenApi(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, '../../openapi.yaml'), join(here, '../../../openapi.yaml'), join(process.cwd(), 'openapi.yaml')]) {
    if (existsSync(p)) return p;
  }
  return '';
}

function rewriteRefs(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(rewriteRefs);
  if (!node || typeof node !== 'object') return node;
  const o = node as Record<string, unknown>;
  if (typeof o.$ref === 'string') {
    const m = /^#\/components\/schemas\/(HostBackup[A-Za-z0-9]*)$/.exec(o.$ref);
    if (!m) throw new Error('schema');
    return { $ref: SCHEMA_BASE + m[1] };
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = rewriteRefs(v);
  return out;
}

let manifestValidate: ValidateFunction | undefined;
let panelValidate: ValidateFunction | undefined;

function validators(): { manifest: ValidateFunction; panel: ValidateFunction } {
  if (manifestValidate && panelValidate) return { manifest: manifestValidate, panel: panelValidate };
  const path = locateOpenApi();
  if (!path) throw new ProblemError(500, 'internal_error', 'Backup manifest schema is unavailable');
  let spec: { components?: { schemas?: Record<string, unknown> } };
  try {
    spec = parse(readFileSync(path, 'utf8')) as typeof spec;
  } catch {
    throw new ProblemError(500, 'internal_error', 'Backup manifest schema is unavailable');
  }
  const schemas = spec.components?.schemas ?? {};
  const ajv = new Ajv({ strict: false, allErrors: false, validateSchema: false, allowUnionTypes: true });
  ajv.addFormat('date-time', { type: 'string', validate: isIsoUtc });
  try {
    for (const [name, schema] of Object.entries(schemas)) {
      if (!name.startsWith('HostBackup')) continue;
      ajv.addSchema({ ...(rewriteRefs(schema) as object), $id: SCHEMA_BASE + name });
    }
    const manifest = ajv.compile({ $ref: SCHEMA_BASE + 'HostBackupManifest' });
    const panel = ajv.compile({ $ref: SCHEMA_BASE + 'HostBackupPanel' });
    manifestValidate = manifest;
    panelValidate = panel;
    return { manifest, panel };
  } catch {
    manifestValidate = undefined;
    panelValidate = undefined;
    throw new ProblemError(500, 'internal_error', 'Backup manifest schema is unavailable');
  }
}

export function hostBackupManifestAccepts(data: unknown): data is HostBackupManifest {
  return validators().manifest(data) === true;
}

export function hostBackupPanelAccepts(data: unknown): boolean {
  return validators().panel(data) === true;
}

const INVALID = () => new ProblemError(502, 'backup_manifest_invalid', 'Backup manifest is missing or unreadable');

/** Czyta i waliduje manifest Ajv-em według schematu z openapi.yaml. Błąd nie zawiera treści pliku. */
export async function readHostManifest(path: string): Promise<HostBackupManifest> {
  let fh;
  try {
    fh = await open(path, 'r');
  } catch {
    throw INVALID();
  }
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.size > MANIFEST_MAX_BYTES) throw INVALID();
    const buf = await fh.readFile();
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch {
      throw INVALID();
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw INVALID();
    }
    if (!hostBackupManifestAccepts(data)) throw INVALID();
    return data;
  } finally {
    await fh.close();
  }
}
