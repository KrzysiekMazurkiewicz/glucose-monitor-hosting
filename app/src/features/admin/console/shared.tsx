import { Info } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { AdminActivityDto, AdminCustomerDto, AdminCustomersPageDto, AdminGrantDto, AdminInstancesDto, Currency, HostBackupPanelDto, ProblemDetails } from '@/api/types';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Skeleton } from '@/components/ui/skeleton';
import type { Async } from '@/lib/async';
import { formatMoney, moneyCurrency } from '@/lib/format';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import type { ConsoleText } from '../consoleText';
import type { AttentionData } from './attention';

/* the admin console's shared data and small building blocks (1:1 the "Panel admina" mock-up) */

export type Screen = 'overview' | 'clients' | 'resources' | 'grants' | 'payments' | 'builds' | 'backups' | 'logs' | 'pricing' | 'settings';
export const SCREENS: Screen[] = ['overview', 'clients', 'resources', 'grants', 'payments', 'builds', 'backups', 'logs', 'pricing', 'settings'];

export type ClientStatus = 'active' | 'trial' | 'failed' | 'unpaid' | 'granted' | 'suspended' | 'provisionFailed';

export interface ConsoleData {
  T: ConsoleText;
  lang: string;
  /**
   * The sums of the clients as the server counted them over ALL pages (GET /v1/admin/accounts, one row asked for): the Overview tiles and the badge of the sidebar.
   * Not narrowed by the top search. The list itself (search, chips, pages) is read by the Clients screen.
   */
  stats: Async<AdminCustomersPageDto>;
  /** clients with a payment to chase (GET /v1/admin/accounts, status=past_due), every page: the "needs attention" list */
  pastDue: Async<AdminCustomerDto[]>;
  /** clients whose set-up failed after a payment (GET /v1/admin/accounts, status=failed), every page: the "needs attention" list (PR-19) */
  failedSetup: Async<AdminCustomerDto[]>;
  /** clients with payments to refund (GET /v1/admin/accounts, status=refund), every page */
  refunds: Async<AdminCustomerDto[]>;
  instances: Async<AdminInstancesDto>;
  grants: Async<AdminGrantDto[] | null>;
  activity: Async<AdminActivityDto | null>;
  /** GET /v1/admin/backups: the "needs attention" list takes its `alerts[]` from here; null = the server has no backup panel (503 backup_not_configured) */
  backups: Async<HostBackupPanelDto | null>;
  /** the cases that wait for a human (events by status, the server's counts): "needs attention", the top bar and Payments read them; an action reloads them */
  attention: AttentionData;
  q: string;
  /** goes up with every reloadAll(): a screen that reads its own data includes it in its deps to read again */
  epoch: number;
  openClient: (subscriptionId: string) => void;
  openGrant: (subscriptionId?: string) => void;
  go: (s: Screen) => void;
  reloadAll: () => void;
}

export const ConsoleCtx = createContext<ConsoleData | null>(null);
export function useConsole(): ConsoleData {
  const v = useContext(ConsoleCtx);
  if (!v) throw new Error('ConsoleCtx missing');
  return v;
}

/** True when the viewport is at most `maxPx` wide. jsdom's matchMedia matches nothing, so tests keep the wide layout. */
export function useNarrow(maxPx = 767): boolean {
  const query = `(max-width: ${maxPx}px)`;
  const [narrow, setNarrow] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const apply = () => setNarrow(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [query]);
  return narrow;
}

/** the status pill of a client in the mock-up's words; a grant counts only while it lasts (`until` empty or later than `now`, AUD-182) */
export function statusOf(c: AdminCustomerDto, grants: AdminGrantDto[] | null | undefined, now = Date.now()): ClientStatus {
  if (c.accountStatus === 'suspended') return 'suspended';
  // the client status of a failed set-up is only "pending" (backend client-status.ts), so the console reads the internal state (AUD-175)
  if (c.provisioningFailed) return 'provisionFailed';
  if (c.accountStatus === 'past_due') return c.billingMode === 'manual_renewal' ? 'unpaid' : 'failed';
  if (grants?.some((g) => g.subscriptionId === c.id && (g.until === null || Date.parse(g.until) > now))) return 'granted';
  if (c.plan === 'trial') return 'trial';
  return 'active';
}

export const STATUS_TONE: Record<ClientStatus, string> = {
  active: 'bg-[#E4F4EC] text-[#0B7A52]',
  trial: 'bg-[#E3ECF8] text-[#2A5DA8]',
  failed: 'bg-[#FBE4E4] text-[#B42A2A]',
  unpaid: 'bg-[#FBF0DE] text-[#9A5B10]',
  granted: 'bg-[#EEEAF6] text-[#5B4A8A]',
  suspended: 'bg-[#ECE8DF] text-[#4A5654]',
  provisionFailed: 'bg-[#FBE4E4] text-[#B42A2A]',
};

/** tones of the region state and of the state of a server in the registry (same palette as the client status) */
export const REGION_TONE = { active: STATUS_TONE.active, preparing: STATUS_TONE.unpaid } as const;
export const REGISTRY_TONE = { active: STATUS_TONE.active, pending: STATUS_TONE.unpaid, retired: STATUS_TONE.suspended } as const;
/** the pill of a region key (the key is what the admin knows: `eu-central`) */
export const REGION_PILL = 'bg-surface2 text-foreground';

export function Pill({ className, children, testId }: { className: string; children: ReactNode; testId?: string }) {
  return <span className={cn('inline-block whitespace-nowrap rounded-full px-[9px] py-[3px] text-[0.75rem] font-bold', className)} data-testid={testId}>{children}</span>;
}

export const card = 'flex min-w-0 flex-col rounded-xl border border-border bg-surface';
export const h1 = 'm-0 text-[1.875rem] font-extrabold tracking-[-0.035em]';
export const mono = "font-['JetBrains_Mono',ui-monospace,monospace]";
export const btnGhost = 'h-[34px] whitespace-nowrap rounded-[9px] border border-border bg-surface px-3 text-[0.8rem] font-semibold hover:bg-surface2 disabled:opacity-50';
export const btnPrimary = 'h-10 whitespace-nowrap rounded-[11px] bg-primary px-4 text-[0.875rem] font-bold text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#B9C7C3] disabled:opacity-100';

export function PageTitle({ title, sub, children }: { title: string; sub: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 flex-col gap-1">
        <h1 className={cn(h1, 'break-words')}>{title}</h1>
        <span className="max-w-[640px] break-words text-[0.875rem] text-muted">{sub}</span>
      </div>
      {children}
    </div>
  );
}

export function Kpi({ label, value, sub, subClass, onClick, testId }: { label: string; value: string; sub?: string; subClass?: string; onClick?: () => void; testId?: string }) {
  const body = (
    <>
      <span className="text-[0.75rem] font-semibold text-muted">{label}</span>
      <span className="text-[1.875rem] font-extrabold leading-[1.1] tracking-[-0.04em] tabular-nums">{value}</span>
      {sub ? <span className={cn('text-[0.75rem] font-semibold', subClass ?? 'text-muted')}>{sub}</span> : null}
    </>
  );
  const cls = 'flex flex-col gap-1 rounded-2xl border border-border bg-surface px-[18px] py-4 text-left text-foreground';
  return onClick ? <button type="button" onClick={onClick} className={cn(cls, 'hover:border-[#C9C3B6]')} data-testid={testId}>{body}</button> : <div className={cls} data-testid={testId}>{body}</div>;
}

/** what a section shows when the backend has no endpoint for it yet (not_in_backend) or another error */
export function Problem({ problem, onRetry, T }: { problem: ProblemDetails; onRetry?: () => void; T: ConsoleText }) {
  if (problem.code === 'not_in_backend') {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-border bg-surface2/50 px-4 py-3 text-[0.85rem]" data-testid="admin-missing" role="note">
        <Info aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
        <span><b>{T.missing}.</b> {fill(T.missingP, { what: problem.detail ?? '' })}</span>
      </div>
    );
  }
  return <ProblemAlert problem={problem} onRetry={onRetry} className="mb-0!" />;
}

/** renders an async section: skeleton while loading, the backend notice / error, or the content */
export function Section<T>({ a, T, children, h = 'h-32' }: { a: Async<T>; T: ConsoleText; children: (data: NonNullable<T>) => ReactNode; h?: string }) {
  if (a.data !== undefined && a.data !== null) return <>{children(a.data as NonNullable<T>)}</>;
  if (a.status === 'error') return <Problem problem={a.error} onRetry={a.reload} T={T} />;
  return <Skeleton className={cn('w-full', h)} />;
}

export const money = (minor: number, currency: Currency | string, lang: string) => formatMoney(minor, moneyCurrency(currency), lang);

export function agoText(iso: string | null, now: number, T: ConsoleText): string {
  if (!iso) return '—';
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (m < 1) return T.ago.now;
  if (m < 60) return fill(T.ago.min, { n: m });
  if (m < 48 * 60) return fill(T.ago.h, { n: Math.round(m / 60) });
  return fill(T.ago.d, { n: Math.round(m / 1440) });
}

export function plural(forms: Record<string, string>, n: number, lang: string): string {
  const cat = new Intl.PluralRules(lang).select(n);
  return fill(forms[cat] ?? forms.other!, { n });
}

const DASH = '—';

/** Megabytes, or gigabytes from 1024 MB. NaN, Infinity and null are an em dash, never “NaN MB” or “∞ GB”. */
export function mb(v: number | null | undefined, lang: string): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DASH;
  return v >= 1024 ? `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v / 1024)} GB` : `${Math.round(v)} MB`;
}

export function pct(v: number | null | undefined, lang: string): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DASH;
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(v)}%`;
}

/** step path of a series in a 600×h viewBox */
export function linePath(values: number[], w: number, h: number, max = 100): { line: string; area: string } {
  if (!values.length) return { line: '', area: '' };
  const pts = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * w, h - (Math.min(max, v) / max) * (h - 6) - 3] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return { line, area: `${line} L${w},${h} L0,${h} Z` };
}
