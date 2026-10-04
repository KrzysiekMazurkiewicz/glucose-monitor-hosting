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
const PATH_RE = /(?:[A-Za-z]:[\\/]|\/)[^\s"'<>]*/g;

export type DiskTargetStatus = 'ok' | 'missing' | 'error';
export type PanelTargetStatus = DiskTargetStatus | 'unverified';
export type BackupKind = 'daily' | 'weekly' | 'monthly' | 'manual' | 'unknown';

/** Kształt pliku ze skryptu QNAP (`refresh_manifest`). Nieznane pola zostają. */
export interface DiskManifest {
  backups: DiskBackup[];
  generated_at?: string | null;
  storage?: { external_disk?: 'ok' | 'error'; google_drive?: 'ok' | 'error' | 'not_configured' } | null;
  last_run?: DiskLastRun | null;
  last_restore_test?: DiskRestore | null;
  last_request?: DiskLastRequest | null;
  alarms?: unknown[];
  errors?: unknown[];
  components?: Record<string, DiskComponent> | null;
}

export interface DiskComponent {
  status?: string;
  last_ok_utc?: string | null;
  detail?: string | null;
}

export interface DiskBackup {
  id: string;
  sha256: string;
  time_utc: string;
  kind: BackupKind;
  tags?: unknown[];
  size_bytes?: number | null;
  targets: { external_disk?: DiskTargetStatus; google_drive?: DiskTargetStatus };
  error?: string | null;
}

export interface DiskLastRun {
  kind?: BackupKind;
  started_utc?: string | null;
  finished_utc?: string | null;
  duration_s?: number | null;
  status?: 'ok' | 'partial' | 'error' | 'running';
  stage?: string | null;
  error?: string | null;
}

export interface DiskLastRequest {
  type?: string;
  id?: string | null;
  status?: 'ok' | 'rejected' | 'error';
  message?: string | null;
  time_utc?: string | null;
}

export interface DiskRestore {
  status?: 'ok' | 'error';
  time_utc?: string | null;
  message?: string | null;
}

export interface PanelTarget {
  name: 'external_disk' | 'google_drive';
  status: PanelTargetStatus;
  error: string | null;
}

export interface PanelBackup {
  id: string;
  created_at: string;
  kind: BackupKind;
  size_bytes: number | null;
  sha256: string;
  status: 'ok' | 'partial' | 'error';
  error: string | null;
  targets: PanelTarget[];
}

export interface PanelPending {
  type: 'run_now' | 'delete';
  backup_id: string | null;
  requested_at: string;
}

export interface PanelRestore {
  at: string | null;
  ok: boolean | null;
  detail: string | null;
}

export interface PanelLastRun {
  kind: BackupKind | null;
  started_utc: string | null;
  finished_utc: string | null;
  status: 'ok' | 'partial' | 'error' | 'running' | null;
  error: string | null;
}

export interface PanelLastRequest {
  type: string | null;
  id: string | null;
  status: 'ok' | 'rejected' | 'error' | null;
  time_utc: string | null;
  message: string | null;
}

export interface PanelStorage {
  external_disk?: 'ok' | 'error';
  google_drive?: 'ok' | 'error' | 'not_configured';
}

export const COMPONENT_CODES = ['postgres', 'mongo', 'config', 'local_disk', 'google_drive', 'restore_test'] as const;
export type ComponentCode = (typeof COMPONENT_CODES)[number];
export type ComponentStatus = 'ok' | 'error' | 'disabled' | 'never_run' | 'unknown';

/** Test odtworzenia starszy niż 8 dni (równo 8 dni jeszcze jest świeży). */
export const RESTORE_TEST_MAX_AGE_MS = 8 * 24 * 60 * 60 * 1000;

export interface PanelComponent {
  code: ComponentCode;
  status: ComponentStatus;
  last_ok_utc: string | null;
  detail: string | null;
}

export interface DisasterGap {
  code: string;
  message: string;
}

export interface DisasterRecovery {
  ready: boolean;
  missing: DisasterGap[];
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

export function googleDriveNotConfigured(m: { storage?: unknown }): boolean {
  const storage = m.storage;
  if (!storage || typeof storage !== 'object') return false;
  return (storage as { google_drive?: unknown }).google_drive === 'not_configured';
}

/** Skrócenie do 200 znaków i wycięcie ścieżek plików. */
export function clipError(s: string | null): string | null {
  if (s === null) return null;
  const chars = Array.from(s);
  return chars.length <= ERROR_MAX_CHARS ? s : chars.slice(0, ERROR_MAX_CHARS).join('');
}

export function clipPublicText(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  return clipError(s.replace(PATH_RE, '[path]'));
}

function isoOrNull(s: unknown): string | null {
  return typeof s === 'string' && isIsoUtc(s) ? s : null;
}

/**
 * `stale`, gdy `generated_at` jest null albo starsze niż 26 h, albo żadna kopia z tego okna
 * nie ma celu `ok` (wartość w pliku, nie status policzony dla panelu).
 */
export function isHostBackupStale(m: DiskManifest, now: Date): boolean {
  if (m.generated_at == null) return true;
  const gen = Date.parse(m.generated_at);
  const nowMs = now.getTime();
  if (!Number.isFinite(gen) || nowMs - gen > STALE_AFTER_MS) return true;
  const fresh = m.backups.some((b) => {
    const at = Date.parse(b.time_utc);
    if (!Number.isFinite(at) || nowMs - at > STALE_AFTER_MS) return false;
    return Object.values(b.targets ?? {}).some((s) => s === 'ok');
  });
  return !fresh;
}

export function restoreTestFailed(m: DiskManifest): boolean {
  const r = m.last_restore_test;
  if (r == null) return false;
  return r.status !== 'ok';
}

export function mapRestore(raw: DiskRestore | null | undefined): PanelRestore {
  if (raw == null) return { at: null, ok: null, detail: null };
  return {
    at: isoOrNull(raw.time_utc),
    ok: raw.status === 'ok',
    detail: clipPublicText(raw.message),
  };
}

export function mapStorage(raw: DiskManifest['storage']): PanelStorage | null {
  if (raw == null || typeof raw !== 'object') return null;
  const out: PanelStorage = {};
  if (raw.external_disk === 'ok' || raw.external_disk === 'error') out.external_disk = raw.external_disk;
  if (raw.google_drive === 'ok' || raw.google_drive === 'error' || raw.google_drive === 'not_configured') out.google_drive = raw.google_drive;
  return out;
}

export function mapTargets(b: DiskBackup, driveExpectedMissing: boolean): PanelTarget[] {
  const out: PanelTarget[] = [];
  const order = ['external_disk', 'google_drive'] as const;
  for (const name of order) {
    const status = b.targets?.[name];
    if (status !== 'ok' && status !== 'missing' && status !== 'error') continue;
    if (driveExpectedMissing && name === 'google_drive' && status === 'missing') {
      out.push({ name, status: 'unverified', error: null });
    } else {
      out.push({ name, status, error: null });
    }
  }
  return out;
}

/** Wszystkie cele `ok` → ok; co najmniej jeden `ok` → partial; żaden `ok` → error. `unverified` nie jest ok ani błędem. */
export function backupStatus(targets: PanelTarget[]): 'ok' | 'partial' | 'error' {
  if (targets.length > 0 && targets.every((t) => t.status === 'ok')) return 'ok';
  if (targets.some((t) => t.status === 'ok')) return 'partial';
  return 'error';
}

export function mapBackup(b: DiskBackup, driveExpectedMissing: boolean): PanelBackup {
  const targets = mapTargets(b, driveExpectedMissing);
  const size = typeof b.size_bytes === 'number' && Number.isInteger(b.size_bytes) ? b.size_bytes : null;
  return {
    id: b.id,
    created_at: b.time_utc,
    kind: b.kind,
    size_bytes: size,
    sha256: b.sha256,
    status: backupStatus(targets),
    error: clipPublicText(b.error),
    targets,
  };
}

export function mapLastRun(raw: DiskLastRun | null | undefined): PanelLastRun | null {
  if (raw == null) return null;
  const kind = raw.kind === 'daily' || raw.kind === 'weekly' || raw.kind === 'monthly' || raw.kind === 'manual' || raw.kind === 'unknown' ? raw.kind : null;
  const status = raw.status === 'ok' || raw.status === 'partial' || raw.status === 'error' || raw.status === 'running' ? raw.status : null;
  return {
    kind,
    started_utc: isoOrNull(raw.started_utc),
    finished_utc: isoOrNull(raw.finished_utc),
    status,
    error: clipPublicText(raw.error),
  };
}

function componentStatus(s: unknown): ComponentStatus {
  if (s === 'ok' || s === 'error' || s === 'disabled' || s === 'never_run') return s;
  return 'unknown';
}

/** Brak `components` albo brak klucza → `unknown`. Nie zgadujemy `never_run`, gdy stary plik po prostu milczy. */
export function mapComponents(raw: unknown): PanelComponent[] {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return COMPONENT_CODES.map((code) => {
    const item = obj[code];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { code, status: 'unknown', last_ok_utc: null, detail: null };
    }
    const c = item as DiskComponent;
    return {
      code,
      status: componentStatus(c.status),
      last_ok_utc: isoOrNull(c.last_ok_utc),
      detail: clipPublicText(c.detail),
    };
  });
}

function olderThan(iso: string | null, now: Date, maxMs: number): boolean {
  if (iso == null) return true;
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return true;
  return now.getTime() - t > maxMs;
}

function gap(code: string, message: string): DisasterGap {
  return { code, message };
}

function dataGap(c: PanelComponent, failed: string, neverRun: string, unknown: string, disabled: string): DisasterGap | null {
  if (c.status === 'ok') return null;
  if (c.status === 'error') return gap(`${c.code}_failed`, failed);
  if (c.status === 'never_run') return gap(`${c.code}_never_run`, neverRun);
  if (c.status === 'disabled') return gap(`${c.code}_disabled`, disabled);
  return gap(`${c.code}_unknown`, unknown);
}

/**
 * Gotowość odtworzenia po utracie NAS-a. `local_disk` jest w `components`, ale nie wchodzi do `ready`:
 * dysk ginie razem z urządzeniem. Liczy się zrzut w ostatniej kopii, świeża kopia zewnętrzna i test odtworzenia.
 */
export function assessDisasterRecovery(components: PanelComponent[], now: Date): DisasterRecovery {
  const by = new Map(components.map((c) => [c.code, c]));
  const postgres = by.get('postgres');
  const mongo = by.get('mongo');
  const config = by.get('config');
  const drive = by.get('google_drive');
  const restore = by.get('restore_test');
  const missing: DisasterGap[] = [];
  const push = (g: DisasterGap | null) => { if (g) missing.push(g); };
  if (postgres) push(dataGap(postgres,
    'The latest backup did not include a usable Postgres dump.',
    'Postgres has not been backed up yet.',
    'Postgres backup status is missing from the manifest.',
    'Postgres backup is disabled.'));
  if (mongo) push(dataGap(mongo,
    'The latest backup did not include Mongo databases.',
    'Mongo has not been backed up yet.',
    'Mongo backup status is missing from the manifest.',
    'Mongo backup is disabled.'));
  if (config) push(dataGap(config,
    'The latest backup configuration is incomplete: a configuration file or a required .env key (encryption key, database passwords) is missing; see the config component detail.',
    'Configuration has not been backed up yet.',
    'Configuration backup status is missing from the manifest.',
    'Configuration backup is disabled.'));
  if (drive) {
    if (drive.status === 'disabled') push(gap('offsite_not_configured', 'Offsite copy is not configured (no rclone.conf).'));
    else if (drive.status === 'never_run') push(gap('offsite_never_run', 'Offsite copy has not run yet.'));
    else if (drive.status === 'error') push(gap('offsite_failed', 'The latest offsite copy failed.'));
    else if (drive.status !== 'ok') push(gap('offsite_unknown', 'Offsite copy status is missing from the manifest.'));
    else if (olderThan(drive.last_ok_utc, now, STALE_AFTER_MS)) push(gap('offsite_stale', 'The offsite copy is older than 26 hours.'));
  }
  if (restore) {
    if (restore.status === 'never_run') push(gap('restore_test_never_run', 'A restore test has not run yet.'));
    else if (restore.status === 'error') push(gap('restore_test_failed', 'The latest restore test failed.'));
    else if (restore.status === 'disabled') push(gap('restore_test_disabled', 'Restore test is disabled.'));
    else if (restore.status !== 'ok') push(gap('restore_test_unknown', 'Restore test status is missing from the manifest.'));
    else if (olderThan(restore.last_ok_utc, now, RESTORE_TEST_MAX_AGE_MS)) push(gap('restore_test_stale', 'The restore test is older than 8 days.'));
  }
  return { ready: missing.length === 0, missing };
}

export function mapLastRequest(raw: DiskLastRequest | null | undefined): PanelLastRequest | null {
  if (raw == null) return null;
  const status = raw.status === 'ok' || raw.status === 'rejected' || raw.status === 'error' ? raw.status : null;
  const id = typeof raw.id === 'string' && BACKUP_ID_RE.test(raw.id) ? raw.id : null;
  return {
    type: typeof raw.type === 'string' ? raw.type.slice(0, 40) : null,
    id,
    status,
    time_utc: isoOrNull(raw.time_utc),
    message: clipPublicText(raw.message),
  };
}

/** Kopia, której nie wolno skasować, gdy jest ostatnia: status `ok` albo `partial` z celem `ok`. */
export function keepsHostBackup(b: Pick<PanelBackup, 'status' | 'targets'>): boolean {
  if (b.status === 'ok') return true;
  return b.status === 'partial' && b.targets.some((t) => t.status === 'ok');
}

const SCHEMA_BASE = 'https://glucarehub.com/schemas/';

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

export function hostBackupManifestAccepts(data: unknown): data is DiskManifest {
  return validators().manifest(data) === true;
}

export function hostBackupPanelAccepts(data: unknown): boolean {
  return validators().panel(data) === true;
}

const INVALID = () => new ProblemError(502, 'backup_manifest_invalid', 'Backup manifest is missing or unreadable');

/** Czyta i waliduje manifest Ajv-em według schematu z openapi.yaml. Błąd nie zawiera treści pliku. */
export async function readHostManifest(path: string): Promise<DiskManifest> {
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
