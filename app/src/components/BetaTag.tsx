import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

/** "Beta" marker – always paired with the "no SLA" message elsewhere (footer, pricing, status, terms). */
export function BetaTag({ className }: { className?: string }) {
  const { t } = useTranslation();
  return (
    <span
      title={t('beta_badge_hint')}
      className={cn('shrink-0 whitespace-nowrap rounded-md border border-accent bg-accent-soft px-1.5 py-px text-[0.7rem] font-extrabold uppercase tracking-[0.06em] text-accent', className)}
    >
      {t('beta')}
    </span>
  );
}
