import { act, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import type { ProvisionStep } from '@/api/types';
import i18n from '@/i18n';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/** an instance whose GET /v1/me reports exactly this provisioning step (the page derives everything from it) */
function apiAt(step: ProvisionStep | null, o: { failed?: boolean; state?: 'provisioning' | 'failed' } = {}) {
  return makeApi((db) => {
    seedCustomer(db, { status: 'pending' });
    db.instance!.state = o.state ?? 'provisioning';
    db.instance!.provisioning = { step, failed: o.failed ?? false, waitlisted: false };
  });
}

const statuses = () => screen.getAllByTestId('prov-steps')[0]!.querySelectorAll('li');
const statusList = () => [...statuses()].map((li) => li.getAttribute('data-status'));

describe('provisioning page – backend saga capacity → mongo → container → probe → done | rolling_back → rolled_back', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('lists the 5 saga steps and marks the current one running, the earlier ones done', async () => {
    renderApp('/provision/ins_demo', apiAt('container'));
    await waitFor(() => expect(statusList()).toEqual(['done', 'done', 'running', 'waiting', 'waiting']));
  });

  it('`done` is the last listed step (the old `finalize` is gone); null = not started yet', async () => {
    const { unmount } = renderApp('/provision/ins_demo', apiAt('done'));
    await waitFor(() => expect(statusList()).toEqual(['done', 'done', 'done', 'done', 'running']));
    unmount();
    renderApp('/provision/ins_demo', apiAt(null));
    await waitFor(() => expect(statusList()).toEqual(['running', 'waiting', 'waiting', 'waiting', 'waiting']));
  });

  it('rolling_back (opened mid-rollback): "Rolling back changes…" in a polite status, no failure banner yet, no contact button', async () => {
    renderApp('/provision/ins_demo', apiAt('rolling_back'));
    const box = await screen.findByTestId('prov-rolling-back');
    expect(box).toHaveAttribute('role', 'status');
    expect(box).toHaveTextContent('Rolling back changes…');
    expect(screen.queryByTestId('prov-failed')).not.toBeInTheDocument();
    expect(screen.queryByTestId('contact-support')).not.toBeInTheDocument();
  });

  it('rolled_back: the failure banner with the "cleaned up" text and the support link', async () => {
    renderApp('/provision/ins_demo', apiAt('rolled_back', { failed: true, state: 'failed' }));
    const box = await screen.findByTestId('prov-failed');
    expect(box).toHaveTextContent(/cleaned up/i);
    expect(screen.getByTestId('contact-support')).toBeInTheDocument();
    expect(screen.queryByTestId('prov-rolling-back')).not.toBeInTheDocument();
  });

  it('a failed run goes probe → rolling_back → rolled_back WITHOUT the list resetting: done steps stay done, the broken one is the only failed one', async () => {
    const api = makeApi((db) => {
      db.flags.stepMs = 150;
      db.flags.provisionFail = true;
      seedCustomer(db, { status: 'pending' });
      db.instance!.state = 'provisioning';
      db.instance!.provisioning = { step: null, failed: false, waitlisted: false };
      db.provisioning = { startedAt: Date.now(), hold: false, fail: true };
    });
    renderApp('/provision/ins_demo', api);
    await screen.findByTestId('prov-rolling-back', undefined, { timeout: 5000 });
    // from here on the list never goes back to "all waiting" (no flicker)
    const seen = new Set<string>();
    const obs = new MutationObserver(() => seen.add(statusList().join(',')));
    obs.observe(document.body, { subtree: true, attributes: true, childList: true });
    await screen.findByTestId('prov-failed', undefined, { timeout: 5000 });
    obs.disconnect();
    const final = statusList();
    expect(final.filter((s) => s === 'failed')).toHaveLength(1);
    expect(final.slice(0, final.indexOf('failed')).every((s) => s === 'done')).toBe(true);
    expect(final.indexOf('failed')).toBeGreaterThanOrEqual(1); // earlier steps were remembered, not reset to "waiting"
    expect([...seen].some((s) => s === 'waiting,waiting,waiting,waiting,waiting')).toBe(false);
  });

  it('ready: the address is the API url, and the previous host stays copyable until the date', async () => {
    const api = makeApi((db) => {
      seedCustomer(db, { status: 'active' });
      db.instance!.url = 'https://kasia.example.test';
      db.instance!.legacyHost = 'kasia-gh.old.example';
      db.instance!.legacyUntil = '2026-12-03T00:00:00.000Z';
      db.instance!.state = 'online';
    });
    renderApp('/provision/ins_demo', api);
    expect(await screen.findByTestId('instance-url')).toHaveTextContent('https://kasia.example.test');
    const note = await screen.findByTestId('legacy-host');
    expect(note).toHaveTextContent('kasia-gh.old.example');
    expect(note).toHaveTextContent('2026');
    expect(screen.getByTestId('legacy-copy')).toHaveAccessibleName(/kasia-gh.old.example/);
  });

  it('PL: "Wycofujemy zmiany…"', async () => {
    await act(() => i18n.changeLanguage('pl'));
    renderApp('/provision/ins_demo', apiAt('rolling_back'));
    expect(await screen.findByTestId('prov-rolling-back')).toHaveTextContent('Wycofujemy zmiany…');
    await act(() => i18n.changeLanguage('en'));
  });
});
