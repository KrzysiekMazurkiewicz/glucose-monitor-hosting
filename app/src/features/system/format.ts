import type { SystemVersionDto } from '@/api/types';

/** First 7 characters. The API sends 7–12 hex characters, or `unknown` (already 7). */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/**
 * Build instant in the browser's local time zone (no `timeZone` option) and the active UI language.
 * `dateStyle`/`timeStyle` stay medium/short so the line fits a tooltip and a settings row.
 */
export function formatBuiltAt(iso: string, lang: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function sidebarVersionText(v: SystemVersionDto): string {
  return `v${v.version} · ${v.env}`;
}

export function versionTooltip(v: SystemVersionDto, lang: string, builtLabel: string, builtUnknown: string): string {
  const when = v.builtAt ? formatBuiltAt(v.builtAt, lang) : '';
  if (!when) return `${shortCommit(v.commit)} · ${builtLabel} ${builtUnknown}`;
  return `${shortCommit(v.commit)} · ${when}`;
}

/** One line, no newline, for the clipboard. Commit is the full value from the API (up to 12 hex characters). */
export function systemVersionCopyLine(
  v: SystemVersionDto,
  lang: string,
  labels: { version: string; commit: string; builtAt: string; builtAtUnknown: string; env: string },
): string {
  const when = v.builtAt ? formatBuiltAt(v.builtAt, lang) : '';
  const built = when || labels.builtAtUnknown;
  return `${labels.version} ${v.version} · ${labels.commit} ${v.commit} · ${labels.builtAt} ${built} · ${labels.env} ${v.env}`;
}
