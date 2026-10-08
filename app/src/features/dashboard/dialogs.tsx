import { renewalEnded, upgradeCurrency } from '@/features/account/live/billingModel';
import { Loader2, RefreshCw } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { BillingPeriod, Currency, PaymentMethodType, ProblemDetails, PromoQuoteDto, SubscriptionDto } from '@/api/types';
import { useApi } from '@/api/context';
import { isServerFault, toProblem } from '@/api/problem';
import { Field } from '@/components/Field';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { config } from '@/config';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Segmented } from '@/features/plans/PlanCards';
import { CurrencyCheckoutNotice } from '@/features/payments/CurrencyCheckoutNotice';
import { CurrencyMethodAlert, problemMethod } from '@/features/payments/CurrencyMethodAlert';
import { MethodModeNote, MethodOptionBody, methodRadioA11y } from '@/features/payments/MethodOption';
import { PromoField, promoReason } from '@/features/payments/PromoField';
import { alternateCurrency, currencyCheckoutFailure, effectiveMethod, findMethod, findPlan, methodsBlockedFor, plusYearCurrency, reminderDaysOf, tierOf, usePaymentCapabilities, usePaymentMethods, usePlans, type PlanOffer } from '@/features/plans/usePlans';
import { redirect } from '@/lib/redirect';
import { useIdempotencyKey } from '@/lib/idempotency';
import { formatMoney, moneyCurrency } from '@/lib/format';
import { methodLabel, planLabel, tl } from '@/lib/i18nHelpers';
import { generateSecret } from '@/lib/validation';
import { cn } from '@/lib/utils';
import { useLive } from '@/components/Live';
import { rememberPendingPayment } from '@/features/payments/pendingPayment';

/** Generic confirm dialog: Radix handles focus trap, Escape and focus return. */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  body,
  confirmLabel,
  danger,
  busy,
  error,
  onConfirm,
  testId,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  error?: ProblemDetails | null;
  onConfirm: () => void;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} data-testid={testId}>
        <div>{body}</div>
        {error ? <ProblemAlert problem={error} className="mb-0!" /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild>
            <Button variant="secondary">{t('cancel')}</Button>
          </DialogClose>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} disabled={busy} data-testid="dlg-confirm">
            {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SecretDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const [secret, setSecret] = useState(() => generateSecret());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const short = secret.length < 12;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('act_secret')}>
        {error ? <ProblemAlert problem={error} className="mb-0!" /> : null}
        <Field label={t('secret_label_new')} hint={t('secret_warn')} error={short ? t('e_secret') : undefined} id="ns-sec">
          {(p) => (
            <div className="flex items-stretch gap-2">
              <Input {...p} className="font-mono" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} />
              <Button variant="secondary" size="sm" aria-label={t('generate')} onClick={() => setSecret(generateSecret())}>
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
              </Button>
            </div>
          )}
        </Field>
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary">{t('cancel')}</Button></DialogClose>
          <Button
            disabled={busy || short}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await api.changeApiSecret(secret, key.keyFor(secret));
                key.settle();
                onOpenChange(false);
                toast(t('secret_changed'));
              } catch (e) {
                setError(toProblem(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('secret_save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteDialog({ open, onOpenChange, onDeleted }: { open: boolean; onOpenChange: (o: boolean) => void; onDeleted: () => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const word = t('del_word');
  const ok = text.trim().toUpperCase() === word;
  return (
    <Dialog open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setText(''); }}>
      <DialogContent title={t('act_delete')}>
        <p className="m-0">{t('del_p', { email: config.contactEmails.privacy })}</p>
        {error ? <ProblemAlert problem={error} className="mb-0!" /> : null}
        <Field label={t('del_type', { w: word })} id="del-c">
          {(p) => <Input {...p} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary">{t('cancel')}</Button></DialogClose>
          <Button
            variant="danger"
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                // the adapter sends the language-independent {confirm:'DELETE'} body; the deletion is scheduled (202), not immediate
                await api.deleteAccount();
                onOpenChange(false);
                onDeleted();
              } catch (e) {
                setError(toProblem(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('del_confirm_btn')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Change plan (mock only – "brak w backendzie", see CONTRACT.md). Upgrades immediately, downgrades at renewal. */
export function ChangePlanDialog({
  open,
  onOpenChange,
  sub,
  onChanged,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sub: SubscriptionDto;
  onChanged: (s: SubscriptionDto) => void;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { toast } = useLive();
  const key = useIdempotencyKey();
  const plans = usePlans();
  const currency: Currency = moneyCurrency(sub.plan.currency);
  const [period, setPeriod] = useState<BillingPeriod>(sub.plan.interval === 'year' ? 'year' : 'month');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ProblemDetails | null>(null);
  const target = findPlan(plans.data?.items, 'standard', period, currency);
  const yearOk = !plans.data || !!findPlan(plans.data.items, 'standard', 'year', currency);
  const current = !!target && tierOf(sub.plan) === target.tier && (sub.plan.interval === 'year' ? 'year' : 'month') === (target.interval === 'year' ? 'year' : 'month') && currency === target.currency;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('change_plan')} description={t('change_note')}>
        {error ? <ProblemAlert problem={error} className="mb-0!" /> : null}
        <Segmented<BillingPeriod>
          label={t('change_plan_bill')}
          value={yearOk ? period : 'month'}
          onChange={setPeriod}
          options={[{ value: 'month', label: t('monthly') }, { value: 'year', label: t('yearly'), disabled: !yearOk }]}
        />
        {target ? <PlanOption p={target} currency={currency} current={current} lang={i18n.language} /> : null}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary">{t('cancel')}</Button></DialogClose>
          <Button
            disabled={busy || !target || current}
            onClick={async () => {
              if (!target) return;
              setBusy(true);
              setError(null);
              try {
                const r = await api.changePlan({ planId: target.id, interval: target.interval === 'year' ? 'year' : 'month', currency }, key.keyFor(`${target.id}|${target.interval}|${currency}`));
                key.settle();
                onChanged(r.subscription);
                onOpenChange(false);
                toast(t('plan_changed', { plan: planLabel(t, tierOf(target)) }));
              } catch (e) {
                setError(toProblem(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            {t('change_plan_go')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function PlanOption({ p, currency, current, lang }: { p: PlanOffer; currency: Currency; current: boolean; lang: string }) {
  const { t } = useTranslation();
  const tier = tierOf(p);
  return (
    <div className="flex min-h-[56px] items-start gap-3 rounded-xl border-2 border-primary bg-primary-soft px-4 py-3.5">
      <span className="min-w-0 flex-1">
        <b className="block">{planLabel(t, tier)}{current ? <span className="ml-2 text-[0.85rem] font-semibold text-muted">({t('change_plan_current')})</span> : null}</b>
        <span className="block text-[0.9rem] text-muted">{tl(t, `p_${tier}_d`)}</span>
      </span>
      <b>{formatMoney(p.priceMinor, currency, lang)}</b>
    </div>
  );
}

/**
 * Pay / resume / upgrade. The app never handles card or BLIK data: every path ends in ONE redirect to Stripe Checkout.
 * - `pay` (past_due) and `resume` (suspended for non-payment): POST /v1/me/renew (Idempotency-Key) for manual_renewal
 *   subscriptions; recurring ones go to the provider's payment portal (`updatePaymentMethod`), except an automatic renewal that ended at the
 *   provider (`renewalEnded`): POST /v1/me/renew opens a new checkout of the same subscription, with a method that renews automatically.
 * - `upgrade` (trial → paid): POST /v1/me/upgrade for this instance; the plan is paid in the customer's currency (PLN for Polish), not the trial's.
 * 409 `suspended_by_admin` is shown as a neutral, translated message.
 */
export function PayDialog({
  open,
  onOpenChange,
  sub,
  mode,
  target = 'standard',
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  sub: SubscriptionDto;
  /** `method` = change the card of an automatic renewal (opens the provider's payment portal; nothing is charged by it) */
  mode: 'pay' | 'resume' | 'upgrade' | 'method';
  /** `plus` = Standard → Plus yearly. The monthly toggle is not a way to buy Plus. */
  target?: 'standard' | 'plus';
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const api = useApi();
  const caps = usePaymentCapabilities();
  const plans = usePlans();
  const key = useIdempotencyKey();
  const subCurrency: Currency = moneyCurrency(sub.plan.currency);
  const plusCurrency = plusYearCurrency(plans.data?.items, subCurrency);
  const derived: Currency = mode === 'upgrade' && sub.plan.priceMinor === 0
    ? upgradeCurrency(lang, plans.data)
    : target === 'plus' && plusCurrency
      ? plusCurrency
      : subCurrency;
  const [picked, setPicked] = useState<Currency | null>(null);
  const currency: Currency = picked ?? derived;
  const [method, setMethod] = useState<PaymentMethodType>(sub.paymentMethod && sub.paymentMethod !== 'none' ? sub.paymentMethod : 'card');
  const [period, setPeriod] = useState<BillingPeriod>(target === 'plus' ? 'year' : 'month');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const items = plans.data?.items;
  const monthOk = target !== 'plus' && (!items || !!findPlan(items, 'standard', 'month', currency));
  const bill: BillingPeriod = target === 'plus' || period === 'year' || !monthOk ? 'year' : 'month';
  const yearOk = target === 'plus' || !plans.data || !!findPlan(items, 'standard', 'year', currency);
  const upgradePlan = findPlan(items, target === 'plus' ? 'plus' : 'standard', bill, currency);
  const manual = sub.billingMode === 'manual_renewal';
  // the portal cannot restart an automatic renewal that ended at the provider: a new checkout instead, only with methods that renew automatically
  const restart = (mode === 'pay' || mode === 'resume') && renewalEnded(sub);
  // a code: the upgrade or a manual renewal (a recurring card update has no payment to discount)
  const promoPlanId = mode === 'upgrade' ? (upgradePlan?.promoId ?? null) : manual ? sub.plan.id : null;
  const [promoState, setPromo] = useState<PromoQuoteDto | null>(null);
  const [promoErr, setPromoErr] = useState<string | null>(null);
  const basePrice = mode === 'upgrade' ? (upgradePlan?.priceMinor ?? 0) : sub.plan.priceMinor;
  const promo = promoState && promoPlanId && promoState.priceMinor === basePrice ? promoState : null;
  const amount = promo ? promo.amountMinor : basePrice;
  const choose = mode === 'upgrade' || manual || restart;
  // GET /v1/payment-methods?currency=<plan currency>: reloaded when the currency changes; a method a 422 rejected is dropped for that currency
  const pm = usePaymentMethods(choose ? currency : undefined);
  const [rejectedKeys, setRejectedKeys] = useState<string[]>([]);
  const rejected = rejectedKeys.filter((k) => k.startsWith(`${currency}|`)).map((k) => k.slice(currency.length + 1));
  const listLoading = choose && pm.offered.status === 'loading';
  const available = useMemo(() => (listLoading ? [] : (pm.offered.data ?? []).filter((x) => !rejected.includes(x.method) && (!restart || x.recurring))), [listLoading, pm.offered.data, rejected, restart]);
  const blocked = choose && !listLoading ? methodsBlockedFor(pm.all.data, available, currency) : [];
  const m: PaymentMethodType = effectiveMethod(available, method) ?? method;
  const info = findMethod(available, m);
  const reminderDays = reminderDaysOf(caps.data);

  async function go() {
    setBusy(true);
    setProblem(null);
    setNotice(null);
    try {
      const fp = `${mode}|${m}|${upgradePlan?.id ?? ''}|${upgradePlan?.interval ?? ''}|${currency}|${promo?.code ?? ''}`;
      const k = key.keyFor(fp);
      let url: string | null;
      if (mode === 'upgrade') {
        if (!upgradePlan) return;
        url = (await api.upgrade({
          planId: upgradePlan.id,
          interval: upgradePlan.interval === 'year' ? 'year' : 'month',
          currency,
          method: m,
          ...(promo ? { promoCode: promo.code } : {}),
        }, k, sub.id)).payment.checkoutUrl;
      } else if (manual || restart) {
        url = (await api.renew({ method: m, ...(promo ? { promoCode: promo.code } : {}) }, k, sub.id)).payment.checkoutUrl;
      } else {
        url = (await api.updatePaymentMethod(k, sub.id)).payment.checkoutUrl;
      }
      key.settle();
      if (url) {
        rememberPendingPayment(sub.id);
        redirect.to(url);
        return; // the browser leaves – keep the button busy
      }
    } catch (e) {
      const p = toProblem(e);
      if (p.code !== 'network_error' && !isServerFault(p)) key.settle();
      const why = promoReason(e);
      if (why) {
        setPromo(null);
        setPromoErr(why);
        setBusy(false);
        return;
      }
      if (p.code === 'plus_yearly_only') setPeriod('year');
      if (p.code === 'currency_not_supported_for_method' || p.code === 'method_not_available') {
        // stale list (cached 60 s) or the method was switched off meanwhile: reload it, drop that method, the first remaining one is selected
        const gone = problemMethod(p, m);
        setRejectedKeys((r) => (r.includes(`${currency}|${gone}`) ? r : [...r, `${currency}|${gone}`]));
        pm.reload();
        if (p.code === 'method_not_available') setNotice(t('pay_method_gone', { method: methodLabel(t, gone) }));
      }
      setProblem(p);
    }
    setBusy(false);
  }

  const title = mode === 'method' ? t('pay_method_change_h') : mode === 'resume' ? t('pay_and_resume') : mode === 'upgrade' ? t('paydlg_upgrade') : t('dun_pay');
  const description = mode === 'method' ? t('pay_method_change_p') : mode === 'resume' ? t('paydlg_p') : t('paydlg_p_plain');
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <DialogContent title={title} description={description} data-testid="pay-dialog">
        {problem?.code === 'currency_not_supported_for_method' ? (
          <CurrencyMethodAlert
            problem={problem}
            offered={available}
            all={pm.all.data}
            fallbackMethod={m}
            fallbackCurrency={currency}
            context="renew"
            onSwitchToCard={() => {
              setMethod('card');
              setProblem(null);
              setNotice(t('cur_err_switched', { method: methodLabel(t, problemMethod(problem, m)), currency: problem.currency ?? currency }));
              window.setTimeout(() => document.getElementById('dpm-card')?.focus(), 0);
            }}
          />
        ) : problem ? (
          <>
            <ProblemAlert problem={problem} onRetry={() => void go()} className="mb-0!" />
            {currencyCheckoutFailure(problem) ? (
              <CurrencyCheckoutNotice
                currency={currency}
                alternative={alternateCurrency(currency, plans.data?.items, bill, target === 'plus' ? 'plus' : 'standard')}
                onSwitch={(next) => { setPicked(next); setProblem(null); }}
              />
            ) : null}
          </>
        ) : null}
        {notice ? <p className="m-0 rounded-lg border-2 border-info bg-info-bg p-3 text-[0.92rem]" role="status" data-testid="currency-switched">{notice}</p> : null}
        {restart ? <p className="m-0 text-[0.92rem]" data-testid="pay-restart-note">{t('paydlg_restart')}</p> : null}
        {mode === 'upgrade' ? (
          <div className="grid gap-3">
            {target === 'plus' ? <p className="m-0 text-[0.95rem] font-semibold" data-testid="pay-plus-yearly">{t('plus_year_only')}</p> : (
              <Segmented<BillingPeriod>
                label={t('change_plan_bill')}
                value={bill}
                onChange={setPeriod}
                options={[{ value: 'month', label: t('monthly'), disabled: !monthOk }, { value: 'year', label: t('yearly'), disabled: !yearOk }]}
              />
            )}
            {upgradePlan ? <PlanOption p={upgradePlan} currency={currency} current={false} lang={lang} /> : <p className="m-0" role="status">{t('plan_unavailable')}</p>}
          </div>
        ) : null}
        {choose ? (
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-1.5 font-bold">{t('pay_method')}</legend>
            {pm.offered.status === 'error' ? (
              <ProblemAlert problem={pm.offered.error} onRetry={pm.reload} className="mb-0!" />
            ) : listLoading ? (
              <p className="m-0 flex items-center gap-2 text-muted" role="status" data-testid="dlg-methods-loading">
                <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />
                {t('pay_methods_loading')}
              </p>
            ) : available.length === 0 ? (
              <p className="m-0 rounded-lg border-2 border-warn bg-warn-bg p-3 text-[0.92rem]" role="status" data-testid="dlg-methods-empty">
                {t('pay_methods_empty', { currency })}
              </p>
            ) : (
              <RadioGroup value={m} onValueChange={(v) => setMethod(v as PaymentMethodType)} aria-label={t('pay_method')} disabled={busy} data-testid="dlg-methods">
                {available.map((v) => (
                  <label
                    key={v.method}
                    htmlFor={`dpm-${v.method}`}
                    className={cn(
                      'flex min-h-[52px] cursor-pointer items-center gap-3 rounded-xl border-2 border-border bg-surface px-4 py-2.5 has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-primary',
                      m === v.method && 'border-primary bg-primary-soft',
                    )}
                  >
                    <RadioGroupItem id={`dpm-${v.method}`} value={v.method} disabled={busy} className="mt-0" {...methodRadioA11y(`dpm-${v.method}`)} />
                    <MethodOptionBody info={v} size="md" radioId={`dpm-${v.method}`} />
                  </label>
                ))}
              </RadioGroup>
            )}
          </fieldset>
        ) : null}
        {blocked.map((b) => (
          <p key={b.method} className="m-0 text-[0.92rem] text-muted" data-testid={`method-blocked-${b.method}`}>
            {t('pay_method_unavailable_currency', { method: methodLabel(t, b.method), currency, allowed: b.currencies.join(', ') || '—' })}
          </p>
        ))}
        {choose && info ? <MethodModeNote info={info} reminderDays={reminderDays} variant="plain" /> : null}
        {promoPlanId ? <PromoField planId={promoPlanId} interval={upgradePlan?.interval === 'year' || upgradePlan?.interval === 'month' ? upgradePlan.interval : sub.plan.interval === 'year' ? 'year' : 'month'} currency={currency} value={promo} onChange={(q) => { setPromo(q); setPromoErr(null); }} error={promoErr} /> : null}
        {mode === 'method' ? null : <p className="m-0 text-[0.92rem] text-muted">{t('pay_redirect_note')}</p>}
        <div className="flex flex-wrap justify-end gap-3">
          <DialogClose asChild><Button variant="secondary" disabled={busy}>{t('cancel')}</Button></DialogClose>
          <Button disabled={busy || (mode === 'upgrade' && !upgradePlan) || (choose && !info)} onClick={() => void go()} data-testid="pay-dialog-go">
            {busy ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
            {mode === 'method' ? t('pay_method_change_go') : t('go_to_payment', { p: formatMoney(amount, currency, lang) })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
