import { CalendarClock, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PaymentMethodInfoDto } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Badge } from '@/components/ui/badge';
import { methodDescription, methodLabel } from '@/lib/i18nHelpers';
import { cn } from '@/lib/utils';

/** the radio is NAMED by the method title only (aria-labelledby) and DESCRIBED by the mode + description (aria-describedby) */
export const methodRadioA11y = (radioId: string) => ({ 'aria-labelledby': `${radioId}-name`, 'aria-describedby': `${radioId}-desc` });

/**
 * Title + billing-mode marker of one payment method from GET /v1/payment-methods.
 * `recurring` = the provider renews automatically; `manualRenewal` = one-off payment + e-mail reminders. The mode is spelled out in words
 * (and an icon) – never colour alone (WCAG 1.4.1).
 */
export function MethodOptionBody({ info, size, radioId }: { info: PaymentMethodInfoDto; size: 'lg' | 'md'; radioId: string }) {
  const { t } = useTranslation();
  const recurring = info.recurring;
  const desc = methodDescription(t, info.method);
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
      <span id={`${radioId}-name`} className={cn('font-bold', size === 'lg' ? 'text-[1.1rem]' : '')}>{methodLabel(t, info.method)}</span>
      <span id={`${radioId}-desc`} className="contents">
      <Badge tone={recurring ? 'ok' : 'info'} data-testid={`mode-${info.method}`} data-mode={recurring ? 'recurring' : 'manual_renewal'}>
        {recurring ? <RefreshCw aria-hidden="true" className="h-3.5 w-3.5" /> : <CalendarClock aria-hidden="true" className="h-3.5 w-3.5" />}
        {recurring ? t('pay_mode_recurring') : t('pay_mode_manual')}
      </Badge>
      {desc ? <small className="w-full text-[0.85rem] font-normal text-muted">{desc}</small> : null}
      </span>
    </span>
  );
}

/**
 * Explains what the chosen method means for renewals. Test ids keep the old names: `blik-mode-<mode>` for BLIK, `method-mode-<mode>` for the rest.
 * Recurring BLIK / manual BLIK keep their dedicated, more specific texts.
 */
export function MethodModeNote({ info, reminderDays, variant }: { info: PaymentMethodInfoDto; reminderDays: number[]; variant: 'banner' | 'plain' }) {
  const { t } = useTranslation();
  const mode = info.recurring ? 'recurring' : 'manual_renewal';
  const days = reminderDays.join(', ');
  const isBlik = info.method === 'blik';
  const text = isBlik
    ? mode === 'recurring'
      ? t('blik_mode_recurring')
      : t('blik_mode_manual', { days })
    : mode === 'recurring'
      ? t('method_mode_recurring', { method: methodLabel(t, info.method) })
      : t('method_mode_manual', { method: methodLabel(t, info.method), days });
  const testId = isBlik ? `blik-mode-${mode}` : `method-mode-${mode}`;
  if (variant === 'plain') {
    return (
      <p className="m-0 text-[0.92rem] text-muted" data-testid={testId}>
        {text}
      </p>
    );
  }
  return (
    <Banner tone="info" role="note" title={mode === 'manual_renewal' ? t('method_mode_manual_h', { method: methodLabel(t, info.method) }) : undefined} className="mb-0!" data-testid={testId}>
      <p>{text}</p>
    </Banner>
  );
}
