import { Eye } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { PageHeading } from '@/components/PageHeading';
import { Page } from '@/components/PageShell';
import { useAuth } from '@/features/auth/AuthContext';
import { AccountNav } from '@/features/dashboard/AccountNav';
import { PREVIEW_SCREENS, isPreviewScreen } from './screens';
import { previewText } from './text';

/**
 * `/dashboard/:screen` – a planned screen of the account shown as a preview: the layout of the design with example
 * data and disabled controls, under a banner that says plainly the feature does not work yet.
 */
export function PreviewPage() {
  const { screen } = useParams();
  const { i18n } = useTranslation();
  const { session } = useAuth();
  const nav = useNavigate();
  const t = previewText(i18n.language);
  // the account area needs a customer session, like /dashboard itself
  useEffect(() => {
    if (session && !session.authenticated) nav('/login', { replace: true });
  }, [session, nav]);
  if (!isPreviewScreen(screen)) return <Navigate to="/dashboard" replace />;
  const Screen = PREVIEW_SCREENS[screen];
  return (
    <Page className="lg:[&>.wrap]:max-w-[1240px]">
      <div className="grid gap-8 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="min-w-0"><AccountNav current={screen} /></aside>
        <div className="min-w-0">
          <PageHeading title={t[screen].title} className="!mb-4" />
          <div role="note" data-testid="preview-banner" className="mb-6 flex items-start gap-3 rounded-[14px] border border-info bg-info-bg p-4">
            <Eye aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 text-info" />
            <p className="m-0"><b>{t.banner_h}.</b> {t.banner_p}</p>
          </div>
          <div aria-label={t.banner_h} data-testid={`preview-${screen}`}>
            <Screen t={t} />
          </div>
        </div>
      </div>
    </Page>
  );
}
