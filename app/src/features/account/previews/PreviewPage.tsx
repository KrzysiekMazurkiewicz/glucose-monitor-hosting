import { Eye } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router';
import { useApi } from '@/api/context';
import { PageHeading } from '@/components/PageHeading';
import { useAuth } from '@/features/auth/AuthContext';
import { UpgradePrompt } from '@/features/entitlements/UpgradePrompt';
import { useEntitlements } from '@/features/entitlements/useEntitlements';
import { AccountShell } from '@/features/dashboard/AccountNav';
import { groupOf } from '@/features/dashboard/navGroups';
import { useAsync } from '@/lib/async';
import { tl } from '@/lib/i18nHelpers';
import { PREVIEW_SCREENS, isPreviewScreen } from './screens';
import { previewText } from './text';

/**
 * `/dashboard/:screen` – a planned screen of the account, drawn as in the "Moje konto v4" mock-up with example data
 * and inactive data controls, under a short note that says plainly the feature does not work yet.
 */
export function PreviewPage() {
  const { screen } = useParams();
  const { t: tr, i18n } = useTranslation();
  const api = useApi();
  const { session } = useAuth();
  const nav = useNavigate();
  const t = previewText(i18n.language);
  // the account area needs a customer session, like /dashboard itself
  useEffect(() => {
    if (session && !session.authenticated) nav('/login', { replace: true });
  }, [session, nav]);
  // the menu shows the account's own first-steps progress and trial days
  const me = useAsync((signal) => (session?.authenticated && session.role === 'customer' ? api.getMe({ signal }) : Promise.resolve(null)), [api, session?.authenticated, session?.role]);
  const ent = useEntitlements(me.data);
  if (!isPreviewScreen(screen)) return <Navigate to="/dashboard" replace />;
  if (me.data && !ent.pending && !ent.screen(screen).allowed) return <UpgradePrompt navKey={screen} />;
  const Screen = PREVIEW_SCREENS[screen];
  const notice = (
    <p role="note" data-testid="preview-banner" className="m-0 flex items-start gap-2.5 self-start rounded-xl border border-info/30 bg-info-bg px-3.5 py-2.5 text-[0.85rem]">
      <Eye aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-info" />
      <span><b>{t.banner_h}.</b> {t.banner_p}</span>
    </p>
  );
  const group = groupOf(screen);
  return (
    <AccountShell current={screen} me={me.data}>
      <div data-testid={`preview-${screen}`} className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          {group ? <span className="text-[0.8rem] text-muted">{tl(tr, `an_g_${group}`)}</span> : null}
          <PageHeading title={t[screen].title} className="m-0! text-[2rem] font-extrabold tracking-[-0.035em]" />
        </div>
        {notice}
        <Screen t={t} />
      </div>
    </AccountShell>
  );
}
