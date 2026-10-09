import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { rowsOf } from '@/features/account/live/billingModel';
import { useAccountMe } from '@/features/account/live/hooks';
import { RegionUnavailable } from './RegionUnavailable';
import { hasFreePart, keepsEntries } from './screenCatalog';
import { ScreenPeopleContext } from './screenPeople';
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

/**
 * Renders the screen when a person of the account has `screen_<nav>` in their subscription snapshot and the region of the person's data offers
 * the feature (the region is asked first: no upgrade helps there). Access is per person (AUD-025): the screen lists only the people who have it
 * (ScreenPeopleContext, read by usePerson), and `?i=` naming a person without it shows the upgrade prompt. A screen with a free part lists everybody.
 * A screen whose entries every person keeps (Logbook, Medication, Reports with the visit questions – owner's decision 9.10.2026) opens for
 * everybody, also when nobody has it: the screen itself shows a person without it read-only, with delete.
 */
export function ScreenGate({ screen, children }: { screen: string; children: ReactNode }) {
  const me = useAccountMe();
  const ent = useEntitlements(me.data);
  const [params] = useSearchParams();
  if (me.status === 'loading' && !me.data) return <Waiting current={screen} />;
  if (me.status === 'error' && !me.data) return children;
  if (me.data && ent.screen(screen).hiddenByRegion) return <RegionUnavailable navKey={screen} me={me.data} />;
  if (me.data && ent.pending) return <Waiting current={screen} />;
  if (keepsEntries(screen)) return children;
  if (me.data && !ent.screen(screen).allowed) return <UpgradePrompt navKey={screen} />;
  const people = rowsOf(me.data).filter((r) => r.instance);
  // a subscription that is not a person of the account is not judged here (the server answers for it)
  const allows = hasFreePart(screen) ? null : (id: string) => !people.some((r) => r.sub.id === id) || ent.personAllows(id, screen);
  const asked = params.get('i');
  if (allows && asked && !allows(asked)) return <UpgradePrompt navKey={screen} />;
  return <ScreenPeopleContext.Provider value={allows}>{children}</ScreenPeopleContext.Provider>;
}
