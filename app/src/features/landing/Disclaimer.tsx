import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { legalReview } from './legalReview';
import type { Market } from './market';

/**
 * Regional disclaimer (P1 §7): EU – "not a medical device"; US / Canada – FDA "general wellness" wording without
 * prevent / treat / detect claims. The keys are listed in legalReview.ts and tagged here for the lawyer's review.
 */
export function Disclaimer({ market, className }: { market: Market; className?: string }) {
  const { t } = useTranslation();
  const us = market.disclaimer === 'us';
  const h = us ? 'ld_us_h' : 'ld_eu_h';
  const p = us ? 'ld_us_p' : 'disc_body';
  return (
    <div role="note" className={cn('flex items-start gap-3 rounded-[10px] border border-warn bg-warn-bg p-4', className)} data-testid="disclaimer" data-disclaimer={market.disclaimer}>
      <AlertTriangle aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 text-warn" />
      <p className="m-0">
        <b {...legalReview(h)}>{t(h)}</b> <span {...legalReview(p)}>{t(p)}</span>
      </p>
    </div>
  );
}
