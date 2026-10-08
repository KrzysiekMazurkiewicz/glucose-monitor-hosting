import { lazy, useEffect, type ComponentType } from 'react';
import { Navigate, Outlet, useParams, useSearchParams, type RouteObject } from 'react-router';
import { Suspense } from 'react';
import { RouteError } from '@/components/ErrorBoundary';
import { Layout } from '@/components/layout/Layout';
import { ScreenGate } from '@/features/entitlements/ScreenGate';
import { Landing } from '@/features/landing/Landing';
import i18n, { changeLang } from '@/i18n';
import { isSeoLang } from '@/seo/publicRoutes';
import { WizardProvider } from '@/features/wizard/WizardContext';
import { loadWizard } from '@/lib/prefetch';

/**
 * Code splitting: the landing page (first visit, most traffic) ships in the entry chunk; every other page is its own
 * chunk, fetched when it is first opened. Layout wraps the outlet in <Suspense>, so header and footer stay on screen.
 */
function page<M extends Record<string, unknown>, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(async () => ({ default: (await load())[name] as ComponentType }));
}

const WizardPage = page(loadWizard, 'WizardPage');
const WaitlistPage = page(() => import('@/features/waitlist/WaitlistPage'), 'WaitlistPage');
const MigratePage = page(() => import('@/features/landing/MigratePage'), 'MigratePage');
const ProvisionPage = page(() => import('@/features/provision/ProvisionPage'), 'ProvisionPage');
const PaymentReturn = page(() => import('@/features/payments/PaymentReturn'), 'PaymentReturn');
const MockCheckout = page(() => import('@/features/payments/MockCheckout'), 'MockCheckout');
const FirstSteps = page(() => import('@/features/account/FirstStepsPage'), 'FirstStepsPage');
const AccountPreview = page(() => import('@/features/account/previews/PreviewPage'), 'PreviewPage');
const Dashboard = page(() => import('@/features/dashboard/Dashboard'), 'Dashboard');
const StartPage = page(() => import('@/features/account/live/StartPage'), 'StartPage');
const TodayPage = page(() => import('@/features/account/live/TodayPage'), 'TodayPage');
const BillingPage = page(() => import('@/features/account/live/BillingPage'), 'BillingPage');
const JournalPage = page(() => import('@/features/account/live/JournalPage'), 'JournalPage');
const ReportsPage = page(() => import('@/features/account/live/ReportsPage'), 'ReportsPage');
const TherapyPage = page(() => import('@/features/account/live/TherapyPage'), 'TherapyPage');
const MedsPage = page(() => import('@/features/account/live/MedsPage'), 'MedsPage');
const SourcesPage = page(() => import('@/features/account/live/SourcesPage'), 'SourcesPage');
const MealsPage = page(() => import('@/features/account/live/MealsPage'), 'MealsPage');
const GearPage = page(() => import('@/features/account/live/GearPage'), 'GearPage');
const AlertsPage = page(() => import('@/features/account/live/AlertsPage'), 'AlertsPage');
const ModesPage = page(() => import('@/features/account/live/ModesPage'), 'ModesPage');
const SchoolPage = page(() => import('@/features/account/live/SchoolPage'), 'SchoolPage');
const TeacherPage = page(() => import('@/features/account/live/TeacherPage'), 'TeacherPage');
const IcePage = page(() => import('@/features/account/live/IcePage'), 'IcePage');
const IcePublicPage = page(() => import('@/features/account/live/IcePublicPage'), 'IcePublicPage');
const ShiftsPage = page(() => import('@/features/account/live/ShiftsPage'), 'ShiftsPage');
const SharePage = page(() => import('@/features/account/live/SharePage'), 'SharePage');
const SharedViewPage = page(() => import('@/features/account/live/SharedViewPage'), 'SharedViewPage');
const AapsPage = page(() => import('@/features/account/live/AapsPage'), 'AapsPage');
const AdminPage = page(() => import('@/features/admin/AdminPage'), 'AdminPage');
const AdminLoginPage = page(() => import('@/features/auth/AdminLoginPage'), 'AdminLoginPage');
const StatusPage = page(() => import('@/features/status/StatusPage'), 'StatusPage');
const EmailsRoute = page(() => import('@/features/emails/EmailsRoute'), 'EmailsRoute');
const LoginPage = page(() => import('@/features/auth/LoginPage'), 'LoginPage');
const VerifyPage = page(() => import('@/features/auth/VerifyPage'), 'VerifyPage');
const VerifyEmailPage = page(() => import('@/features/auth/VerifyPage'), 'VerifyEmailPage');
const PasswordPage = page(() => import('@/features/auth/PasswordPage'), 'PasswordPage');
const AlertActPage = page(() => import('@/features/account/alerts/AlertActPage'), 'AlertActPage');
const AlertConfirmPage = page(() => import('@/features/account/alerts/AlertChannelPage'), 'AlertConfirmPage');
const AlertUnsubscribePage = page(() => import('@/features/account/alerts/AlertChannelPage'), 'AlertUnsubscribePage');
const NotFound = page(() => import('@/features/NotFound'), 'NotFound');
const ContactPage = page(() => import('@/features/contact/ContactPage'), 'ContactPage');
const LegalPage = lazy(async () => ({ default: (await import('@/features/legal/LegalPage')).LegalPage }));

/**
 * The backend answers a dead one-time download link with 303 → `{APP_URL}/aaps?download=expired` (openapi). The screen lives at /dashboard/aaps,
 * so the short path is forwarded there (only the known `download=expired` is carried over). Not signed in? The screen's own session check
 * sends the person to /login and, after signing in, back to this address.
 */
export function AapsShortLink() {
  const [params] = useSearchParams();
  return <Navigate to={params.get('download') === 'expired' ? '/dashboard/aaps?download=expired' : '/dashboard/aaps'} replace />;
}

function WizardScope() {
  return (
    <WizardProvider>
      <Outlet />
    </WizardProvider>
  );
}

/**
 * Language-prefixed public pages (/en, /pl, /de, /pl/migrate … – P1 §8, hreflang targets). The prefix is the language of the page:
 * on a fresh page load `detectLang()` already read it before the first render (no flash of another language), and here a client-side
 * move to such an address switches the UI language too. The address only fills an EMPTY stored choice; an unknown two-letter prefix
 * is a 404. The unprefixed paths show the language the visitor chose or the browser has.
 */
export function LangScope() {
  const { lang } = useParams();
  const known = isSeoLang(lang);
  useEffect(() => {
    if (known && i18n.language !== lang) changeLang(lang, { onlyIfNoneStored: true });
  }, [known, lang]);
  if (!known) return <NotFound />;
  return <Outlet />;
}

/**
 * Real paths (no hash routes; the one exception is the e-mail link /#/auth/verify, normalised by lib/hashRoute). The landing sections /who, /features, /how, /pricing and /faq render the landing page
 * and scroll to their section. /migrate is the migration page; /en, /pl, /de and /<lang>/migrate are their language versions (sitemap + hreflang).
 * The SPA host must serve index.html for all paths (see README).
 */
export const routes: RouteObject[] = [
  {
    element: <Layout />,
    errorElement: <RouteError />,
    children: [
      {
        element: <WizardScope />,
        children: [
          { index: true, element: <Landing /> },
          { path: 'who', element: <Landing /> },
          { path: 'features', element: <Landing /> },
          { path: 'how', element: <Landing /> },
          { path: 'pricing', element: <Landing /> },
          { path: 'faq', element: <Landing /> },
          { path: 'migrate', element: <MigratePage /> },
          { path: 'order', element: <WizardPage /> },
          { path: 'order/:step', element: <WizardPage /> },
          { path: 'waitlist', element: <WaitlistPage /> },
          // /en, /pl, /de (+ /migrate): the same pages in a fixed language – static paths above win over this dynamic one
          {
            path: ':lang',
            element: <LangScope />,
            children: [
              { index: true, element: <Landing /> },
              { path: 'migrate', element: <MigratePage /> },
            ],
          },
        ],
      },
      { path: 'provision/:instanceId', element: <ProvisionPage /> },
      { path: 'payment/return', element: <PaymentReturn /> },
      { path: 'mock/checkout/:paymentId', element: <MockCheckout /> },
      { path: 'dashboard', element: <StartPage /> },
      { path: 'dashboard/today', element: <ScreenGate screen="today"><TodayPage /></ScreenGate> },
      { path: 'dashboard/billing', element: <BillingPage /> },
      { path: 'dashboard/journal', element: <ScreenGate screen="journal"><JournalPage /></ScreenGate> },
      { path: 'dashboard/reports', element: <ScreenGate screen="reports"><ReportsPage /></ScreenGate> },
      { path: 'dashboard/therapy', element: <ScreenGate screen="therapy"><TherapyPage /></ScreenGate> },
      { path: 'dashboard/meds', element: <ScreenGate screen="meds"><MedsPage /></ScreenGate> },
      { path: 'dashboard/sources', element: <ScreenGate screen="sources"><SourcesPage /></ScreenGate> },
      { path: 'dashboard/meals', element: <ScreenGate screen="meals"><MealsPage /></ScreenGate> },
      { path: 'dashboard/gear', element: <ScreenGate screen="gear"><GearPage /></ScreenGate> },
      { path: 'dashboard/alerts', element: <ScreenGate screen="alerts"><AlertsPage /></ScreenGate> },
      { path: 'dashboard/modes', element: <ScreenGate screen="modes"><ModesPage /></ScreenGate> },
      { path: 'dashboard/school', element: <ScreenGate screen="school"><SchoolPage /></ScreenGate> },
      { path: 'dashboard/ice', element: <ScreenGate screen="ice"><IcePage /></ScreenGate> },
      { path: 'dashboard/shifts', element: <ScreenGate screen="shifts"><ShiftsPage /></ScreenGate> },
      { path: 'dashboard/share', element: <ScreenGate screen="share"><SharePage /></ScreenGate> },
      { path: 'aaps', element: <AapsShortLink /> },
      { path: 'dashboard/aaps', element: <ScreenGate screen="aaps"><AapsPage /></ScreenGate> },
      { path: 'dashboard/people', element: <Dashboard /> },
      { path: 'dashboard/steps', element: <FirstSteps /> },
      { path: 'dashboard/password', element: <PasswordPage /> },
      { path: 'dashboard/:screen', element: <AccountPreview /> },
      { path: 'admin', element: <AdminPage /> },
      { path: 'admin/login', element: <AdminLoginPage /> },
      { path: 'admin/:screen', element: <AdminPage /> },
      { path: 'status', element: <StatusPage /> },
      { path: 'contact', element: <ContactPage /> },
      { path: 'terms', element: <LegalPage kind="terms" /> },
      { path: 'privacy', element: <LegalPage kind="privacy" /> },
      { path: 'emails', element: <EmailsRoute /> },
      { path: 'login', element: <LoginPage /> },
      // magic link from the e-mail; the hash form /#/auth/verify?token= is rewritten to this path in main.tsx (lib/hashRoute)
      { path: 'auth/verify', element: <VerifyPage /> },
      // the "confirm your address" link after sign-up (AUD-001); /#/auth/verify-email?token= is rewritten the same way
      { path: 'auth/verify-email', element: <VerifyEmailPage /> },
      // "On it" / "Snooze" from the alarm e-mail (P15); the hash form /#/alerts/act?token= is rewritten the same way
      { path: 'alerts/act', element: <AlertActPage /> },
      // the recipient of alarms confirms the e-mail address / unsubscribes (AUD-006); /#/alerts/confirm?token= and /#/alerts/unsubscribe?token= are rewritten the same way
      { path: 'alerts/confirm', element: <AlertConfirmPage /> },
      { path: 'alerts/unsubscribe', element: <AlertUnsubscribePage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
  // the teacher view of the school pack: no site header / footer, no login (a phone on the teacher's desk)
  { path: 's/:token', element: <Suspense fallback={null}><TeacherPage /></Suspense>, errorElement: <RouteError /> },
  // a read-only link from Udostępnianie (current glucose or the 14-day report): no site chrome, no login
  { path: 'v/:token', element: <Suspense fallback={null}><SharedViewPage /></Suspense>, errorElement: <RouteError /> },
  // the emergency (ICE) card for a paramedic or bystander: no site chrome, no login, never indexed
  { path: 'i/:token', element: <Suspense fallback={null}><IcePublicPage /></Suspense>, errorElement: <RouteError /> },
];
