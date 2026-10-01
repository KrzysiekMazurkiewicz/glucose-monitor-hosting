import { Outlet, type RouteObject } from 'react-router-dom';
import { Layout } from '@/components/layout/Layout';
import { AdminPage } from '@/features/admin/AdminPage';
import { AdminLoginPage } from '@/features/auth/AdminLoginPage';
import { LoginPage } from '@/features/auth/LoginPage';
import { VerifyPage } from '@/features/auth/VerifyPage';
import { Dashboard } from '@/features/dashboard/Dashboard';
import { EmailsPage } from '@/features/emails/EmailsPage';
import { Landing } from '@/features/landing/Landing';
import { LegalPage } from '@/features/legal/LegalPage';
import { NotFound } from '@/features/NotFound';
import { MockCheckout } from '@/features/payments/MockCheckout';
import { PaymentReturn } from '@/features/payments/PaymentReturn';
import { ProvisionPage } from '@/features/provision/ProvisionPage';
import { StatusPage } from '@/features/status/StatusPage';
import { WaitlistPage } from '@/features/waitlist/WaitlistPage';
import { WizardPage } from '@/features/wizard/WizardPage';
import { WizardProvider } from '@/features/wizard/WizardContext';

function WizardScope() {
  return (
    <WizardProvider>
      <Outlet />
    </WizardProvider>
  );
}

/**
 * Real paths (no hash routes; the one exception is the e-mail link /#/auth/verify, normalised by lib/hashRoute). The landing sections /how, /pricing and /faq render the landing page
 * and scroll to their section. The SPA host must serve index.html for all paths (see README).
 */
export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      {
        element: <WizardScope />,
        children: [
          { index: true, element: <Landing /> },
          { path: 'how', element: <Landing /> },
          { path: 'pricing', element: <Landing /> },
          { path: 'faq', element: <Landing /> },
          { path: 'order', element: <WizardPage /> },
          { path: 'order/:step', element: <WizardPage /> },
          { path: 'waitlist', element: <WaitlistPage /> },
        ],
      },
      { path: 'provision/:instanceId', element: <ProvisionPage /> },
      { path: 'payment/return', element: <PaymentReturn /> },
      { path: 'mock/checkout/:paymentId', element: <MockCheckout /> },
      { path: 'dashboard', element: <Dashboard /> },
      { path: 'admin', element: <AdminPage /> },
      { path: 'admin/login', element: <AdminLoginPage /> },
      { path: 'status', element: <StatusPage /> },
      { path: 'terms', element: <LegalPage kind="terms" /> },
      { path: 'privacy', element: <LegalPage kind="privacy" /> },
      { path: 'emails', element: <EmailsPage /> },
      { path: 'login', element: <LoginPage /> },
      // magic link from the e-mail; the hash form /#/auth/verify?token= is rewritten to this path in main.tsx (lib/hashRoute)
      { path: 'auth/verify', element: <VerifyPage /> },
      { path: '*', element: <NotFound /> },
    ],
  },
];
