import { useTranslation } from 'react-i18next';
import type { PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { findPlan, labelForKey, tierOf } from '@/features/plans/usePlans';
import { formatDate } from '@/lib/format';
import { planLabel } from '@/lib/i18nHelpers';

/** "Your plan": the subscription snapshot, entitlements and their source, and Standard → Plus yearly. */
export function YourPlanList({
  rows,
  plans,
  lang,
  onPlus,
}: {
  rows: { sub: SubscriptionDto; name: string }[];
  plans: PlansCatalogDto | undefined;
  lang: string;
  onPlus: (sub: SubscriptionDto) => void;
}) {
  const { t } = useTranslation();
  if (!rows.length) return null;
  return (
    <section id="your-plan" className="flex scroll-mt-24 flex-col gap-4" aria-labelledby="your-plan-h" data-testid="your-plan">
      <h2 id="your-plan-h" className="m-0 text-[1.15rem] font-bold">{t('yp_h')}</h2>
      {rows.map((r) => (
        <YourPlan key={r.sub.id} sub={r.sub} name={r.name} plans={plans} lang={lang} onPlus={onPlus} />
      ))}
    </section>
  );
}

function YourPlan({ sub, name, plans, lang, onPlus }: { sub: SubscriptionDto; name: string; plans: PlansCatalogDto | undefined; lang: string; onPlus: (sub: SubscriptionDto) => void }) {
  const { t } = useTranslation();
  const tier = tierOf(sub.plan);
  const items = plans?.items;
  const currency = sub.plan.currency === 'PLN' || sub.plan.currency === 'USD' ? sub.plan.currency : 'EUR';
  const plus = findPlan(items, 'plus', 'year', currency) ?? findPlan(items, 'plus', 'year', 'EUR');
  const canPlus = tier === 'standard' && !!plus && sub.status !== 'deleted' && sub.suspensionReason !== 'admin';
  const when = sub.nextBillingAt ?? sub.currentPeriodEnd;
  const interval = tier === 'trial'
    ? t('yp_trial', { days: sub.plan.intervalCount || 14 })
    : sub.plan.interval === 'year' ? t('yp_year') : t('yp_month');
  const renewal = !when
    ? null
    : sub.nextBillingAt
      ? t('yp_renew', { date: formatDate(sub.nextBillingAt, lang) })
      : t('yp_until', { date: formatDate(when, lang) });
  const ents = sub.entitlements ?? [];
  return (
    <article className="flex flex-col gap-3 rounded-[18px] border border-border bg-surface p-5" data-testid={`your-plan-${sub.id}`} aria-labelledby={`yp-${sub.id}`}>
      <h3 id={`yp-${sub.id}`} className="m-0 text-[1.05rem] font-bold">{name} · {planLabel(t, tier)}</h3>
      <p className="m-0 text-[0.95rem]">{interval}{renewal ? ` · ${renewal}` : ''}</p>
      <h4 className="m-0 text-[0.8rem] font-bold uppercase tracking-wide text-muted">{t('yp_features')}</h4>
      {ents.length === 0 ? <p className="m-0 text-[0.9rem] text-muted">{t('yp_empty')}</p> : (
        <ul className="m-0 list-none p-0">
          {ents.map((e) => (
            <li key={e.key} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border py-2 first:border-0" data-testid={`entitlement-${e.key}`} data-source={e.source}>
              <span className="font-semibold">{labelForKey(items, e.key, lang)}</span>
              <span className="text-[0.85rem] text-muted">
                {e.source === 'plan' ? t('yp_plan') : e.source === 'grant' ? t('yp_grant') : sub.currentPeriodEnd ? t('yp_retained', { date: formatDate(sub.currentPeriodEnd, lang) }) : t('yp_retained_nodate')}
              </span>
            </li>
          ))}
        </ul>
      )}
      {ents.some((e) => e.source === 'retained') ? <p className="m-0 text-[0.9rem]">{t('yp_kept')}</p> : null}
      {canPlus ? (
        <button type="button" className="h-11 self-start rounded-[11px] bg-primary px-4 font-bold text-primary-foreground" onClick={() => onPlus(sub)} data-testid="your-plan-upgrade">
          {t('yp_upgrade')}
        </button>
      ) : null}
    </article>
  );
}
