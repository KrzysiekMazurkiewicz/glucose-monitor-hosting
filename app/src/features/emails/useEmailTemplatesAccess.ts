import { config, emailTemplatesOverride } from '@/config';
import { useApiMode } from '@/api/context';
import { useAuth } from '@/features/auth/AuthContext';

/**
 * Who may see the e-mail template preview.
 *
 * Open to every visitor when the build flag says so AND the page is not talking to the real API
 * (`mode === 'mock'` — demo builds, and `renderApp(..., 'mock')`). A real API (`mode === 'http'`)
 * shows it to an admin session only. That matches the links that were already mock-only.
 * `VITE_SHOW_EMAIL_TEMPLATES=true|false` forces it open or shut regardless of mode.
 * `pending` = the session lookup is still running (decide nothing yet).
 */
export function useEmailTemplatesAccess(): { allowed: boolean; pending: boolean } {
  const { session } = useAuth();
  const mode = useApiMode();
  const override = emailTemplatesOverride(import.meta.env);
  const openToEveryone = override === true || (override !== false && mode !== 'http' && config.emailTemplatesPublic);
  if (openToEveryone) return { allowed: true, pending: false };
  if (session === null) return { allowed: false, pending: true };
  return { allowed: session.authenticated && session.role === 'admin', pending: false };
}
