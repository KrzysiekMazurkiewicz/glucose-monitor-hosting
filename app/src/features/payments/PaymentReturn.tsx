import { Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Banner } from '@/components/Banner';
import { useLive } from '@/components/Live';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useConfirmPayment, type ConfirmContext } from './useConfirmPayment';

/**
 * Stripe Checkout success URL (`/payment/return?ctx=order|renewal`). We never trust the redirect: the screen says
 * "Confirming payment" while polling GET /v1/me/subscription (exponential backoff, ≈ 60 s) instead of flashing
 * the old suspended / past_due state. Timeout → "may take a while" + refresh button.
 */
export function PaymentReturn(props: { pollMs?: number; timeoutMs?: number } = {}) {
  const [sp] = useSearchParams();
  // cancel_url (`&canceled=1`): nothing was paid, so nothing to confirm – a separate component, hence NO polling hook at all
  return sp.get('canceled') === '1' ? <PaymentCanceled /> : <PaymentConfirming {...props} />;
}

/** Stripe cancel_url: a readable screen with a way back to the payment step (order → /order/4, renewal → /dashboard). No request is made. */
function PaymentCanceled() {
  const { t } = useTranslation();
  const [sp] = useSearchParams();
  const order = sp.get('ctx') === 'order';
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <Page narrow>
      <PageHeading title={t('ret_canceled_h')} />
      <div ref={ref} tabIndex={-1} className="outline-hidden" data-testid="payment-canceled">
        <Banner tone="info" role="status" title={t('ret_canceled_p')}>
          <p>{order ? t('ret_canceled_order') : t('ret_canceled_renewal')}</p>
          <div className="mt-2 flex flex-wrap gap-3">
            <Link to={order ? '/order/4?canceled=1' : '/dashboard/billing'} className={cn(buttonVariants(), 'no-underline')} data-testid="canceled-back">
              {order ? t('ret_canceled_back') : t('nav_dash')}
            </Link>
          </div>
        </Banner>
      </div>
    </Page>
  );
}

function PaymentConfirming({ pollMs, timeoutMs }: { pollMs?: number; timeoutMs?: number }) {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { announce } = useLive();
  const [sp] = useSearchParams();
  const raw = sp.get('ctx');
  const ctx: ConfirmContext = raw === 'order' ? 'order' : raw === 'upgrade' ? 'upgrade' : 'renewal';
  const timeoutRef = useRef<HTMLDivElement>(null);
  const { phase, refresh } = useConfirmPayment(
    ctx,
    (r) => {
      if (r.kind === 'active') {
        announce(t('pay_success'));
        nav(ctx === 'order' && r.instanceId ? `/provision/${r.instanceId}` : '/dashboard/billing', { replace: true });
      } else {
        nav('/dashboard', { replace: true });
      }
    },
    { pollMs, timeoutMs },
  );

  useEffect(() => {
    if (phase === 'timeout') timeoutRef.current?.focus();
  }, [phase]);

  return (
    <Page narrow>
      <PageHeading title={t('confirm_h')} />
      {phase === 'confirming' ? (
        <Card data-testid="confirming">
          <p className="m-0 flex items-start gap-3" role="status">
            <Loader2 aria-hidden="true" className="mt-1 h-5 w-5 shrink-0 animate-spin" />
            <span>
              <b className="block">{t('confirm_status')}</b>
              {t('confirm_p')}
            </span>
          </p>
        </Card>
      ) : (
        <div ref={timeoutRef} tabIndex={-1} className="outline-hidden" data-testid="confirm-timeout">
          <Banner tone="warn" role="alert" title={t('confirm_timeout_h')}>
            <p>{t('confirm_timeout_p')}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              <Button onClick={refresh} data-testid="confirm-refresh">
                <RefreshCw aria-hidden="true" className="h-4 w-4" />
                {t('confirm_refresh')}
              </Button>
              <Link to="/dashboard" className={cn(buttonVariants({ variant: 'secondary' }), 'no-underline')}>{t('nav_dash')}</Link>
            </div>
          </Banner>
        </div>
      )}
    </Page>
  );
}
