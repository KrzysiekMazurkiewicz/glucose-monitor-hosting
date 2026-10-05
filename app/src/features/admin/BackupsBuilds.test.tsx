import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import type { HostBackupDto, HostBackupPanelDto, HostBackupTargetStatus } from '@/api/types';
import { iso, offsite, panel, part, restoreTest, CODES } from '@/test/hostBackupPanel';
import { makeApi, renderApp, setupI18n } from '@/test/render';

/* System › Kopie zapasowe (the QNAP script's manifest) and the error details of an APK build */

beforeEach(async () => {
  await setupI18n('pl');
});

describe('admin console – Kopie zapasowe', () => {
  it('shows the state, requests a backup now and a deletion (refused for the only good copy)', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    const run = vi.spyOn(api, 'runHostBackup');
    renderApp('/admin/backups', api);
    expect(await screen.findByTestId('backups-fresh')).toHaveTextContent('Aktualna');
    expect(screen.getByTestId('backups-restore')).toHaveTextContent('OK');
    expect(screen.getByTestId('backups-restore')).toHaveTextContent('14 min');
    expect(screen.getByTestId('backups-storage')).toHaveTextContent(/Dysk zewnętrzny.*działa.*Google Drive.*działa/);
    expect(screen.getAllByTestId('backups-row')).toHaveLength(9);
    await user.click(screen.getByTestId('backups-run'));
    await waitFor(() => expect(run).toHaveBeenCalled());
    expect(await screen.findByTestId('backups-requests')).toHaveTextContent('Zlecona kopia');
    const row = screen.getAllByTestId('backups-row')[8]!;
    await user.click(within(row).getByTestId('backups-delete'));
    await user.click(screen.getByTestId('backups-delete-yes'));
    await waitFor(() => expect(screen.getByTestId('backups-requests')).toHaveTextContent('Zlecone usunięcie'));
  });

  it('explains how to connect the panel when the server has no backup paths (503 backup_not_configured)', async () => {
    const api = makeApi((db) => {
      seedAdmin(db);
      db.hostBackups = null;
    });
    renderApp('/admin/backups', api);
    const off = await screen.findByTestId('backups-off');
    expect(off).toHaveTextContent('glucohost-backup.sh');
    expect(off).toHaveTextContent('BACKUP_MANIFEST_PATH');
  });

  it('is in the side menu under System', async () => {
    renderApp('/admin', makeApi((db) => seedAdmin(db)));
    expect(await screen.findByRole('link', { name: /Kopie zapasowe/ })).toHaveAttribute('href', '/admin/backups');
  });
});

/** the short day the tile writes ("5 paź"), formatted here the same way so the test does not depend on the date format of a language */
const shortDay = (lang: string, at: string) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short' }).format(Date.parse(at));

function renderBackups(p: HostBackupPanelDto) {
  return renderApp('/admin/backups', makeApi((db) => {
    seedAdmin(db);
    db.hostBackups = p;
  }));
}

/** the face of the restore-test tile: `data-state` says which one (ok | stale | failed | inconclusive | never | legacy_ok | legacy_failed) */
async function tile() {
  const t = await screen.findByTestId('backups-restore');
  return { t, state: within(t).getByTestId('backups-restore-state') };
}

describe('admin console – Kopie zapasowe: the restore-test tile', () => {
  it('ok: "OK · 5 paź · 14 min · z {store}", the store named by the manifest', async () => {
    renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: restoreTest() }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'ok');
    expect(within(t).getByTestId('backups-restore-pill')).toHaveTextContent('OK');
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent(`${shortDay('pl', iso(40))} · 14 min · z Test Store`);
    expect(t).toHaveTextContent('Test odtworzenia');
    expect(within(t).queryByTestId('backups-restore-cause')).not.toBeInTheDocument();
  });

  it('ok without a store label says "z magazynu poza urządzeniem" and a very short run says "<1 min"', async () => {
    renderBackups(panel({ offsite: null, last_restore_test: restoreTest({ duration_s: 20 }) }));
    const { t } = await tile();
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent('<1 min · z magazynu poza urządzeniem');
  });

  it.each([
    [3900, '1 h 5 min'],
    [3600, '1 h'],
    [90, '2 min'],
  ])('a drill of %i s reads "%s"', async (seconds, text) => {
    renderBackups(panel({ last_restore_test: restoreTest({ duration_s: seconds }) }));
    const { t } = await tile();
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent(text);
  });

  it('English: "OK · {day} · 14 min · from {store}"', async () => {
    await setupI18n('en');
    renderBackups(panel({ offsite: offsite({ label: 'Test Store' }) }));
    const { t } = await tile();
    expect(t).toHaveTextContent('Restore test');
    expect(within(t).getByTestId('backups-restore-pill')).toHaveTextContent('OK');
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent(`${shortDay('en', iso(40))} · 14 min · from Test Store`);
  });

  it('failed: red "Nieudany" with the reason of the failure class', async () => {
    renderBackups(panel({
      components: CODES.map((c) => (c === 'restore_test' ? part('restore_test', 'error', 200) : part(c))),
      last_restore_test: restoreTest({ ok: false, outcome: 'failed', failure_class: 'count_mismatch' }),
      disasterRecovery: { ready: false, missing: [{ code: 'restore_test_failed', message: 'x' }] },
    }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'failed');
    expect(within(t).getByTestId('backups-restore-pill')).toHaveTextContent('Nieudany');
    expect(within(t).getByTestId('backups-restore-cause')).toHaveTextContent('przyczyna: liczby wierszy po odtworzeniu się nie zgadzają');
  });

  it('an inconclusive attempt newer than the last conclusive result comes first (amber), with its reason and the last conclusive result below', async () => {
    renderBackups(panel({
      last_restore_test: restoreTest({ at: iso(100), finished_utc: iso(100), last_attempt: { finished_utc: iso(5), outcome: 'inconclusive', failure_class: 'auth_expired' } }),
    }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'inconclusive');
    expect(within(t).getByTestId('backups-restore-pill')).toHaveTextContent('Niejednoznaczny');
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent(shortDay('pl', iso(5)));
    expect(within(t).getByTestId('backups-restore-cause')).toHaveTextContent('przyczyna: dostęp do magazynu wygasł');
    expect(within(t).getByTestId('backups-restore-last')).toHaveTextContent('Ostatni wynik rozstrzygający: OK');
  });

  it('an inconclusive attempt OLDER than the last conclusive result does not hide it', async () => {
    renderBackups(panel({ last_restore_test: restoreTest({ last_attempt: { finished_utc: iso(60), outcome: 'inconclusive', failure_class: 'timeout' } }) }));
    const { state } = await tile();
    expect(state).toHaveAttribute('data-state', 'ok');
  });

  it('an inconclusive attempt with no conclusive result yet is amber too (no "last result" line)', async () => {
    renderBackups(panel({
      last_restore_test: restoreTest({ at: null, ok: null, outcome: null, duration_s: null, snapshot: null, instance_ref: null, source: null, password_source: null, started_utc: null, finished_utc: null,
        last_attempt: { finished_utc: iso(2), outcome: 'inconclusive', failure_class: 'too_large' } }),
    }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'inconclusive');
    expect(within(t).getByTestId('backups-restore-cause')).toHaveTextContent('dane są za duże na pamięć testu');
    expect(within(t).queryByTestId('backups-restore-last')).not.toBeInTheDocument();
  });

  it('a class the copy has no words for is shown by its code, and no class reads "nieznana przyczyna"', async () => {
    const { unmount } = renderBackups(panel({ last_restore_test: restoreTest({ ok: false, outcome: 'failed', failure_class: 'future_class_9' }) }));
    expect(within((await tile()).t).getByTestId('backups-restore-cause')).toHaveTextContent('kod: future_class_9');
    unmount();
    renderBackups(panel({ last_restore_test: restoreTest({ ok: false, outcome: 'failed', failure_class: null }) }));
    expect(within((await tile()).t).getByTestId('backups-restore-cause')).toHaveTextContent('nieznana przyczyna');
  });

  it('out of date: the API says so (restore_test_stale) and the tile turns amber, the date still shown', async () => {
    renderBackups(panel({
      last_restore_test: restoreTest({ at: iso(24 * 9), finished_utc: iso(24 * 9), last_attempt: { finished_utc: iso(24 * 9), outcome: 'ok', failure_class: null } }),
      disasterRecovery: { ready: false, missing: [{ code: 'restore_test_stale', message: 'x' }] },
    }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'stale');
    expect(within(t).getByTestId('backups-restore-pill')).toHaveTextContent('Nieaktualny');
    expect(within(t).getByTestId('backups-restore-facts')).toHaveTextContent(shortDay('pl', iso(24 * 9)));
  });

  const NEVER = { at: null, ok: null, outcome: null, duration_s: null, snapshot: null, instance_ref: null, source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null };
  const notConnected = { ready: false, missing: [{ code: 'offsite_not_configured', message: 'x' }] };

  it('never, off-device copy not connected: "Jeszcze nie było" and the hint "pierwszy test po połączeniu {store}" (named by the manifest)', async () => {
    renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: restoreTest(NEVER), disasterRecovery: notConnected }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'never');
    expect(t).toHaveTextContent('Jeszcze nie było');
    expect(within(t).getByTestId('backups-restore-hint')).toHaveTextContent('pierwszy test po połączeniu Test Store');
  });

  it('never, no store label: the hint says "po połączeniu kopii poza urządzeniem"', async () => {
    renderBackups(panel({ offsite: null, last_restore_test: restoreTest(NEVER), disasterRecovery: notConnected }));
    const { t } = await tile();
    expect(within(t).getByTestId('backups-restore-hint')).toHaveTextContent('pierwszy test po połączeniu kopii poza urządzeniem');
    expect(t).not.toHaveTextContent('Google Drive');
  });

  it('never, in English', async () => {
    await setupI18n('en');
    const { unmount } = renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: restoreTest(NEVER), disasterRecovery: notConnected }));
    expect(within((await tile()).t).getByTestId('backups-restore-hint')).toHaveTextContent('first test once Test Store is connected');
    unmount();
    renderBackups(panel({ offsite: null, last_restore_test: restoreTest(NEVER), disasterRecovery: notConnected }));
    expect(within((await tile()).t).getByTestId('backups-restore-hint')).toHaveTextContent('first test once the off-device copy is connected');
  });

  it('the hint is only for a copy that is not connected: a connected store that simply has no test yet, or a test that ran, shows none', async () => {
    const { unmount } = renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: restoreTest(NEVER) }));
    const never = await tile();
    expect(never.state).toHaveAttribute('data-state', 'never');
    expect(within(never.t).queryByTestId('backups-restore-hint')).not.toBeInTheDocument();
    unmount();
    renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: restoreTest(), disasterRecovery: notConnected }));
    const ran = await tile();
    expect(ran.state).toHaveAttribute('data-state', 'ok');
    expect(within(ran.t).queryByTestId('backups-restore-hint')).not.toBeInTheDocument();
  });

  it('never: no pill, "Jeszcze nie było"', async () => {
    renderBackups(panel({
      last_restore_test: restoreTest({ at: null, ok: null, outcome: null, duration_s: null, snapshot: null, instance_ref: null, source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null }),
    }));
    const { t, state } = await tile();
    expect(state).toHaveAttribute('data-state', 'never');
    expect(t).toHaveTextContent('Jeszcze nie było');
    expect(within(t).queryByTestId('backups-restore-pill')).not.toBeInTheDocument();
  });

  it('an old entry without a verdict word keeps the old "Udany" / "Nieudany" and its own detail, with no store named', async () => {
    const legacy = { at: iso(40), ok: true, detail: 'pg_restore --list i mongorestore --dryRun: OK', outcome: null, failure_class: null, duration_s: null, snapshot: null, instance_ref: null, source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null };
    const { unmount } = renderBackups(panel({ offsite: offsite({ label: 'Test Store' }), last_restore_test: legacy }));
    const ok = await tile();
    expect(ok.state).toHaveAttribute('data-state', 'legacy_ok');
    expect(within(ok.t).getByTestId('backups-restore-pill')).toHaveTextContent('Udany');
    expect(ok.t).toHaveTextContent('dryRun: OK');
    expect(ok.t).not.toHaveTextContent('Test Store');
    unmount();
    renderBackups(panel({ last_restore_test: { ...legacy, ok: false } }));
    const bad = await tile();
    expect(bad.state).toHaveAttribute('data-state', 'legacy_failed');
    expect(within(bad.t).getByTestId('backups-restore-pill')).toHaveTextContent('Nieudany');
  });

  it('a stored demo database from before the drill fields (only at/ok/detail) still renders the old faces', async () => {
    const old = { at: iso(40), ok: true, detail: 'ok' } as unknown as HostBackupPanelDto['last_restore_test'];
    renderBackups(panel({ last_restore_test: old }));
    const { state } = await tile();
    expect(state).toHaveAttribute('data-state', 'legacy_ok');
  });

  it.each(['shared', 'separate', null] as const)('the drill password source (%s) adds no note to the tile: the shared-password caveat is gone (the API still sends the field)', async (source) => {
    renderBackups(panel({ last_restore_test: restoreTest({ password_source: source }) }));
    const { t } = await tile();
    expect(within(t).queryByTestId('backups-restore-shared-pw')).not.toBeInTheDocument();
    expect(t).not.toHaveTextContent(/hasł|menedżer|password/i);
  });

  it('a drill that did not read from the off-device copy says it does not count, and names no store', async () => {
    renderBackups(panel({
      offsite: offsite({ label: 'Test Store' }),
      last_restore_test: restoreTest({ source: 'local' }),
      disasterRecovery: { ready: false, missing: [{ code: 'restore_test_not_offsite', message: 'x' }] },
    }));
    const { t } = await tile();
    expect(within(t).getByTestId('backups-restore-not-offsite')).toHaveTextContent('nie liczy się do gotowości');
    expect(within(t).getByTestId('backups-restore-facts')).not.toHaveTextContent('Test Store');
  });
});

describe('admin console – Kopie zapasowe: the off-device store is named by the manifest', () => {
  it('the destinations tile and the table column carry the label; the page copy names no store of its own', async () => {
    renderBackups(panel({ offsite: offsite({ label: 'Test Store' }) }));
    expect(await screen.findByTestId('backups-storage')).toHaveTextContent(/Dysk zewnętrzny.*działa.*Test Store.*działa/);
    expect(screen.getByRole('columnheader', { name: 'Test Store' })).toBeInTheDocument();
    expect(screen.getByTestId('admin-screen-backups')).not.toHaveTextContent('Google Drive');
  });

  it('without a label (older container) both read "Kopia poza urządzeniem"', async () => {
    renderBackups(panel({ offsite: null }));
    expect(await screen.findByTestId('backups-storage')).toHaveTextContent(/Kopia poza urządzeniem.*działa/);
    expect(screen.getByRole('columnheader', { name: 'Kopia poza urządzeniem' })).toBeInTheDocument();
  });

  it('"Usuń" says the copy leaves the external disk only: the off-device copy expires on its own', async () => {
    const user = userEvent.setup();
    renderBackups(panel({
      backups: [
        { id: 'aaaa1111', created_at: iso(3), kind: 'daily', size_bytes: 1024, sha256: 'a'.repeat(64), status: 'ok', error: null, targets: [{ name: 'external_disk', status: 'ok', error: null }, { name: 'offsite', status: 'ok', error: null }] },
        { id: 'bbbb2222', created_at: iso(27), kind: 'daily', size_bytes: 1024, sha256: 'b'.repeat(64), status: 'ok', error: null, targets: [{ name: 'external_disk', status: 'ok', error: null }, { name: 'offsite', status: 'ok', error: null }] },
      ],
    }));
    const rows = await screen.findAllByTestId('backups-row');
    await user.click(within(rows[1]!).getByTestId('backups-delete'));
    const confirm = await screen.findByRole('alert');
    expect(confirm).toHaveTextContent('Usunąć kopię bbbb2222?');
    expect(confirm).toHaveTextContent('usunie ją z dysku zewnętrznego; kopia poza urządzeniem wygasa sama');
    expect(confirm).not.toHaveTextContent('Google Drive');
  });
});

const target = (name: 'external_disk' | 'offsite', status: HostBackupTargetStatus) => ({ name, status, error: null });
/** one copy of the list: its own status as the API computed it and the status of its off-device target (null = the copy has no such target) */
function copy(id: string, hoursAgo: number, status: HostBackupDto['status'], offsiteTarget: HostBackupTargetStatus | null): HostBackupDto {
  return {
    id, created_at: iso(hoursAgo), kind: 'daily', size_bytes: 1024, sha256: id.slice(0, 1).repeat(64), status, error: null,
    targets: [target('external_disk', status === 'error' ? 'error' : 'ok'), ...(offsiteTarget ? [target('offsite', offsiteTarget)] : [])],
  };
}
const NEUTRAL = /ECE8DF/;

describe('admin console – Kopie zapasowe: "częściowa" is only a configured off-device copy that failed', () => {
  it('a copy that is on the disk only (no off-device copy connected) is a neutral "tylko dysk" in the tile and in the table, the off-device cell says "niepołączony"', async () => {
    renderBackups(panel({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      backups: [copy('aaaa1111', 3, 'ok', 'unverified'), copy('bbbb2222', 27, 'ok', 'unverified')],
    }));
    const last = await screen.findByTestId('backups-last-status');
    expect(last).toHaveTextContent('tylko dysk');
    expect(last.className).toMatch(NEUTRAL);
    expect(screen.getByTestId('backups-last')).not.toHaveTextContent(/częściowa|OK/);
    const rows = screen.getAllByTestId('backups-row');
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(within(row).getByTestId('backups-status')).toHaveTextContent('tylko dysk');
      expect(within(row).getByTestId('backups-status').className).toMatch(NEUTRAL);
      expect(within(row).getByTestId('backups-target-external_disk')).toHaveTextContent('jest');
      expect(within(row).getByTestId('backups-target-offsite')).toHaveTextContent('niepołączony');
    }
    expect(screen.getByTestId('backups-storage')).toHaveTextContent(/Kopia poza urządzeniem.*niepołączony/);
    expect(screen.getByTestId('admin-screen-backups')).not.toHaveTextContent(/częściowa|nie sprawdzono|nieskonfigurowany/);
  });

  it('a copy that reached both places is a green "OK"; a configured off-device copy that failed or is missing is "częściowa"', async () => {
    renderBackups(panel({
      storage: { external_disk: 'ok', offsite: 'ok' },
      backups: [copy('aaaa1111', 3, 'ok', 'ok'), copy('bbbb2222', 27, 'partial', 'error'), copy('cccc3333', 51, 'partial', 'missing')],
    }));
    expect(await screen.findByTestId('backups-last-status')).toHaveTextContent('OK');
    expect(screen.getByTestId('backups-last-status').className).toMatch(/0B7A52/);
    const [ok, failed, missing] = screen.getAllByTestId('backups-row');
    expect(within(ok!).getByTestId('backups-status')).toHaveTextContent('OK');
    expect(within(failed!).getByTestId('backups-status')).toHaveTextContent('częściowa');
    expect(within(failed!).getByTestId('backups-target-offsite')).toHaveTextContent('błąd');
    expect(within(missing!).getByTestId('backups-status')).toHaveTextContent('częściowa');
    expect(within(missing!).getByTestId('backups-target-offsite')).toHaveTextContent('brak');
    expect(within(missing!).getByTestId('backups-status').className).toMatch(/9A5B10/);
  });

  it('an older API still says "partial" for a disk-only copy: the screen reads it as "tylko dysk", not as a failure', async () => {
    renderBackups(panel({ storage: { external_disk: 'ok', offsite: 'not_configured' }, backups: [copy('aaaa1111', 3, 'partial', 'unverified')] }));
    expect(await screen.findByTestId('backups-last-status')).toHaveTextContent('tylko dysk');
    expect(within(screen.getByTestId('backups-row')).getByTestId('backups-status')).toHaveTextContent('tylko dysk');
    expect(screen.getByTestId('admin-screen-backups')).not.toHaveTextContent('częściowa');
  });

  it('a copy that failed on the disk is an error even when the off-device copy is not connected (it is not "tylko dysk")', async () => {
    renderBackups(panel({ storage: { external_disk: 'error', offsite: 'not_configured' }, backups: [copy('aaaa1111', 3, 'error', 'unverified')] }));
    expect(await screen.findByTestId('backups-last-status')).toHaveTextContent('błąd');
    expect(within(screen.getByTestId('backups-row')).getByTestId('backups-status')).toHaveTextContent('błąd');
  });

  it('an old copy outside the off-device retention (no off-device target) is "OK", with a dash in that cell', async () => {
    renderBackups(panel({ backups: [copy('aaaa1111', 3, 'ok', null)] }));
    const row = await screen.findByTestId('backups-row');
    expect(within(row).getByTestId('backups-status')).toHaveTextContent('OK');
    expect(within(row).queryByTestId('backups-target-offsite')).not.toBeInTheDocument();
  });

  it('in English: "disk only" and "not connected"', async () => {
    await setupI18n('en');
    renderBackups(panel({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      backups: [copy('aaaa1111', 3, 'ok', 'unverified')],
    }));
    expect(await screen.findByTestId('backups-last-status')).toHaveTextContent('disk only');
    const row = screen.getByTestId('backups-row');
    expect(within(row).getByTestId('backups-status')).toHaveTextContent('disk only');
    expect(within(row).getByTestId('backups-target-offsite')).toHaveTextContent('not connected');
    expect(screen.getByTestId('backups-storage')).toHaveTextContent(/Off-device copy.*not connected/);
  });

  it('the name of the store in the cell and the tile comes from the manifest ("Google Drive" for an older container that sends only the legacy label)', async () => {
    renderBackups(panel({
      storage: { external_disk: 'ok', offsite: 'not_configured' },
      offsite: offsite({ label: 'Google Drive', snapshots: null, last_attempt_utc: null, last_duration_s: null }),
      backups: [copy('aaaa1111', 3, 'ok', 'unverified')],
    }));
    expect(await screen.findByTestId('backups-storage')).toHaveTextContent(/Google Drive.*niepołączony/);
    expect(screen.getByRole('columnheader', { name: 'Google Drive' })).toBeInTheDocument();
  });
});

describe('admin console – Kopie zapasowe: the Polish word is "odtworzenia"', () => {
  it('the page, the failure reasons and the set-up steps never say "odtwarzania" (the runbook file name is the only "ODTWARZANIE")', async () => {
    renderBackups(panel({
      last_restore_test: restoreTest({ ok: false, outcome: 'failed', failure_class: 'restore_error' }),
      disasterRecovery: { ready: false, missing: [{ code: 'restore_test_failed', message: 'x' }] },
    }));
    const cause = await screen.findByTestId('backups-restore-cause');
    expect(cause).toHaveTextContent('przyczyna: błąd odtworzenia plików');
    expect(screen.getByTestId('admin-screen-backups').textContent!.replace('RUNBOOK-ODTWARZANIE.md', '')).not.toMatch(/odtwarzani/i);
  });

  it('the set-up steps of a panel that is not connected say "test odtworzenia"', async () => {
    renderApp('/admin/backups', makeApi((db) => {
      seedAdmin(db);
      db.hostBackups = null;
    }));
    const off = await screen.findByTestId('backups-off');
    expect(off).toHaveTextContent('test odtworzenia się nie udał');
    expect(off.textContent).not.toMatch(/odtwarzani/i);
  });
});

describe('admin console – a failed APK build shows what went wrong', () => {
  it('opens the details: code, reference, technical reason, the build.log tail and a copyable report', async () => {
    const user = userEvent.setup();
    const api = makeApi((db) => seedAdmin(db));
    renderApp('/admin/builds', api);
    const err = await screen.findByTestId('admin-build-error');
    await user.click(err);
    const d = await screen.findByTestId('admin-build-detail');
    expect(d).toHaveTextContent('aaps_build_failed');
    expect(d).toHaveTextContent('E-7F3A21');
    expect(d).toHaveTextContent('host exit 1');
    expect(within(d).getByTestId('admin-build-tail')).toHaveTextContent('Unresolved reference: foo');
    const write = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    await user.click(within(d).getByTestId('admin-build-copy'));
    await waitFor(() => expect(write).toHaveBeenCalled());
    expect(write.mock.calls[0]![0]).toMatch(/kod: aaps_build_failed · ref: E-7F3A21[\s\S]*BUILD FAILED/);
  });
});
