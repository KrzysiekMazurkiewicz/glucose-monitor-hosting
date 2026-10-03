import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { PricingBoard } from '@/features/plans/PlanCards';
import { useCapacity } from '@/features/landing/useCapacity';

export { Segmented } from '@/features/plans/PlanCards';

export function PricingSection() {
  const { t } = useTranslation();
  const { full } = useCapacity();
  return (
    <>
      <PricingBoard full={full} />
      <Banner tone="info" role="note" title={t('beta_title')} className="mx-auto mt-7 max-w-[820px]">
        <p>
          {t('beta_pricing')} <Link to="/status">{t('nav_status')}</Link>
        </p>
      </Banner>
      <p className="mt-6 text-center text-[0.9rem] text-muted">{t('pricing_foot')}</p>
    </>
  );
}
