import type { HostBackupRestoreTestDto } from '@/api/types';
import { fill } from '@/features/account/live/text';
import { DRILL_FAILURE_CLASSES, type BackupReadinessText, type DrillFailureClass } from './backupReadinessText';
import { SCREENS, type Screen } from './shared';

/* Small pure helpers of the backup screens: sizes, durations and the screen an alert points at. No React, no copy: the texts live in backupReadinessText.ts and consoleText.ts. */

const DASH = '—';

/** Bytes as "4.1 GB" in the language of the console; an em dash for a missing or invalid number. Units are the usual binary ones (1024). */
export function formatBytes(n: number | null | undefined, lang: string): string {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return DASH;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: i >= 3 ? 1 : 0 }).format(v)} ${units[i]}`;
}

/** Seconds as "<1 min", "14 min", "1 h" or "1 h 5 min" (rounded to the minute); an em dash for a missing or invalid number. */
export function formatDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return DASH;
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The admin screen an alert's `href` ("/admin/backups") points at, or null for anything that is not one of the console's screens. */
export function screenOfHref(href: string): Screen | null {
  const m = /^\/admin\/([a-z]+)\/?$/.exec(href);
  const s = m?.[1];
  return s && (SCREENS as string[]).includes(s) ? (s as Screen) : null;
}

export type RestoreState = 'never' | 'ok' | 'failed' | 'inconclusive' | 'stale' | 'legacy_ok' | 'legacy_failed';

/**
 * Which face the restore-test tile shows. `last_restore_test` is the last CONCLUSIVE drill; an inconclusive attempt newer than it (`last_attempt`)
 * comes first because the admin has to look at it. "Out of date" is the API's word (the gap `restore_test_stale`): the front keeps no clock of its own.
 * An old manifest entry without a verdict word (`outcome` null) keeps the old passed / failed faces.
 */
export function restoreState(rt: HostBackupRestoreTestDto, gaps: ReadonlySet<string>): RestoreState {
  const attempt = rt.last_attempt;
  const atMs = rt.at ? Date.parse(rt.at) : Number.NaN;
  const attemptMs = attempt?.finished_utc ? Date.parse(attempt.finished_utc) : Number.NaN;
  if (attempt?.outcome === 'inconclusive' && (Number.isNaN(atMs) || attemptMs > atMs)) return 'inconclusive';
  if (rt.outcome === 'failed') return 'failed';
  if (rt.outcome === 'ok') return gaps.has('restore_test_stale') ? 'stale' : 'ok';
  if (rt.ok === true) return 'legacy_ok';
  if (rt.ok === false) return 'legacy_failed';
  return 'never';
}

const isDrillClass = (c: string): c is DrillFailureClass => (DRILL_FAILURE_CLASSES as readonly string[]).includes(c);

/** A drill's failure class in a few words. A class the copy does not know yet is shown by its code; none given reads "unknown reason". */
export function drillCause(R: BackupReadinessText, cls: string | null | undefined): string {
  if (cls === null || cls === undefined) return R.drillClass.unknown;
  return isDrillClass(cls) ? R.drillClass[cls] : fill(R.drillClassOther, { code: cls });
}
