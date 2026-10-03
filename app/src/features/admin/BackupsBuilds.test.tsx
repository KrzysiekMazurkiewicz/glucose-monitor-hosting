import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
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
    expect(screen.getByTestId('backups-restore')).toHaveTextContent('Udany');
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
