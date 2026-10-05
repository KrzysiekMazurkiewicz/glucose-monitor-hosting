import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '@/api/context';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi } from '@/test/render';
import { AuthProvider, useAuth } from './AuthContext';

/*
 * Signing out takes THIS browser off the account's push devices first (QA F4): on a shared computer the alarms of the account that just signed out
 * must stop reaching the browser. The cleanup is best effort: a failing or silent server never blocks the sign-out.
 */

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/shared-computer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

/** a browser that holds a push subscription; `calls` records what happened, in order */
function subscribedBrowser(calls: string[]) {
  const sub = { endpoint: ENDPOINT, unsubscribe: vi.fn(async () => { calls.push('unsubscribe'); return true; }) };
  const registration = { pushManager: { getSubscription: vi.fn(async () => sub) } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: vi.fn(async () => registration) }, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
  return sub;
}

function Probe({ onDone }: { onDone: (revoked: boolean) => void }) {
  const { session, signOut } = useAuth();
  return (
    <>
      <span data-testid="session">{session === null ? 'loading' : session.authenticated ? 'in' : 'out'}</span>
      <button type="button" onClick={() => void signOut().then(onDone)}>sign out</button>
    </>
  );
}

async function renderProbe(prepare?: (api: ReturnType<typeof makeApi>) => void) {
  const api = makeApi((db) => seedCustomer(db));
  prepare?.(api);
  const done = vi.fn();
  render(
    <ApiProvider api={api} mode="mock">
      <AuthProvider>
        <Probe onDone={done} />
      </AuthProvider>
    </ApiProvider>,
  );
  await waitFor(() => expect(screen.getByTestId('session')).toHaveTextContent('in'));
  return { api, done };
}

describe('AuthProvider.signOut and push', () => {
  it('removes the device from the account, unsubscribes the browser, and only then logs out', async () => {
    const calls: string[] = [];
    const sub = subscribedBrowser(calls);
    const { api, done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription').mockImplementation(async () => { calls.push('delete'); });
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(calls).toEqual(['delete', 'unsubscribe', 'logout']);
    expect(api.deletePushSubscription).toHaveBeenCalledWith(ENDPOINT);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('a failing cleanup does not block the sign-out: the browser is unsubscribed anyway and the session still ends', async () => {
    const calls: string[] = [];
    subscribedBrowser(calls);
    const { done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription').mockRejectedValue(new Error('offline'));
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(calls).toEqual(['unsubscribe', 'logout']);
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('a browser with no subscription (or no Push API at all) just signs out, without asking the server about devices', async () => {
    const { api, done } = await renderProbe((a) => { vi.spyOn(a, 'deletePushSubscription'); });
    await act(async () => { screen.getByText('sign out').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });
});
