import {
  ADMIN_LIMIT_FIELDS,
  PREVIEW_ACCOUNTS_MAX,
  type AdminLimitBound,
  type AdminLimitField,
  type AdminLimitValues,
  type AdminLimitsPreviewDto,
  type AdminLimitsState,
  type AssumptionSource,
  type CapacityStatus,
  type FieldProblem,
} from '../types';

/**
 * Deterministic capacity model for the mock of POST /v1/admin/settings/limits/preview
 * and the bounds the editor reads from GET /v1/admin/settings.
 * The UI does not recompute these figures. Proposed bounds (the real ones always come from `limits.bounds`):
 * buildsPerDay 1–20, apkFiles 1–10, apkStorageMb 50–2000, fileDays 1–90, dataAfterSuspendDays 30–90.
 */

export const MOCK_LIMIT_BOUNDS: Record<AdminLimitField, AdminLimitBound> = {
  buildsPerDay: { min: 1, max: 20 },
  apkFiles: { min: 1, max: 10 },
  apkStorageMb: { min: 50, max: 2000 },
  fileDays: { min: 1, max: 90 },
  dataAfterSuspendDays: { min: 30, max: 90 },
};

export const MOCK_LIMIT_DEFAULTS: AdminLimitValues = {
  buildsPerDay: 3,
  apkFiles: 5,
  apkStorageMb: 500,
  fileDays: 30,
  dataAfterSuspendDays: 30,
};

/** 40 GB disk, 28 GB free → 12 GB already used. The APK pool on that disk is APK_CURRENT_MB. */
export const DISK_TOTAL_MB = 40 * 1024;
export const DISK_FREE_MB = 28 * 1024;
export const APK_CURRENT_MB = 512;
const DATA_CURRENT_MB = 640;
const DATA_MB_PER_ACCOUNT_30D = 48;

const MEASURED = { apkMb: 40, buildMin: 10 };
const ASSUMED = { apkMb: 25, buildMin: 15 };
export const BUILDER_CONCURRENCY = 20;
/** OpenAPI `assumptions.buildWindow`: `tz`, not `timeZone`. The night window is fixed. */
export const BUILD_WINDOW = { start: '02:00', end: '05:00', tz: 'Europe/Warsaw', minutes: 180 } as const;

/**
 * Usage of the six active demo accounts, all inside the defaults.
 * Three suspended accounts have already been suspended this many days (their deadline stays if the limit shrinks).
 */
const ACTIVE_USAGE: AdminLimitValues[] = [
  { buildsPerDay: 3, apkFiles: 5, apkStorageMb: 480, fileDays: 28, dataAfterSuspendDays: 0 },
  { buildsPerDay: 2, apkFiles: 4, apkStorageMb: 200, fileDays: 12, dataAfterSuspendDays: 0 },
  { buildsPerDay: 1, apkFiles: 2, apkStorageMb: 90, fileDays: 6, dataAfterSuspendDays: 0 },
  { buildsPerDay: 3, apkFiles: 3, apkStorageMb: 300, fileDays: 20, dataAfterSuspendDays: 0 },
  { buildsPerDay: 2, apkFiles: 5, apkStorageMb: 450, fileDays: 30, dataAfterSuspendDays: 0 },
  { buildsPerDay: 1, apkFiles: 1, apkStorageMb: 40, fileDays: 4, dataAfterSuspendDays: 0 },
];
const SUSPEND_AGE_DAYS = [20, 45, 70];

export type LimitsProbe = 'measured' | 'assumed' | 'unknown';

export function countActiveAccounts(rows: { accountStatus: string }[]): number {
  return rows.filter((r) => r.accountStatus === 'active').length;
}

export function limitsState(values: AdminLimitValues = MOCK_LIMIT_DEFAULTS, version = 1): AdminLimitsState {
  return { ...values, bounds: MOCK_LIMIT_BOUNDS, defaults: { ...MOCK_LIMIT_DEFAULTS }, version };
}

/** The five limit numbers only. Drops `bounds`, `defaults` and `version` if a full settings object was passed. */
export function limitValues(saved: AdminLimitValues): AdminLimitValues {
  return {
    buildsPerDay: saved.buildsPerDay,
    apkFiles: saved.apkFiles,
    apkStorageMb: saved.apkStorageMb,
    fileDays: saved.fileDays,
    dataAfterSuspendDays: saved.dataAfterSuspendDays,
  };
}

export function mergeLimits(saved: AdminLimitValues, patch?: Partial<AdminLimitValues>): AdminLimitValues {
  const next = limitValues(saved);
  if (!patch) return next;
  for (const field of Object.keys(MOCK_LIMIT_BOUNDS) as AdminLimitField[]) {
    const v = patch[field];
    if (typeof v === 'number' && Number.isInteger(v)) next[field] = v;
  }
  return next;
}

/** 422 body for a limits write. `null` when every provided field is an integer inside its bound. */
export function limitWriteErrors(patch: Partial<AdminLimitValues>): { errors: FieldProblem[]; bounds: Partial<Record<AdminLimitField, AdminLimitBound>> } | null {
  const errors: FieldProblem[] = [];
  const bounds: Partial<Record<AdminLimitField, AdminLimitBound>> = {};
  for (const field of Object.keys(MOCK_LIMIT_BOUNDS) as AdminLimitField[]) {
    if (!(field in patch)) continue;
    const v = patch[field];
    const bound = MOCK_LIMIT_BOUNDS[field];
    if (typeof v !== 'number' || !Number.isInteger(v)) {
      errors.push({ field, code: 'type', message: 'Must be an integer' });
      bounds[field] = bound;
      continue;
    }
    if (v < bound.min) {
      errors.push({ field, code: 'min', message: `Must be at least ${bound.min}` });
      bounds[field] = bound;
    } else if (v > bound.max) {
      errors.push({ field, code: 'max', message: `Must be at most ${bound.max}` });
      bounds[field] = bound;
    }
  }
  return errors.length ? { errors, bounds } : null;
}

/**
 * 422 for preview `accounts`. Same messages as the backend `checkInt` (English `message`, codes min/max/type).
 * `null` when the value is an integer from 0 through {@link PREVIEW_ACCOUNTS_MAX}.
 * `bounds` is not attached: `accounts` is not a stored limit field.
 */
export function accountFieldError(value: unknown): FieldProblem | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { field: 'accounts', code: 'type', message: 'Must be an integer' };
  if (value < 0) return { field: 'accounts', code: 'min', message: 'Must be at least 0' };
  if (value > PREVIEW_ACCOUNTS_MAX) return { field: 'accounts', code: 'max', message: `Must be at most ${PREVIEW_ACCOUNTS_MAX}` };
  return null;
}

function statusOf(ratio: number): Exclude<CapacityStatus, 'unknown'> {
  if (ratio > 1) return 'over';
  if (ratio >= 0.7) return 'warn';
  return 'ok';
}

function impacted(limits: AdminLimitValues): AdminLimitsPreviewDto['impacted'] {
  const byLimit = Object.fromEntries(ADMIN_LIMIT_FIELDS.map((f) => [f, 0])) as Record<AdminLimitField, number>;
  const fields: AdminLimitField[] = ['buildsPerDay', 'apkFiles', 'apkStorageMb', 'fileDays'];
  let activeOver = 0;
  for (const row of ACTIVE_USAGE) {
    let hit = false;
    for (const field of fields) {
      if (row[field] > limits[field]) {
        byLimit[field] += 1;
        hit = true;
      }
    }
    if (hit) activeOver += 1;
  }
  let suspendedOver = 0;
  for (const age of SUSPEND_AGE_DAYS) {
    if (age > limits.dataAfterSuspendDays) {
      byLimit.dataAfterSuspendDays += 1;
      suspendedOver += 1;
    }
  }
  return { accountsOverNewLimits: activeOver + suspendedOver, byLimit };
}

export interface PreviewInput {
  saved: AdminLimitValues;
  requested?: Partial<AdminLimitValues>;
  /** omitted → the active-account count (“today”) */
  accounts?: number;
  activeAccounts: number;
  probe?: LimitsProbe;
  /** Memory block: seats evaluated (request `seats`, else the current effective total), instances taken now, container limit and node budget (MB). */
  memory?: { seats: number; instancesNow: number; perInstanceMb: number; budgetMb: number };
}

/** `seats` of the preview request: an integer 0..1000 (same messages as the backend `checkInt`). `null` when valid. */
export function seatsFieldError(value: unknown): FieldProblem | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { field: 'seats', code: 'type', message: 'Must be an integer' };
  if (value < 0) return { field: 'seats', code: 'min', message: 'Must be at least 0' };
  if (value > 1000) return { field: 'seats', code: 'max', message: 'Must be at most 1000' };
  return null;
}

/**
 * Worst case if every counted account fills the new limits.
 * Existing bytes stay (`APK_CURRENT_MB`): a shorter limit does not delete what is already stored,
 * so the worst case is never below what is on disk now.
 * Disk fill = (disk already used + growth of the APK pool) / disk size.
 * Builder minutes = accounts × builds per day × average minutes / concurrency, against the 180 min night window.
 */
export function previewAdminLimits(input: PreviewInput): AdminLimitsPreviewDto {
  const probe = input.probe ?? 'measured';
  const limits = mergeLimits(input.saved, input.requested);
  const accounts = input.accounts ?? input.activeAccounts;
  const source: AssumptionSource = probe === 'assumed' ? 'assumed' : 'measured';
  const avg = probe === 'assumed' ? ASSUMED : MEASURED;
  const perAccountMb = Math.min(limits.apkFiles * avg.apkMb, limits.apkStorageMb);
  const projectedMb = Math.max(0, accounts) * perAccountMb;
  const worstCaseMb = Math.max(APK_CURRENT_MB, projectedMb);
  const growthMb = Math.max(0, worstCaseMb - APK_CURRENT_MB);
  const diskKnown = probe !== 'unknown';
  const usedAfter = DISK_TOTAL_MB - DISK_FREE_MB + growthMb;
  const windowMinutes = BUILD_WINDOW.minutes;
  const worstCaseBuildsPerDay = Math.max(0, accounts) * limits.buildsPerDay;
  const worstCaseMinutes =
    avg.buildMin > 0 && BUILDER_CONCURRENCY > 0
      ? Math.ceil((worstCaseBuildsPerDay * avg.buildMin) / BUILDER_CONCURRENCY)
      : 0;
  return {
    assumptions: {
      accounts,
      avgApkMb: { value: avg.apkMb, source },
      avgBuildMinutes: { value: avg.buildMin, source },
      builderConcurrency: BUILDER_CONCURRENCY,
      buildWindow: { ...BUILD_WINDOW },
      diskTotalMb: diskKnown ? DISK_TOTAL_MB : null,
      diskFreeMb: diskKnown ? DISK_FREE_MB : null,
    },
    disk: {
      currentUsedMb: APK_CURRENT_MB,
      worstCaseMb,
      freeAfterWorstCaseMb: diskKnown ? DISK_FREE_MB - growthMb : null,
      status: diskKnown ? statusOf(usedAfter / DISK_TOTAL_MB) : 'unknown',
    },
    builders: {
      worstCaseBuildsPerDay,
      worstCaseMinutes,
      windowMinutes,
      status: statusOf(worstCaseMinutes / windowMinutes),
    },
    dataAfterSuspend: {
      currentMb: DATA_CURRENT_MB,
      worstCaseMb: Math.round(Math.max(0, accounts) * (limits.dataAfterSuspendDays / 30) * DATA_MB_PER_ACCOUNT_30D),
    },
    ...(input.memory
      ? {
          memory: {
            seats: input.memory.seats,
            instancesNow: input.memory.instancesNow,
            perInstanceMb: input.memory.perInstanceMb,
            usedMb: input.memory.instancesNow * input.memory.perInstanceMb,
            worstCaseMb: input.memory.seats * input.memory.perInstanceMb,
            budgetMb: input.memory.budgetMb,
            status: input.memory.budgetMb > 0 ? statusOf((input.memory.seats * input.memory.perInstanceMb) / input.memory.budgetMb) : input.memory.seats > 0 ? ('over' as const) : ('ok' as const),
          },
        }
      : {}),
    impacted: impacted(limits),
  };
}
