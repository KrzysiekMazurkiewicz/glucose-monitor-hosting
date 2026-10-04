/**
 * Długość okresu próbnego (`admin_settings.trial_days`).
 * Jedno źródło dla GET /v1/plans, checkoutu i `trial_period_days` w Stripe.
 * `TRIAL_PERIOD_DAYS` (14) jest tylko wartością domyślną, gdy wiersza nie ma albo liczba jest poza 0–60.
 * Zapis ma wersję jak limity: niezgodna wersja → 409 stale_version, nic się nie zmienia.
 * Istniejące subskrypcje trzymają własny `trial_days` / `trial_ends_at` z chwili startu.
 */
import type { Queryable } from '../db.js';
import { withTx } from '../db.js';
import type { Ctx } from '../ctx.js';
import { TRIAL_PERIOD_DAYS } from '../domain/trial.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

export const TRIAL_DAYS_KEY = 'trial_days';
export const TRIAL_DAYS_MIN = 0;
export const TRIAL_DAYS_MAX = 60;
export const TRIAL_DAYS_BOUNDS = { min: TRIAL_DAYS_MIN, max: TRIAL_DAYS_MAX } as const;
/** Tekst podglądu skutków zmiany długości. Istniejące próby zostają. */
export const TRIAL_PREVIEW_MESSAGE = 'dotyczy tylko nowych zakupów';

interface FieldError { field: string; code: 'min' | 'max' | 'type'; message: string }
interface Stored { version: number; days: number | null }

function intError(field: string, value: unknown, range: { min: number; max?: number }): FieldError | null {
  if (typeof value !== 'number' || !Number.isInteger(value)) return { field, code: 'type', message: 'Must be an integer' };
  if (value < range.min) return { field, code: 'min', message: `Must be at least ${range.min}` };
  if (range.max !== undefined && value > range.max) return { field, code: 'max', message: `Must be at most ${range.max}` };
  return null;
}

export function parseTrialStored(raw: unknown): Stored {
  if (typeof raw === 'number' && Number.isInteger(raw)) return { version: 0, days: raw };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>;
    const version = typeof o.version === 'number' && Number.isInteger(o.version) && o.version >= 0 ? o.version : 0;
    const days = typeof o.days === 'number' && Number.isInteger(o.days) ? o.days : null;
    return { version, days };
  }
  return { version: 0, days: null };
}

/** Liczba efektywna: całkowita 0–60, inaczej domyślne 14. */
export function effectiveTrialDays(days: number | null): number {
  return days !== null && days >= TRIAL_DAYS_MIN && days <= TRIAL_DAYS_MAX ? days : TRIAL_PERIOD_DAYS;
}

export async function readTrialSetting(db: Queryable): Promise<{ days: number; version: number }> {
  const raw = (await db.query(`SELECT value FROM admin_settings WHERE key=$1`, [TRIAL_DAYS_KEY])).rows[0]?.value;
  const stored = parseTrialStored(raw);
  return { days: effectiveTrialDays(stored.days), version: stored.version };
}

async function assertTrialWriter(ctx: Ctx, accountId: string): Promise<void> {
  const row = (await ctx.db.query(`SELECT panel_role FROM accounts WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [accountId])).rows[0] as { panel_role: string | null } | undefined;
  if (!row || row.panel_role === 'support' || row.panel_role === 'finance') {
    throw new ProblemError(403, 'forbidden', 'Only an administrator can change the trial length');
  }
}

function failTrial(errors: FieldError[]): never {
  const aboutDays = errors.some((e) => e.field === 'days');
  throw new ProblemError(422, 'validation_failed', 'Trial length is out of range', {
    errors,
    ...(aboutDays ? { bounds: { days: { ...TRIAL_DAYS_BOUNDS } } } : {}),
  });
}

export async function updateAdminTrial(ctx: Ctx, adminId: string, body: unknown): Promise<{ value: { days: number }; version: number }> {
  await assertTrialWriter(ctx, adminId);
  if (body === undefined || body === null || typeof body !== 'object' || Array.isArray(body)) {
    failTrial([{ field: '(body)', code: 'type', message: 'Must be an object' }]);
  }
  const rec = body as Record<string, unknown>;
  const errors: FieldError[] = [];
  for (const k of Object.keys(rec)) if (k !== 'days' && k !== 'version') errors.push({ field: k, code: 'type', message: 'Unknown field' });
  if (!('days' in rec)) errors.push({ field: 'days', code: 'type', message: 'Must be an integer' });
  else {
    const err = intError('days', rec.days, TRIAL_DAYS_BOUNDS);
    if (err) errors.push(err);
  }
  if (!('version' in rec)) errors.push({ field: 'version', code: 'type', message: 'Must be an integer' });
  else {
    const err = intError('version', rec.version, { min: 0 });
    if (err) errors.push(err);
  }
  if (errors.length) failTrial(errors);
  const days = rec.days as number;
  const expected = rec.version as number;
  const now = ctx.clock.now();
  return withTx(ctx.db, async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('admin_settings:trial')::bigint)`);
    const row = (await tx.query(`SELECT value FROM admin_settings WHERE key=$1 FOR UPDATE`, [TRIAL_DAYS_KEY])).rows[0] as { value?: unknown } | undefined;
    const stored = parseTrialStored(row?.value);
    if (stored.version !== expected) {
      throw new ProblemError(409, 'stale_version', 'Trial length was updated in another session', { version: stored.version });
    }
    const before = effectiveTrialDays(stored.days);
    const version = stored.version + 1;
    await tx.query(
      `INSERT INTO admin_settings(key, value, updated_at, updated_by) VALUES ($1, $2::jsonb, $3, $4)
       ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
      [TRIAL_DAYS_KEY, JSON.stringify({ version, days }), now, adminId],
    );
    await audit(tx, now, {
      actorType: 'admin', actorId: adminId, action: 'admin.trial.updated', entityType: 'admin_settings', entityId: TRIAL_DAYS_KEY,
      meta: { version, from: before, to: days },
    });
    return { value: { days }, version };
  });
}

/**
 * Konta, których próba już trwa i których ta zmiana nie ruszy.
 * Trial: koniec okresu jeszcze nie minął. Plus: `trial_ends_at` w przyszłości i opłacony rok go nie przykrył.
 * `pending_payment` się nie liczy.
 */
export async function countActiveTrials(db: Queryable, now: Date): Promise<number> {
  const row = (await db.query(
    `SELECT count(DISTINCT account_id)::int AS n
       FROM subscriptions
      WHERE status IN ('active', 'provisioning', 'past_due')
        AND coalesce(trial_ends_at, CASE WHEN plan_id = 'trial' THEN current_period_end END) > $1
        AND NOT (
          plan_id = 'plus'
          AND trial_ends_at IS NOT NULL
          AND current_period_end IS NOT NULL
          AND current_period_end > trial_ends_at
        )`,
    [now],
  )).rows[0] as { n: number };
  return Number(row.n);
}
