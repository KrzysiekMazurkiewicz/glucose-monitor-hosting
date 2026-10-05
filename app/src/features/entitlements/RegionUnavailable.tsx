import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { MeDto } from '@/api/types';
import { PageHeading } from '@/components/PageHeading';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { groupOf } from '@/features/dashboard/navGroups';
import { tl } from '@/lib/i18nHelpers';

/**
 * Shown in place of a screen whose feature the region of the person's data does not offer (`InstanceDto.regionFeatures`).
 * Unlike `UpgradePrompt` it offers no way to get the feature: it is not a plan matter.
 */
export function RegionUnavailable({ navKey, me }: { navKey: string; me: MeDto | null | undefined }) {
  const { t } = useTranslation();
  const group = groupOf(navKey);
  return (
    <AccountShell current={navKey} me={me}>
      <div className="flex max-w-xl flex-col gap-4" data-testid="region-unavailable" data-screen={navKey}>
        <div className="flex flex-col gap-1">
          {group ? <span className="text-[0.8rem] text-muted">{tl(t, `an_g_${group}`)}</span> : null}
          <PageHeading title={tl(t, `an_${navKey}`)} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        </div>
        <p className="m-0 text-[1rem]">{t('reg_unavailable_p')}</p>
        <Link to="/dashboard" className="self-start text-[0.95rem] font-bold text-primary" data-testid="region-unavailable-back">
          {t('reg_unavailable_back')}
        </Link>
      </div>
    </AccountShell>
  );
}
