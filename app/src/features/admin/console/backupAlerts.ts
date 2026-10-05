import type { HostBackupAlertDto } from '@/api/types';
import { fill } from '@/features/account/live/text';
import type { ConsoleText } from '../consoleText';
import { drillCause, formatBytes, screenOfHref } from './backupFormat';
import { backupReadinessText } from './backupReadinessText';
import type { Screen } from './shared';

/* The backup manifest's part of the "needs attention" list (System › Kopie zapasowe → alerts[] of GET /v1/admin/backups).
   The API sends a code and numbers; the words are in consoleText.ts (att.backup) and backupReadinessText.ts (failure classes). */

/** One row of the list that comes from the backup manifest; the dot colour and the click handler belong to the list. */
export interface BackupAttentionItem {
  key: string;
  severity: 'critical' | 'warning';
  t: string;
  d: string;
  screen: Screen;
}

const WORD = /^[a-z0-9_]{1,40}$/;

const num = (p: Record<string, number | string>, k: string): number | null => {
  const v = p[k];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};
const word = (p: Record<string, number | string>, k: string): string | null => {
  const v = p[k];
  return typeof v === 'string' && WORD.test(v) ? v : null;
};

/** The numbers and words of one alert's text, formatted for the language; a placeholder whose number the alert lacks is simply not set. */
function variables(a: HostBackupAlertDto, lang: string): Record<string, string | number> {
  const p = a.params ?? {};
  const R = backupReadinessText(lang);
  const v: Record<string, string | number> = {};
  for (const k of ['hours', 'pct', 'nights', 'days', 'count'] as const) {
    const n = num(p, k);
    if (n !== null) v[k] = n;
  }
  const used = num(p, 'used_bytes');
  const total = num(p, 'total_bytes');
  if (used !== null && total !== null) {
    v.used = formatBytes(used, lang);
    v.total = formatBytes(total, lang);
  }
  const repo = num(p, 'repo_bytes');
  if (repo !== null) v.repo = formatBytes(repo, lang);
  const limit = num(p, 'limit_bytes');
  if (limit !== null) v.limit = formatBytes(limit, lang);
  if (a.code === 'restore_drill_failed' || a.code === 'restore_drill_inconclusive') v.cause = drillCause(R, word(p, 'failure_class'));
  return v;
}

/**
 * The manifest's alerts as list rows, critical first (then in the order the API sent them).
 * - An expired off-device login already says "no copy": the 26 h row is dropped when both are present, so one cause is one row.
 * - A code a newer server adds shows under a generic title with the code itself, never as a blank row.
 * - A row whose text needs a number the alert did not send uses the short text (`dNone`) instead of showing a bare placeholder.
 */
export function backupAttention(alerts: readonly HostBackupAlertDto[] | null | undefined, T: ConsoleText, lang: string): BackupAttentionItem[] {
  if (!alerts?.length) return [];
  const codes = new Set(alerts.map((a) => a.code));
  const rows = alerts
    .filter((a) => !(a.code === 'no_offsite_26h' && codes.has('offsite_auth_expired')))
    .map((a): BackupAttentionItem => {
      const text = (T.att.backup as Record<string, { t: string; d: string; dNone: string } | undefined>)[a.code];
      const severity = a.severity === 'critical' ? 'critical' : 'warning';
      const screen = screenOfHref(a.href) ?? 'backups';
      const key = `b:${a.code}`;
      if (!text) return { key, severity, t: T.att.backupOther, d: a.code, screen };
      const v = variables(a, lang);
      const needs = [...text.d.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? '');
      const d = needs.every((k) => k in v) ? fill(text.d, v) : text.dNone;
      return { key, severity, t: text.t, d, screen };
    });
  return [...rows.filter((r) => r.severity === 'critical'), ...rows.filter((r) => r.severity !== 'critical')];
}
