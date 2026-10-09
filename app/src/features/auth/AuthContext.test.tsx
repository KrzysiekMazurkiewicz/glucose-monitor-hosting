import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiProvider } from '@/api/context';
import { seedCustomer } from '@/api/mock/seed';
import { makeApi, setupI18n } from '@/test/render';
import { AuthProvider, useAuth } from './AuthContext';

/*
 * Signing out on a browser that gets the account's push alarms asks first (AUD-026): "Keep" (the default – a private phone) signs out and leaves this device on the
 * account, so the night alarm still comes; "Turn off" takes THIS browser off the account's push devices first (QA F4: a shared computer must stop getting the
 * alarms); closing the question keeps the session. The cleanup is best effort: a failing or silent server never blocks the sign-out. Without a subscription there is
 * no question at all.
 */

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/shared-computer';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

/** a browser that holds a push subscription (or, with `subscribed: false`, one that could subscribe but has not); `calls` records what happened, in order */
function subscribedBrowser(calls: string[], subscribed = true) {
  const sub = { endpoint: ENDPOINT, unsubscribe: vi.fn(async () => { calls.push('unsubscribe'); return true; }) };
  const registration = { pushManager: { getSubscription: vi.fn(async () => (subscribed ? sub : null)) } };
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: vi.fn(async () => registration) }, configurable: true });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission: vi.fn() });
  return sub;
}

function Probe({ onDone }: { onDone: (revoked: boolean | null) => void }) {
  const { session, signOut } = useAuth();
  return (
    <>
      <span data-testid="session">{session === null ? 'loading' : session.authenticated ? 'in' : 'out'}</span>
      <button type="button" onClick={() => void signOut().then(onDone)}>sign out</button>
    </>
  );
}

async function renderProbe(prepare?: (api: ReturnType<typeof makeApi>) => void) {
  await setupI18n('en');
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
  it('wylogowanie z push i wybór Zostaw – deletePushSubscription nie wywołane: the question comes first, "Keep" is the default and signs out with this device still on the account (AUD-026)', async () => {
    const calls: string[] = [];
    const sub = subscribedBrowser(calls);
    const { api, done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription').mockImplementation(async () => { calls.push('delete'); });
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    const dialog = await screen.findByTestId('signout-push-dialog');
    expect(calls).toEqual([]); // nothing happens before the answer
    expect(screen.getByTestId('session')).toHaveTextContent('in');
    const keep = within(dialog).getByTestId('signout-push-keep');
    await waitFor(() => expect(keep).toHaveFocus()); // the default answer: Enter keeps the alarms
    await act(async () => { keep.click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(calls).toEqual(['logout']);
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(screen.queryByTestId('signout-push-dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('"Turn off": removes the device from the account, unsubscribes the browser, and only then logs out (QA F4)', async () => {
    const calls: string[] = [];
    const sub = subscribedBrowser(calls);
    const { api, done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription').mockImplementation(async () => { calls.push('delete'); });
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    await act(async () => { within(await screen.findByTestId('signout-push-dialog')).getByTestId('signout-push-off').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(calls).toEqual(['delete', 'unsubscribe', 'logout']);
    expect(api.deletePushSubscription).toHaveBeenCalledWith(ENDPOINT);
    expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('"Turn off" with a failing cleanup does not block the sign-out: the browser is unsubscribed anyway and the session still ends', async () => {
    const calls: string[] = [];
    subscribedBrowser(calls);
    const { done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription').mockRejectedValue(new Error('offline'));
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    await act(async () => { within(await screen.findByTestId('signout-push-dialog')).getByTestId('signout-push-off').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(calls).toEqual(['unsubscribe', 'logout']);
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('closing the question (Esc) changes nothing: still signed in, push untouched, no logout', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    const sub = subscribedBrowser(calls);
    const { api, done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription');
      vi.spyOn(a, 'logout');
    });
    await user.click(screen.getByText('sign out'));
    await screen.findByTestId('signout-push-dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(done).toHaveBeenCalledWith(null));
    expect(screen.queryByTestId('signout-push-dialog')).not.toBeInTheDocument();
    expect(api.logout).not.toHaveBeenCalled();
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(sub.unsubscribe).not.toHaveBeenCalled();
    expect(screen.getByTestId('session')).toHaveTextContent('in');
  });

  it('wylogowanie bez push – bez dialogu: a browser that could get push but holds no subscription signs out at once', async () => {
    const calls: string[] = [];
    subscribedBrowser(calls, false);
    const { api, done } = await renderProbe((a) => {
      vi.spyOn(a, 'deletePushSubscription');
      vi.spyOn(a, 'logout').mockImplementation(async () => { calls.push('logout'); });
    });
    await act(async () => { screen.getByText('sign out').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(screen.queryByTestId('signout-push-dialog')).not.toBeInTheDocument();
    expect(calls).toEqual(['logout']);
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });

  it('a browser without the Push API just signs out, without the question and without asking the server about devices', async () => {
    const { api, done } = await renderProbe((a) => { vi.spyOn(a, 'deletePushSubscription'); });
    await act(async () => { screen.getByText('sign out').click(); });
    await waitFor(() => expect(done).toHaveBeenCalledWith(true));
    expect(screen.queryByTestId('signout-push-dialog')).not.toBeInTheDocument();
    expect(api.deletePushSubscription).not.toHaveBeenCalled();
    expect(screen.getByTestId('session')).toHaveTextContent('out');
  });
});
