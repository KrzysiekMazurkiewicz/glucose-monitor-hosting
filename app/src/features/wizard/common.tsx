import { Check } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { usePageTitle } from '@/components/PageShell';
import { Card } from '@/components/ui/card';
import { addDaysIso, addMonthsIso, formatDate, formatMoney } from '@/lib/format';
import { planLabel } from '@/lib/i18nHelpers';
import { instanceHost } from '@/config';
import { TRIAL_PERIOD_DAYS } from '@/domain/trialPeriod';
import { cn } from '@/lib/utils';
import type { PlansCatalogDto } from '@/api/types';
import { findPlan } from '@/features/plans/usePlans';
import { useWizard } from './WizardContext';
import type { FieldErrors } from './validate';

export const STEP_COUNT = 4;

export function useStepName(n: number): string {
  const { t } = useTranslation();
  return [t('st_plan'), t('st_account'), t('st_ns'), t('st_pay')][n - 1] ?? '';
}

/**
 * Step heading = focus target. When a step mounts (route change) focus moves here and the step is announced
 * ("Step 2 of 4: Account") through the aria-live region, so keyboard / screen-reader users never lose context.
 */
export function StepHeading({ step, children }: { step: number; children: ReactNode }) {
  const { t } = useTranslation();
  const { announce } = useLive();
  const ref = useRef<HTMLHeadingElement>(null);
  const name = useStepName(step);
  usePageTitle(`${t('order_h')} – ${name}`);
  useEffect(() => {
    ref.current?.focus({ preventScroll: false });
    announce(t('wiz_step', { n: step, total: STEP_COUNT, name }));
  }, [step, name, announce, t]);
  return (
    <h2 ref={ref} tabIndex={-1} id="step-heading" className="m-0 text-[1.5rem] outline-hidden" data-testid="step-heading">
      {children}
    </h2>
  );
}

/** `skipAccount`: a signed-in customer adds another instance – the account step counts as done */
export function Stepper({ current, skipAccount = false }: { current: number; skipAccount?: boolean }) {
  const { t } = useTranslation();
  const names = [t('st_plan'), t('st_account'), t('st_ns'), t('st_pay')];
  return (
    <ol aria-label={t('steps')} className="mb-7 grid list-none grid-cols-4 gap-2 p-0">
      {names.map((name, i) => {
        const n = i + 1;
        const done = n < current || (skipAccount && n === 2 && current > 1);
        const cur = n === current;
        return (
          <li
            key={name}
            aria-current={cur ? 'step' : undefined}
            className={cn(
              'flex min-h-[56px] min-w-0 items-center justify-center gap-2.5 rounded-xl border border-border bg-surface px-2 py-2.5 font-semibold sm:justify-start sm:px-3',
              cur && 'col-span-2 border-2 border-primary bg-primary-soft sm:col-span-1',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-input-border bg-surface2 font-extrabold',
                done && 'border-ok bg-ok text-surface dark:text-[#0d191c]',
                cur && 'border-primary bg-primary text-primary-foreground',
              )}
            >
              {done ? <Check className="h-4 w-4" strokeWidth={3} /> : n}
            </span>
            <span className={cn('min-w-0 text-[0.95rem]', cur ? 'inline' : 'sr-only sm:not-sr-only')}>
              {done ? <span className="sr-only">✓ </span> : null}
              {name}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Error summary: role=alert (assertive live region) + links that move focus to each invalid control. */
export function ErrorSummary({ errors, id = 'err-summary' }: { errors: FieldErrors; id?: string }) {
  const { t } = useTranslation();
  const entries = Object.entries(errors);
  if (!entries.length) return null;
  return (
    <Banner tone="bad" role="alert" id={id} title={t('err_summary', { count: entries.length })} className="mb-0!" data-testid="error-summary">
      <ul className="m-0 list-disc pl-5">
        {entries.map(([fid, msg]) => (
          <li key={fid}>
            <a
              href={`#${fid}`}
              className="text-foreground"
              onClick={(e) => {
                e.preventDefault();
                document.getElementById(fid)?.focus();
              }}
            >
              {msg}
            </a>
          </li>
        ))}
      </ul>
    </Banner>
  );
}

export function focusFirstError(errors: FieldErrors): void {
  const first = Object.keys(errors)[0];
  if (!first) return;
  // wait for aria-invalid / error nodes to render
  window.requestAnimationFrame(() => document.getElementById(first)?.focus());
}

export function Summary({ plans }: { plans: PlansCatalogDto | undefined }) {
  const { t, i18n } = useTranslation();
  const { draft } = useWizard();
  const lang = i18n.language;
  const period = draft.plan === 'plus' ? 'year' : draft.period;
  const plan = findPlan(plans?.items, draft.plan, period, draft.currency);
  const price = plan ? plan.priceMinor : null;
  const free = plan?.tier === 'trial';
  const nextIso = free ? addDaysIso(plan?.intervalCount ?? TRIAL_PERIOD_DAYS) : period === 'year' ? addMonthsIso(12) : addMonthsIso(1);
  const addr = instanceHost(draft.subdomain || '…');
  return (
    <aside aria-labelledby="sum-h" className="lg:sticky lg:top-24">
      <Card id="summary" data-testid="summary">
        <h3 id="sum-h">{t('summary')}</h3>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2.5">
          <dt className="text-muted">{t('plan')}</dt>
          <dd className="m-0 text-right font-semibold">{planLabel(t, draft.plan)}</dd>
          {!free ? (
            <>
              <dt className="text-muted">{t('billing')}</dt>
              <dd className="m-0 text-right font-semibold">{period === 'year' ? t('yearly') : t('monthly')}</dd>
            </>
          ) : null}
          <dt className="text-muted">{t('address')}</dt>
          <dd className="m-0 break-all text-right font-mono text-[0.9rem] font-semibold" data-testid="summary-address">{addr}</dd>
          <dt className="text-muted">{free ? t('trial_ends') : t('next_payment')}</dt>
          <dd className="m-0 text-right font-semibold">{formatDate(nextIso, lang)}</dd>
        </dl>
        <div className="mt-3.5 flex justify-between gap-3 border-t-2 border-border pt-3.5 text-[1.15rem] font-extrabold">
          <span>{t('due_today')}</span>
          <span data-testid="due-today">{price === null ? '…' : formatMoney(free ? 0 : price, draft.currency, lang)}</span>
        </div>
        {price === null ? null : free ? (
          <p className="mb-0 mt-2.5 text-[0.9rem] text-muted">{t('no_card_needed')}</p>
        ) : (
          <p className="mb-0 mt-2.5 text-[0.9rem] text-muted">{t('renews_at', { p: formatMoney(price, draft.currency, lang), d: formatDate(nextIso, lang) })}</p>
        )}
        <p className="mb-0 mt-2.5 text-[0.9rem] text-muted">{t('beta_short')}</p>
      </Card>
    </aside>
  );
}
