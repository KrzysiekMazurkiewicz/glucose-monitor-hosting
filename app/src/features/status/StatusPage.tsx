import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useApi } from '@/api/context';
import type { ComponentCode, ComponentState, DayState } from '@/api/types';
import { Banner } from '@/components/Banner';
import { BetaTag } from '@/components/BetaTag';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { config } from '@/config';
import { useAsync } from '@/lib/async';
import { formatDateTime, formatNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import type { LangCode } from '@/config';
import { isLang } from '@/i18n';

const COMPONENT_KEYS: Record<ComponentCode, 'sc_web' | 'sc_inst' | 'sc_alerts' | 'sc_bg'> = {
  web: 'sc_web',
  instances: 'sc_inst',
  alerts: 'sc_alerts',
  background: 'sc_bg',
};

function dayColor(d: DayState) {
  return d === 'ok' ? 'bg-ok' : d === 'degraded' ? 'bg-warn' : 'bg-bad';
}

export function StatusPage() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  // GET /v1/status gives the overall state and components; uptime history and incidents are "brak w backendzie"
  // (mock-only `getStatusExtras`, null with the http adapter → those sections are hidden)
  const q = useAsync(async (signal) => ({ base: await api.getStatus({ signal }), extra: await api.getStatusExtras({ signal }) }), [api]);
  const L: LangCode = isLang(lang) ? lang : 'en';

  const compTone = (s: ComponentState): { tone: BadgeTone; label: string } =>
    s === 'operational' ? { tone: 'ok', label: t('inst_operational') } : s === 'degraded' ? { tone: 'warn', label: t('sc_degraded') } : { tone: 'bad', label: t('sc_outage') };

  const d = q.data?.base;
  const x = q.data?.extra ?? null;
  const overall = d?.status ?? 'operational';
  const counts = x ? { ok: x.days.filter((v) => v === 'ok').length, deg: x.days.filter((v) => v === 'degraded').length, out: x.days.filter((v) => v === 'outage').length } : null;

  return (
    <Page narrow={860}>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <PageHeading title={t('status_h')} className="!mb-1" />
          <p className="m-0 font-mono text-muted">{config.statusHost}.{config.domain}</p>
        </div>
        <BetaTag />
      </div>

      {q.status === 'error' && !d ? <ProblemAlert problem={q.error} onRetry={q.reload} /> : null}
      {q.status === 'loading' && !d ? (
        <div aria-busy="true" className="grid gap-4" data-testid="status-loading">
          <Skeleton className="h-24" /><Skeleton className="h-24" /><Skeleton className="h-64" />
        </div>
      ) : null}

      {d ? (
        <>
          {overall === 'operational' ? (
            <Banner tone="info" role="status" title={t('status_ok_h')}><p>{t('status_ok_p')}</p></Banner>
          ) : overall === 'degraded' ? (
            <Banner tone="warn" role="status" title={t('status_partial')} data-testid="status-overall"><p>{t('status_partial_p')}</p></Banner>
          ) : (
            <Banner tone="bad" role="alert" title={t('status_major_h')} data-testid="status-overall"><p>{t('status_major_p')}</p></Banner>
          )}
          <Banner tone="info" role="note" title={t('beta_title')}><p>{t('beta_status')}</p></Banner>

          <section aria-label={t('st_online')} className="mb-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Card><div className="text-[2rem] font-extrabold leading-[1.1]">{d.instances.online}</div><div className="text-[0.9rem] text-muted">{t('st_online')}</div></Card>
            <Card><div className="text-[2rem] font-extrabold leading-[1.1] text-bad">{d.instances.offline}</div><div className="text-[0.9rem] text-muted">{t('st_offline')}</div></Card>
            <Card><div className="text-[2rem] font-extrabold leading-[1.1]">{d.capacity.taken}/{d.capacity.total}</div><div className="text-[0.9rem] text-muted">{t('st_seats')}</div></Card>
          </section>

          {d.components.length ? (
            <Card className="mb-5" role="region" aria-labelledby="sc-h">
              <h2 id="sc-h" className="mb-2 text-[1.3rem]">{t('sc_h')}</h2>
              <ul className="m-0 list-none p-0">
                {d.components.filter((c) => COMPONENT_KEYS[c.code]).map((c) => {
                  const b = compTone(c.state);
                  return (
                    <li key={c.code} className="flex flex-wrap items-center justify-between gap-3 border-b border-border py-3.5 last:border-b-0" data-testid={`sc-${c.code}`}>
                      <span>{t(COMPONENT_KEYS[c.code])}</span>
                      <Badge tone={b.tone}>{b.label}</Badge>
                    </li>
                  );
                })}
              </ul>
              <p className="mb-0 mt-3 text-[0.9rem] text-muted">{t('st_checked', { time: formatDateTime(d.checkedAt, lang) })}</p>
            </Card>
          ) : null}

          {x ? (
          <>

          <Card className="mb-5" role="region" aria-labelledby="up-h">
            <h2 id="up-h" className="mb-2 text-[1.3rem]">{t('up_h')}</h2>
            <div
              role="img"
              aria-label={counts ? t('up_alt', { ok: counts.ok, deg: counts.deg, out: counts.out }) : undefined}
              className="mt-2 grid grid-cols-[repeat(30,minmax(0,1fr))] gap-[3px]"
              data-testid="uptime"
            >
              {x.days.map((day, i) => <i key={i} className={cn('block h-[30px] rounded-[3px]', dayColor(day))} title={t(`day_${day}`)} />)}
            </div>
            <div className="mt-1 flex justify-between text-[0.9rem] text-muted"><span>{t('up_30')}</span><span>{t('up_today')}</span></div>
            <p className="mb-0 mt-3 text-[0.9rem] text-muted">{t('up_measured', { v: formatNumber(x.measuredUptimePct, lang, 1) })}</p>
          </Card>

          <Card role="region" aria-labelledby="inc-h">
            <h2 id="inc-h" className="mb-2 text-[1.3rem]">{t('inc_h')}</h2>
            {x.incidents.length === 0 ? <p className="m-0 text-muted">{t('inc_none')}</p> : null}
            {x.incidents.map((i) => (
              <article key={i.id} className="border-b border-border py-3.5 last:border-b-0">
                <Badge tone={i.status === 'resolved' ? 'ok' : 'warn'}>{i.status === 'resolved' ? t('inc_resolved') : i.status === 'monitoring' ? t('inc_monitoring') : t('inc_investigating')}</Badge>{' '}
                <span className="text-[0.9rem] text-muted">{formatDateTime(i.startedAt, lang)}</span>
                <h3 className="my-1 text-[1.05rem]">{i.title[L] ?? i.title.en}</h3>
                <p className="m-0 text-muted">{i.body[L] ?? i.body.en}</p>
              </article>
            ))}
          </Card>
          </>
          ) : null}
        </>
      ) : null}

      <div className="mt-5">
        <Link to="/" className={cn(buttonVariants({ variant: 'ghost' }), 'no-underline')}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{t('nav_home')}</Link>
      </div>
    </Page>
  );
}
