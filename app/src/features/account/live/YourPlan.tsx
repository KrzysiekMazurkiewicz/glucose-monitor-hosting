import { useTranslation } from 'react-i18next';
import type { PlansCatalogDto, SubscriptionDto } from '@/api/types';
import { navKeyFromFeature } from '@/features/entitlements/screenCatalog';
import { findPlan, labelForKey, plusYearCurrency, tierOf } from '@/features/plans/usePlans';
import { formatDate } from '@/lib/format';
import { planLabel, tl } from '@/lib/i18nHelpers';
import { shownTier } from './billingModel';

const UPGRADABLE = new Set<SubscriptionDto['status']>(['active', 'past_due', 'suspended']);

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
  const plusCurrency = plusYearCurrency(items, currency);
  const plus = plusCurrency ? findPlan(items, 'plus', 'year', plusCurrency) : undefined;
  // POST /v1/me/upgrade: 409 upgrade_not_allowed outside these states, 409 suspended_by_admin on an admin suspension
  // access given by GlucareHub: the plan it gives is shown (not the free trial it sits on), with its validity instead of a renewal; nothing to upgrade
  const grant = sub.grant ?? null;
  const canPlus = tier === 'standard' && !grant && !!plus && UPGRADABLE.has(sub.status) && sub.suspensionReason !== 'admin' && !sub.deletionRequestedByCustomer;
  // end_of_period removal keeps source `plan` until the paid period ends; the live plan (when listed) no longer has the key
  const live = items?.find((p) => p.tier === tier);
  const ending = (key: string) => !!live && !live.features.some((f) => f.key === key);
  const when = sub.nextBillingAt ?? sub.currentPeriodEnd;
  const interval = grant
    ? `${tl(t, `grant_reason_${grant.reason ?? 'other'}`)} · ${grant.until ? t('grant_until', { d: formatDate(grant.until, lang) }) : t('grant_forever')}`
    : tier === 'trial'
      ? t('yp_trial', { days: sub.plan.intervalCount || 14 })
      : sub.plan.interval === 'year' ? t('yp_year') : t('yp_month');
  const renewal = grant || !when
    ? null
    : sub.nextBillingAt
      ? t('yp_renew', { date: formatDate(sub.nextBillingAt, lang) })
      : t('yp_until', { date: formatDate(when, lang) });
  const ents = sub.entitlements ?? [];
  return (
    <article className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5" data-testid={`your-plan-${sub.id}`} aria-labelledby={`yp-${sub.id}`}>
      <h3 id={`yp-${sub.id}`} className="m-0 text-[1.05rem] font-bold">{name} · {planLabel(t, shownTier(sub))}</h3>
      <p className="m-0 text-[0.95rem]">{interval}{renewal ? ` · ${renewal}` : ''}</p>
      <h4 className="m-0 text-[0.8rem] font-bold uppercase tracking-wide text-muted">{t('yp_features')}</h4>
      {ents.length === 0 ? <p className="m-0 text-[0.9rem] text-muted">{t('yp_empty')}</p> : (
        <ul className="m-0 list-none p-0">
          {ents.map((e) => (
            <li key={e.key} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-border py-2 first:border-0" data-testid={`entitlement-${e.key}`} data-source={e.source}>
              <span className="font-semibold">{navKeyFromFeature(e.key) ? tl(t, `an_${navKeyFromFeature(e.key)}`) : labelForKey(items, e.key, lang)}</span>
              <span className="text-[0.85rem] text-muted">
                {e.source === 'grant' ? t('yp_grant') : e.source === 'retained' ? t('yp_retained') : ending(e.key) ? t('yp_ending') : t('yp_plan')}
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
