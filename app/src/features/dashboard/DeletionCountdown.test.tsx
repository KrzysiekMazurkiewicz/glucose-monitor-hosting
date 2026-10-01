import { act, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCustomer } from '@/api/mock/seed';
import i18n from '@/i18n';
import { formatDate } from '@/lib/format';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { DeletionCountdown, daysUntil, formatDays } from './DeletionCountdown';

const NOW = Date.parse('2026-10-01T10:00:00Z');
const inDays = (d: number) => new Date(NOW + d * 86_400_000).toISOString();

function show(props: Partial<Parameters<typeof DeletionCountdown>[0]> = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <DeletionCountdown suspendedAt={inDays(-5)} deletionAt={inDays(69)} scheduled={false} byAdmin={false} now={NOW} {...props} />
    </I18nextProvider>,
  );
}

describe('daysUntil / formatDays', () => {
  // formatDays takes the words from the messages (plural category from Intl.PluralRules)
  beforeAll(() => setupI18n('en'));
  it('rounds UP, never negative', () => {
    expect(daysUntil(inDays(74), NOW)).toBe(74);
    expect(daysUntil(new Date(NOW + 86_400_000 * 2.2).toISOString(), NOW)).toBe(3);
    expect(daysUntil(new Date(NOW + 60_000).toISOString(), NOW)).toBe(1);
    expect(daysUntil(inDays(0), NOW)).toBe(0);
    expect(daysUntil(inDays(-3), NOW)).toBe(0);
  });

  it('uses the plural rules of the language (PL: 1 dzień, 3 dni, 5 dni, 22 dni)', () => {
    expect(formatDays(1, 'pl')).toMatch(/1\s+dzień/);
    expect(formatDays(3, 'pl')).toMatch(/3\s+dni/);
    expect(formatDays(5, 'pl')).toMatch(/5\s+dni/);
    expect(formatDays(22, 'pl')).toMatch(/22\s+dni/);
    expect(formatDays(1, 'en')).toMatch(/1\s+day\b/);
    expect(formatDays(74, 'en')).toMatch(/74\s+days/);
    expect(formatDays(2, 'de')).toMatch(/2\s+Tage/);
  });
});

describe('<DeletionCountdown />', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('shows the number of days, the deadline as <time>, is a labelled region and not an assertive alert', () => {
    show();
    const box = screen.getByTestId('deletion-countdown');
    expect(box.tagName).toBe('SECTION');
    expect(box).toHaveAttribute('data-days', '69');
    expect(box).toHaveAttribute('data-state', 'running');
    expect(screen.getByRole('region', { name: 'Countdown to data deletion' })).toBe(box);
    expect(box).not.toHaveAttribute('role', 'alert');
    expect(box.querySelector('[aria-live="assertive"]')).toBeNull();
    expect(screen.getByTestId('deletion-days')).toHaveTextContent('69 days');
    const time = screen.getByTestId('deletion-date');
    expect(time.tagName).toBe('TIME');
    expect(time).toHaveAttribute('datetime', new Date(inDays(69)).toISOString());
    expect(time).toHaveTextContent(formatDate(inDays(69), 'en'));
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent(/permanently deleted on/);
    expect(screen.queryByTestId('deletion-countdown-urgent')).not.toBeInTheDocument();
    expect(screen.getByTestId('deletion-since')).toHaveTextContent(`Suspended on ${formatDate(inDays(-5), 'en')}`);
  });

  it('the last week is urgent – spelled out in words, not only by colour', () => {
    show({ deletionAt: inDays(3) });
    expect(screen.getByTestId('deletion-countdown')).toHaveAttribute('data-state', 'urgent');
    expect(screen.getByTestId('deletion-days')).toHaveTextContent('3 days');
    expect(screen.getByTestId('deletion-countdown-urgent')).toHaveTextContent(/last week before deletion/i);
  });

  it('1 day → "1 day"; the deadline passed → "Deadline passed" and the overdue text', () => {
    const { unmount } = show({ deletionAt: new Date(NOW + 3_600_000).toISOString() });
    expect(screen.getByTestId('deletion-days')).toHaveTextContent('1 day');
    unmount();
    show({ deletionAt: inDays(-1) });
    expect(screen.getByTestId('deletion-countdown')).toHaveAttribute('data-state', 'overdue');
    expect(screen.getByTestId('deletion-days')).toHaveTextContent('Deadline passed');
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent(/retention period ended/i);
  });

  it('scheduled deletion has its own text and is always urgent; admin suspension says so', () => {
    const { unmount } = show({ scheduled: true });
    expect(screen.getByTestId('deletion-countdown')).toHaveAttribute('data-state', 'urgent');
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent(/Deletion is scheduled for/);
    unmount();
    show({ byAdmin: true });
    expect(screen.getByTestId('deletion-countdown-text')).toHaveTextContent(/suspended by an administrator/);
  });

  it('is translated: PL (Polish plural), DE', async () => {
    show({ deletionAt: inDays(3) });
    await act(() => i18n.changeLanguage('pl'));
    expect(screen.getByRole('region', { name: 'Odliczanie do usunięcia danych' })).toBeInTheDocument();
    expect(screen.getByTestId('deletion-days')).toHaveTextContent(/3\s+dni/);
    expect(screen.getByTestId('deletion-countdown-urgent')).toHaveTextContent('Działaj teraz');
    await act(() => i18n.changeLanguage('de'));
    expect(screen.getByRole('region', { name: 'Countdown bis zur Datenlöschung' })).toBeInTheDocument();
    expect(screen.getByTestId('deletion-days')).toHaveTextContent(/3\s+Tage/);
    await act(() => i18n.changeLanguage('en'));
  });

  it('the bar is decorative (aria-hidden) – the information is in the text', () => {
    show();
    expect(screen.getByTestId('deletion-bar')).toHaveAttribute('aria-hidden', 'true');
  });
});

describe('dashboard – countdown comes from GET /me (dataDeletionAt) and sits next to the untouched suspended banner', () => {
  beforeEach(async () => {
    await setupI18n('en');
  });

  it('suspended for non-payment: 74 − 5 = 69 days (60 + 14 retention), the banner and the retention note keep their wording (no day counts in them)', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment' }));
    renderApp('/dashboard/people', api);
    const box = await screen.findByTestId('deletion-countdown');
    expect(box).toHaveAttribute('data-days', '69');
    const me = await api.getMe();
    expect(me.dataDeletionAt).toBe(me.subscription?.dataRetainedUntil);
    expect(me.suspendedAt).toBe(me.subscription?.suspendedAt);
    const banner = screen.getByTestId('suspended-banner');
    expect(banner).toHaveAttribute('role', 'alert');
    expect(box.contains(banner)).toBe(false);
    expect(banner.textContent).not.toMatch(/\b\d+\s*days?\b/i);
    expect(screen.getByTestId('retention-note').textContent).not.toMatch(/\b\d+\s*days?\b/i);
  });

  it('suspended-soon: 3 days, urgent', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', suspendedDaysAgo: 71, deletionInDays: 3 })));
    const box = await screen.findByTestId('deletion-countdown');
    expect(box).toHaveAttribute('data-days', '3');
    expect(box).toHaveAttribute('data-state', 'urgent');
  });

  it('scheduled_deletion (suspended + deletionScheduled): deadline = subscription.dataRetainedUntil', async () => {
    const api = makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'payment', suspendedDaysAgo: 72, deletionInDays: 1, deletionScheduled: true }));
    renderApp('/dashboard/people', api);
    const box = await screen.findByTestId('deletion-countdown');
    expect(box).toHaveAttribute('data-days', '1');
    expect(within(box).getByTestId('deletion-countdown-text')).toHaveTextContent(/Deletion is scheduled/);
    const until = (await api.getSubscription()).dataRetainedUntil ?? '';
    expect(within(box).getByTestId('deletion-date')).toHaveAttribute('datetime', new Date(until).toISOString());
    expect(screen.getByTestId('deletion-scheduled')).toBeInTheDocument();
  });

  it('suspended by an admin also shows the countdown (60 + 14 days)', async () => {
    renderApp('/dashboard/people', makeApi((db) => seedCustomer(db, { status: 'suspended', suspensionReason: 'admin' })));
    const box = await screen.findByTestId('deletion-countdown');
    expect(box).toHaveAttribute('data-days', '69');
    expect(within(box).getByTestId('deletion-countdown-text')).toHaveTextContent(/suspended by an administrator/);
  });

  it.each(['active', 'past_due'] as const)('no countdown for a %s account (suspendedAt and dataDeletionAt are null)', async (status) => {
    const api = makeApi((db) => seedCustomer(db, { status }));
    renderApp('/dashboard/people', api);
    await screen.findByTestId('restart');
    expect(screen.queryByTestId('deletion-countdown')).not.toBeInTheDocument();
    const me = await api.getMe();
    expect(me.suspendedAt).toBeNull();
    expect(me.dataDeletionAt).toBeNull();
  });
});
