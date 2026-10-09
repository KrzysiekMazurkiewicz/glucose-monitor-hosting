import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { UpgradeAction } from './UpgradePrompt';

/**
 * A screen the person's plan lacks, shown anyway (owner's decision 9.10.2026): the entries stay visible and can be deleted (Logbook, Medication),
 * or the free part works (Notifications). `text` says what still works; the plan line and the button are those of UpgradePrompt. `access` is
 * `useEntitlements(me).screen(navKey)` of the screen, read once the plans are known.
 */
export function ReadOnlyNotice({ access, text }: { access: { featureKey: string; plan: { name: string; tier?: string } | null }; text: string }) {
  const { t } = useTranslation();
  const planId = useId();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-primary/40 bg-primary-soft px-4 py-3" data-testid="plan-readonly" data-feature={access.featureKey}>
      <div className="flex min-w-0 max-w-[720px] flex-col gap-0.5">
        <b id={planId} className="text-[0.95rem]">{access.plan ? t('an_locked_desc', { plan: access.plan.name }) : t('an_locked_unknown')}</b>
        <span className="text-[0.9rem] text-muted">{text}</span>
      </div>
      <UpgradeAction plan={access.plan} describedBy={planId} />
    </div>
  );
}
