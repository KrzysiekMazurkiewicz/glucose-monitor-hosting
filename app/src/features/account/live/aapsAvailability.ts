import type { AapsBuildStatus, ProblemDetails } from '@/api/types';
import { fill } from './text';

/** Where an active build is shown. `waiting_resources` is never the building screen. */
export type BuildScreen = 'queue' | 'waiting' | 'building' | 'done' | 'error' | 'overview';

export function screenForBuildStatus(status: AapsBuildStatus): BuildScreen {
  switch (status) {
    case 'queued': return 'queue';
    case 'waiting_resources': return 'waiting';
    case 'building': return 'building';
    case 'done': return 'done';
    case 'error': return 'error';
    case 'canceled': return 'overview';
    default: return status satisfies never;
  }
}

export function buildStatusLabel(labels: Record<AapsBuildStatus, string>, status: AapsBuildStatus): string {
  switch (status) {
    case 'queued': return labels.queued;
    case 'waiting_resources': return labels.waiting_resources;
    case 'building': return labels.building;
    case 'done': return labels.done;
    case 'error': return labels.error;
    case 'canceled': return labels.canceled;
    default: return status satisfies never;
  }
}

/** Clock for `nextAttemptAt`. The API sends UTC; the screen always shows Europe/Warsaw, 24 h, never the browser zone. */
export const AAPS_ATTEMPT_TIME_ZONE = 'Europe/Warsaw';

export type AapsWaitReason = 'insufficient_memory' | 'outside_build_window';

export interface WaitingCopy {
  /** Headline, without a trailing period: „Czeka na wolne zasoby serwera”. */
  lead: string;
  /** „Powód: {reason}.” `{reason}` is the phrase below, without its own period. */
  reasonLine: string;
  /** „Następna próba o {time}” — the composer adds the period, and the attempt in parentheses when there is one. */
  next: string;
  /** „(próba {n})”. Omitted when `attemptCount` is 0. */
  attempt: string;
  reason: Record<AapsWaitReason, string>;
}

export interface WaitingStatusLines {
  lead: string;
  /** null when the build has no `waitReason` */
  reason: string | null;
  /** null when there is no clock and no attempt to report */
  next: string | null;
}

/**
 * An older backend omits `builderAvailable`. Missing means the version can be built.
 * `false` hides it until the server flips the flag; the UI never special-cases a version string.
 */
export function isBuilderAvailable(v: { builderAvailable?: boolean }): boolean {
  return v.builderAvailable !== false;
}

/** Newest buildable stable release. The list is newest-first: one `stable`, then older stables (`old`). Test builds are not the default. */
export function newestBuildableStable<T extends { channel: 'stable' | 'old' | 'test'; builderAvailable?: boolean }>(versions: readonly T[]): T | undefined {
  const ok = versions.filter(isBuilderAvailable);
  return ok.find((v) => v.channel === 'stable') ?? ok.find((v) => v.channel === 'old');
}

export function hasBuildableVersion(versions: readonly { builderAvailable?: boolean }[]): boolean {
  return versions.some(isBuilderAvailable);
}

/** 409 whose `type` ends with `/problems/aaps-version-unavailable`. The screen shows `detail`, not a translated `code`. */
export function isAapsVersionUnavailable(p: Pick<ProblemDetails, 'status' | 'type'>): boolean {
  return p.status === 409 && p.type.endsWith('/problems/aaps-version-unavailable');
}

/** `HH:mm` in Europe/Warsaw. `null` when the timestamp cannot be parsed — the sentence then omits the time. */
export function formatWarsawClock(iso: string, locale: string): string | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: AAPS_ATTEMPT_TIME_ZONE,
  }).format(t);
}

/**
 * Three lines for the live region: headline, reason, then the next attempt.
 * The clock is omitted when `nextAttemptAt` is null or unparseable. „(próba N)” is omitted when
 * `attemptCount` is 0. The lines depend only on the build fields, so a 10 s poll that returns the
 * same wait does not change them and is not announced again.
 */
export function waitingStatusLines(
  build: { nextAttemptAt?: string | null; attemptCount?: number; waitReason?: AapsWaitReason | null },
  copy: WaitingCopy,
  locale: string,
): WaitingStatusLines {
  const reason = build.waitReason ? fill(copy.reasonLine, { reason: copy.reason[build.waitReason] }) : null;
  const time = build.nextAttemptAt ? formatWarsawClock(build.nextAttemptAt, locale) : null;
  const attempt = typeof build.attemptCount === 'number' && Number.isFinite(build.attemptCount) && build.attemptCount >= 1
    ? fill(copy.attempt, { n: build.attemptCount })
    : null;
  let next: string | null = null;
  if (time && attempt) next = `${fill(copy.next, { time })} ${attempt}.`;
  else if (time) next = `${fill(copy.next, { time })}.`;
  else if (attempt) next = `${attempt}.`;
  return { lead: copy.lead, reason, next };
}

/** The detail the 409 alert shows. A blank `detail` falls back to `title` so the alert is never empty. */
export function versionUnavailableDetail(p: Pick<ProblemDetails, 'detail' | 'title'>): string {
  const detail = p.detail?.trim();
  return detail ? detail : p.title;
}
