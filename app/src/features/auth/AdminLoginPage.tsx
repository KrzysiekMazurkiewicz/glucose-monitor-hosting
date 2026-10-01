import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useApi, useApiMode } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Field } from '@/components/Field';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { emailOk } from '@/lib/validation';
import { useAuth } from './AuthContext';

const TOTP_RE = /^\d{6}$/;

/**
 * Administrator sign-in: ONE step with e-mail + password + TOTP (POST /v1/admin/login). The session lasts 2 h and carries the `otp` claim
 * every /v1/admin/* route requires. A TOTP code is single-use (anti-replay): 401 `totp_required` = wrong / expired / already used → ask for a NEW one.
 * The customer form (/login) never signs an admin in (401 invalid_credentials).
 */
export function AdminLoginPage() {
  const { t } = useTranslation();
  const api = useApi();
  const mode = useApiMode();
  const nav = useNavigate();
  const { refresh } = useAuth();
  const { announce } = useLive();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string; totp?: string }>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);
  const totpRef = useRef<HTMLInputElement>(null);

  async function submit() {
    const e: typeof errors = {};
    if (!emailOk(email)) e.email = t('e_email');
    if (!password) e.password = t('login_required');
    if (!TOTP_RE.test(totp)) e.totp = t('totp_err');
    setErrors(e);
    setProblem(null);
    if (e.email) return emailRef.current?.focus();
    if (e.password) return pwRef.current?.focus();
    if (e.totp) return totpRef.current?.focus();
    setBusy(true);
    try {
      await api.adminLogin({ email: email.trim(), password, totp });
      const s = await refresh();
      if (s.role !== 'admin') {
        setProblem({ type: 'about:blank', title: t('al_not_admin'), status: 403, code: 'forbidden' });
        return;
      }
      announce(t('al_h'));
      nav('/admin', { replace: true });
    } catch (err) {
      const p = toProblem(err);
      setProblem(p);
      if (p.code === 'totp_required') {
        // the code is spent: clear it and ask for a NEW one
        setTotp('');
        window.setTimeout(() => totpRef.current?.focus(), 0);
      } else if (p.code === 'validation_error' && p.errors?.some((x) => x.field === 'totp')) {
        setErrors({ totp: t('totp_err') });
        window.setTimeout(() => totpRef.current?.focus(), 0);
      } else if (p.code === 'invalid_credentials') {
        setPassword('');
        window.setTimeout(() => pwRef.current?.focus(), 0);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page narrow={520}>
      <PageHeading title={t('al_h')} />
      <p className="text-muted">{t('al_p')}</p>
      {mode === 'mock' ? <Banner tone="info" role="note"><p data-testid="admin-login-hint">{t('al_demo_hint')}</p></Banner> : null}
      <Card>
        <form noValidate aria-busy={busy} className="grid gap-[22px]" onSubmit={(e) => { e.preventDefault(); void submit(); }} data-testid="admin-login-form">
          {problem ? <ProblemAlert problem={problem} title={problem.code === 'invalid_credentials' || problem.code === 'totp_required' ? t('al_h') : undefined} /> : null}
          <Field label={t('f_email')} id="al-email" error={errors.email}>
            {(p) => <Input {...p} ref={emailRef} type="email" inputMode="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('f_password')} id="al-pw" error={errors.password}>
            {(p) => <Input {...p} ref={pwRef} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <Field label={t('f_totp')} id="al-totp" hint={t('totp_hint')} error={errors.totp}>
            {(p) => (
              <Input
                {...p}
                ref={totpRef}
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                value={totp}
                onChange={(e) => setTotp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                className="max-w-[10rem] font-mono tracking-[0.3em]"
              />
            )}
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" size="lg" disabled={busy}>{t('al_btn')}</Button>
            <Link to="/login">{t('al_customer_link')}</Link>
          </div>
        </form>
      </Card>
    </Page>
  );
}
