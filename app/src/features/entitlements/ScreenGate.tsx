import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { useAccountMe } from '@/features/account/live/hooks';
import { RegionUnavailable } from './RegionUnavailable';
import { UpgradePrompt } from './UpgradePrompt';
import { useEntitlements } from './useEntitlements';

function Waiting({ current }: { current: string }) {
  const { t } = useTranslation();
  return (
    <AccountShell current={current}>
      <p role="status" className="m-0 text-muted">{t('pay_methods_loading')}</p>
    </AccountShell>
  );
}

/** Renders the screen only when the subscription snapshot includes `screen_<nav>` and the region of the person's data offers the feature (the region is asked first: no upgrade helps there). */
export function ScreenGate({ screen, children }: { screen: string; children: ReactNode }) {
  const me = useAccountMe();
  const ent = useEntitlements(me.data);
  if (me.status === 'loading' && !me.data) return <Waiting current={screen} />;
  if (me.status === 'error' && !me.data) return children;
  if (me.data && ent.screen(screen).hiddenByRegion) return <RegionUnavailable navKey={screen} me={me.data} />;
  if (me.data && ent.pending) return <Waiting current={screen} />;
  if (me.data && !ent.screen(screen).allowed) return <UpgradePrompt navKey={screen} />;
  return children;
}
