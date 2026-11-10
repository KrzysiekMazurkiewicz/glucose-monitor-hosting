import type { ProblemDetails } from '@/api/types';
import { fill } from './text';

/** Clock for `nextAttemptAt`. The API sends UTC; the screen always shows Europe/Warsaw, 24 h, never the browser zone. */
export const AAPS_ATTEMPT_TIME_ZONE = 'Europe/Warsaw';

export type AapsWaitReason = 'insufficient_memory' | 'outside_build_window';

export interface WaitingCopy {
  /** „Czeka na wolne zasoby serwera.” */
  lead: string;
  /** „Następna próba o {time}.” */
  next: string;
  /** „próba {n}.” Shown only when `attemptCount` is 1 or more (`0` means the host has not retried yet). */
  attempt: string;
  reason: Record<AapsWaitReason, string>;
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
 * One stable sentence for the live region. It depends only on the build fields, so a 10 s poll that
 * returns the same wait does not change the string and is not announced again.
 */
export function waitingStatusText(
  build: { nextAttemptAt?: string | null; attemptCount?: number; waitReason?: AapsWaitReason | null },
  copy: WaitingCopy,
  locale: string,
): string {
  const parts: string[] = [copy.lead];
  if (build.nextAttemptAt) {
    const time = formatWarsawClock(build.nextAttemptAt, locale);
    if (time) parts.push(fill(copy.next, { time }));
  }
  if (typeof build.attemptCount === 'number' && Number.isFinite(build.attemptCount) && build.attemptCount >= 1) {
    parts.push(fill(copy.attempt, { n: build.attemptCount }));
  }
  if (build.waitReason) parts.push(copy.reason[build.waitReason]);
  return parts.join(' ');
}

/** The detail the 409 alert shows. A blank `detail` falls back to `title` so the alert is never empty. */
export function versionUnavailableDetail(p: Pick<ProblemDetails, 'detail' | 'title'>): string {
  const detail = p.detail?.trim();
  return detail ? detail : p.title;
}
