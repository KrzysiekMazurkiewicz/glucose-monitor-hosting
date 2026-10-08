import { ArrowRight, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { useApi } from '@/api/context';
import { isServerFault, isSessionLost, toProblem } from '@/api/problem';
import type { PaymentMethodInfoDto, PaymentMethodType, ProblemDetails, PromoQuoteDto } from '@/api/types';
import { Banner } from '@/components/Banner';
import { FieldError } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { CurrencyMethodAlert, problemMethod } from '@/features/payments/CurrencyMethodAlert';
import { MethodModeNote, MethodOptionBody, methodRadioA11y } from '@/features/payments/MethodOption';
import { PromoField, promoReason } from '@/features/payments/PromoField';
import { CurrencyCheckoutNotice } from '@/features/payments/CurrencyCheckoutNotice';
import { alternateCurrency, currencyCheckoutFailure, effectiveMethod, findMethod, findPlan, methodsBlockedFor, reminderDaysOf, usePaymentCapabilities, usePaymentMethods, usePlans } from '@/features/plans/usePlans';
import { methodLabel, subdomainInvalidMessage } from '@/lib/i18nHelpers';
import { addDaysIso, addMonthsIso, formatDate, formatMoney } from '@/lib/format';
import { useIdempotencyKey } from '@/lib/idempotency';
import { redirect } from '@/lib/redirect';
import { cn } from '@/lib/utils';
import { buildCheckout, buildSignup, checkoutFingerprint } from '../buildCheckout';
import { ErrorSummary, StepHeading, focusFirstError } from '../common';
import { useCountryNeed } from '../country';
import { knownIssues } from '../instanceErrors';
import { F, validatePayment, type FieldErrors } from '../validate';
import { rememberPendingPayment } from '@/features/payments/pendingPayment';
import { useExistingAccount } from '../useExistingAccount';
import { useWizard } from '../WizardContext';
import { EmailCheck } from '../EmailCheck';

/**
 * Step 4 = order summary + hand-over to payment. There is NO card/BLIK entry in the app: "Pay" creates the account
 * (POST /v1/signup, once), then POST /v1/checkout (Idempotency-Key) and performs ONE redirect to `payment.checkoutUrl`
 * (Stripe Checkout). A free plan is provisioned straight away (no redirect).
 * A new account has an unconfirmed address (AUD-001): after the sign-up the step shows "Check your inbox" (EmailCheck) and the same button
 * continues to payment once the link from the e-mail was clicked (409 `email_not_verified` until then); the code from that e-mail typed in the panel continues at once.
 */
export function StepPayment() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language as 'en' | 'pl' | 'de';
  const api = useApi();
  const nav = useNavigate();
  const { announce } = useLive();
  const { draft, secrets, update, signedUp, setSignedUp, dropSession, setServerIssues, setServerSubdomainReason, refuseCountry, setCountryError } = useWizard();
  const countryNeed = useCountryNeed();
  const plans = usePlans();
  const existing = useExistingAccount();
  const caps = usePaymentCapabilities();
  const key = useIdempotencyKey();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [promoState, setPromo] = useState<PromoQuoteDto | null>(null);
  const [promoErr, setPromoErr] = useState<string | null>(null);
  /** the address waits for the link from the e-mail: `sent` right after the sign-up, `not_yet` when continuing was refused (409 email_not_verified) */
  const [emailCheck, setEmailCheck] = useState<'sent' | 'not_yet' | null>(null);

  const period = draft.plan === 'plus' ? 'year' : draft.period;
  const plan = findPlan(plans.data?.items, draft.plan, period, draft.currency);
  const free = plan ? plan.tier === 'trial' : draft.plan === 'trial';
  // a code checked for another plan (the period / currency changed) no longer applies
  const promo = promoState && plan && promoState.priceMinor === plan.priceMinor && promoState.currency === plan.currency ? promoState : null;
  const price = promo ? promo.amountMinor : (plan?.priceMinor ?? null);
  const currency = plan?.currency ?? draft.currency;
  // GET /v1/payment-methods?currency=<plan currency> decides what can be chosen (nothing hard-coded); a currency change reloads it
  const pm = usePaymentMethods(free ? undefined : currency);
  // methods a 422 rejected for this currency (a stale answer of the 60 s cache); keyed by currency so a currency change starts clean
  const [rejectedKeys, setRejectedKeys] = useState<string[]>([]);
  const rejected = rejectedKeys.filter((k) => k.startsWith(`${currency}|`)).map((k) => k.slice(currency.length + 1));
  const listLoading = !free && pm.offered.status === 'loading';
  const available = useMemo(() => (listLoading ? [] : (pm.offered.data ?? []).filter((m) => !rejected.includes(m.method))), [listLoading, pm.offered.data, rejected]);
  const blocked = free || listLoading ? [] : methodsBlockedFor(pm.all.data, available, currency);
  const method = effectiveMethod(available, draft.pay);
  const methodInfo = method ? findMethod(available, method) : undefined;
  const manualRenewal = !free && !!methodInfo && !methodInfo.recurring;
  const reminderDays = reminderDaysOf(caps.data);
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
    // the country is asked in step 1; a deep link can skip that step, and the sign-up must not go out without it
    if (countryNeed === 'ask' && !draft.country) {
      setCountryError(true);
      announce(t('e_country'));
      nav('/order/1');
      return;
    }
    setBusy(true);
    try {
      const email = draft.email.trim().toLowerCase();
      // a signed-in customer adds another instance to the account: no signup
      if (!existing && signedUp !== email) {
        const su = await api.signup(buildSignup(draft, secrets, lang));
        setSignedUp(email);
        // the address is not confirmed yet: no payment until the link from the e-mail is clicked
        if (su.emailVerified === false) {
          setEmailCheck('sent');
          announce(t('email_check_h'));
          setBusy(false);
          return;
        }
      }
      const base = buildCheckout({ ...draft, pay: method ?? draft.pay, period }, secrets, plan);
      const req = promo && !free ? { ...base, promoCode: promo.code } : base;
      // same key while this exact order is retried (network error / double click) → never two instances or charges
      const res = await api.checkout(req, key.keyFor(checkoutFingerprint(req)));
      key.settle();
      if (res.payment.checkoutUrl) {
        announce(t('pay_redirecting'));
        rememberPendingPayment(res.subscriptionId);
        redirect.to(res.payment.checkoutUrl);
        return; // keep the button busy while the browser leaves
      }
      announce(t('pay_success'));
      nav(`/provision/${res.instanceId}`);
    } catch (err) {
      const p = toProblem(err);
      if (p.code === 'plus_yearly_only') update({ period: 'year' });
      if (p.code === 'capacity_full') {
        nav('/waitlist');
        return;
      }
      if (p.code === 'region_not_open') {
        // the server does not serve this country yet (the sign-up or the checkout was refused, nothing was created): the waiting list takes it, with the country
        const refused = p.country ?? draft.country;
        if (refused) {
          refuseCountry(refused);
          update({ country: refused });
        }
        key.settle();
        nav('/waitlist');
        return;
      }
      if (p.code !== 'network_error' && !isServerFault(p)) key.settle();
      if (p.code === 'email_not_verified') {
        setEmailCheck('not_yet');
        announce(t('email_check_not_yet'));
        setBusy(false);
        return;
      }
      if (isSessionLost(p)) {
        // 401 from POST /v1/checkout: the session died (or the account was deleted) although the draft says `signedUp`.
        // Forget the sign-up and send the customer back to step 2 – not a "sign-in link" error, the customer never clicked a link.
        dropSession();
        announce(t('wiz_session_h'));
        setBusy(false);
        nav('/order/2');
        return;
      }
      const why = promoReason(err);
      if (why) {
        // the code went bad since it was checked (used up, already used on this account): the message goes to the field
        setPromo(null);
        setPromoErr(why);
        setBusy(false);
        return;
      }
      if (p.code === 'method_not_available') {
        // the method went away since the list was loaded (e.g. PayPal switched off): reload the list, drop the method, the first remaining one is selected
        const gone = problemMethod(p, method ?? draft.pay);
        setRejectedKeys((r) => (r.includes(`${currency}|${gone}`) ? r : [...r, `${currency}|${gone}`]));
        pm.reload();
        const msg = t('pay_method_gone', { method: methodLabel(t, gone) });
        setNotice(msg);
        announce(msg);
      }
      if (p.code === 'currency_not_supported_for_method') {
        // the list (cached 60 s) was stale or the plan changed: reload it and drop the method; the alert offers the switch to the card
        const gone = problemMethod(p, method ?? draft.pay);
        setRejectedKeys((r) => (r.includes(`${currency}|${gone}`) ? r : [...r, `${currency}|${gone}`]));
        pm.reload();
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

  const methodOption = (info: PaymentMethodInfoDto) => {
    const value = info.method;
    return (
    <label
      key={value}
      htmlFor={`pay-${value}`}
      className={cn(
        'flex min-h-[60px] cursor-pointer flex-col justify-center gap-0.5 rounded-xl border-2 border-border bg-surface px-4 py-3 has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-primary',
        method === value && 'border-primary bg-primary-soft',
      )}
    >
      <span className="flex items-center gap-2.5">
        <RadioGroupItem id={`pay-${value}`} value={value} disabled={busy} {...methodRadioA11y(`pay-${value}`)} />
        <MethodOptionBody info={info} size="lg" radioId={`pay-${value}`} />
      </span>
    </label>
    );
  };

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
          offered={available}
          all={pm.all.data}
          fallbackMethod={method ?? draft.pay}
          fallbackCurrency={currency}
          context="wizard"
          onSwitchToCard={() => {
            update({ pay: 'card' });
            setProblem(null);
            const msg = t('cur_err_switched', { method: methodLabel(t, problemMethod(problem, draft.pay)), currency: problem.currency ?? currency });
            setNotice(msg);
            announce(msg);
            window.setTimeout(() => document.getElementById('pay-card')?.focus(), 0);
          }}
        />
      ) : problem ? (
        <>
          <ProblemAlert problem={problem} onRetry={() => void submit()} />
          {currencyCheckoutFailure(problem) ? (
            <CurrencyCheckoutNotice
              currency={draft.currency}
              alternative={alternateCurrency(draft.currency, plans.data?.items, period, draft.plan)}
              onSwitch={(next) => {
                update({ currency: next, currencyTouched: true });
                setProblem(null);
              }}
            />
          ) : null}
        </>
      ) : null}
      {notice ? <Banner tone="info" role="status" className="mb-0!" data-testid="currency-switched">{notice}</Banner> : null}

      {plans.status === 'error' && !plans.data ? (
        // no catalogue, no price, no plan to order: the step says so with a retry (and shows no fake "€0" price or renewal text) instead of a blocked button
        <ProblemAlert problem={plans.error} onRetry={plans.reload} />
      ) : free ? (
        <>
          <Banner tone="info" role="note" title={t('free_h')} className="mb-0!">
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
            {pm.offered.status === 'error' ? (
              <ProblemAlert problem={pm.offered.error} onRetry={pm.reload} className="mb-0!" />
            ) : listLoading ? (
              <p className="m-0 flex items-center gap-2 text-muted" role="status" data-testid="pay-methods-loading">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                {t('pay_methods_loading')}
              </p>
            ) : available.length === 0 ? (
              <Banner tone="warn" role="status" className="mb-0!" data-testid="pay-methods-empty">
                <p>{t('pay_methods_empty', { currency })}</p>
              </Banner>
            ) : (
              <RadioGroup
                value={method ?? ''}
                onValueChange={(v) => update({ pay: v as PaymentMethodType })}
                aria-label={t('pay_method')}
                className={available.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}
                disabled={busy}
                data-testid="pay-methods"
              >
                {available.map(methodOption)}
              </RadioGroup>
            )}
          </fieldset>
          {blocked.map((m) => (
            <p key={m.method} className="m-0 text-[0.92rem] text-muted" data-testid={`method-blocked-${m.method}`}>
              {t('pay_method_unavailable_currency', { method: methodLabel(t, m.method), currency, allowed: m.currencies.join(', ') || '—' })}
            </p>
          ))}
          <PromoField planId={plan?.promoId ?? null} interval={plan?.interval === 'year' || plan?.interval === 'month' ? plan.interval : undefined} currency={draft.currency} value={promo} onChange={(q) => { setPromo(q); setPromoErr(null); }} error={promoErr} />
          {methodInfo ? <MethodModeNote info={methodInfo} reminderDays={reminderDays} variant="banner" /> : null}
          <p className="m-0 text-[0.92rem] text-muted">{t('pay_redirect_note')}</p>
          <p className="m-0 text-[0.92rem] text-muted">{t('arch_paid')}</p>
          <RenewCheckbox
            label={
              manualRenewal && method
                ? t('renew_manual', { method: methodLabel(t, method), days: reminderDays.join(', '), d: formatDate(nextIso, lang) })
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

      {emailCheck ? <EmailCheck email={draft.email.trim()} notYet={emailCheck === 'not_yet'} onConfirmed={() => void submit()} /> : null}

      <p className="sr-only" role="status" aria-live="polite" data-testid="pay-status">
        {busy ? t('pay_creating') : ''}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/order/3" aria-disabled={busy} className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg" disabled={busy || !plan || (!free && !method)} data-testid="pay-submit">
          {busy ? <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" /> : null}
          {free ? t('create_free') : price === null ? t('next') : t('go_to_payment', { p: formatMoney(price, draft.currency, lang) })}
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
