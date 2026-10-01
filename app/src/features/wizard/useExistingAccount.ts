import { useAuth } from '@/features/auth/AuthContext';

/**
 * A signed-in customer orders ANOTHER Nightscout instance on their account (each instance is its own subscription):
 * the account step (e-mail, password, consents) and POST /v1/signup are skipped.
 * `undefined` = the session is still loading, `null` = no customer session (a new account is created as usual).
 */
export function useExistingAccount(): { email: string } | null | undefined {
  const { session } = useAuth();
  if (session === null) return undefined;
  return session.authenticated && session.role === 'customer' ? { email: session.email ?? '' } : null;
}
