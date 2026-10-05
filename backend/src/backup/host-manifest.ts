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

/** Off-device copy: warn above 80% of the quota, critical from 95% (the next upload is likely to fail). */
export const OFFSITE_QUOTA_WARN_PCT = 80;
export const OFFSITE_QUOTA_CRIT_PCT = 95;
/** The off-device repository above 10 GiB is reported, never trimmed automatically. */
export const OFFSITE_REPO_LARGE_BYTES = 10 * 1024 ** 3;
/** `runs[]` and `drills[]` keep the latest 14 entries (newest last). */
export const RUNS_MAX = 14;
export const DRILLS_MAX = 14;
const LABEL_MAX_CHARS = 60;
const FAILURE_CLASS_RE = /^[a-z0-9_]{1,40}$/;
const SNAPSHOT_RE = /^[0-9a-f]{8,64}$/;
const INSTANCE_REF_RE = /^[0-9a-f]{8}$/;

export type DiskTargetStatus = 'ok' | 'missing' | 'error';
export type PanelTargetStatus = DiskTargetStatus | 'unverified';
export type BackupKind = 'daily' | 'weekly' | 'monthly' | 'manual' | 'unknown';
export type OffsiteStorageState = 'ok' | 'error' | 'not_configured';
export type RunStatus = 'ok' | 'partial' | 'error';
export type RunOffsite = 'ok' | 'error' | 'disabled';
export type DrillOutcome = 'ok' | 'failed' | 'inconclusive';
export type PasswordSource = 'separate' | 'shared';

/**
 * Shape of the file written by the backup container (`refresh_manifest`). Unknown fields stay.
 * `google_drive` is the legacy name of `offsite` (older containers and the old host script still write it): readers take `offsite` first.
 */
export interface DiskManifest {
  backups: DiskBackup[];
  generated_at?: string | null;
  storage?: { external_disk?: 'ok' | 'error'; offsite?: OffsiteStorageState; google_drive?: OffsiteStorageState } | null;
  last_run?: DiskLastRun | null;
  last_restore_test?: DiskRestore | null;
  last_request?: DiskLastRequest | null;
  alarms?: unknown[];
  errors?: unknown[];
  components?: Record<string, DiskComponent> | null;
  /** Details of the off-device copy, `runs[]` and `drills[]`: any shape is accepted here, `mapOffsite` / `mapRuns` / `mapDrills` normalize it. */
  offsite?: unknown;
  runs?: unknown;
  drills?: unknown;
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
  /** The container writes `offsite` for every snapshot (`ok|missing|error`); a manifest of an older container may omit the key, and that target is skipped. */
  targets: { external_disk?: DiskTargetStatus; offsite?: DiskTargetStatus; google_drive?: DiskTargetStatus };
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

/**
 * The last CONCLUSIVE restore test (`ok` or `failed`); an inconclusive attempt only goes to `drills[]`.
 * `status` stays `ok|error` (the old enum, read by `restoreTestFailed` and the container health check). The drill adds `outcome`, `failure_class`,
 * `duration_s`, `snapshot_id`, `instance_ref`, `source`, `password_source`, `started_utc`, `finished_utc` and `checks`: all optional, normalized by `mapRestore`.
 */
export interface DiskRestore {
  status?: 'ok' | 'error';
  time_utc?: string | null;
  message?: string | null;
  [key: string]: unknown;
}

export interface PanelTarget {
  name: 'external_disk' | 'offsite';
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

/** The last drill attempt from `drills[]` (any outcome): lets the panel show an inconclusive attempt next to the last conclusive result. */
export interface PanelRestoreAttempt {
  finished_utc: string | null;
  outcome: DrillOutcome;
  failure_class: string | null;
}

/** Panel view of `last_restore_test`: the old `at/ok/detail` triple plus the drill fields (all null when the file has none). */
export interface PanelRestore {
  at: string | null;
  ok: boolean | null;
  detail: string | null;
  outcome: DrillOutcome | null;
  failure_class: string | null;
  duration_s: number | null;
  /** Short snapshot id (8 hex). */
  snapshot: string | null;
  /** First 8 hex of a hash of the instance id: never the instance name or the subdomain. */
  instance_ref: string | null;
  /** Where the test read the backup from; readiness needs `offsite`. */
  source: string | null;
  password_source: PasswordSource | null;
  started_utc: string | null;
  finished_utc: string | null;
  last_attempt: PanelRestoreAttempt | null;
}

/** Details of the off-device copy for the panel (`offsite` object of the manifest, normalized). */
export interface PanelOffsite {
  kind: 'rclone' | 's3' | null;
  label: string | null;
  snapshots: number | null;
  last_attempt_utc: string | null;
  last_duration_s: number | null;
  /** total minus free (the trash and other Google services count): what really fills the quota. */
  quota_used_bytes: number | null;
  quota_total_bytes: number | null;
  quota_trashed_bytes: number | null;
  repo_bytes: number | null;
  failure_class: string | null;
  retention: 'ok' | 'error' | null;
}

export interface RunEntry {
  kind: BackupKind;
  started_utc: string | null;
  finished_utc: string | null;
  status: RunStatus;
  offsite: RunOffsite | null;
}

export interface DrillEntry {
  started_utc: string | null;
  finished_utc: string | null;
  outcome: DrillOutcome;
  failure_class: string | null;
  duration_s: number | null;
  source: string | null;
  password_source: PasswordSource | null;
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
  offsite?: OffsiteStorageState;
}

export const COMPONENT_CODES = ['postgres', 'mongo', 'config', 'local_disk', 'offsite', 'restore_test'] as const;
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

/** `storage.offsite` (or the legacy `storage.google_drive`) says the off-device copy is not set up: its `missing` targets are not errors. */
export function offsiteNotConfigured(m: { storage?: unknown }): boolean {
  const storage = m.storage;
  if (!storage || typeof storage !== 'object') return false;
  const s = storage as { offsite?: unknown; google_drive?: unknown };
  return (s.offsite !== undefined ? s.offsite : s.google_drive) === 'not_configured';
}

/** @deprecated old name of `offsiteNotConfigured`, kept for the container tests that import it. */
export const googleDriveNotConfigured = offsiteNotConfigured;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function nonNegInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function nonNegSeconds(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
}

/** A closed-vocabulary word (lower case, digits, underscore: failure classes, the restore test source): anything else is dropped, never echoed. */
function closedWordOrNull(v: unknown): string | null {
  return typeof v === 'string' && FAILURE_CLASS_RE.test(v) ? v : null;
}

function passwordSourceOrNull(v: unknown): PasswordSource | null {
  return v === 'separate' || v === 'shared' ? v : null;
}

function offsiteStorageState(v: unknown): OffsiteStorageState | null {
  return v === 'ok' || v === 'error' || v === 'not_configured' ? v : null;
}

function clipLabel(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = (clipPublicText(v) ?? '').replace(/\s+/g, ' ').trim();
  return s ? Array.from(s).slice(0, LABEL_MAX_CHARS).join('') : null;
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

/** A failed restore test: the last conclusive result is an error (an inconclusive attempt is not a failure). */
export function restoreTestFailed(m: DiskManifest): boolean {
  const r = m.last_restore_test;
  if (!isRecord(r)) return false;
  if (r.outcome === 'inconclusive') return false;
  return r.status !== 'ok';
}

const EMPTY_RESTORE: PanelRestore = {
  at: null, ok: null, detail: null, outcome: null, failure_class: null, duration_s: null, snapshot: null, instance_ref: null,
  source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null,
};

function lastAttempt(drills: DrillEntry[]): PanelRestoreAttempt | null {
  const d = drills[drills.length - 1];
  return d ? { finished_utc: d.finished_utc, outcome: d.outcome, failure_class: d.failure_class } : null;
}

/** Normalizes `last_restore_test` for the panel. Never throws: a malformed new field becomes null instead of rejecting the manifest. */
export function mapRestore(raw: DiskRestore | null | undefined, drills: DrillEntry[] = []): PanelRestore {
  const last_attempt = lastAttempt(drills);
  if (!isRecord(raw)) return { ...EMPTY_RESTORE, last_attempt };
  const outcome = raw.outcome === 'ok' || raw.outcome === 'failed' || raw.outcome === 'inconclusive' ? raw.outcome : null;
  const checks = isRecord(raw.checks) ? raw.checks : null;
  const snapshot = typeof raw.snapshot_id === 'string' && SNAPSHOT_RE.test(raw.snapshot_id) ? raw.snapshot_id.slice(0, 8) : null;
  return {
    at: isoOrNull(raw.time_utc),
    ok: outcome === 'inconclusive' ? null : raw.status === 'ok',
    detail: clipPublicText(raw.message),
    outcome,
    failure_class: closedWordOrNull(raw.failure_class),
    duration_s: nonNegSeconds(raw.duration_s),
    snapshot,
    instance_ref: typeof raw.instance_ref === 'string' && INSTANCE_REF_RE.test(raw.instance_ref) ? raw.instance_ref : null,
    source: closedWordOrNull(raw.source),
    password_source: passwordSourceOrNull(raw.password_source) ?? passwordSourceOrNull(checks?.password_source),
    started_utc: isoOrNull(raw.started_utc),
    finished_utc: isoOrNull(raw.finished_utc),
    last_attempt,
  };
}

/** Details of the off-device copy: `null` when the file has no usable object. Never throws. */
export function mapOffsite(raw: unknown): PanelOffsite | null {
  if (!isRecord(raw)) return null;
  return {
    kind: raw.kind === 'rclone' || raw.kind === 's3' ? raw.kind : null,
    label: clipLabel(raw.label),
    snapshots: nonNegInt(raw.snapshots),
    last_attempt_utc: isoOrNull(raw.last_attempt_utc),
    last_duration_s: nonNegSeconds(raw.last_duration_s),
    quota_used_bytes: nonNegInt(raw.quota_used_bytes),
    quota_total_bytes: nonNegInt(raw.quota_total_bytes),
    quota_trashed_bytes: nonNegInt(raw.quota_trashed_bytes),
    repo_bytes: nonNegInt(raw.repo_bytes),
    failure_class: closedWordOrNull(raw.failure_class),
    retention: raw.retention === 'ok' || raw.retention === 'error' ? raw.retention : null,
  };
}

/** What an older container's store is called: before the `offsite` object existed the only store it knew was this one. */
const LEGACY_OFFSITE_LABEL = 'Google Drive';

/**
 * Stand-in for the `offsite` object of a manifest from an older container: no such object, but the store is still reported under the legacy
 * `google_drive` key of `storage` or `components`. The panel then names it (`rclone`, "Google Drive") instead of showing no label until the
 * container is updated; every other field stays null. `null` when the manifest has neither legacy key. Callers prefer `mapOffsite` when it has a result.
 */
export function legacyOffsite(m: { storage?: unknown; components?: unknown }): PanelOffsite | null {
  const storage = isRecord(m.storage) ? m.storage : null;
  const components = isRecord(m.components) ? m.components : null;
  if (offsiteStorageState(storage?.google_drive) === null && !isRecord(components?.google_drive)) return null;
  return {
    kind: 'rclone', label: LEGACY_OFFSITE_LABEL, snapshots: null, last_attempt_utc: null, last_duration_s: null,
    quota_used_bytes: null, quota_total_bytes: null, quota_trashed_bytes: null, repo_bytes: null, failure_class: null, retention: null,
  };
}

/**
 * `offsite.since_utc`: when the container first saw the off-device copy configured (written once, never refreshed by later attempts).
 * It is the clock of the "no copy for 26 h" alert until the first good copy exists. Internal: it is not part of the panel answer.
 */
export function offsiteSinceUtc(raw: unknown): string | null {
  return isRecord(raw) ? isoOrNull(raw.since_utc) : null;
}

/** Percent of the quota in use (total minus free), or null when the container could not tell. */
export function offsiteQuotaPct(o: Pick<PanelOffsite, 'quota_used_bytes' | 'quota_total_bytes'> | null | undefined): number | null {
  if (!o || o.quota_used_bytes == null || o.quota_total_bytes == null || o.quota_total_bytes <= 0) return null;
  return (o.quota_used_bytes / o.quota_total_bytes) * 100;
}

/** `runs[]` of the container (one entry per backup run, newest last): invalid entries are dropped, the latest 14 are kept. */
export function mapRuns(raw: unknown): RunEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RunEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.status !== 'ok' && item.status !== 'partial' && item.status !== 'error') continue;
    const kind = item.kind === 'daily' || item.kind === 'weekly' || item.kind === 'monthly' || item.kind === 'manual' ? item.kind : 'unknown';
    out.push({
      kind,
      started_utc: isoOrNull(item.started_utc),
      finished_utc: isoOrNull(item.finished_utc),
      status: item.status,
      offsite: item.offsite === 'ok' || item.offsite === 'error' || item.offsite === 'disabled' ? item.offsite : null,
    });
  }
  return out.slice(-RUNS_MAX);
}

/** `drills[]` of the restore drill (one entry per attempt, newest last): invalid entries are dropped, the latest 14 are kept. */
export function mapDrills(raw: unknown): DrillEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: DrillEntry[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    if (item.outcome !== 'ok' && item.outcome !== 'failed' && item.outcome !== 'inconclusive') continue;
    out.push({
      started_utc: isoOrNull(item.started_utc),
      finished_utc: isoOrNull(item.finished_utc),
      outcome: item.outcome,
      failure_class: closedWordOrNull(item.failure_class),
      duration_s: nonNegSeconds(item.duration_s),
      source: closedWordOrNull(item.source),
      password_source: passwordSourceOrNull(item.password_source),
    });
  }
  return out.slice(-DRILLS_MAX);
}

export function mapStorage(raw: DiskManifest['storage']): PanelStorage | null {
  if (raw == null || typeof raw !== 'object') return null;
  const out: PanelStorage = {};
  if (raw.external_disk === 'ok' || raw.external_disk === 'error') out.external_disk = raw.external_disk;
  const offsite = offsiteStorageState(raw.offsite) ?? offsiteStorageState(raw.google_drive);
  if (offsite) out.offsite = offsite;
  return out;
}

export function mapTargets(b: DiskBackup, offsiteExpectedMissing: boolean): PanelTarget[] {
  const out: PanelTarget[] = [];
  const valid = (v: unknown) => v === 'ok' || v === 'missing' || v === 'error';
  for (const name of ['external_disk', 'offsite'] as const) {
    const t = (b.targets ?? {}) as Record<string, unknown>;
    // `offsite` first, then the legacy `google_drive` key of older containers
    const status = name === 'offsite' ? (valid(t.offsite) ? t.offsite : t.google_drive) : t[name];
    if (status !== 'ok' && status !== 'missing' && status !== 'error') continue;
    if (offsiteExpectedMissing && name === 'offsite' && status === 'missing') {
      out.push({ name, status: 'unverified', error: null });
    } else {
      out.push({ name, status, error: null });
    }
  }
  return out;
}

/**
 * All targets `ok` → ok; at least one `ok` → partial; none `ok` → error.
 * An `unverified` target (the off-device copy is not connected) is left out of the count: a copy that is on the disk and has nowhere else
 * to go is `ok`, not `partial`. `partial` stays for a copy that is expected off the device and is missing there or failed.
 */
export function backupStatus(targets: PanelTarget[]): 'ok' | 'partial' | 'error' {
  const counted = targets.filter((t) => t.status !== 'unverified');
  if (counted.length > 0 && counted.every((t) => t.status === 'ok')) return 'ok';
  if (counted.some((t) => t.status === 'ok')) return 'partial';
  return 'error';
}

export function mapBackup(b: DiskBackup, offsiteExpectedMissing: boolean): PanelBackup {
  const targets = mapTargets(b, offsiteExpectedMissing);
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

/**
 * The off-device component: `offsite` (this container) or the legacy `google_drive` (an older container). They are normally not both there,
 * because the new container drops `google_drive` when it writes `offsite`. After a ROLLBACK of the container they are: the old code keeps
 * writing a fresh `google_drive` next to the `offsite` entry of the newer code, which no longer changes. The one with the newer `last_ok_utc`
 * is the one that is alive; without a usable time on either side, or on a tie, `offsite` wins as before.
 */
function offsiteComponentOf(obj: Record<string, unknown>): unknown {
  const current = isRecord(obj.offsite) ? obj.offsite : null;
  const legacy = isRecord(obj.google_drive) ? obj.google_drive : null;
  if (current && legacy) {
    const tCurrent = Date.parse(typeof current.last_ok_utc === 'string' ? current.last_ok_utc : '');
    const tLegacy = Date.parse(typeof legacy.last_ok_utc === 'string' ? legacy.last_ok_utc : '');
    return Number.isFinite(tLegacy) && (!Number.isFinite(tCurrent) || tLegacy > tCurrent) ? legacy : current;
  }
  return current ?? obj.google_drive;
}

/**
 * Brak `components` albo brak klucza → `unknown`. Nie zgadujemy `never_run`, gdy stary plik po prostu milczy.
 * `offsite` is read first, then the legacy `google_drive` key of older containers (when both are there, the one with the newer `last_ok_utc`).
 */
export function mapComponents(raw: unknown): PanelComponent[] {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  return COMPONENT_CODES.map((code) => {
    const item = code === 'offsite' ? offsiteComponentOf(obj) : obj[code];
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

/** What `assessDisasterRecovery` needs besides the components: the drill source and the off-device details. */
export interface DisasterContext {
  /** `ok === false` is a conclusive failed result: it blocks readiness even when `components.restore_test` still says ok. */
  restore?: (Pick<PanelRestore, 'source'> & Partial<Pick<PanelRestore, 'ok'>>) | null;
  offsite?: Pick<PanelOffsite, 'failure_class' | 'quota_used_bytes' | 'quota_total_bytes'> | null;
}

/**
 * Gotowość odtworzenia po utracie NAS-a. `local_disk` jest w `components`, ale nie wchodzi do `ready`:
 * dysk ginie razem z urządzeniem. Liczy się zrzut w ostatniej kopii, świeża kopia zewnętrzna i test odtworzenia.
 * The restore test counts only when it read from the off-device copy (`last_restore_test.source === 'offsite'`):
 * an older entry without a source (or a test that read the local disk) never makes the environment "ready" (fail closed).
 */
export function assessDisasterRecovery(components: PanelComponent[], now: Date, ctx: DisasterContext = {}): DisasterRecovery {
  const by = new Map(components.map((c) => [c.code, c]));
  const postgres = by.get('postgres');
  const mongo = by.get('mongo');
  const config = by.get('config');
  const drive = by.get('offsite');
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
    const failureClass = ctx.offsite?.failure_class ?? null;
    const quotaPct = offsiteQuotaPct(ctx.offsite);
    if (drive.status === 'disabled') push(gap('offsite_not_configured', 'Offsite copy is not configured.'));
    else if (drive.status === 'never_run') push(gap('offsite_never_run', 'Offsite copy has not run yet.'));
    else if (drive.status === 'error') {
      if (failureClass === 'auth_expired') push(gap('offsite_auth_expired', 'The offsite storage login has expired or was revoked; renew it.'));
      else if (failureClass === 'quota_exceeded') push(gap('offsite_quota', 'The offsite storage is full.'));
      else push(gap('offsite_failed', 'The latest offsite copy failed.'));
    } else if (drive.status !== 'ok') push(gap('offsite_unknown', 'Offsite copy status is missing from the manifest.'));
    else if (olderThan(drive.last_ok_utc, now, STALE_AFTER_MS)) push(gap('offsite_stale', 'The offsite copy is older than 26 hours.'));
    else if (quotaPct !== null && quotaPct >= OFFSITE_QUOTA_CRIT_PCT) push(gap('offsite_quota', 'The offsite storage is almost full.'));
  }
  if (restore) {
    if (restore.status === 'never_run') push(gap('restore_test_never_run', 'A restore test has not run yet.'));
    else if (restore.status === 'error') push(gap('restore_test_failed', 'The latest restore test failed.'));
    else if (restore.status === 'disabled') push(gap('restore_test_disabled', 'Restore test is disabled.'));
    else if (restore.status !== 'ok') push(gap('restore_test_unknown', 'Restore test status is missing from the manifest.'));
    // the component can say ok while the last conclusive result is a failure (a drill killed between its two writes): never "ready" then
    else if (ctx.restore?.ok === false) push(gap('restore_test_failed', 'The latest restore test failed.'));
    else if (olderThan(restore.last_ok_utc, now, RESTORE_TEST_MAX_AGE_MS)) push(gap('restore_test_stale', 'The restore test is older than 8 days.'));
    else if (ctx.restore?.source !== 'offsite') push(gap('restore_test_not_offsite', 'The latest restore test did not read from the offsite copy.'));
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
