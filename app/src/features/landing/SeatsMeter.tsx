import { Server } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Progress } from '@/components/ui/progress';
import { cn } from '@/lib/utils';
import { useCapacity } from './useCapacity';

export function SeatsMeter({ className }: { className?: string }) {
  const { t } = useTranslation();
  const { data, free } = useCapacity();
  if (!data || free === null) return <div className={cn('mt-[22px] h-[60px]', className)} aria-hidden="true" />;
  const pct = Math.round((data.taken / data.total) * 100);
  return (
    <div role="group" aria-label={t('slots_h')} className={cn('mt-[22px] grid max-w-[440px] gap-2', className)}>
      <div className="flex flex-wrap justify-between gap-3 font-semibold">
        <span className="inline-flex items-center gap-2"><Server aria-hidden="true" className="h-5 w-5" />{t('slots_h')}</span>
        <span data-testid="seats-free">{free === 0 ? t('slots_none') : t('slots_free', { n: free, total: data.total })}</span>
      </div>
      <Progress value={pct} aria-label={t('slots_h')} className={cn(free === 0 && '[&>div]:bg-bad', free > 0 && free <= 20 && '[&>div]:bg-warn')} />
      <span className="text-[0.9rem] text-muted">
        {free === 0 ? t('slots_full_note') : t('slots_note')}
      </span>
    </div>
  );
}
