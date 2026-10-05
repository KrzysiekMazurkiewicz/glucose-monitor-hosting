import { Check } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { PlanTier, ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Field, FieldError } from '@/components/Field';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input, Select } from '@/components/ui/input';
import { useLive } from '@/components/Live';
import { useCapacity } from '@/features/landing/useCapacity';
import { isClosedCountry } from '@/features/wizard/country';
import { useWizard } from '@/features/wizard/WizardContext';
import { findPlan, usePlans } from '@/features/plans/usePlans';
import { countryName, countryOptions } from '@/lib/countries';
import { emailOk } from '@/lib/validation';
import { cn } from '@/lib/utils';
import { isLang } from '@/i18n';

export function WaitlistPage() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { announce } = useLive();
  const { draft, update, refusedCountries } = useWizard();
  const cap = useCapacity();
  const plans = usePlans();
  const [plan, setPlan] = useState<PlanTier>(draft.plan);
  // the country the order form already knows (or the server refused); optional here, it tells us where people are waiting
  const [country, setCountry] = useState(draft.country);
  const countries = useMemo(() => countryOptions(i18n.language), [i18n.language]);
  const closed = isClosedCountry(country, refusedCountries);
  const [consent, setConsent] = useState(false);
  const [errors, setErrors] = useState<{ email?: string; consent?: string }>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [entry, setEntry] = useState<{ email: string; position: number; country: string } | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const consentRef = useRef<HTMLButtonElement>(null);
  const okRef = useRef<HTMLDivElement>(null);

  async function submit() {
    const e: { email?: string; consent?: string } = {};
    if (!emailOk(draft.email)) e.email = t('e_email');
    if (!consent) e.consent = t('e_wl_consent');
    setErrors(e);
    if (e.email) {
      emailRef.current?.focus();
      return;
    }
    if (e.consent) {
      consentRef.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    const lang = isLang(i18n.language) ? i18n.language : 'en';
    try {
      const email = draft.email.trim();
      // the backend knows planIds, not tiers; POST /v1/waitlist has no Idempotency-Key (a repeat returns the same position)
      const planId = findPlan(plans.data?.items, plan, 'month', draft.currency)?.id;
      const r = await api.joinWaitlist({ email, ...(planId ? { planId } : {}), ...(country ? { country } : {}), consent: true, locale: lang });
      setEntry({ email, position: r.position, country });
      announce(t('wl_ok_h'));
      window.requestAnimationFrame(() => okRef.current?.focus());
    } catch (err) {
      setProblem(toProblem(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page narrow>
      <PageHeading title={t('wl_h')} />
      {closed ? (
        <Banner tone="warn" role="status" title={t('country_closed_h', { country: countryName(country, i18n.language) })} data-testid="wl-country-closed">
          <p>{t('country_closed_p')}</p>
        </Banner>
      ) : cap.full ? (
        <Banner tone="warn" role="status" title={t('wl_full_h')}>
          <p>{t('wl_full_p', { n: cap.data?.total ?? 0 })}</p>
        </Banner>
      ) : (
        <p className="text-muted">{t('wl_open_p')}</p>
      )}
      {entry ? (
        <div ref={okRef} tabIndex={-1} className="rounded-lg border-2 border-ok bg-ok-bg p-[22px] outline-hidden" role="status" data-testid="wl-ok">
          <h2 className="mb-1.5 flex items-center gap-2 text-[1.5rem]"><Check aria-hidden="true" className="h-6 w-6" />{t('wl_ok_h')}</h2>
          <p className="m-0">
            {isClosedCountry(entry.country, refusedCountries)
              ? t('wl_ok_region_p', { email: entry.email, country: countryName(entry.country, i18n.language) })
              : t('wl_ok_p', { email: entry.email, pos: entry.position })}
          </p>
          <div className="mt-3.5 flex flex-wrap gap-3">
            <Link to="/" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('nav_home')}</Link>
            <Link to="/status" className={cn(buttonVariants({ variant: 'ghost' }), 'no-underline')}>{t('nav_status')}</Link>
          </div>
        </div>
      ) : (
        <Card>
          <form
            noValidate
            className="grid gap-[22px]"
            aria-busy={busy}
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            {problem ? <ProblemAlert problem={problem} title={t('wl_err_generic')} onRetry={() => void submit()} /> : null}
            <Field label={t('f_email')} id="w-email" error={errors.email}>
              {(p) => <Input {...p} ref={emailRef} type="email" inputMode="email" autoComplete="email" value={draft.email} onChange={(e) => update({ email: e.target.value })} />}
            </Field>
            <div className="grid gap-4">
              <Field label={t('country_label')} id="w-country" hint={t('wl_country_hint')}>
                {(p) => (
                  <Select {...p} value={country} autoComplete="country" onChange={(e) => setCountry(e.target.value)}>
                    <option value="">{t('country_placeholder')}</option>
                    {countries.map((o) => (
                      <option key={o.code} value={o.code}>{o.name}</option>
                    ))}
                  </Select>
                )}
              </Field>
              <Field label={t('wl_plan')} id="w-plan">
                {(p) => (
                  <Select {...p} value={plan} onChange={(e) => setPlan(e.target.value as PlanTier)}>
                    <option value="trial">{t('p_trial')}</option>
                    <option value="standard">{t('p_standard')}</option>
                  </Select>
                )}
              </Field>
            </div>
            <div className="flex items-start gap-3">
              <Checkbox
                ref={consentRef}
                id="w-consent"
                checked={consent}
                onCheckedChange={(v) => setConsent(v === true)}
                aria-invalid={errors.consent ? true : undefined}
                aria-describedby={errors.consent ? 'w-consent-err' : undefined}
              />
              <div className="min-w-0">
                <label htmlFor="w-consent" className="cursor-pointer">
                  {t('wl_consent')} <Link to="/privacy" target="_blank" rel="noopener">{t('privacy')}<span className="sr-only"> {t('new_tab')}</span></Link>.
                </label>
                {errors.consent ? <FieldError id="w-consent-err">{errors.consent}</FieldError> : null}
              </div>
            </div>
            <div>
              <Button type="submit" size="lg" disabled={busy}>{t('wl_btn')}</Button>
            </div>
            <p className="m-0 text-[0.9rem] text-muted">{t('wl_note')}</p>
          </form>
        </Card>
      )}
    </Page>
  );
}
