import { Navigate } from 'react-router-dom';
import { EmailsPage } from './EmailsPage';
import { useEmailTemplatesAccess } from './useEmailTemplatesAccess';

/** Route guard for /emails: admins (or dev/demo builds) get the page, everybody else is sent to the landing page. */
export function EmailsRoute() {
  const { allowed, pending } = useEmailTemplatesAccess();
  if (pending) return null;
  return allowed ? <EmailsPage /> : <Navigate to="/" replace />;
}
