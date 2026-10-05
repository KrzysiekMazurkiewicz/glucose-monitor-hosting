import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import type { HostBackupAlertDto, HostBackupPanelDto } from '@/api/types';
import { alert, panel } from '@/test/hostBackupPanel';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { backupAttention } from './console/backupAlerts';
import { backupReadinessText } from './console/backupReadinessText';
import { consoleText } from './consoleText';

/* The "needs attention" list (Przegląd) and the counter in the top bar take the alerts of the backup manifest (alerts[] of GET /v1/admin/backups) */

beforeEach(async () => {
  await setupI18n('en');
});

afterEach(() => {
  vi.restoreAllMocks();
});

const renderOverview = (p: HostBackupPanelDto | null) => renderApp('/admin', makeApi((db) => {
  seedAdmin(db);
  db.hostBackups = p;
}));

const list = () => within(screen.getByTestId('admin-attention'));
const keys = () => list().queryAllByTestId('admin-attention-item').map((li) => li.getAttribute('data-key') ?? '');
const backupKeys = () => keys().filter((k) => k.startsWith('b:'));
/** the number in the top bar's "N to check" pill (0 when it says everything is fine) */
const topbarCount = () => {
  const b = screen.getByRole('button', { name: /to check|All systems normal/ });
  const m = /(\d+) to check/.exec(b.textContent ?? '');
  return m ? Number(m[1]) : 0;
};
/**
 * how many rows the list has without any backup alert (the demo data has a few: an unhealthy instance, refunds, a webhook).
 * Waits until the top bar's counter and the list agree, so both of their requests have been answered.
 */
async function baselineCount(): Promise<number> {
  const { unmount } = renderOverview(panel({ alerts: [] }));
  await waitFor(() => {
    const n = topbarCount();
    expect(n).toBeGreaterThan(0);
    expect(keys()).toHaveLength(n);
  });
  const n = topbarCount();
  unmount();
  return n;
}

describe('needs attention – the alerts of the backup manifest', () => {
  it('shows each alert with its title and text, and the counter in the top bar counts them', async () => {
    const baseline = await baselineCount();
    renderOverview(panel({ alerts: [alert('offsite_auth_expired', 'critical'), alert('restore_drill_stale', 'warning', { days: 9 })] }));
    await waitFor(() => expect(backupKeys()).toEqual(['b:offsite_auth_expired', 'b:restore_drill_stale']));
    await waitFor(() => expect(topbarCount()).toBe(baseline + 2));
    const items = list().getAllByTestId('admin-attention-item');
    const first = items.find((li) => li.getAttribute('data-key') === 'b:offsite_auth_expired')!;
    expect(first).toHaveTextContent('Backup store: access expired');
    expect(first).toHaveTextContent('The access token for the store expired or was revoked. If the OAuth project is in Testing, the token expires every 7 days: click “Publish app”, then run rclone authorize again and replace the token = line. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.');
    const second = items.find((li) => li.getAttribute('data-key') === 'b:restore_drill_stale')!;
    expect(second).toHaveTextContent('Restore test is out of date');
    expect(second).toHaveTextContent('The last successful test is 9 days old.');
  });

  it('critical alerts come first of all, warnings last, and the order inside a severity is the API’s', async () => {
    renderOverview(panel({
      alerts: [
        alert('offsite_quota', 'warning', { pct: 85, used_bytes: 85, total_bytes: 100 }),
        alert('no_offsite_26h', 'critical', { hours: 31 }),
        alert('restore_drill_stale', 'warning', { days: 9 }),
        alert('restore_drill_failed', 'critical', { failure_class: 'count_mismatch' }),
      ],
    }));
    await waitFor(() => expect(backupKeys().length).toBeGreaterThan(0));
    const ks = keys();
    // the two critical ones are the first two rows of the whole list, in the API's order
    expect(ks.slice(0, 2)).toEqual(['b:no_offsite_26h', 'b:restore_drill_failed']);
    // a warning never comes before a row of the rest of the list (payments, instances…): it is appended after them
    const firstWarning = ks.findIndex((k) => k === 'b:offsite_quota' || k === 'b:restore_drill_stale');
    const lastOther = ks.reduce((acc, k, i) => (k.startsWith('b:') ? acc : i), -1);
    if (firstWarning !== -1) expect(firstWarning).toBeGreaterThan(lastOther);
  });

  it('the list keeps its first 8 rows: the cut falls on the last warnings, never on a critical alert, and the counter still counts every alert', async () => {
    const baseline = await baselineCount();
    const warnings = ['offsite_quota', 'offsite_partial_2n', 'offsite_repo_large', 'restore_drill_stale', 'restore_drill_inconclusive'];
    expect(baseline + warnings.length + 2).toBeGreaterThan(8); // the premise: there is something to cut
    renderOverview(panel({
      alerts: [
        ...warnings.map((code) => alert(code, 'warning')),
        alert('no_offsite_26h', 'critical', { hours: 31 }),
        alert('restore_drill_failed', 'critical', { failure_class: 'count_mismatch' }),
      ],
    }));
    await waitFor(() => expect(topbarCount()).toBe(baseline + warnings.length + 2));
    expect(keys()).toHaveLength(8);
    const shown = backupKeys();
    expect(shown.slice(0, 2)).toEqual(['b:no_offsite_26h', 'b:restore_drill_failed']);
    const shownWarnings = shown.slice(2);
    expect(shownWarnings.length).toBeLessThan(warnings.length);
    expect(shownWarnings).toEqual(warnings.slice(0, shownWarnings.length).map((code) => `b:${code}`));
  });

  it('one cause is one row: an expired login hides the "no copy for 26 h" row, and the counter counts one', async () => {
    const baseline = await baselineCount();
    renderOverview(panel({ alerts: [alert('no_offsite_26h', 'critical', { hours: 40 }), alert('offsite_auth_expired', 'critical')] }));
    await waitFor(() => expect(backupKeys()).toEqual(['b:offsite_auth_expired']));
    expect(keys()).not.toContain('b:no_offsite_26h');
    await waitFor(() => expect(topbarCount()).toBe(baseline + 1));
  });

  it('without an expired login the 26 h row stays', async () => {
    renderOverview(panel({ alerts: [alert('no_offsite_26h', 'critical', { hours: 40 })] }));
    await waitFor(() => expect(backupKeys()).toEqual(['b:no_offsite_26h']));
    expect(list().getByText('No off-device copy')).toBeInTheDocument();
    expect(list().getByText('The last successful off-device copy is 40 h old.')).toBeInTheDocument();
  });

  it('a server without the backup panel (503 backup_not_configured) adds nothing and shows no error', async () => {
    const baseline = await baselineCount();
    renderOverview(null);
    await waitFor(() => expect(topbarCount()).toBe(baseline));
    // the backup request has failed with 503 by now: nothing of it in the list, and no alert banner on the page
    await new Promise((r) => setTimeout(r, 30));
    expect(backupKeys()).toEqual([]);
    expect(topbarCount()).toBe(baseline);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a server older than alerts[] (no field in the response) adds nothing', async () => {
    const baseline = await baselineCount();
    const { alerts: _a, ...older } = panel();
    renderOverview(older as unknown as HostBackupPanelDto);
    await waitFor(() => expect(topbarCount()).toBe(baseline));
    await new Promise((r) => setTimeout(r, 30));
    expect(backupKeys()).toEqual([]);
    expect(topbarCount()).toBe(baseline);
  });

  it('a code a newer server adds is a row with a generic title and the code, never a blank row', async () => {
    renderOverview(panel({ alerts: [alert('future_code_x', 'critical')] }));
    await waitFor(() => expect(backupKeys()).toEqual(['b:future_code_x']));
    const li = list().getAllByTestId('admin-attention-item').find((x) => x.getAttribute('data-key') === 'b:future_code_x')!;
    expect(li).toHaveTextContent('Backups need attention');
    expect(li).toHaveTextContent('future_code_x');
  });

  it('"Open" goes to the backup screen the alert points at', async () => {
    const user = userEvent.setup();
    const { router } = renderOverview(panel({ alerts: [alert('backup_stale', 'critical', { hours: 30 })] }));
    await waitFor(() => expect(backupKeys()).toEqual(['b:backup_stale']));
    const li = list().getAllByTestId('admin-attention-item').find((x) => x.getAttribute('data-key') === 'b:backup_stale')!;
    await user.click(within(li).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/backups'));
  });

  it('is looked at again every 5 minutes (the panel itself refreshes only when the admin acts)', async () => {
    const real = window.setInterval.bind(window);
    const registered: { fn: () => void; ms: number | undefined }[] = [];
    vi.spyOn(window, 'setInterval').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
      registered.push({ fn, ms });
      return real(fn, ms, ...rest);
    }) as typeof window.setInterval);
    const { api } = renderOverview(panel({ alerts: [] }));
    const spy = vi.spyOn(api, 'getHostBackups');
    await screen.findByTestId('admin-attention');
    const tick = registered.find((r) => r.ms === 5 * 60_000);
    expect(tick).toBeDefined();
    const before = spy.mock.calls.length;
    await act(async () => { tick!.fn(); });
    await waitFor(() => expect(spy.mock.calls.length).toBeGreaterThan(before));
  });
});

describe('backupAttention – the texts of every alert, in the console’s languages', () => {
  const T = (lang: string) => consoleText(lang);
  const rows = (alerts: HostBackupAlertDto[], lang: string) => backupAttention(alerts, T(lang), lang);

  it.each([
    ['en', alert('offsite_quota', 'warning', { pct: 27, used_bytes: 4_400_000_000, total_bytes: 16_106_127_360 }), 'Backup store is filling up', 'Used 4.1 GB of 15 GB (27%).'],
    ['pl', alert('offsite_quota', 'warning', { pct: 27, used_bytes: 4_400_000_000, total_bytes: 16_106_127_360 }), 'Magazyn kopii się zapełnia', 'Zajęte 4,1 GB z 15 GB (27%).'],
    ['de', alert('offsite_quota', 'warning', { pct: 27, used_bytes: 4_400_000_000, total_bytes: 16_106_127_360 }), 'Sicherungsspeicher füllt sich', 'Belegt 4,1 GB von 15 GB (27%).'],
    ['en', alert('offsite_quota', 'critical', {}), 'Backup store is filling up', 'The upload hit the storage limit.'],
    ['pl', alert('backup_stale', 'critical', { hours: 31 }), 'Kopia zapasowa jest nieaktualna', 'Brak udanej kopii od 31 godz.'],
    ['pl', alert('backup_stale', 'critical', {}), 'Kopia zapasowa jest nieaktualna', 'Nie ma jeszcze żadnej udanej kopii.'],
    ['en', alert('restore_drill_failed', 'critical', { failure_class: 'decrypt_failed' }), 'Restore test failed', 'Reason: the encryption key does not decrypt the secrets.'],
    ['pl', alert('restore_drill_failed', 'critical', { failure_class: 'decrypt_failed' }), 'Test odtworzenia nie powiódł się', 'Przyczyna: klucz szyfrowania nie odszyfrowuje sekretów.'],
    ['pl', alert('restore_drill_failed', 'critical', {}), 'Test odtworzenia nie powiódł się', 'Przyczyna: nieznana przyczyna.'],
    ['pl', alert('restore_drill_inconclusive', 'warning', { count: 2, failure_class: 'auth_expired' }), 'Test odtworzenia nic nie sprawdził', 'Nie udało się sprawdzić kopii 2 razy z rzędu (dostęp do magazynu wygasł).'],
    ['en', alert('offsite_partial_2n', 'warning', { nights: 3 }), 'Off-device copy keeps failing', 'Nights in a row without the copy: 3.'],
    ['en', alert('offsite_repo_large', 'warning', { repo_bytes: 11_811_160_064, limit_bytes: 10_737_418_240 }), 'Backup repository is large', 'The repository in the store is 11 GB (warning limit 10 GB). Nothing is deleted automatically.'],
    ['de', alert('restore_drill_stale', 'warning', { days: 9 }), 'Wiederherstellungstest ist veraltet', 'Der letzte erfolgreiche Test ist 9 Tage alt.'],
    ['de', alert('no_offsite_26h', 'critical', { hours: 31 }), 'Keine Kopie außerhalb des Geräts', 'Die letzte erfolgreiche Kopie außerhalb des Geräts ist 31 Std. alt.'],
  ])('%s: %#', (lang, a, title, text) => {
    const [row] = rows([a], lang);
    expect(row?.t).toBe(title);
    expect(row?.d).toBe(text);
    expect(row?.severity).toBe(a.severity);
  });

  it.each(['pl', 'en', 'de'])('%s: an expired login says the same thing in the list as under the off-device row of the readiness card (7 days in Testing, Publish app, rclone authorize, token =, the guide)', (lang) => {
    const [row] = rows([alert('offsite_auth_expired', 'critical')], lang);
    expect(row?.d).toBe(backupReadinessText(lang).failure.auth_expired);
    for (const piece of ['7', 'Publish app', 'rclone authorize', 'token =', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md']) expect(row?.d).toContain(piece);
  });

  it('every code of the contract has a title in all three languages, and nothing shows a bare {placeholder}', () => {
    const codes = ['backup_stale', 'no_offsite_26h', 'offsite_auth_expired', 'restore_drill_failed', 'offsite_quota', 'offsite_partial_2n', 'offsite_repo_large', 'restore_drill_stale', 'restore_drill_inconclusive'];
    for (const lang of ['pl', 'en', 'de']) {
      for (const code of codes) {
        const [row] = rows([alert(code, 'warning', {})], lang);
        expect(row?.t.trim(), `${lang} ${code}`).not.toBe('');
        expect(row?.t).not.toBe(T(lang).att.backupOther);
        expect(`${row?.t} ${row?.d}`).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it('keeps critical before warning and drops no_offsite_26h next to offsite_auth_expired', () => {
    const out = rows([alert('restore_drill_stale', 'warning'), alert('no_offsite_26h', 'critical', { hours: 30 }), alert('offsite_auth_expired', 'critical')], 'en');
    expect(out.map((r) => r.key)).toEqual(['b:offsite_auth_expired', 'b:restore_drill_stale']);
  });

  it('an href that is not an admin screen falls back to the backups screen; a screen name in it is honoured', () => {
    expect(rows([alert('backup_stale', 'critical', {}, { href: '/somewhere/else' })], 'en')[0]?.screen).toBe('backups');
    expect(rows([alert('backup_stale', 'critical', {}, { href: '/admin/builds' })], 'en')[0]?.screen).toBe('builds');
  });

  it('params that are not numbers or closed words are ignored, never echoed (no error text reaches the list)', () => {
    const [row] = rows([alert('restore_drill_failed', 'critical', { failure_class: 'Some error text with spaces & a path /var/x', hours: 'x' })], 'en');
    expect(row?.d).toBe('Reason: unknown reason.');
    expect(`${row?.t} ${row?.d}`).not.toContain('/var/x');
  });

  it('nothing in, nothing out', () => {
    expect(backupAttention(undefined, T('en'), 'en')).toEqual([]);
    expect(backupAttention(null, T('en'), 'en')).toEqual([]);
    expect(backupAttention([], T('en'), 'en')).toEqual([]);
  });
});
