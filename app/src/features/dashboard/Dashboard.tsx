import { DeletionCountdown } from './DeletionCountdown';
import { CreditCard, Database, Download, ExternalLink, KeyRound, LifeBuoy, Mail, Plus, RefreshCw, Server, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useApi, useApiMode } from '@/api/context';
import { isSessionLost, toProblem } from '@/api/problem';
import type { BackupsDto, InvoiceDto, MeDto, ProblemDetails, SubscriptionDto } from '@/api/types';
import { Banner } from '@/components/Banner';
import { CopyButton } from '@/components/CopyButton';
import { LegacyHostNote } from '@/components/LegacyHostNote';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/features/auth/AuthContext';
import { useEmailTemplatesAccess } from '@/features/emails/useEmailTemplatesAccess';
import { paidOffered, tierOf, usePlans } from '@/features/plans/usePlans';
import { config } from '@/config';
import { useAsync } from '@/lib/async';
import { agoParts, formatBytes, formatDate, formatDateTime, formatMoney, moneyCurrency } from '@/lib/format';
import { methodLabel, planLabel, tl } from '@/lib/i18nHelpers';
import { useIdempotencyKey } from '@/lib/idempotency';
import { cn } from '@/lib/utils';
import { ChangePlanDialog, ConfirmDialog, DeleteDialog, PayDialog, SecretDialog } from './dialogs';
import { AccountShell } from './AccountNav';
import { isGranted, personSub, shownTier } from '@/features/account/live/billingModel';
import { NightscoutPrefs } from '@/features/account/live/NightscoutPrefs';
import { ExportStatus } from './ExportStatus';
import { useExport } from './useExport';

const card = 'min-w-0';

function Kv({ rows }: { rows: { k: string; v: React.ReactNode; mono?: boolean }[] }) {
  return (
    <dl className="my-3 mb-[18px] grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr] sm:gap-y-2.5">
      {rows.map((r) => (
        <div key={r.k} className="contents">
          <dt className="mt-2 text-muted sm:mt-0">{r.k}</dt>
          <dd className={cn('m-0 min-w-0 font-semibold wrap-anywhere sm:text-right', r.mono && 'font-mono text-[0.9rem]')}>{r.v}</dd>
        </div>
      ))}
    </dl>
  );
}

function DashboardSkeleton() {
  const { t } = useTranslation();
  return (
    <Page>
      <div aria-busy="true" data-testid="dash-loading">
        <PageHeading title={t('an_people')} />
        <p role="status" className="mb-4 flex items-center gap-2 text-muted"><span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent" />{t('loading')}</p>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <Card key={i} className="grid gap-3"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-4 w-[90%]" /><Skeleton className="h-4 w-4/5" /><Skeleton className="h-11 w-2/5" /></Card>
          ))}
          <Card className="grid gap-3 lg:col-span-2"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-24 w-full" /></Card>
        </div>
      </div>
    </Page>
  );
}

function statusBadge(t: TFunction, sub: SubscriptionDto): { tone: BadgeTone; label: string } {
  // a free plan (not granted) that ran out: no payment was ever due, so the badge says the trial ended
  const trialOver = sub.plan.priceMinor === 0 && !isGranted(sub);
  if (sub.status === 'suspended') return { tone: 'bad', label: sub.suspensionReason === 'admin' ? t('susp_badge_admin') : trialOver ? t('trial_ended_badge') : t('pay_unpaid') };
  if (sub.status === 'past_due') return { tone: 'warn', label: trialOver ? t('trial_ended_badge') : t('pay_failed') };
  if (sub.status === 'pending') return { tone: 'info', label: t('inst_provisioning') };
  if (sub.status === 'deleted') return { tone: 'neutral', label: t('acct_deleted_badge') };
  // access given by GlucareHub: no trial, no payment; it outranks a cancelled renewal (the grant keeps the person running)
  if (isGranted(sub)) return { tone: 'ok', label: t('grant_badge') };
  if (sub.cancelAtPeriodEnd) return { tone: 'neutral', label: t('canc_badge') };
  if (sub.plan.priceMinor === 0) return { tone: 'info', label: t('p_trial') };
  return { tone: 'ok', label: t('pay_active') };
}

export function Dashboard() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  const mode = useApiMode();
  const nav = useNavigate();
  const { toast, announce } = useLive();
  const { session, refresh } = useAuth();
  const isAdmin = session?.role === 'admin';
  // an administrator has no subscription / instance (GET /me → null, the other /me* → 403): send them to the admin panel
  useEffect(() => {
    if (isAdmin) nav('/admin', { replace: true });
  }, [isAdmin, nav]);
  const acct = useAsync((signal) => (isAdmin ? Promise.resolve(null) : api.getMe({ signal })), [api, session?.email, isAdmin]);
  // "brak w backendzie" features (invoices, plan change, API_SECRET change) exist only in the mock adapter
  const extras = mode === 'mock';
  const emailTemplates = useEmailTemplatesAccess();
  // test mode (FREE_PLAN_ONLY_TEST_MODE): GET /v1/plans lists no paid plan – nothing to upgrade to, so no "choose plan and pay"
  const plans = usePlans();
  const paidPlansOffered = paidOffered(plans.data);
  // a downloadable export does not exist in the backend yet (requestExport only reads backup metadata) – offer it in mock mode only
  const exportAvailable = extras;
  const [pay, setPayState] = useState<null | 'pay' | 'resume' | 'upgrade'>(null);
  // the pay dialog is mounted only while open, so focus is returned to the opener explicitly
  const payOpener = useRef<HTMLElement | null>(null);
  const setPay = (m: null | 'pay' | 'resume' | 'upgrade') => {
    if (m) {
      payOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else {
      const el = payOpener.current;
      payOpener.current = null;
      window.setTimeout(() => el?.isConnected && el.focus(), 0);
    }
    setPayState(m);
  };
  const [restartOpen, setRestartOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [secretOpen, setSecretOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [removeTarget, setRemoveTarget] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ProblemDetails | null>(null);
  const restartKey = useIdempotencyKey();
  const removeKey = useIdempotencyKey();

  const data = acct.data;
  // an account may hold several Nightscout instances (each its own subscription); `?i=<subscriptionId>` picks one, default = the main one of GET /me
  const [params, setParams] = useSearchParams();
  // a grant limited to some people does not cover the others: `personSub` drops it for them, so each person shows their own billing state
  const list = useMemo(() => {
    const raw = data?.instances?.length ? data.instances : data?.subscription ? [{ subscription: data.subscription, instance: data.instance }] : [];
    return raw.map((x) => ({ ...x, subscription: personSub(x.subscription, x.instance) }));
  }, [data]);
  const selected =
    list.find((x) => x.subscription.id === params.get('i')) ?? list.find((x) => x.subscription.id === data?.subscription?.id) ?? list[list.length - 1] ?? null;
  const selId = selected?.subscription.id;
  // a removed person must not stay in ?i= (the list no longer contains that subscription)
  useEffect(() => {
    if (!data) return;
    const i = params.get('i');
    if (!i || list.some((x) => x.subscription.id === i)) return;
    const next = list[list.length - 1]?.subscription.id;
    setParams(next ? { i: next } : {}, { replace: true });
  }, [data, list, params, setParams]);
  const hasInstance = !!selected?.instance;
  const backups = useAsync<BackupsDto | null>(
    (signal) => (hasInstance ? api.getBackups({ signal, subscriptionId: selId }) : Promise.resolve(null)),
    [api, hasInstance, selId, selected?.subscription.status],
  );
  const invoices = useAsync<InvoiceDto[]>(
    (signal) => (data && extras ? api.listInvoices({ signal }) : Promise.resolve([])),
    [api, extras, data?.subscription?.status, data?.subscription?.plan.id, data?.subscription?.currentPeriodEnd],
  );
  const exporter = useExport();

  // redirect to login when the session is gone
  useEffect(() => {
    if (acct.status === 'error' && isSessionLost(acct.error)) nav('/login', { replace: true, state: { reason: 'expired' } });
  }, [acct.status, acct.error, nav]);

  const setSub = useCallback(
    (s: SubscriptionDto) => {
      const d = acct.data;
      if (!d) return;
      acct.setData({
        ...d,
        subscription: !d.subscription || d.subscription.id === s.id ? s : d.subscription,
        ...(d.instances ? { instances: d.instances.map((x) => (x.subscription.id === s.id ? { ...x, subscription: s } : x)) } : {}),
      });
    },
    [acct],
  );

  if (acct.status === 'loading' && !acct.data) return <DashboardSkeleton />;
  if (acct.status === 'error' && !acct.data) {
    if (isSessionLost(acct.error)) return <DashboardSkeleton />;
    return (
      <Page>
        <PageHeading title={t('an_people')} />
        <ProblemAlert problem={acct.error} onRetry={acct.reload} />
      </Page>
    );
  }
  if (!data) return <DashboardSkeleton />;

  const sub = selected?.subscription ?? null;
  const instance = selected?.instance ?? null;
  const isMain = sub?.id === data.subscription?.id;
  const account: Pick<MeDto, 'email'> = data;

  /* ----- empty: account exists but nothing has been set up ----- */
  if (!sub || !instance) {
    return (
      <AccountShell current="people" me={data}>
        <PageHeading title={t('an_people')} />
        <Card className="px-6 py-14 text-center" data-testid="dash-empty">
          <div className="mx-auto mb-4 grid h-[72px] w-[72px] place-items-center rounded-full bg-primary-soft text-primary"><Server aria-hidden="true" className="h-8 w-8" /></div>
          <h2 className="mb-2">{t('empty_h')}</h2>
          <p className="mx-auto mb-5 max-w-[32em] text-muted">{t('empty_p')}</p>
          <Link to="/order/1" className={cn(buttonVariants({ size: 'lg' }), 'no-underline')}>{t('cta_start')}</Link>
        </Card>
      </AccountShell>
    );
  }

  const suspended = sub.status === 'suspended';
  const byAdmin = suspended && sub.suspensionReason === 'admin';
  const pastDue = sub.status === 'past_due';
  const deleted = sub.status === 'deleted';
  // access given by GlucareHub (admin console › Special access): no trial countdown, nothing to pay, nothing to cancel
  const granted = isGranted(sub) && !suspended && !pastDue && !deleted;
  const canceled = sub.cancelAtPeriodEnd && !suspended && !granted;
  const trial = sub.plan.priceMinor === 0 && !isGranted(sub);
  // a free trial that ran out (grace period or suspension): "choose a plan", never "your payment failed" or "renew"
  const trialEnded = trial && (pastDue || (suspended && !byAdmin));
  const badge = statusBadge(t, sub);
  const curr = sub.plan.currency === 'PLN' || sub.plan.currency === 'USD' ? sub.plan.currency : 'EUR';
  const retainedUntil = sub.dataRetainedUntil;
  // GET /me → dataDeletionAt; in scheduled_deletion the same deadline is in subscription.dataRetainedUntil
  const deletionAt = suspended ? ((isMain ? data.dataDeletionAt : null) ?? sub.dataRetainedUntil) : null;
  const tier = tierOf(sub.plan);
  const instBadge: { tone: BadgeTone; label: string } =
    instance.state === 'stopped' ? { tone: 'bad', label: suspended ? t('inst_susp') : t('inst_stopped') }
    : instance.state === 'provisioning' ? { tone: 'info', label: t('inst_provisioning') }
    : instance.state === 'waitlisted' ? { tone: 'warn', label: t('inst_waitlisted') }
    : instance.state === 'failed' ? { tone: 'bad', label: t('inst_failed') }
    : instance.healthy === false ? { tone: 'bad', label: t('inst_offline') }
    : { tone: 'ok', label: t('inst_online') };
  const canRestart = instance.state === 'online' && !suspended;

  async function run(fn: () => Promise<unknown>, ok: string, after?: () => void) {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      toast(ok);
      after?.();
    } catch (e) {
      setActionError(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  const startExport = () => {
    announce(t('export_started'));
    void exporter.start();
  };

  return (
    <AccountShell current="people" me={data}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <PageHeading title={t('an_people')} className="mb-1!" />
          <p className="m-0 text-muted">{account.email}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/order/1?new=1" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')} data-testid="add-instance">
            <Plus aria-hidden="true" className="h-4 w-4" />
            {t('inst_add')}
          </Link>
        {emailTemplates.allowed ? (
          <Link to="/emails" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')} data-testid="emails-link">
            <Mail aria-hidden="true" className="h-4 w-4" />
            {t('emails_h')}
          </Link>
        ) : null}
        </div>
      </div>

      {list.length > 0 ? (
        <nav aria-labelledby="il-h" id="osoby" className="mb-5 scroll-mt-24" data-testid="instance-list">
          <h2 id="il-h" className="mb-2 text-[1rem]">{t('inst_list_h')}</h2>
          <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
            {list.map((x) => {
              const cur = x.subscription.id === sub.id;
              const b = statusBadge(t, x.subscription);
              const name = x.instance?.subdomain ?? x.subscription.id.slice(0, 8);
              return (
                <li key={x.subscription.id} className="flex items-center gap-1">
                  <Link
                    to={`?i=${encodeURIComponent(x.subscription.id)}`}
                    aria-current={cur ? 'page' : undefined}
                    className={cn(
                      'flex items-center gap-2 rounded-xl border px-3 py-2 font-semibold text-foreground no-underline hover:text-foreground',
                      cur ? 'border-2 border-primary bg-primary-soft' : 'border-border bg-surface',
                    )}
                  >
                    <Server aria-hidden="true" className="h-4 w-4" />
                    <span className="font-mono">{x.instance?.subdomain ?? '—'}</span>
                    <Badge tone={b.tone}>{b.label}</Badge>
                    {cur ? <span className="sr-only">({t('inst_selected')})</span> : null}
                  </Link>
                  <Button
                    type="button"
                    variant="outlineDanger"
                    size="sm"
                    data-testid={`remove-person-${name}`}
                    onClick={() => { setActionError(null); setRemoveTarget({ id: x.subscription.id, name }); }}
                  >
                    {t('inst_remove')}
                  </Button>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}

      {actionError ? <ProblemAlert problem={actionError} /> : null}

      {/* ---------------- suspended: data is NOT deleted ---------------- */}
      {suspended && byAdmin ? (
        <Banner tone="bad" role="alert" title={t('susp_admin_h')} data-testid="suspended-banner" data-suspension-reason="admin">
          <p data-testid="suspended-keep">{retainedUntil ? t('susp_admin_p', { d: formatDate(retainedUntil, lang) }) : t('susp_admin_p_nodate')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {exportAvailable ? (
              <Button size="sm" onClick={startExport} disabled={exporter.busy} data-testid="export-data">
                <Download aria-hidden="true" className="h-4 w-4" />
                {t('export_data')}
              </Button>
            ) : null}
            <a href={`mailto:${config.supportEmail}`} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')} data-testid="contact-support">
              <LifeBuoy aria-hidden="true" className="h-4 w-4" />
              {t('susp_contact')}
            </a>
          </div>
        </Banner>
      ) : null}
      {suspended && !byAdmin ? (
        <Banner tone="bad" role="alert" title={trialEnded ? t('trial_susp_h') : t('susp_h')} data-testid="suspended-banner" data-suspension-reason="payment">
          <p data-testid="suspended-keep">{trialEnded
            ? (retainedUntil ? t('trial_susp_p', { d: formatDate(retainedUntil, lang) }) : t('trial_susp_p_nodate'))
            : (retainedUntil ? t('susp_p', { d: formatDate(retainedUntil, lang) }) : t('susp_p_nodate'))}</p>
          <p>{t('susp_p2', { email: config.contactEmails.privacy })}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            {trialEnded ? (
              paidPlansOffered ? <Button size="sm" onClick={() => setPay('upgrade')} data-testid="trial-upgrade">{t('trial_cta')}</Button> : null
            ) : (
              <Button size="sm" onClick={() => setPay('resume')} data-testid="pay-resume">{t('pay_and_resume')}</Button>
            )}
            {exportAvailable ? (
              <Button size="sm" variant="secondary" onClick={startExport} disabled={exporter.busy} data-testid="export-data">
                <Download aria-hidden="true" className="h-4 w-4" />
                {t('export_data')}
              </Button>
            ) : (
              <a href={`mailto:${config.supportEmail}`} className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'no-underline')} data-testid="contact-support">
                <LifeBuoy aria-hidden="true" className="h-4 w-4" />
                {t('susp_contact')}
              </a>
            )}
          </div>
        </Banner>
      ) : null}
      {suspended && deletionAt ? <DeletionCountdown suspendedAt={(isMain ? data.suspendedAt : null) ?? sub.suspendedAt} deletionAt={deletionAt} scheduled={sub.deletionScheduled} byAdmin={byAdmin} /> : null}
      {suspended && exportAvailable ? <ExportStatus exp={exporter.exp} busy={exporter.busy} error={exporter.error} /> : null}

      {deleted ? (
        <Banner tone="info" role="status" title={t('acct_deleted_h')} data-testid="deleted-banner">
          <p>{t('acct_deleted_p')}</p>
        </Banner>
      ) : null}
      {!deleted && sub.deletionScheduled ? (
        <Banner tone="warn" role="status" title={t('del_sched_h')} data-testid="deletion-scheduled">
          <p>{t('del_sched_p', { email: config.contactEmails.privacy })}</p>
        </Banner>
      ) : null}

      {/* ---------------- past_due: dunning ---------------- */}
      {pastDue && !trialEnded ? (
        <Banner tone="warn" role="alert" title={t('dun_pd_h')} data-testid="pastdue-banner">
          <p>{sub.graceUntil ? t('dun_pd_p', { d: formatDate(sub.graceUntil, lang) }) : t('dun_pd_p_nodate')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            <Button size="sm" onClick={() => setPay('pay')} data-testid="pay-now">{t('dun_pay')}</Button>
          </div>
        </Banner>
      ) : null}

      {canceled ? (
        <Banner tone="info" role="status" title={t('canc_h')}>
          <p>{t('canc_p', { d: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : '—' })}</p>
          <Button
            size="sm"
            variant="secondary"
            className="mt-2"
            disabled={busy}
            onClick={() => void run(async () => setSub(await api.resumeSubscription(sub.id)), t('canc_undone'))}
          >
            {t('canc_undo')}
          </Button>
        </Banner>
      ) : null}

      {granted && sub.grant ? (
        <Banner tone="info" role="note" title={t('grant_h')} data-testid="grant-banner">
          <p>{sub.grant.until ? t('grant_p_until', { d: formatDate(sub.grant.until, lang) }) : t('grant_p_forever')}</p>
          {sub.grant.until ? (
            <Link to="/dashboard/billing" className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'mt-2 no-underline')} data-testid="grant-see-plans">{t('grant_see_plans')}</Link>
          ) : null}
        </Banner>
      ) : null}

      {trialEnded && pastDue ? (
        <Banner tone="warn" role="alert" title={t('trial_ended_h')} data-testid="trial-ended-banner">
          <p>{sub.graceUntil ? t('trial_ended_p', { d: formatDate(sub.graceUntil, lang) }) : t('trial_ended_p_nodate')}</p>
          {paidPlansOffered ? (
            <Button size="sm" className="mt-2" onClick={() => setPay('upgrade')} data-testid="trial-upgrade">{t('trial_cta')}</Button>
          ) : (
            <p data-testid="trial-test-mode">{t('trial_p_test')}</p>
          )}
        </Banner>
      ) : null}

      {trial && !suspended && !deleted && !pastDue ? (
        <Banner tone="info" role="note" title={t('trial_h', { d: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : '—' })}>
          {paidPlansOffered ? (
            <>
              <p>{t('trial_p')}</p>
              <Button size="sm" className="mt-2" onClick={() => setPay('upgrade')} data-testid="trial-upgrade">{t('trial_cta')}</Button>
            </>
          ) : (
            <p data-testid="trial-test-mode">{t('trial_p_test')}</p>
          )}
        </Banner>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* ---------------- instance ---------------- */}
        <Card className={card} aria-labelledby="in-h" role="region">
          <CardTitle id="in-h">
            <span className="inline-flex items-center gap-2"><Server aria-hidden="true" className="h-5 w-5" />{t('inst_h')}</span>
            <Badge tone={instBadge.tone} data-testid="instance-badge">{instBadge.label}</Badge>
          </CardTitle>
          <Kv
            rows={[
              {
                k: t('address'),
                v: (
                  <span className="inline-flex flex-wrap items-center gap-2 sm:justify-end">
                    <span data-testid="instance-address">{instance.url.replace(/^https:\/\//, '')}</span>
                    <CopyButton text={instance.url} label={t('addr_copy')} testId="copy-address" className="font-sans" />
                  </span>
                ),
                mono: true,
              },
              { k: t('health_h'), v: suspended || instance.healthy === null ? '—' : instance.healthy ? t('health_ok') : t('health_bad') },
              {
                k: t('last_health'),
                v: suspended ? '—' : instance.lastHealthAt ? (() => { const a = agoParts(instance.lastHealthAt); return t(a.key, { n: a.n }); })() : '—',
              },
            ]}
          />
          <div className="flex flex-wrap gap-3">
            {suspended ? (
              <Button aria-disabled="true" disabled><ExternalLink aria-hidden="true" className="h-4 w-4" />{t('open_ns')}</Button>
            ) : (
              <a href={instance.url} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants(), 'no-underline')}>
                <ExternalLink aria-hidden="true" className="h-4 w-4" />
                {t('open_ns')}
                <span className="sr-only"> {t('new_tab')}</span>
              </a>
            )}
            <Button variant="secondary" disabled={!canRestart} onClick={() => setRestartOpen(true)} data-testid="restart">
              <RefreshCw aria-hidden="true" className="h-4 w-4" />
              {t('restart')}
            </Button>
            <Link to="/status" className={cn(buttonVariants({ variant: 'ghost' }), 'no-underline')}>{t('nav_status')}</Link>
          </div>
          <LegacyHostNote host={instance.legacyHost} until={instance.legacyUntil} lang={lang} />
          {suspended && retainedUntil ? (
            <p className="mb-0 mt-4 flex items-start gap-2 rounded-lg bg-surface2 p-3 text-[0.93rem]" data-testid="retention-note">
              <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-ok" />
              <span><b>{t('susp_keep_badge')}</b> · {t('susp_retention_until')} {formatDate(retainedUntil, lang)}</span>
            </p>
          ) : null}
        </Card>

        {/* ---------------- subscription ---------------- */}
        <Card id="plan" className={cn(card, "scroll-mt-24")} aria-labelledby="bl-h" role="region">
          <CardTitle id="bl-h">
            <span className="inline-flex items-center gap-2"><CreditCard aria-hidden="true" className="h-5 w-5" />{t('bill_h')}</span>
            <Badge tone={badge.tone} data-testid="sub-badge">{badge.label}</Badge>
          </CardTitle>
          <Kv
            rows={granted && sub.grant ? [
              // access given by GlucareHub: the plan it gives, why, how long; there is no payment method and no renewal to show
              { k: t('plan'), v: planLabel(t, shownTier(sub)) },
              { k: t('grant_kind_k'), v: tl(t, `grant_reason_${sub.grant.reason ?? 'other'}`) },
              { k: t('grant_valid_k'), v: sub.grant.until ? t('grant_until', { d: formatDate(sub.grant.until, lang) }) : t('grant_forever') },
              { k: t('pay_method'), v: t('grant_na') },
              { k: t('renewal_h'), v: t('grant_na') },
            ] : [
              { k: t('plan'), v: `${planLabel(t, tier)}${trial ? '' : ` · ${formatMoney(sub.plan.priceMinor, curr, lang)} ${sub.plan.interval === 'year' ? t('per_year') : t('per_month')}`}` },
              trial
                ? { k: trialEnded ? t('trial_ended_on') : t('trial_ends_on'), v: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : '—' }
                : canceled
                  ? { k: t('access_until'), v: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : '—' }
                  : { k: t('next_payment'), v: sub.nextBillingAt ? `${formatDate(sub.nextBillingAt, lang)} · ${formatMoney(sub.plan.priceMinor, curr, lang)}` : sub.renewalRequired && sub.currentPeriodEnd ? `${t('renew_by')} ${formatDate(sub.currentPeriodEnd, lang)}` : '—' },
              { k: t('pay_method'), v: sub.paymentMethod && sub.paymentMethod !== 'none' ? methodLabel(t, sub.paymentMethod) : t('pay_method_none') },
              { k: t('renewal_h'), v: trial ? '—' : sub.billingMode === 'recurring' ? (canceled ? t('off') : t('renewal_auto')) : t('renewal_manual') },
            ]}
          />
          <div className="flex flex-wrap gap-3">
            {granted ? (
              sub.grant?.until ? <Link to="/dashboard/billing" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('grant_see_plans')}</Link> : null
            ) : trial && !suspended && !deleted && paidPlansOffered ? (
              <Button onClick={() => setPay('upgrade')}>{t('trial_cta')}</Button>
            ) : extras && !trial ? (
              <Button variant="secondary" onClick={() => setPlanOpen(true)} disabled={suspended} data-testid="change-plan">{t('change_plan')}</Button>
            ) : null}
            {!canceled && !trial && !granted && !suspended && !deleted ? (
              <Button variant="outlineDanger" onClick={() => setCancelOpen(true)} data-testid="cancel-sub">{t('cancel_sub')}</Button>
            ) : null}
          </div>
        </Card>

        {/* ---------------- journal in Nightscout, therapy reading ---------------- */}
        {!deleted ? <div className="min-w-0 lg:col-span-2"><NightscoutPrefs subscriptionId={sub.id} /></div> : null}

        {/* ---------------- backups ---------------- */}
        <Card className={cn(card, 'lg:col-span-2')} aria-labelledby="bk-h" role="region">
          <CardTitle id="bk-h">
            <span className="inline-flex items-center gap-2"><Database aria-hidden="true" className="h-5 w-5" />{t('bk_h')}</span>
            {backups.data && backups.data.lastBackupAt ? <Badge tone="ok">{t('bk_ok')}</Badge> : null}
          </CardTitle>
          {backups.status === 'error' ? <ProblemAlert problem={backups.error} onRetry={backups.reload} /> : null}
          {backups.status === 'loading' && !backups.data ? <Skeleton className="my-3 h-24 w-full" /> : null}
          {backups.data ? (
            <>
              <dl className="my-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5 [hyphens:none] [overflow-wrap:break-word] sm:max-w-md" data-testid="backup-facts">
                <dt className="text-muted">{t('bk_last')}</dt>
                <dd className="m-0 font-semibold">{backups.data.lastBackupAt ? formatDateTime(backups.data.lastBackupAt, lang) : '—'}</dd>
                <dt className="text-muted">{t('bk_freq')}</dt>
                <dd className="m-0 font-semibold">{t('bk_freq_v', { n: backups.data.retentionDays })}</dd>
              </dl>
              {backups.data.items.length ? (
                <div className="relative overflow-x-auto">
                  <table className="w-full border-collapse text-[0.95rem]">
                    <caption className="sr-only">{t('bk_h')}</caption>
                    <thead>
                      <tr className="text-left text-[0.82rem] uppercase tracking-[0.04em] text-muted">
                        <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5">{t('bk_when')}</th>
                                                <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5 text-right">{t('bk_size')}</th>
                        </tr>
                    </thead>
                    <tbody>
                      {backups.data.items.map((b) => (
                        <tr key={b.id}>
                          <td className="border-b border-border px-3 py-3">{formatDateTime(b.createdAt, lang)}</td>
                                                    <td className="border-b border-border px-3 py-3 text-right tabular-nums">{formatBytes(b.sizeBytes, lang)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="m-0 rounded-lg bg-surface2 p-4 text-muted" data-testid="backups-empty">{t('bk_empty')}</p>
              )}
            </>
          ) : null}
          {exportAvailable ? (
            <>
              <div className="mt-3.5 flex flex-wrap gap-3">
                <Button onClick={startExport} disabled={exporter.busy} data-testid="export-now">
                  <Download aria-hidden="true" className="h-4 w-4" />
                  {t('bk_export_now')}
                </Button>
              </div>
              {suspended ? null : <ExportStatus exp={exporter.exp} busy={exporter.busy} error={exporter.error} />}
            </>
          ) : null}
          <p className="mb-0 mt-2.5 text-[0.9rem] text-muted" data-testid="backup-note">{exportAvailable ? t('bk_note') : t('bk_note_noexport')}{suspended ? ` ${t('bk_susp', { email: config.contactEmails.privacy })}` : ''}</p>
        </Card>

        {/* ---------------- payment history ("brak w backendzie": mock only) ---------------- */}
        {extras ? (
        <Card className={cn(card, 'lg:col-span-2')} aria-labelledby="iv-h" role="region">
          <CardTitle id="iv-h"><span className="inline-flex items-center gap-2"><Mail aria-hidden="true" className="h-5 w-5" />{t('inv_h')}</span></CardTitle>
          {invoices.status === 'error' ? <ProblemAlert problem={invoices.error} onRetry={invoices.reload} /> : null}
          {invoices.status === 'loading' && !invoices.data ? <Skeleton className="h-20 w-full" /> : null}
          {invoices.data && invoices.data.length === 0 ? <p className="m-0 text-muted">{t('inv_none')}</p> : null}
          {invoices.data && invoices.data.length ? (
            <div className="relative overflow-x-auto">
              <table className="w-full border-collapse text-[0.95rem]" data-testid="invoices">
                <caption className="sr-only">{t('inv_h')}</caption>
                <thead>
                  <tr className="text-left text-[0.82rem] uppercase tracking-[0.04em] text-muted">
                    <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5">{t('inv_date')}</th>
                    <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5">{t('inv_no')}</th>
                    <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5">{t('pay_method')}</th>
                    <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5 text-right">{t('inv_amt')}</th>
                    <th scope="col" className="whitespace-nowrap border-b-2 border-border px-3 py-2.5">{t('inv_st')}</th>
                    <th scope="col" className="border-b-2 border-border px-3 py-2.5"><span className="sr-only">{t('actions')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.data.map((i) => (
                    <tr key={i.id}>
                      <td className="border-b border-border px-3 py-3">{formatDate(i.issuedAt, lang)}</td>
                      <td className="border-b border-border px-3 py-3 font-mono">{i.number}</td>
                      <td className="border-b border-border px-3 py-3">{i.method ? methodLabel(t, i.method) : '—'}</td>
                      <td className="border-b border-border px-3 py-3 text-right tabular-nums">{formatMoney(i.amountMinor, moneyCurrency(i.currency), lang)}</td>
                      <td className="border-b border-border px-3 py-3">
                        <Badge tone={i.status === 'paid' ? 'ok' : i.status === 'failed' ? 'bad' : i.status === 'open' ? 'warn' : 'neutral'}>
                          {i.status === 'paid' ? t('inv_paid') : i.status === 'failed' ? t('inv_failed') : i.status === 'open' ? t('inv_open') : t('inv_void')}
                        </Badge>
                      </td>
                      <td className="border-b border-border px-3 py-3 text-right">
                        {i.pdfUrl ? (
                          <a
                            href={i.pdfUrl}
                            download={`${i.number}.pdf`}
                            aria-label={t('inv_pdf_for', { n: i.number })}
                            className={cn(buttonVariants({ variant: 'ghost', size: 'sm' }), 'no-underline')}
                          >
                            <Download aria-hidden="true" className="h-4 w-4" />
                            {t('inv_pdf')}
                          </a>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </Card>
        ) : null}

        {/* ---------------- settings ---------------- */}
        <Card className={cn(card, 'lg:col-span-2')} aria-labelledby="st-h" role="region">
          <CardTitle id="st-h"><span className="inline-flex items-center gap-2"><KeyRound aria-hidden="true" className="h-5 w-5" />{t('sett_h')}</span></CardTitle>
          <div className="grid">
            {extras ? (
              <div className="flex flex-wrap items-center justify-between gap-3.5 border-b border-border py-3">
                <div className="min-w-[200px] flex-1"><b>{t('act_secret')}</b><div className="text-[0.9rem] text-muted">{t('act_secret_d')}</div></div>
                <Button variant="secondary" size="sm" onClick={() => setSecretOpen(true)} disabled={suspended}>{t('act_secret_b')}</Button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-3.5 py-3">
              <div className="min-w-[200px] flex-1"><b>{t('act_export')}</b><div className="text-[0.9rem] text-muted" data-testid="export-route">{exportAvailable ? t('act_export_d') : t('act_export_csv', { email: config.contactEmails.privacy })}</div></div>
              {exportAvailable ? (
                <Button variant="secondary" size="sm" onClick={startExport} disabled={exporter.busy}><Download aria-hidden="true" className="h-4 w-4" />{t('act_export_b')}</Button>
              ) : null}
            </div>
          </div>
        </Card>

        <Card className={cn(card, 'border-bad lg:col-span-2')} aria-labelledby="dz-h" role="region">
          <CardTitle id="dz-h">{t('dz_h')}</CardTitle>
          <div className="flex flex-wrap items-center justify-between gap-3.5">
            <div className="min-w-[200px] flex-1"><b>{t('act_delete')}</b><div className="text-[0.9rem] text-muted">{t('act_delete_d')}</div></div>
            <Button variant="outlineDanger" size="sm" onClick={() => setDeleteOpen(true)} data-testid="delete-account">{t('act_delete_b')}</Button>
          </div>
        </Card>
      </div>

      {/* ---------------- dialogs ---------------- */}
      <ConfirmDialog
        open={restartOpen}
        onOpenChange={setRestartOpen}
        title={t('restart_h')}
        body={<p className="m-0">{t('restart_p')}</p>}
        confirmLabel={t('restart_go')}
        busy={busy}
        onConfirm={() =>
          void run(async () => {
            await api.restartInstance(restartKey.keyFor(`restart:${sub.id}`), sub.id);
            restartKey.settle();
            setRestartOpen(false);
            acct.reload();
          }, t('restart_started'))
        }
      />
      <ConfirmDialog
        open={cancelOpen}
        onOpenChange={setCancelOpen}
        title={t('cancel_h')}
        danger
        body={<><p className="m-0 mb-2">{t('cancel_p', { d: sub.currentPeriodEnd ? formatDate(sub.currentPeriodEnd, lang) : '—' })}</p><p className="m-0">{t('cancel_p2', { email: config.contactEmails.privacy })}</p></>}
        confirmLabel={t('cancel_confirm')}
        busy={busy}
        testId="cancel-dialog"
        onConfirm={() =>
          void run(async () => {
            const s = await api.cancelSubscription(sub.id);
            setSub(s);
            setCancelOpen(false);
          }, t('cancel_done'))
        }
      />
      {extras ? <ChangePlanDialog open={planOpen} onOpenChange={setPlanOpen} sub={sub} onChanged={setSub} /> : null}
      {extras ? <SecretDialog key={secretOpen ? 'open' : 'closed'} open={secretOpen} onOpenChange={setSecretOpen} /> : null}
      <DeleteDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDeleted={() => {
          toast(t('del_done'));
          void refresh();
          nav('/', { replace: true });
        }}
      />
      <ConfirmDialog
        open={!!removeTarget}
        onOpenChange={(o) => { if (!o) setRemoveTarget(null); }}
        title={t('inst_remove_h')}
        danger
        body={<p className="m-0">{t('inst_remove_p', { name: removeTarget?.name ?? '' })}</p>}
        confirmLabel={t('inst_remove_go')}
        busy={busy}
        error={actionError}
        testId="remove-person-dialog"
        onConfirm={() => {
          const target = removeTarget;
          if (!target) return;
          void run(async () => {
            try {
              await api.cancelSubscription(target.id);
            } catch (e) {
              const p = toProblem(e);
              if (p.status !== 409) throw e;
            }
            await api.removeInstance(target.id, removeKey.keyFor(`remove:${target.id}`));
            removeKey.settle();
            const d = acct.data;
            if (d) {
              const instances = (d.instances ?? []).filter((x) => x.subscription.id !== target.id);
              const primary = [...instances].reverse().find((x) => x.subscription.status !== 'pending') ?? instances[instances.length - 1] ?? null;
              const droppedPrimary = d.subscription?.id === target.id;
              acct.setData({
                ...d,
                instances,
                subscription: droppedPrimary ? (primary?.subscription ?? null) : d.subscription,
                instance: droppedPrimary ? (primary?.instance ?? null) : d.instance,
                status: droppedPrimary ? (primary?.subscription.status ?? null) : d.status,
              });
            }
            if (params.get('i') === target.id) {
              const rest = list.filter((x) => x.subscription.id !== target.id);
              const next = rest[rest.length - 1]?.subscription.id;
              setParams(next ? { i: next } : {}, { replace: true });
            }
            setRemoveTarget(null);
          }, t('inst_remove_done'));
        }}
      />
      {pay ? (
        <PayDialog
          key={pay}
          open
          onOpenChange={(o) => !o && setPay(null)}
          sub={sub}
          mode={pay}
        />
      ) : null}
    </AccountShell>
  );
}
