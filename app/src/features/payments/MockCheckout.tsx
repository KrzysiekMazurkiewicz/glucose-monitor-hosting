import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router-dom';
import { useMockControl } from '@/api/context';
import { Banner } from '@/components/Banner';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { formatMoney } from '@/lib/format';
import { redirect } from '@/lib/redirect';
import type { Currency } from '@/api/types';

/** Stand-in for the hosted Stripe Checkout / PayPal page (exists only in mock mode). */
export function MockCheckout() {
  const { t, i18n } = useTranslation();
  const { paymentId = '' } = useParams();
  const control = useMockControl();
  const info = control?.checkoutInfo(paymentId) ?? null;
  if (!control || !info) {
    return (
      <Page narrow>
        <PageHeading title={t('mc_h')} />
        <Banner tone="warn" role="alert" title={t('ret_no_payment')} />
      </Page>
    );
  }
  const provider = 'Stripe Checkout';
  const finish = (outcome: 'approve' | 'decline' | 'cancel') => {
    redirect.to(control.completePayment(paymentId, outcome));
  };
  return (
    <Page narrow={520}>
      <PageHeading title={t('mc_h')} />
      <Card className="grid gap-4">
        <p className="m-0 text-muted">{t('mc_p', { provider })}</p>
        <p className="m-0 text-[1.6rem] font-extrabold">{formatMoney(info.amountMinor, info.currency as Currency, i18n.language)}</p>
        <div className="grid gap-3">
          <Button size="lg" onClick={() => finish('approve')} data-testid="mc-approve">{t('mc_approve')}</Button>
          <Button variant="outlineDanger" onClick={() => finish('decline')} data-testid="mc-decline">{t('mc_decline')}</Button>
          <Button variant="secondary" onClick={() => finish('cancel')} data-testid="mc-cancel">{t('mc_cancel')}</Button>
        </div>
      </Card>
    </Page>
  );
}
