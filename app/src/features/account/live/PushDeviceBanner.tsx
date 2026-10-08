import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useApi } from '@/api/context';
import { Banner } from '@/components/Banner';
import { currentPushSubscription, pushSupport } from '@/lib/push';
import { alertsText } from './alertsText';

/**
 * Start after signing in (AUD-026): the account gets alarms by push (the owner's push channel is on, or broke when its last device expired), but THIS browser
 * holds no subscription – signed out with "Turn off the alarms", a new phone, cleared site data. Says so and leads to Powiadomienia ("Turn on on this device");
 * with no device of the account left it warns that push reaches nobody. GET /v1/me/alerts only on a browser that can get push and is not subscribed.
 */
export function PushDeviceBanner() {
  const { i18n } = useTranslation();
  const A = alertsText(i18n.language);
  const api = useApi();
  const [state, setState] = useState<'other' | 'none' | null>(null);
  useEffect(() => {
    if (!pushSupport().ok) return;
    const ctl = new AbortController();
    void (async () => {
      if (await currentPushSubscription()) return;
      const d = await api.getAlerts({ signal: ctl.signal }).catch(() => null);
      if (!d || ctl.signal.aborted || !d.channels.push.available) return;
      const push = d.recipients.find((r) => r.isOwner)?.channels.find((c) => c.kind === 'push');
      if (!push || !(push.enabled || push.failed)) return;
      setState(d.channels.push.devices > 0 ? 'other' : 'none');
    })();
    return () => ctl.abort();
  }, [api]);
  if (!state) return null;
  return (
    <Banner tone={state === 'none' ? 'warn' : 'info'} role="status" title={A.pushBanner.title} className="mb-0" data-testid="push-device-banner">
      <p className="mb-2">{state === 'none' ? A.pushBanner.none : A.pushBanner.other}</p>
      <p><Link to="/dashboard/alerts" className="font-semibold" data-testid="push-device-banner-link">{A.pushBanner.cta}</Link></p>
    </Banner>
  );
}
