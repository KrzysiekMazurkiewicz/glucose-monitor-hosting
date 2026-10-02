import type { Ctx } from '../../ctx.js';
import { withTx, type Queryable } from '../../db.js';
import { audit } from '../audit.js';
import { ProblemError } from '../errors.js';
import { validateWindow, nextWindowOpening, isoWithOffset, type BuildWindow } from './window.js';

export async function getSetting<T>(q: Queryable, key: string): Promise<T | null> {
  const r = await q.query('SELECT value FROM aaps_settings WHERE key=$1', [key]);
  return r.rowCount ? (r.rows[0].value as T) : null;
}
export async function putSetting(q: Queryable, key: string, value: unknown, at: Date, by: string | null): Promise<void> {
  await q.query(
    `INSERT INTO aaps_settings(key, value, updated_at, updated_by) VALUES ($1,$2,$3,$4)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=EXCLUDED.updated_at, updated_by=EXCLUDED.updated_by`,
    [key, JSON.stringify(value), at, by],
  );
}

/** Okno budowania: wiersz `build_window` w bazie (ustawia admin), a gdy go nie ma – wartość z env (AAPS_BUILD_WINDOW*). */
export async function getBuildWindow(ctx: Ctx, q: Queryable = ctx.db): Promise<BuildWindow> {
  const v = await getSetting<BuildWindow>(q, 'build_window');
  if (v && validateWindow(v).length === 0) return { enabled: v.enabled, start: v.start, end: v.end, timezone: v.timezone, days: [...v.days].sort((a, b) => a - b) };
  return ctx.config.aaps.window;
}

export async function setBuildWindow(ctx: Ctx, adminId: string, input: unknown): Promise<BuildWindow> {
  const issues = validateWindow(input);
  if (issues.length) throw new ProblemError(422, 'aaps_window_invalid', 'The build window is not valid', { errors: issues.map((i) => ({ field: i.field, code: i.code, message: i.message })) });
  const i = input as BuildWindow;
  const w: BuildWindow = { enabled: i.enabled, start: i.start, end: i.end, timezone: i.timezone, days: [...new Set(i.days)].sort((a, b) => a - b) };
  const now = ctx.clock.now();
  const before = await getBuildWindow(ctx);
  await withTx(ctx.db, async (tx) => {
    await putSetting(tx, 'build_window', w, now, adminId);
    await audit(tx, now, { actorType: 'admin', actorId: adminId, action: 'aaps.build_window.update', entityType: 'aaps_settings', entityId: 'build_window', meta: { before, after: w } });
  });
  return w;
}

/** Kształt okna w odpowiedziach: {enabled,start,end,timezone,days} (+ next_window_start, gdy podano) */
export function windowDto(w: BuildWindow) { return { enabled: w.enabled, start: w.start, end: w.end, timezone: w.timezone, days: [...w.days] }; }

/** Następne OTWARCIE okna (ISO z offsetem strefy okna); null, gdy okno wyłączone (cała doba) albo się nie otwiera. UI niczego nie liczy sam. */
export function nextWindowStartIso(w: BuildWindow, now: Date): string | null {
  const next = nextWindowOpening(w, now);
  return next ? isoWithOffset(next, w.timezone) : null;
}
export function windowAdminView(w: BuildWindow, now: Date) { return { ...windowDto(w), next_window_start: nextWindowStartIso(w, now) }; }
