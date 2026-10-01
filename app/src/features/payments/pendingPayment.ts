import { readJson, session, writeJson } from '@/lib/storage';

/**
 * The subscription a provider checkout was opened for. An account may hold several Nightscout instances, so after the
 * provider's success URL the confirm page must poll THAT subscription (GET /v1/me/subscription?subscriptionId=…),
 * not the account's main one. Kept in sessionStorage (not secret: a uuid of the customer's own subscription).
 */
const KEY = 'gh-pending-payment';

export function rememberPendingPayment(subscriptionId: string): void {
  writeJson(session(), KEY, { subscriptionId });
}

export function pendingPaymentSubscription(): string | undefined {
  const v = readJson<{ subscriptionId?: unknown }>(session(), KEY);
  return typeof v?.subscriptionId === 'string' ? v.subscriptionId : undefined;
}

export function clearPendingPayment(): void {
  try {
    session()?.removeItem(KEY);
  } catch {
    /* storage unavailable */
  }
}
