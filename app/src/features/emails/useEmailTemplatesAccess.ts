import { config } from '@/config';
import { useAuth } from '@/features/auth/AuthContext';

/**
 * Who may see the e-mail template preview: everybody in dev / demo builds (config.emailTemplatesPublic), otherwise only an admin session.
 * `pending` = the session lookup is still running (decide nothing yet).
 */
export function useEmailTemplatesAccess(): { allowed: boolean; pending: boolean } {
  const { session } = useAuth();
  if (config.emailTemplatesPublic) return { allowed: true, pending: false };
  if (session === null) return { allowed: false, pending: true };
  return { allowed: session.authenticated && session.role === 'admin', pending: false };
}
