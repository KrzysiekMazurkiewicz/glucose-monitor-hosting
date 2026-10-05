import type { TFunction } from 'i18next';
import type {
  AdminLimitBound,
  AdminLimitField,
  AdminLimitValues,
  AdminLimitsDto,
  AdminLimitsPreviewDto,
  AdminLimitsState,
  CapacityStatus,
  ProblemDetails,
} from '@/api/types';
import { ADMIN_LIMIT_FIELDS, PREVIEW_ACCOUNTS_MAX } from '@/api/types';
import { mb } from '@/features/admin/console/shared';
import { formatNumber } from '@/lib/format';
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
  return Number.isSafeInteger(n) ? n : null;
}

export type LimitIssue = 'type' | 'min' | 'max';

/** A negative whole number (“-1”, “ -5 ”): a perfectly good integer, but below every minimum of the panel. Not the same as “not a whole number”. */
export function isNegativeWhole(raw: string): boolean {
  const s = raw.trim();
  return /^-\d+$/.test(s) && Number(s) < 0;
}

/**
 * Local check for the calculator's account count. There is no local ceiling:
 * 1_000_000 is valid, and anything above it is sent so the server can answer 422.
 */
export function accountsIssue(raw: string): LimitIssue | null {
  if (parseWhole(raw) !== null) return null;
  return isNegativeWhole(raw) ? 'min' : 'type';
}

/** 422 `validation_failed` whose `errors[]` name the `accounts` field. `max` comes from the English message, else the contract ceiling. */
export function accountsServerIssue(p: ProblemDetails): { issue: LimitIssue; max: number } | null {
  if (p.status !== 422 || p.code !== 'validation_failed') return null;
  const err = p.errors?.find((e) => e.field === 'accounts');
  if (!err) return null;
  const issue: LimitIssue = err.code === 'min' || err.code === 'max' || err.code === 'type' ? err.code : 'type';
  const matched = err.message?.match(/(\d+)\s*$/);
  const parsed = matched ? Number(matched[1]) : Number.NaN;
  return { issue, max: Number.isSafeInteger(parsed) ? parsed : PREVIEW_ACCOUNTS_MAX };
}

export function limitIssue(raw: string, bound: AdminLimitBound): LimitIssue | null {
  const n = parseWhole(raw);
  if (n === null) return isNegativeWhole(raw) ? 'min' : 'type';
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
  if (total == null || free == null || !Number.isFinite(total) || !Number.isFinite(free) || !Number.isFinite(worst) || !Number.isFinite(current) || total <= 0) return null;
  const growth = Math.max(0, worst - current);
  const base = total - free;
  const now = (base / total) * 100;
  const worstPct = ((base + growth) / total) * 100;
  if (!Number.isFinite(now) || !Number.isFinite(worstPct)) return null;
  return { now, worst: worstPct };
}

export function builderFillPct(p: AdminLimitsPreviewDto): number | null {
  const used = p.builders.worstCaseMinutes;
  const cap = p.builders.windowMinutes;
  if (!Number.isFinite(used) || !Number.isFinite(cap) || cap <= 0) return null;
  const pct = (used / cap) * 100;
  return Number.isFinite(pct) ? pct : null;
}

function phrase(t: TFunction, lang: string, table: Record<PluralCat, string>, n: number, extra?: Record<string, unknown>): string {
  return tl(t, table[pluralCat(lang, n)]!, { n, ...extra });
}

/** “95 z 180 minut” — the unit follows the window (the number after “z”). */
export function minutesSpan(t: TFunction, lang: string, used: number, window: number): string {
  if (!Number.isFinite(used) || !Number.isFinite(window)) return '—';
  // liczby przez formatNumber (przecinek dziesiętny w PL), jak reszta panelu; surowe 1507.8 wyglądało inaczej niż „1507,8” kilka linii niżej
  return tl(t, MIN[pluralCat(lang, window)], { used: formatNumber(used, lang, 1), window: formatNumber(window, lang, 0) });
}

export function durationPhrase(t: TFunction, lang: string, totalMinutes: number): string {
  if (!Number.isFinite(totalMinutes) || totalMinutes < 0) return '—';
  // pełne minuty: ułamek (1507,8) i szum zmiennoprzecinkowy (27.799999999999955) nie trafiają do zdania
  const whole = Math.round(totalMinutes);
  const h = Math.floor(whole / 60);
  const m = whole % 60;
  const parts = [h ? phrase(t, lang, HOUR, h) : '', m || !h ? phrase(t, lang, MINUTE, m) : ''].filter(Boolean);
  return parts.join(' ');
}

export function fitSentence(t: TFunction, lang: string, n: number): string {
  return phrase(t, lang, FIT, n);
}

export function impactSentence(t: TFunction, lang: string, n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n <= 0) return tl(t, 'lim_impact_none');
  return phrase(t, lang, IMPACT, n);
}

/** One sentence from the preview. Sizes and plurals are formatting; the figures come from the server. */
export function limitsSummary(t: TFunction, lang: string, p: AdminLimitsPreviewDto): string {
  const accounts = Number.isFinite(p.assumptions.accounts) ? phrase(t, lang, ACC, p.assumptions.accounts) : '—';
  const minutes = minutesSpan(t, lang, p.builders.worstCaseMinutes, p.builders.windowMinutes);
  const freeMb = p.assumptions.diskFreeMb;
  if (p.disk.status !== 'unknown' && freeMb != null) {
    return tl(t, 'lim_sum', { accounts, used: mb(p.disk.worstCaseMb, lang), free: mb(freeMb, lang), minutes });
  }
  return tl(t, 'lim_sum_builders', { accounts, minutes });
}

/**
 * Czy zapis pogorszyłby pojemność względem zapisanych limitów. Najgorszy przypadek (dysk i czas budowania) rośnie wyłącznie z buildsPerDay, apkFiles
 * i apkStorageMb: fileDays i dataAfterSuspendDays nie wchodzą do tych liczb. Zmiana, która żadnego z tych trzech nie podnosi, nie może więc pogorszyć
 * wyniku kalkulatora: zapis nie powinien być blokowany tylko dlatego, że już teraz się nie mieści (inaczej nie da się nawet obniżyć limitu).
 */
export function worsensCapacity(saved: AdminLimitValues, draft: AdminLimitValues): boolean {
  return draft.buildsPerDay > saved.buildsPerDay || draft.apkFiles > saved.apkFiles || draft.apkStorageMb > saved.apkStorageMb;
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
