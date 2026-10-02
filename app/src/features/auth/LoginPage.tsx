import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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

export function LoginPage() {
  const { t } = useTranslation();
  const api = useApi();
  const mode = useApiMode();
  const nav = useNavigate();
  const loc = useLocation();
  const state = loc.state as { reason?: string; from?: unknown } | null;
  const expired = state?.reason === 'expired';
  // back to the account screen the person was on (e.g. /dashboard/aaps?download=expired); only an own /dashboard path is taken
  const from = typeof state?.from === 'string' && /^\/dashboard(\/[\w-]*)*(\?[\w=&%.-]*)?$/.test(state.from) ? state.from : null;
  const { refresh } = useAuth();
  const { announce } = useLive();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ email?: string; password?: string }>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  const pwRef = useRef<HTMLInputElement>(null);

  async function submit() {
    const e: typeof errors = {};
    if (!emailOk(email)) e.email = t('e_email');
    if (!password) e.password = t('login_required');
    setErrors(e);
    if (e.email) return emailRef.current?.focus();
    if (e.password) return pwRef.current?.focus();
    setBusy(true);
    setProblem(null);
    try {
      await api.login({ email: email.trim(), password });
      const s = await refresh();
      nav(s.role === 'admin' ? '/admin' : from ?? '/dashboard', { replace: true });
    } catch (err) {
      const p = toProblem(err);
      setProblem(p);
    } finally {
      setBusy(false);
    }
  }

  async function magic() {
    if (!emailOk(email)) {
      setErrors({ email: t('e_email') });
      emailRef.current?.focus();
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api.requestMagicLink(email.trim());
      setSent(true);
      announce(t('login_magic_sent', { email }));
    } catch (err) {
      setProblem(toProblem(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page narrow={520}>
      <PageHeading title={t('login_h')} />
      <p className="text-muted">{t('login_p')}</p>
      {expired ? <Banner tone="warn" role="alert" title={t('login_expired_h')} data-testid="session-expired"><p>{t('login_expired_p')}</p></Banner> : null}
      {mode === 'mock' ? <Banner tone="info" role="note"><p>{t('login_demo_hint')}</p></Banner> : null}
      <Card>
        <form noValidate aria-busy={busy} className="grid gap-[22px]" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          {problem ? (
            <ProblemAlert problem={problem} title={problem.code === 'unauthorized' ? t('login_err') : undefined} />
          ) : null}
          {sent ? <Banner tone="info" role="status" className="!mb-0"><p>{t('login_magic_sent', { email })}</p></Banner> : null}
          <Field label={t('f_email')} id="l-email" error={errors.email}>
            {(p) => <Input {...p} ref={emailRef} type="email" inputMode="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />}
          </Field>
          <Field label={t('f_password')} id="l-pw" error={errors.password}>
            {(p) => <Input {...p} ref={pwRef} type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
          </Field>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" size="lg" disabled={busy}>{t('login_btn')}</Button>
            <Button variant="secondary" size="lg" disabled={busy} onClick={() => void magic()}>{t('login_magic_btn')}</Button>
          </div>
          <p className="m-0 text-[0.92rem] text-muted">{t('login_no_account')} <Link to="/order/1">{t('cta_start')}</Link></p>
          <p className="m-0 text-[0.92rem]"><Link to="/admin/login" data-testid="admin-login-link">{t('al_link')}</Link></p>
        </form>
      </Card>
    </Page>
  );
}
