import type { TFunction } from 'i18next';
import type {
  AdminLimitBound,
  AdminLimitField,
  AdminLimitValues,
  AdminLimitsDto,
  AdminLimitsPreviewDto,
  AdminLimitsState,
  CapacityStatus,
} from '@/api/types';
import { ADMIN_LIMIT_FIELDS } from '@/api/types';
import { mb } from '@/features/admin/console/shared';
import { tl } from '@/lib/i18nHelpers';

export type PluralCat = 'one' | 'few' | 'many' | 'other';

export function pluralCat(lang: string, n: number): PluralCat {
  const c = new Intl.PluralRules(lang).select(n);
  return c === 'one' || c === 'few' || c === 'many' ? c : 'other';
}

const ACC = { one: 'lim_acc_one', few: 'lim_acc_few', many: 'lim_acc_many', other: 'lim_acc_other' } as const;
const MIN = { one: 'lim_min_one', few: 'lim_min_few', many: 'lim_min_many', other: 'lim_min_other' } as const;
const FIT = { one: 'lim_fit_one', few: 'lim_fit_few', many: 'lim_fit_many', other: 'lim_fit_other' } as const;
const IMPACT = { one: 'lim_impact_one', few: 'lim_impact_few', many: 'lim_impact_many', other: 'lim_impact_other' } as const;
const HOUR = { one: 'lim_h_one', few: 'lim_h_few', many: 'lim_h_many', other: 'lim_h_other' } as const;
const MINUTE = { one: 'lim_m_one', few: 'lim_m_few', many: 'lim_m_many', other: 'lim_m_other' } as const;

export function limitsReady(l: AdminLimitsDto): l is AdminLimitsState {
  if (typeof l.version !== 'number' || !l.bounds || !l.defaults) return false;
  return ADMIN_LIMIT_FIELDS.every((f) => {
    const b = l.bounds?.[f];
    return !!b && typeof b.min === 'number' && typeof b.max === 'number' && typeof l.defaults?.[f] === 'number';
  });
}

export function valuesOf(l: AdminLimitValues): AdminLimitValues {
  return {
    buildsPerDay: l.buildsPerDay,
    apkFiles: l.apkFiles,
    apkStorageMb: l.apkStorageMb,
    fileDays: l.fileDays,
    dataAfterSuspendDays: l.dataAfterSuspendDays,
  };
}

/** Whole number, or null when the text is not one (empty, decimal, junk). */
export function parseWhole(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) ? n : null;
}

export type LimitIssue = 'type' | 'min' | 'max';

export function limitIssue(raw: string, bound: AdminLimitBound): LimitIssue | null {
  const n = parseWhole(raw);
  if (n === null) return 'type';
  if (n < bound.min) return 'min';
  if (n > bound.max) return 'max';
  return null;
}

export function changedFields(saved: AdminLimitValues, draft: AdminLimitValues): Partial<AdminLimitValues> {
  const out: Partial<AdminLimitValues> = {};
  for (const f of ADMIN_LIMIT_FIELDS) if (draft[f] !== saved[f]) out[f] = draft[f];
  return out;
}

export function overallStatus(p: AdminLimitsPreviewDto): CapacityStatus {
  const xs = [p.disk.status, p.builders.status];
  if (xs.includes('over')) return 'over';
  if (xs.includes('warn')) return 'warn';
  if (xs.includes('unknown')) return 'unknown';
  return 'ok';
}

/** Disk fill the preview status uses: (bytes already on the disk + APK growth) / disk size, as a percent. */
export function diskFillPct(p: AdminLimitsPreviewDto): { now: number; worst: number } | null {
  const total = p.assumptions.diskTotalMb;
  const free = p.assumptions.diskFreeMb;
  const worst = p.disk.worstCaseMb;
  const current = p.disk.currentUsedMb;
  if (total == null || free == null || worst == null || current == null || total <= 0) return null;
  const growth = Math.max(0, worst - current);
  const base = total - free;
  return { now: (base / total) * 100, worst: ((base + growth) / total) * 100 };
}

export function builderFillPct(p: AdminLimitsPreviewDto): number | null {
  const used = p.builders.worstCaseMinutes;
  const cap = p.builders.windowMinutes;
  if (used == null || cap == null || cap <= 0) return null;
  return (used / cap) * 100;
}

function phrase(t: TFunction, lang: string, table: Record<PluralCat, string>, n: number, extra?: Record<string, unknown>): string {
  return tl(t, table[pluralCat(lang, n)]!, { n, ...extra });
}

/** “95 z 180 minut” — the unit follows the window (the number after “z”). */
export function minutesSpan(t: TFunction, lang: string, used: number, window: number): string {
  return tl(t, MIN[pluralCat(lang, window)], { used, window });
}

export function durationPhrase(t: TFunction, lang: string, totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const parts = [h ? phrase(t, lang, HOUR, h) : '', m || !h ? phrase(t, lang, MINUTE, m) : ''].filter(Boolean);
  return parts.join(' ');
}

export function fitSentence(t: TFunction, lang: string, n: number): string {
  return phrase(t, lang, FIT, n);
}

export function impactSentence(t: TFunction, lang: string, n: number): string {
  if (n <= 0) return tl(t, 'lim_impact_none');
  return phrase(t, lang, IMPACT, n);
}

/** One sentence from the preview. Sizes and plurals are formatting; the figures come from the server. */
export function limitsSummary(t: TFunction, lang: string, p: AdminLimitsPreviewDto): string {
  const accounts = phrase(t, lang, ACC, p.assumptions.accounts);
  const diskKnown = p.disk.status !== 'unknown' && p.disk.worstCaseMb != null && p.assumptions.diskFreeMb != null;
  const buildersKnown = p.builders.worstCaseMinutes != null && p.builders.windowMinutes != null && p.builders.status !== 'unknown';
  const used = diskKnown ? mb(p.disk.worstCaseMb!, lang) : '';
  const free = diskKnown ? mb(p.assumptions.diskFreeMb!, lang) : '';
  const minutes = buildersKnown ? minutesSpan(t, lang, p.builders.worstCaseMinutes!, p.builders.windowMinutes!) : '';
  if (diskKnown && buildersKnown) return tl(t, 'lim_sum', { accounts, used, free, minutes });
  if (diskKnown) return tl(t, 'lim_sum_disk', { accounts, used, free });
  if (buildersKnown) return tl(t, 'lim_sum_builders', { accounts, minutes });
  return tl(t, 'lim_sum_none', { accounts });
}

export interface Relief {
  /** The limit that is furthest over capacity. Null when the preview does not say which resource failed. */
  field: AdminLimitField | null;
  /** A lower in-range value that brings that resource to 100% or under. Null when the numbers do not yield one. */
  value: number | null;
}

function diskRatio(p: AdminLimitsPreviewDto): number | null {
  const fill = diskFillPct(p);
  return fill ? fill.worst / 100 : null;
}

function builderRatio(p: AdminLimitsPreviewDto): number | null {
  const fill = builderFillPct(p);
  return fill == null ? null : fill / 100;
}

function diskDriver(limits: AdminLimitValues, avgApkMb: number): 'apkStorageMb' | 'apkFiles' {
  if (avgApkMb <= 0) return 'apkStorageMb';
  return limits.apkStorageMb <= limits.apkFiles * avgApkMb ? 'apkStorageMb' : 'apkFiles';
}

function accept(field: AdminLimitField, value: number, limits: AdminLimitValues, bounds: Record<AdminLimitField, AdminLimitBound>): number | null {
  if (!Number.isInteger(value) || value >= limits[field]) return null;
  const b = bounds[field];
  if (value < b.min || value > b.max) return null;
  return value;
}

/**
 * Which limit to lower, and a concrete step when the preview numbers determine one.
 * This is the only arithmetic the screen does beyond formatting: it scales one limit
 * so the reported worst case lands inside the reported capacity.
 */
export function suggestRelief(p: AdminLimitsPreviewDto, limits: AdminLimitValues, bounds: Record<AdminLimitField, AdminLimitBound>): Relief {
  const dOver = p.disk.status === 'over';
  const bOver = p.builders.status === 'over';
  if (!dOver && !bOver) return { field: null, value: null };
  const dR = diskRatio(p) ?? 0;
  const bR = builderRatio(p) ?? 0;
  const field: AdminLimitField = dOver && (!bOver || dR >= bR) ? diskDriver(limits, p.assumptions.avgApkMb.value) : 'buildsPerDay';
  const accounts = p.assumptions.accounts;
  if (accounts <= 0) return { field, value: null };

  if (field === 'buildsPerDay') {
    const avg = p.assumptions.avgBuildMinutes.value;
    const conc = p.assumptions.builderConcurrency;
    const win = p.builders.windowMinutes;
    if (!avg || !conc || !win) return { field, value: null };
    let value = Math.floor((win * conc) / (accounts * avg));
    while (value >= bounds.buildsPerDay.min && Math.ceil((accounts * value * avg) / conc) > win) value -= 1;
    return { field, value: accept(field, value, limits, bounds) };
  }

  const total = p.assumptions.diskTotalMb;
  const free = p.assumptions.diskFreeMb;
  const current = p.disk.currentUsedMb;
  const avg = p.assumptions.avgApkMb.value;
  if (total == null || free == null || current == null || avg <= 0) return { field, value: null };
  const budget = free + current;
  let value = field === 'apkStorageMb' ? Math.floor(budget / accounts) : Math.floor(budget / accounts / avg);
  const worstOf = (v: number) => accounts * (field === 'apkStorageMb' ? Math.min(limits.apkFiles * avg, v) : Math.min(v * avg, limits.apkStorageMb));
  while (value >= bounds[field].min && worstOf(value) > budget) value -= 1;
  return { field, value: accept(field, value, limits, bounds) };
}
