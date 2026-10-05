import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { PageHeading } from '@/components/PageHeading';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { groupOf } from '@/features/dashboard/navGroups';
import { tl } from '@/lib/i18nHelpers';
import { useAccountMe } from '@/features/account/live/hooks';
import { navKeyFromFeature } from './screenCatalog';
import { useEntitlements } from './useEntitlements';

/**
 * Shown when a menu screen is not in the subscription snapshot.
 * The button opens the existing upgrade dialog on Plan & invoices (no new payment flow).
 */
export function UpgradePrompt({ navKey }: { navKey: string }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const me = useAccountMe();
  const ent = useEntitlements(me.data);
  const access = ent.screen(navKey);
  const plan = access.plan;
  const tier = plan?.tier === 'standard' || plan?.tier === 'plus' ? plan.tier : null;
  if (ent.pending) {
    return (
      <AccountShell current={navKey} me={me.data}>
        <p role="status" className="m-0 text-muted">{t('pay_methods_loading')}</p>
      </AccountShell>
    );
  }
  const group = groupOf(navKey);
  const label = tl(t, `an_${navKey}`);
  const whyId = 'plan-upgrade-why';
  return (
    <AccountShell current={navKey} me={me.data}>
      <div className="flex max-w-xl flex-col gap-4" data-testid="plan-upgrade-prompt" data-feature={access.featureKey}>
        <div className="flex flex-col gap-1">
          {group ? <span className="text-[0.8rem] text-muted">{tl(t, `an_g_${group}`)}</span> : null}
          <PageHeading title={label} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        </div>
        <p className="m-0 text-[1rem]">{t(`gate_d_${navKey}`, { defaultValue: label })}</p>
        <p id={whyId} className="m-0 text-[0.95rem] text-foreground">
          {plan ? t('an_locked_desc', { plan: plan.name }) : t('an_locked_unknown')}
        </p>
        <p className="m-0 text-[0.9rem] text-muted">{t('gate_lead')}</p>
        {plan && tier ? (
          <button
            type="button"
            data-testid="plan-upgrade-go"
            aria-describedby={whyId}
            className="h-11 self-start rounded-[11px] bg-primary px-4 text-[0.95rem] font-bold text-primary-foreground hover:bg-primary-hover"
            onClick={() => nav('/dashboard/billing', { state: { upgradeTier: tier } })}
          >
            {t('an_upgrade_go', { plan: plan.name })}
          </button>
        ) : (
          <Link to="/dashboard/billing" className="self-start text-[0.95rem] font-bold text-primary" data-testid="plan-upgrade-billing">
            {t('an_billing')}
          </Link>
        )}
      </div>
    </AccountShell>
  );
}

export function upgradeNavKey(featureKey: string): string | null {
  return navKeyFromFeature(featureKey);
}
