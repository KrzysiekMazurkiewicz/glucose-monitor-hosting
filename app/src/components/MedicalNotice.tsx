import { useTranslation } from 'react-i18next';
import { legalReview } from '@/features/landing/legalReview';
import { cn } from '@/lib/utils';

/** The short "not a medical device" line under the heading of every screen that shows glucose or insulin: one component, one key (`med_notice`). */
export function MedicalNotice({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <p role="note" data-testid="medical-notice" {...legalReview('med_notice')} className={cn('m-0 max-w-[720px] text-[0.8rem] text-muted', className)}>
      {t('med_notice')}
    </p>
  );
}
