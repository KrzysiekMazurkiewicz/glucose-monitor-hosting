import { ArrowRight, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { PaymentMethodType, ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { FieldError } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { CurrencyMethodAlert } from '@/features/payments/CurrencyMethodAlert';
import { blikModeOf, currenciesFor, effectivePeriod, findPlan, methodsBlockedFor, methodsFor, usePaymentCapabilities, usePlans } from '@/features/plans/usePlans';
import { methodLabel, subdomainInvalidMessage } from '@/lib/i18nHelpers';
import { addDaysIso, addMonthsIso, formatDate, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { redirect } from '@/lib/redirect';
import { cn } from '@/lib/utils';
import { buildCheckout, buildSignup, checkoutFingerprint } from '../buildCheckout';
import { ErrorSummary, StepHeading, focusFirstError } from '../common';
import { knownIssues } from '../instanceErrors';
import { F, validatePayment, type FieldErrors } from '../validate';
import { useWizard } from '../WizardContext';

/**
 * Step 4 = order summary + hand-over to payment. There is NO card/BLIK entry in the app: "Pay" creates the account
 * (POST /v1/signup, once), then POST /v1/checkout (Idempotency-Key) and performs ONE redirect to `payment.checkoutUrl`
 * (Stripe Checkout). A free plan is provisioned straight away (no redirect).
 */
export function StepPayment() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'pl' | 'de';
  const api = useApi();
  const nav = useNavigate();
  const { announce } = useLive();
  const { draft, secrets, update, signedUp, setSignedUp, setServerIssues, setServerSubdomainReason } = useWizard();
  const plans = usePlans();
  const caps = usePaymentCapabilities();
  const key = useIdempotencyKey();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const period = effectivePeriod(plans.data, draft.currency, draft.period);
  const plan = findPlan(plans.data, draft.plan, period, draft.currency);
  const free = plan ? plan.priceMinor === 0 : draft.plan === 'trial';
  const price = plan?.priceMinor ?? null;
  const currency = plan?.currency ?? draft.currency;
  // capabilities.currencies[method] decides which methods a plan currency can be paid with (nothing hard-coded)
  const available = methodsFor(caps.data, currency);
  const blocked = free ? [] : methodsBlockedFor(caps.data, currency);
  const method: PaymentMethodType = available.includes(draft.pay) ? draft.pay : 'card';
  const blikMode = blikModeOf(caps.data);
  const manualBlik = !free && method === 'blik' && blikMode === 'manual_renewal';
  const reminderDays = caps.data?.reminderDays ?? [7, 3, 1];
  const nextIso = free ? addDaysIso(plan?.intervalCount ?? 14) : period === 'year' ? addMonthsIso(12) : addMonthsIso(1);

  async function submit() {
    setProblem(null);
    setNotice(null);
    const e = validatePayment(draft, free, t);
    setErrors(e);
    if (Object.keys(e).length) {
      focusFirstError(e);
      return;
    }
    if (!plan) return;
    setBusy(true);
    try {
      const email = draft.email.trim().toLowerCase();
      if (signedUp !== email) {
        await api.signup(buildSignup(draft, secrets, lang));
        setSignedUp(email);
      }
      const req = buildCheckout({ ...draft, pay: method }, secrets, plan.id);
      // same key while this exact order is retried (network error / double click) → never two instances or charges
      const res = await api.checkout(req, key.keyFor(checkoutFingerprint(req)));
      key.settle();
      if (res.payment.checkoutUrl) {
        announce(t('pay_redirecting'));
        redirect.to(res.payment.checkoutUrl);
        return; // keep the button busy while the browser leaves
      }
      announce(t('pay_success'));
      nav(`/provision/${res.instanceId}`);
    } catch (err) {
      const p = toProblem(err);
      if (p.code === 'capacity_full') {
        nav('/waitlist');
        return;
      }
      if (p.code !== 'network_error' && p.code !== 'server_error') key.settle();
      if (p.code === 'method_not_available') {
        // the method went away since the capabilities were loaded (e.g. PayPal switched off): reload the list and fall back to the card
        caps.reload();
        update({ pay: 'card' });
      }
      if (p.code === 'currency_not_supported_for_method') {
        // the capabilities (cached 60 s) were stale or the plan changed: reload them; the alert offers the switch to the card
        caps.reload();
        announce(t('cur_err_h'));
      }
      if (p.code === 'invalid_instance_settings') {
        // 422 errors[].code (out_of_range | wrong_units | threshold_order | timeago_order) → back to step 3, message at the right field
        const issues = knownIssues(p.errors);
        if (issues.length) {
          setServerIssues(issues);
          announce(t('problem_invalid_instance_settings'));
          nav('/order/3');
          return;
        }
      }
      if (p.code === 'subdomain_invalid') {
        // 422 with `reason` (too_short | too_long | invalid_chars | invalid_edges | reserved) → back to step 3, specific message at the subdomain field
        setServerSubdomainReason(p.reason ?? '');
        announce(subdomainInvalidMessage(t, p.reason));
        nav('/order/3');
        return;
      }
      setProblem(p);
    }
    setBusy(false);
  }

  const methodOption = (value: PaymentMethodType, title: string, desc: string) => (
    <label
      key={value}
      htmlFor={`pay-${value}`}
      className={cn(
        'flex min-h-[60px] cursor-pointer flex-col justify-center gap-0.5 rounded-xl border-2 border-border bg-surface px-4 py-3 has-[:focus-visible]:outline has-[:focus-visible]:outline-[3px] has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary',
        method === value && 'border-primary bg-primary-soft',
      )}
    >
      <span className="flex items-center gap-2.5">
        <RadioGroupItem id={`pay-${value}`} value={value} disabled={busy} />
        <span className="text-[1.1rem] font-bold">{title}</span>
      </span>
      <small className="pl-[30px] text-[0.85rem] text-muted">{desc}</small>
    </label>
  );

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <StepHeading step={4}>{free ? t('free_h') : t('s4_h')}</StepHeading>
      <ErrorSummary errors={errors} />
      {problem?.code === 'currency_not_supported_for_method' ? (
        <CurrencyMethodAlert
          problem={problem}
          caps={caps.data}
          fallbackMethod={method}
          fallbackCurrency={currency}
          context="wizard"
          onSwitchToCard={() => {
            update({ pay: 'card' });
            setProblem(null);
            const msg = t('cur_err_switched', { method: methodLabel(t, problem.method === 'paypal' ? 'paypal' : 'blik'), currency: problem.currency ?? currency });
            setNotice(msg);
            announce(msg);
            window.setTimeout(() => document.getElementById('pay-card')?.focus(), 0);
          }}
        />
      ) : problem ? (
        <ProblemAlert problem={problem} onRetry={() => void submit()} />
      ) : null}
      {notice ? <Banner tone="info" role="status" className="!mb-0" data-testid="currency-switched">{notice}</Banner> : null}

      {free ? (
        <>
          <Banner tone="info" role="note" title={t('free_h')} className="!mb-0">
            <p>{t('free_p', { days: plan?.intervalCount ?? 14, d: formatDate(nextIso, lang) })}</p>
          </Banner>
          <p className="m-0 text-[0.92rem] text-muted">{t('arch_free')}</p>
          <RenewCheckbox label={t('renew_free')} error={errors[F.renew]} />
        </>
      ) : (
        <>
          <p className="m-0 text-muted" data-testid="order-intro">{t('s4_p')}</p>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1.5 font-bold">{t('pay_method')}</legend>
            <RadioGroup
              value={method}
              onValueChange={(v) => update({ pay: v as PaymentMethodType })}
              aria-label={t('pay_method')}
              className={available.length > 2 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}
              disabled={busy}
              data-testid="pay-methods"
            >
              {available.includes('card') ? methodOption('card', t('pay_card'), 'Visa · Mastercard') : null}
              {available.includes('blik') ? methodOption('blik', 'BLIK', t('pay_blik_d')) : null}
              {available.includes('paypal') ? methodOption('paypal', 'PayPal', t('pay_paypal_d')) : null}
            </RadioGroup>
          </fieldset>
          {blocked.map((m) => (
            <p key={m} className="m-0 text-[0.92rem] text-muted" data-testid={`method-blocked-${m}`}>
              {t('pay_method_unavailable_currency', { method: methodLabel(t, m), currency, allowed: (currenciesFor(caps.data, m) ?? []).join(', ') || '—' })}
            </p>
          ))}
          {method === 'blik' ? (
            <Banner tone="info" role="note" title={blikMode === 'recurring' ? undefined : t('blik_mode_manual_h')} className="!mb-0" data-testid={`blik-mode-${blikMode}`}>
              <p>{blikMode === 'recurring' ? t('blik_mode_recurring') : t('blik_mode_manual', { days: reminderDays.join(', ') })}</p>
            </Banner>
          ) : null}
          <p className="m-0 text-[0.92rem] text-muted">{t('pay_redirect_note')}</p>
          <p className="m-0 text-[0.92rem] text-muted">{t('arch_paid')}</p>
          <RenewCheckbox
            label={
              manualBlik
                ? t('renew_manual', { days: reminderDays.join(', '), d: formatDate(nextIso, lang) })
                : t('renew_paid', {
                    p: formatMoney(price ?? 0, draft.currency, lang),
                    per: period === 'year' ? t('year_w') : t('month_w'),
                    d: formatDate(nextIso, lang),
                  })
            }
            error={errors[F.renew]}
          />
        </>
      )}

      <p className="sr-only" role="status" aria-live="polite" data-testid="pay-status">
        {busy ? t('pay_creating') : ''}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/order/3" aria-disabled={busy} className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg" disabled={busy || !plan} data-testid="pay-submit">
          {busy ? <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" /> : null}
          {free ? t('create_free') : t('go_to_payment', { p: formatMoney(price ?? 0, draft.currency, lang) })}
          {!busy ? <ArrowRight aria-hidden="true" className="h-5 w-5" /> : null}
        </Button>
      </div>
    </form>
  );
}

function RenewCheckbox({ label, error }: { label: string; error: string | undefined }) {
  const { draft, update } = useWizard();
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={F.renew}
        checked={draft.renewOk}
        onCheckedChange={(v) => update({ renewOk: v === true })}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'renew-err' : undefined}
      />
      <div className="min-w-0">
        <label htmlFor={F.renew} className="cursor-pointer">{label}</label>
        {error ? <FieldError id="renew-err">{error}</FieldError> : null}
      </div>
    </div>
  );
}
