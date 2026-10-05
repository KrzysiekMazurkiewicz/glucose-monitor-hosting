import { ArrowRight, Eye, EyeOff, Mail } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { Banner } from '@/components/Banner';
import { Field } from '@/components/Field';
import { Button, buttonVariants } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { FieldError } from '@/components/Field';
import { tl } from '@/lib/i18nHelpers';
import { passwordStrength } from '@/lib/validation';
import { cn } from '@/lib/utils';
import { ErrorSummary, StepHeading, focusFirstError } from '../common';
import { F, validateAccount, type FieldErrors } from '../validate';
import { useWizard } from '../WizardContext';

const SESSION_ALERT_ID = 'wiz-session-alert';

export function StepAccount() {
  const { t } = useTranslation();
  const { draft, secrets, update, updateConsents, setSecret, sessionLost, dismissSessionLost } = useWizard();
  const nav = useNavigate();
  const [errors, setErrors] = useState<FieldErrors>({});
  const [showPw, setShowPw] = useState(false);
  const strength = passwordStrength(secrets.password);

  // back from a lost session: the alert (role=alert) is announced and takes focus after the step heading did
  useEffect(() => {
    if (sessionLost) document.getElementById(SESSION_ALERT_ID)?.focus();
  }, [sessionLost]);

  const submit = () => {
    const e = validateAccount(draft, secrets, t);
    setErrors(e);
    if (Object.keys(e).length) {
      focusFirstError(e);
      return;
    }
    dismissSessionLost();
    nav('/order/3');
  };

  const consent = (id: string, key: 'terms' | 'health' | 'adult' | 'marketing', body: React.ReactNode) => (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={draft.consents[key]}
        onCheckedChange={(v) => updateConsents({ [key]: v === true })}
        aria-invalid={errors[id] ? true : undefined}
        aria-describedby={errors[id] ? `${id}-err` : undefined}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="cursor-pointer">{body}</label>
        {errors[id] ? <FieldError id={`${id}-err`}>{errors[id]}</FieldError> : null}
      </div>
    </div>
  );

  return (
    <form
      noValidate
      className="grid gap-[22px]"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <StepHeading step={2}>{t('s2_h')}</StepHeading>
      {sessionLost ? (
        <Banner tone="warn" role="alert" id={SESSION_ALERT_ID} tabIndex={-1} title={t('wiz_session_h')} className="mb-0! outline-none focus-visible:outline-solid focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-primary" data-testid="wizard-session-lost">
          <p>
            {t('wiz_session_p')}{' '}
            <Link to="/login">{t('wiz_session_login')}</Link>
          </p>
        </Banner>
      ) : null}
      <ErrorSummary errors={errors} />
      <Field label={t('f_email')} id={F.email} error={errors[F.email]}>
        {(p) => (
          <Input
            {...p}
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="name@example.com"
            value={draft.email}
            onChange={(e) => update({ email: e.target.value })}
          />
        )}
      </Field>

      <fieldset className="m-0 min-w-0 border-0 p-0">
        <legend className="mb-1.5 font-bold">{t('f_auth')}</legend>
        <RadioGroup value={draft.authMode} onValueChange={(v) => update({ authMode: v === 'magic_link' ? 'magic_link' : 'password' })} aria-label={t('f_auth')}>
          {(['password', 'magic_link'] as const).map((m) => (
            <label
              key={m}
              htmlFor={`auth-${m}`}
              className={cn(
                'flex min-h-[56px] cursor-pointer items-start gap-3 rounded-xl border-2 border-border bg-surface px-4 py-3.5 has-focus-visible:outline-solid has-focus-visible:outline-[3px] has-focus-visible:outline-offset-2 has-focus-visible:outline-primary',
                draft.authMode === m && 'border-primary bg-primary-soft',
              )}
            >
              <RadioGroupItem id={`auth-${m}`} value={m} />
              <span className="min-w-0">
                <b className="block">{m === 'password' ? t('auth_pw') : t('auth_magic')}</b>
                <span className="block text-[0.9rem] text-muted">{m === 'password' ? t('auth_pw_d') : t('auth_magic_d')}</span>
              </span>
            </label>
          ))}
        </RadioGroup>
      </fieldset>

      {draft.authMode === 'password' ? (
        <div className="grid gap-1.5">
          <label htmlFor={F.password} className="font-bold">{t('f_password')}</label>
          <div className="flex items-stretch gap-2">
            <Input
              id={F.password}
              type={showPw ? 'text' : 'password'}
              autoComplete="new-password"
              value={secrets.password}
              onChange={(e) => setSecret('password', e.target.value)}
              aria-invalid={errors[F.password] ? true : undefined}
              aria-describedby={`pw-hint pw-strength${errors[F.password] ? ' pw-err' : ''}`}
            />
            <Button variant="secondary" size="sm" aria-pressed={showPw} aria-label={t('show_hide')} onClick={() => setShowPw((v) => !v)}>
              {showPw ? <EyeOff aria-hidden="true" className="h-5 w-5" /> : <Eye aria-hidden="true" className="h-5 w-5" />}
            </Button>
          </div>
          <span id="pw-hint" className="text-[0.92rem] text-muted">{t('pw_hint')}</span>
          <div id="pw-strength" className="grid gap-1.5" data-testid="pw-strength">
            <div className="grid grid-cols-4 gap-1" aria-hidden="true">
              {[1, 2, 3, 4].map((i) => (
                <i
                  key={i}
                  className={cn('h-2 rounded-full bg-surface2 ring-1 ring-border', i <= strength && (strength <= 1 ? 'bg-bad' : strength === 2 ? 'bg-warn' : 'bg-ok'))}
                />
              ))}
            </div>
            <span className="text-[0.9rem]">{tl(t, `str_${strength}`)}</span>
          </div>
          {errors[F.password] ? <FieldError id="pw-err">{errors[F.password]}</FieldError> : null}
        </div>
      ) : (
        <Banner tone="info" role="note" className="mb-0!">
          <p className="flex items-start gap-2"><Mail aria-hidden="true" className="mt-1 h-4 w-4 shrink-0" />{t('magic_note')}</p>
        </Banner>
      )}

      <fieldset className="m-0 grid min-w-0 gap-3.5 border-0 p-0" aria-describedby="consent-note">
        <legend className="mb-1.5 font-bold">{t('consents')}</legend>
        {consent(
          F.terms,
          'terms',
          <>
            {t('c_terms')} <Link to="/terms" target="_blank" rel="noopener">{t('terms')}<span className="sr-only"> {t('new_tab')}</span></Link>
          </>,
        )}
        {consent(F.health, 'health', t('c_health'))}
        {consent(F.adult, 'adult', t('c_adult'))}
        {consent('c-marketing', 'marketing', t('c_marketing'))}
        <span id="consent-note" className="sr-only">{t('privacy')}</span>
      </fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5">
        <Link to="/order/1" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('back')}</Link>
        <Button type="submit" size="lg">
          {t('next')}
          <ArrowRight aria-hidden="true" className="h-5 w-5" />
        </Button>
      </div>
    </form>
  );
}
