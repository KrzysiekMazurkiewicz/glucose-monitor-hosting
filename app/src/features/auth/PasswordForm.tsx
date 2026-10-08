import { Mail } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useApi } from '@/api/context';
import { toProblem } from '@/api/problem';
import type { PasswordChangeRequest, ProblemDetails } from '@/api/types';
import { Banner } from '@/components/Banner';
import { Field } from '@/components/Field';
import { useLive } from '@/components/Live';
import { ProblemAlert } from '@/components/ProblemAlert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { problemMessage } from '@/lib/i18nHelpers';
import { newPasswordOk } from '@/lib/validation';

/**
 * Set or change the account password – PUT /v1/me/password (AUD-001). `askCurrent`: the account has a password, so the current one is asked; it may stay
 * empty right after a sign-in with a link from the e-mail (15 min – the server decides, 403 `reauth_required`). The new one follows the sign-up rules
 * (newPasswordOk), checked here first so a weak password never leaves the browser. A forgotten current password is replaced by a sign-in link to `email`
 * (shown with `reauth_required` or on "Forgot the current password?"). The server ends the other sessions; this device gets a new one. `children`: extra
 * buttons next to "Save" (e.g. "Not now").
 */
export function PasswordForm({ askCurrent, email, onSaved, children }: { askCurrent: boolean; email?: string | undefined; onSaved: () => void; children?: React.ReactNode }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { announce } = useLive();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [errors, setErrors] = useState<{ current?: string; next?: string }>({});
  const [problem, setProblem] = useState<ProblemDetails | null>(null);
  const [reauth, setReauth] = useState(false);
  const [linkSent, setLinkSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);

  async function save() {
    setProblem(null);
    if (!newPasswordOk(next)) {
      setErrors({ next: t('e_pass') });
      nextRef.current?.focus();
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const req: PasswordChangeRequest = askCurrent && current ? { currentPassword: current, newPassword: next } : { newPassword: next };
      await api.setPassword(req);
      setCurrent('');
      setNext('');
      setReauth(false);
      announce(t('pw_saved'));
      onSaved();
    } catch (e) {
      const p = toProblem(e);
      if (p.code === 'invalid_current_password') {
        setErrors({ current: problemMessage(t, p, { lang: i18n.language }) });
        currentRef.current?.focus();
      } else if (p.code === 'reauth_required') {
        setReauth(true);
      } else if (p.code === 'validation_error') {
        setErrors({ next: t('e_pass') });
        nextRef.current?.focus();
      } else {
        setProblem(p);
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendLink() {
    if (!email) return;
    setBusy(true);
    setProblem(null);
    try {
      await api.requestMagicLink(email);
      setLinkSent(true);
      announce(t('pw_link_sent', { email }));
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate aria-busy={busy} className="grid gap-[18px]" data-testid="password-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {problem ? <ProblemAlert problem={problem} className="mb-0!" /> : null}
      {askCurrent ? (
        <div className="grid gap-1.5">
          <Field label={t('pw_current')} id="pw-current" hint={t('pw_current_hint')} error={errors.current}>
            {(p) => <Input {...p} ref={currentRef} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />}
          </Field>
          {email && !reauth ? (
            <button type="button" className="justify-self-start text-[0.92rem] font-semibold text-primary underline" onClick={() => setReauth(true)} data-testid="password-forgot">
              {t('pw_forgot')}
            </button>
          ) : null}
        </div>
      ) : null}
      {reauth ? (
        <Banner tone="info" role="status" className="mb-0!" data-testid="password-reauth">
          <p>{t('problem_reauth_required')}</p>
          {email ? (
            linkSent ? (
              <p className="font-semibold" data-testid="password-link-sent">{t('pw_link_sent', { email })}</p>
            ) : (
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void sendLink()}>
                <Mail aria-hidden="true" className="h-4 w-4" />
                {t('pw_send_link')}
              </Button>
            )
          ) : null}
        </Banner>
      ) : null}
      <Field label={t('pw_new')} id="pw-new" hint={t('pw_hint')} error={errors.next}>
        {(p) => <Input {...p} ref={nextRef} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />}
      </Field>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={busy}>{t('pw_save')}</Button>
        {children}
      </div>
    </form>
  );
}
