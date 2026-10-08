import { Activity, CreditCard, DatabaseBackup, ExternalLink, Gift, Hammer, LayoutDashboard, LogOut, Menu, Search, Server, Settings as SettingsIcon, Tag, Users, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useApi, useMockControl } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { HostBackupPanelDto } from '@/api/types';
import { config } from '@/config';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { LogoMark } from '@/components/Logo';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/AuthContext';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';
import { fill } from '@/features/account/live/text';
import { consoleText } from './consoleText';
import { Builds, Logs, Settings } from './console/Builds';
import { SidebarVersion } from './SystemVersion';
import { Pricing } from './console/Pricing';
import { Backups } from './console/Backups';
import { ClientDrawer } from './console/ClientDrawer';
import { Clients } from './console/Clients';
import { GrantDialog, Grants } from './console/Grants';
import { attentionCount, Overview, useAttention } from './console/Overview';
import { useAttentionData } from './console/attention';
import { Payments } from './console/Payments';
import { Resources } from './console/Resources';
import { btnPrimary, ConsoleCtx, SCREENS, type ConsoleData, type Screen, useConsole } from './console/shared';

/* the admin console (/admin, /admin/:screen) – the "Panel admina" mock-up: a dark sidebar, a top bar and 8 screens.
   Only the admin part of the product; the customer account (/dashboard) is untouched. */

const NAV: { group: 'business' | 'system' | 'config'; items: { s: Screen; icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }> }[] }[] = [
  { group: 'business', items: [{ s: 'overview', icon: LayoutDashboard }, { s: 'clients', icon: Users }, { s: 'grants', icon: Gift }, { s: 'payments', icon: CreditCard }] },
  { group: 'system', items: [{ s: 'resources', icon: Server }, { s: 'builds', icon: Hammer }, { s: 'backups', icon: DatabaseBackup }, { s: 'logs', icon: Activity }] },
  { group: 'config', items: [{ s: 'pricing', icon: Tag }, { s: 'settings', icon: SettingsIcon }] },
];

const SCREEN_EL: Record<Screen, ComponentType> = { overview: Overview, clients: Clients, resources: Resources, grants: Grants, payments: Payments, builds: Builds, backups: Backups, logs: Logs, pricing: Pricing, settings: Settings };

const notInBackendAsNull = <T,>(p: Promise<T>): Promise<T | null> => p.catch((e: unknown) => (toProblem(e).code === 'not_in_backend' ? null : Promise.reject(e)));
/** a server without the backup panel answers 503 backup_not_configured: for the "needs attention" list that is "nothing to report", not an error */
const backupsNotConfiguredAsNull = (p: Promise<HostBackupPanelDto>): Promise<HostBackupPanelDto | null> => p.catch((e: unknown) => (toProblem(e).code === 'backup_not_configured' ? null : Promise.reject(e)));
/** the backup alerts are looked at again this often (the screen itself refreshes when the admin acts) */
const BACKUPS_REFRESH_MS = 5 * 60_000;

export function AdminPage() {
  const { t } = useTranslation();
  const { session } = useAuth();
  const owner = session?.role === 'admin';

  if (session === null) return <Page><Skeleton className="h-40" /></Page>;
  if (!owner) {
    const customer = session.authenticated;
    return (
      <Page narrow>
        <PageHeading title={t('a_forbidden_h')} />
        <Banner tone="warn" role="alert" title={t('a_forbidden_h')} data-testid="admin-forbidden">
          <p>{customer ? t('a_customer_forbidden_p') : t('a_forbidden_p')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {customer ? <Link to="/dashboard" className={cn(buttonVariants({ size: 'sm' }), 'no-underline')}>{t('nav_dash')}</Link> : null}
            <Link to="/admin/login" className={cn(buttonVariants({ size: 'sm', variant: customer ? 'secondary' : 'primary' }), 'no-underline')}>{t('a_signin_admin')}</Link>
          </div>
        </Banner>
      </Page>
    );
  }
  return <AdminConsole />;
}

function AdminConsole() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const T = useMemo(() => consoleText(lang), [lang]);
  const api = useApi();
  const nav = useNavigate();
  const { screen: param } = useParams();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [grantFor, setGrantFor] = useState<{ sub?: string } | null>(null);
  const [menu, setMenu] = useState(false);
  // goes up with reloadAll(): the screens that read their own data (the list of clients, the client drawer) read it again
  const [epoch, setEpoch] = useState(0);
  const screen = (SCREENS as string[]).includes(param ?? 'overview') ? ((param ?? 'overview') as Screen) : null;

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(q), 250);
    return () => window.clearTimeout(id);
  }, [q]);

  // the sums of the clients, counted by the server over all pages (not narrowed by the top search): the Overview tiles and the badge of the sidebar
  const stats = useAsync((s) => api.listAdminCustomerPage({ status: 'all', limit: 1 }, { signal: s }), [api]);
  // clients with a payment to chase, and payments received while the account was suspended by an admin and not yet refunded (GET /v1/admin/accounts → unrefundedPayments):
  // every page of the server's answer, not the first 200 rows
  const pastDue = useAsync((s) => api.listAdminCustomers({ status: 'past_due' }, { signal: s }), [api]);
  const refunds = useAsync((s) => api.listAdminCustomers({ status: 'refund' }, { signal: s }), [api]);
  // clients whose set-up failed after a payment (status=failed), every page: their rows in "needs attention" (PR-19 on the lists of PR-20)
  const failedSetup = useAsync((s) => api.listAdminCustomers({ status: 'failed' }, { signal: s }), [api]);
  const instances = useAsync((s) => api.listAdminInstances({ signal: s }), [api]);
  // grants and activity are "brak w backendzie" for now: null = the screens hide what depends on them
  const grants = useAsync((s) => notInBackendAsNull(api.listAdminGrants({ signal: s })), [api]);
  const activity = useAsync((s) => notInBackendAsNull(api.getAdminActivity({ signal: s })), [api]);
  // the manifest of the backup container: its `alerts[]` join the "needs attention" list (a failed read just leaves the list without them)
  const backups = useAsync((s) => backupsNotConfiguredAsNull(api.getHostBackups({ signal: s })), [api]);
  // the cases that wait for a human: billing events by status (not the latest 50) and the server's counts; "needs attention", the top bar and Payments share them
  const attention = useAttentionData();
  const reloadBackups = backups.reload;
  useEffect(() => {
    const id = window.setInterval(reloadBackups, BACKUPS_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [reloadBackups]);

  const client = params.get('client');
  const data: ConsoleData = {
    T,
    lang,
    stats,
    pastDue,
    failedSetup,
    refunds,
    instances,
    grants,
    activity,
    backups,
    attention,
    q: debounced,
    epoch,
    openClient: (sub) => setParams((p) => { const n = new URLSearchParams(p); n.set('client', sub); return n; }),
    openGrant: (sub) => setGrantFor({ sub }),
    go: (s) => { setMenu(false); nav(s === 'overview' ? '/admin' : `/admin/${s}`); },
    reloadAll: () => { stats.reload(); pastDue.reload(); failedSetup.reload(); refunds.reload(); instances.reload(); grants.reload(); activity.reload(); backups.reload(); attention.reload(); setEpoch((e) => e + 1); },
  };

  if (!screen) return <Navigate to="/admin" replace />;
  // the session has no 2FA claim (admin-no-2fa): every /v1/admin/* answers 403 admin_2fa_required → sign in again through /admin/login
  if ([stats.error, refunds.error, instances.error].some((e) => e?.code === 'admin_2fa_required')) {
    return (
      <Page narrow>
        <PageHeading title={t('a_2fa_h')} />
        <Banner tone="warn" role="alert" title={t('a_2fa_h')} data-testid="admin-2fa-required">
          <p>{t('a_2fa_p')}</p>
          <Link to="/admin/login" className={cn(buttonVariants({ size: 'sm' }), 'mt-2 no-underline')}>{t('a_signin_admin')}</Link>
        </Banner>
      </Page>
    );
  }

  const El = SCREEN_EL[screen];
  return (
    <ConsoleCtx.Provider value={data}>
      <div className="flex min-h-dvh max-w-full overflow-x-hidden bg-[#F6F4EF] text-foreground dark:bg-background" data-testid="admin-console">
        <Sidebar screen={screen} open={menu} onClose={() => setMenu(false)} />
        <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
          <Topbar q={q} setQ={setQ} onMenu={() => setMenu(true)} />
          <div className="mx-auto flex w-full min-w-0 max-w-[1320px] flex-col gap-5 px-4 py-6 sm:px-8 sm:py-7" data-testid={`admin-screen-${screen}`}>
            <El />
          </div>
        </div>
      </div>
      {client ? <ClientDrawer subscriptionId={client} onClose={() => setParams((p) => { const n = new URLSearchParams(p); n.delete('client'); return n; })} /> : null}
      {grantFor ? <GrantDialog initial={grantFor.sub} onClose={() => setGrantFor(null)} /> : null}
    </ConsoleCtx.Provider>
  );
}

function Sidebar({ screen, open, onClose }: { screen: Screen; open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { T, stats, refunds, grants } = useConsole();
  const { session, signOut } = useAuth();
  const { toast } = useLive();
  const nav = useNavigate();
  const mock = !!useMockControl();
  const [signingOut, setSigningOut] = useState(false);
  const badge: Partial<Record<Screen, number>> = {
    clients: stats.data?.counts.past_due,
    grants: grants.data?.length,
    payments: refunds.data?.reduce((a, c) => a + c.unrefundedPayments.length, 0),
  };

  // POST /v1/auth/logout (admin too: it bumps token_version, so the admin token is dead everywhere), then the local session is cleared
  async function adminSignOut() {
    setSigningOut(true);
    const revoked = await signOut();
    if (revoked === null) {
      setSigningOut(false); // the push question was closed: still signed in (AUD-026)
      return;
    }
    toast(revoked ? t('a_signout_done') : t('a_signout_failed'));
    nav('/admin/login', { replace: true });
  }

  return (
    <div className="lg:w-[248px] lg:shrink-0 lg:bg-[#12201E]">
      {open ? <button type="button" aria-label={T.close} onClick={onClose} className="fixed inset-0 z-60 bg-black/40 lg:hidden" /> : null}
      <nav
        aria-label={t('admin_h')}
        className={cn(
          'fixed inset-y-0 left-0 z-61 flex w-[248px] shrink-0 flex-col gap-1 overflow-y-auto bg-[#12201E] px-3 py-5 text-[#C9D3D1] transition-transform lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
        )}
        data-testid="admin-sidebar"
      >
        <div className="flex items-center gap-2.5 px-2.5 pb-4">
          <LogoMark />
          <span className="text-[1.05rem] font-extrabold tracking-[-0.02em] text-white">{config.brand}</span>
          <span className="rounded-md bg-[#2A3A37] px-1.5 py-0.5 text-[0.62rem] font-extrabold tracking-[0.08em] text-[#9FE0C4]">{T.admin}</span>
          <button type="button" onClick={onClose} aria-label={T.close} className="ml-auto grid h-8 w-8 place-items-center rounded-lg hover:bg-white/10 lg:hidden"><X aria-hidden="true" className="h-4 w-4" /></button>
        </div>
        <span className={cn('mx-2.5 mb-3 self-start rounded-full px-2.5 py-1 text-[0.69rem] font-bold', mock ? 'bg-[#3A3220] text-[#F0C987]' : 'bg-[#1E3A30] text-[#9FE0C4]')}>● {mock ? T.envMock : T.env}</span>
        {NAV.map((g) => (
          <div key={g.group} className="flex flex-col gap-0.5 pb-3">
            <span className="px-2.5 pb-1.5 pt-2 text-[0.62rem] font-bold uppercase tracking-[0.12em] text-[#7D8A88]">{T.groups[g.group]}</span>
            <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
              {g.items.map(({ s, icon: Icon }) => {
                const on = s === screen;
                const n = badge[s];
                return (
                  <li key={s}>
                    <Link
                      to={s === 'overview' ? '/admin' : `/admin/${s}`}
                      onClick={() => { onClose(); }}
                      aria-current={on ? 'page' : undefined}
                      className={cn('flex h-10 items-center gap-3 rounded-[10px] px-2.5 text-[0.875rem] font-semibold no-underline', on ? 'bg-[#22332F] text-white' : 'text-[#C9D3D1] hover:bg-white/5 hover:text-white')}
                      data-testid={`admin-nav-${s}`}
                    >
                      <Icon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
                      <span className="flex-1">{T.nav[s]}</span>
                      {n ? <span className={cn('min-w-[22px] rounded-full px-1.5 text-center text-[0.69rem] font-extrabold leading-5', s === 'grants' ? 'bg-[#3A3254] text-[#C9BEE3]' : 'bg-[#4A3A1A] text-[#F0C987]')}>{n}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        <div className="mt-auto flex flex-col gap-2 border-t border-white/10 px-1 pt-4">
          <div className="flex min-w-0 items-center gap-2.5 px-1.5">
            <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-[#2A3A37] text-[0.75rem] font-extrabold text-white">{(session?.email ?? 'A').slice(0, 1).toUpperCase()}</span>
            <span className="flex min-w-0 flex-col"><span className="truncate text-[0.8rem] font-bold text-white">{session?.email ?? 'admin'}</span><span className="text-[0.69rem] text-[#7D8A88]">{T.ownerRole}</span></span>
          </div>
          <div className="flex gap-1.5">
            <Link to="/" className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[9px] text-[0.8rem] font-semibold text-[#C9D3D1] no-underline hover:bg-white/5 hover:text-white"><ExternalLink aria-hidden="true" className="h-4 w-4" />{T.site}</Link>
            <button type="button" disabled={signingOut} onClick={() => void adminSignOut()} title={t('signout_hint')} data-testid="admin-signout" className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-[9px] text-[0.8rem] font-semibold text-[#C9D3D1] hover:bg-white/5 hover:text-white disabled:opacity-50">
              <LogOut aria-hidden="true" className="h-4 w-4" />{t('signout')}
            </button>
          </div>
          <SidebarVersion />
        </div>
      </nav>
    </div>
  );
}

function Topbar({ q, setQ, onMenu }: { q: string; setQ: (v: string) => void; onMenu: () => void }) {
  const { T, lang, openGrant, go, attention } = useConsole();
  const att = useAttention(null);
  const cases = attentionCount(att);
  // a read of the cases that failed is not "all normal": the overview then says what could not be read, and offers to read it again
  const unread = [attention.review, attention.failed, attention.counts].some((a) => a.status === 'error');
  const date = new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  return (
    <header className="sticky top-0 z-40 flex items-center gap-3 border-b border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:px-8">
      <button type="button" onClick={onMenu} aria-label={T.menu} className="grid h-10 w-10 shrink-0 place-items-center rounded-[10px] border border-border lg:hidden"><Menu aria-hidden="true" className="h-5 w-5" /></button>
      <div className="relative min-w-0 max-w-[420px] flex-1">
        <label htmlFor="adm-q" className="sr-only">{T.search}</label>
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input
          id="adm-q"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') go('clients'); }}
          placeholder={T.search}
          className="h-10 w-full rounded-[11px] border border-border bg-surface2/60 pl-9 pr-3 text-[0.875rem]"
        />
      </div>
      <button type="button" onClick={() => go('overview')} className={cn('hidden h-8 items-center gap-2 whitespace-nowrap rounded-full px-3 text-[0.75rem] font-bold md:flex', cases || unread ? 'bg-[#FBF0DE] text-[#9A5B10]' : 'bg-[#E4F4EC] text-[#0B7A52]')} data-testid="admin-health">
        <span aria-hidden="true" className={cn('h-2 w-2 rounded-full', cases || unread ? 'bg-[#C77A12]' : 'bg-[#16A36E]')} />
        {cases ? fill(T.toCheck, { n: cases }) : unread ? T.att.unread : T.allOk}
      </button>
      <span className="ml-auto hidden whitespace-nowrap text-[0.8rem] text-muted first-letter:uppercase xl:inline">{date}</span>
      <button type="button" onClick={() => openGrant()} className={cn(btnPrimary, 'ml-auto shrink-0 xl:ml-0')} data-testid="admin-grant-open">{T.grant}</button>
    </header>
  );
}
