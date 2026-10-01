import { Eye } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useApi } from '@/api/context';
import { PageHeading } from '@/components/PageHeading';
import { useAuth } from '@/features/auth/AuthContext';
import { AccountShell, groupOf } from '@/features/dashboard/AccountNav';
import { useAsync } from '@/lib/async';
import { tl } from '@/lib/i18nHelpers';
import { OWN_HEADER, PREVIEW_SCREENS, isPreviewScreen } from './screens';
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
  if (!isPreviewScreen(screen)) return <Navigate to="/dashboard" replace />;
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
        {OWN_HEADER.has(screen) ? (
          <Screen t={t} notice={notice} />
        ) : (
          <>
            <div className="flex flex-col gap-1">
              {group ? <span className="text-[0.8rem] text-muted">{tl(tr, `an_g_${group}`)}</span> : null}
              <PageHeading title={t[screen].title} className="!m-0 text-[2rem] font-extrabold tracking-[-0.035em]" />
            </div>
            {notice}
            <Screen t={t} />
          </>
        )}
      </div>
    </AccountShell>
  );
}
