import { Check, Clock3 } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { useApi } from '@/api/context';
import { PageHeading } from '@/components/PageHeading';
import { Button, buttonVariants } from '@/components/ui/button';
import { useAuth } from '@/features/auth/AuthContext';
import { AccountShell, FIRST_STEPS_TOTAL, firstStepsDone } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { cn } from '@/lib/utils';

/**
 * `/dashboard/steps` – "First steps" of the mock-up. Step 1 (add a person) is real; the others belong to features
 * that do not exist yet and are shown greyed with a "soon" badge.
 */
export function FirstStepsPage() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { session } = useAuth();
  const nav = useNavigate();
  useEffect(() => {
    if (session && !session.authenticated) nav('/login', { replace: true });
  }, [session, nav]);
  const me = useAsync((signal) => (session?.authenticated && session.role === 'customer' ? api.getMe({ signal }) : Promise.resolve(null)), [api, session?.authenticated, session?.role]);
  const done = firstStepsDone(me.data);
  // every instance of the account (an older backend sends only the main one)
  const names = (me.data?.instances ?? (me.data?.instance ? [{ instance: me.data.instance }] : [])).map((x) => x.instance?.subdomain).filter((x): x is string => !!x);
  const people = names.length ? new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(names) : '';
  const soon = [2, 3, 4, 5] as const;
  const soonCta: Record<number, string | undefined> = { 4: t('fs_s4_cta'), 5: t('fs_s5_cta') };
  const row = 'flex flex-wrap items-center gap-4 border-b border-border px-[22px] py-[18px] last:border-0';

  return (
    <AccountShell current="steps" me={me.data}>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <span className="text-[0.8rem] text-muted">{t('an_start')}</span>
          <PageHeading title={t('an_steps')} className="!m-0 text-[2rem] font-extrabold tracking-[-0.035em]" />
        </div>
        <div className="flex max-w-[520px] items-center gap-3.5">
          <div aria-hidden="true" className="h-2 flex-1 overflow-hidden rounded-[5px] bg-surface2"><div className="h-full bg-primary" style={{ width: `${(done / FIRST_STEPS_TOTAL) * 100}%` }} /></div>
          <span className="whitespace-nowrap text-[0.875rem] font-bold" data-testid="first-steps-done">{t('fs_done', { done, total: FIRST_STEPS_TOTAL })}</span>
        </div>
        <p role="note" className="m-0 flex items-start gap-2.5 self-start rounded-xl border border-info/30 bg-info-bg px-3.5 py-2.5 text-[0.85rem]">
          <Clock3 aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
          <span>{t('fs_note')}</span>
        </p>
        <ol className="m-0 flex list-none flex-col rounded-[18px] border border-border bg-surface p-0">
          <li className={row} data-testid="first-step-1">
            {done ? (
              <span className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"><Check aria-hidden="true" className="h-4 w-4" strokeWidth={3} /><span className="sr-only">✓</span></span>
            ) : (
              <span aria-hidden="true" className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-primary text-[0.8rem] font-bold text-primary">1</span>
            )}
            <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
              <span className={cn('text-[0.95rem] font-bold', done && 'text-muted line-through')}>{t('fs_s1_h')}</span>
              <span className="text-[0.8rem] text-muted">{done ? people : t('fs_s1_p')}</span>
            </div>
            {done ? null : <Link to="/order/1?new=1" className={cn(buttonVariants({ size: 'sm' }), 'no-underline')}>{t('fs_s1_cta')}</Link>}
          </li>
          {soon.map((n) => (
            <li key={n} className={row} data-testid={`first-step-${n}`} data-soon="true">
              <span aria-hidden="true" className="grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full border-2 border-border text-[0.8rem] font-bold text-muted">{n}</span>
              <div className="flex min-w-0 flex-[1_1_240px] flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-2 text-[0.95rem] font-bold">
                  {t(`fs_s${n}_h`)}
                  <span className="rounded-full border border-border px-2 py-px text-[0.65rem] font-bold uppercase tracking-[0.04em] text-muted">{t('l2_soon_badge')}</span>
                </span>
                <span className="text-[0.8rem] text-muted">{t(`fs_s${n}_p`)}</span>
              </div>
              {soonCta[n] ? <Button size="sm" variant={n === 4 ? 'primary' : 'secondary'} disabled>{soonCta[n]}</Button> : null}
            </li>
          ))}
        </ol>
      </div>
    </AccountShell>
  );
}
