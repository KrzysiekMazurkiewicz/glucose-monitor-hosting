import { localeOf } from '@/config';
import type { Currency, Iso } from '@/api/types';

/** PLN and USD stay themselves. Anything else is shown as EUR. */
export function moneyCurrency(code: string): Currency {
  return code === 'PLN' || code === 'USD' ? code : 'EUR';
}

/** minor units (cents/grosze) → localised currency string; whole amounts without decimals. */
export function formatMoney(minor: number, currency: Currency, lang: string): string {
  const major = minor / 100;
  const whole = Number.isInteger(major);
  return new Intl.NumberFormat(localeOf(lang), {
    style: 'currency',
    currency,
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(major);
}

export function formatDate(iso: Iso | Date, lang: string): string {
  return new Intl.DateTimeFormat(localeOf(lang), { dateStyle: 'medium' }).format(new Date(iso));
}

export function formatDateTime(iso: Iso | Date, lang: string): string {
  return new Intl.DateTimeFormat(localeOf(lang), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

const DASH = '—';

function finite(n: number | null | undefined): n is number {
  return typeof n === 'number' && Number.isFinite(n);
}

export function formatNumber(n: number | null | undefined, lang: string, digits = 1): string {
  if (!finite(n)) return DASH;
  return new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: digits, minimumFractionDigits: 0 }).format(n);
}

export function formatPercent(pct: number | null | undefined, lang: string): string {
  if (!finite(pct)) return DASH;
  return `${new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(pct)}\u00A0%`;
}

export function formatBytes(bytes: number | null | undefined, lang: string): string {
  if (!finite(bytes)) return DASH;
  const mb = bytes / (1024 * 1024);
  return `${new Intl.NumberFormat(localeOf(lang), { maximumFractionDigits: 1, minimumFractionDigits: 1 }).format(mb)} MB`;
}

export type AgoUnit = { key: 'ago_min' | 'ago_h' | 'ago_d'; n: number };

export function agoParts(iso: Iso, now: number = Date.now()): AgoUnit {
  const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
  if (min < 60) return { key: 'ago_min', n: Math.max(1, min) };
  if (min < 60 * 48) return { key: 'ago_h', n: Math.round(min / 60) };
  return { key: 'ago_d', n: Math.round(min / 1440) };
}

export function addDaysIso(days: number, from: number = Date.now()): Iso {
  return new Date(from + days * 86_400_000).toISOString();
}

export function addMonthsIso(months: number, from: number = Date.now()): Iso {
  const d = new Date(from);
  d.setMonth(d.getMonth() + months);
  return d.toISOString();
}

/** yearly saving in percent vs. 12 × monthly (0 when free). */
export function savingPct(month: number, year: number): number {
  return month > 0 ? Math.round((1 - year / (month * 12)) * 100) : 0;
}
