import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seedAdmin } from '@/api/mock/seed';
import type { HostBackupOffsiteDto, HostBackupPanelDto } from '@/api/types';
import { config } from '@/config';
import { CODES, iso, offsite, panel, part, restoreTest } from '@/test/hostBackupPanel';
import { makeApi, renderApp, setupI18n } from '@/test/render';
import { BackupReadiness } from './BackupReadiness';
import { backupReadinessText, DRILL_FAILURE_CLASSES, GAP_CODES, OFFSITE_FAILURE_CLASSES } from './backupReadinessText';

/* System › Kopie zapasowe › "Gotowość odtworzenia": the card shows `components` and `disasterRecovery` of GET /v1/admin/backups (it decides nothing itself) */

/** the date the way the card writes it, formatted here in the same time zone, so the test does not depend on TZ; whitespace is collapsed as the DOM matchers do */
const fmt = (lang: string, at: string) => new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(Date.parse(at)).replace(/\s+/g, ' ');

/** the configuration lost a key, the off-device copy is 30 h old, the restore test never ran: the API's English messages are deliberately different from the card's copy */
function notReady(): HostBackupPanelDto {
  return panel({
    components: [
      part('postgres'), part('mongo'),
      part('config', 'error', 27, 'w .env brakuje: ENCRYPTION_KEY'),
      part('local_disk'),
      part('offsite', 'ok', 30),
      part('restore_test', 'never_run', null),
    ],
    disasterRecovery: {
      ready: false,
      missing: [
        { code: 'config_failed', message: 'English API message about the configuration' },
        { code: 'offsite_stale', message: 'English API message about the offsite copy' },
        { code: 'restore_test_never_run', message: 'English API message about the restore test' },
      ],
    },
  });
}

describe('BackupReadiness – ready', () => {
  it('says ready in Polish, lists the six elements in the order of the contract and shows the last backup and each last OK', () => {
    render(<BackupReadiness d={panel()} lang="pl" />);
    const card = screen.getByTestId('backups-readiness');
    expect(card).toHaveAttribute('data-ready', 'true');
    expect(screen.getByTestId('backups-readiness-verdict')).toHaveTextContent('Gotowe do odtworzenia');
    expect(screen.getByTestId('backups-readiness-last')).toHaveTextContent(`Ostatnia kopia: ${fmt('pl', iso(3))}`);
    expect(screen.getByTestId('backups-readiness-ok')).toBeInTheDocument();
    expect(screen.queryByTestId('backups-readiness-gaps')).not.toBeInTheDocument();
    const rows = within(screen.getByTestId('backups-readiness-elements')).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(CODES.map((c) => `backups-component-${c}`));
    for (const code of CODES) {
      const row = screen.getByTestId(`backups-component-${code}`);
      expect(row).toHaveAttribute('data-status', 'ok');
      expect(within(row).getByTestId(`backups-component-${code}-status`)).toHaveTextContent('OK');
      expect(row).toHaveTextContent(`ostatnio OK: ${fmt('pl', iso(3))}`);
    }
    expect(screen.getByTestId('backups-component-config')).toHaveTextContent('Konfiguracja, stos i vault');
    expect(screen.getByTestId('backups-component-postgres')).toHaveTextContent('Baza danych (Postgres)');
  });

  it('does not echo the detail of an element that is ok (it is the script’s own wording, not the card’s)', () => {
    render(<BackupReadiness d={panel()} lang="pl" />);
    expect(screen.queryByTestId('backups-component-config-detail')).not.toBeInTheDocument();
    expect(screen.getByTestId('backups-readiness')).not.toHaveTextContent('katalog stosu w snapshotcie');
  });
});

describe('BackupReadiness – not ready', () => {
  it('names what is missing in Polish (not the API’s English text) and marks the failing, the stale and the never-run element', () => {
    render(<BackupReadiness d={notReady()} lang="pl" />);
    expect(screen.getByTestId('backups-readiness')).toHaveAttribute('data-ready', 'false');
    expect(screen.getByTestId('backups-readiness-verdict')).toHaveTextContent('Niegotowe do odtworzenia');
    expect(screen.queryByTestId('backups-readiness-ok')).not.toBeInTheDocument();

    const gaps = screen.getAllByTestId('backups-readiness-gap');
    expect(gaps).toHaveLength(3);
    expect(gaps[0]).toHaveTextContent('Konfiguracja w kopii jest niekompletna');
    expect(gaps[1]).toHaveTextContent('Kopia poza urządzeniem jest starsza niż 26 h.');
    expect(gaps[2]).toHaveTextContent('Test odtworzenia jeszcze się nie odbył.');
    expect(screen.getByTestId('backups-readiness-gaps')).not.toHaveTextContent('English API message');
    expect(screen.getByTestId('backups-readiness-gaps')).toHaveTextContent('Czego brakuje');

    const cfgRow = screen.getByTestId('backups-component-config');
    expect(cfgRow).toHaveAttribute('data-status', 'error');
    expect(within(cfgRow).getByTestId('backups-component-config-status')).toHaveTextContent('Błąd');
    expect(within(cfgRow).getByTestId('backups-component-config-detail')).toHaveTextContent('W .env brakuje: ENCRYPTION_KEY');

    const drive = screen.getByTestId('backups-component-offsite');
    expect(drive).toHaveAttribute('data-status', 'stale');
    expect(within(drive).getByTestId('backups-component-offsite-status')).toHaveTextContent('Nieaktualne');
    expect(drive).toHaveTextContent(`ostatnio OK: ${fmt('pl', iso(30))}`);

    const restore = screen.getByTestId('backups-component-restore_test');
    expect(restore).toHaveAttribute('data-status', 'never_run');
    expect(within(restore).getByTestId('backups-component-restore_test-status')).toHaveTextContent('Jeszcze nie było');
    expect(restore).toHaveTextContent('brak udanego przebiegu');

    for (const code of ['postgres', 'mongo', 'local_disk'] as const) expect(screen.getByTestId(`backups-component-${code}`)).toHaveAttribute('data-status', 'ok');
  });

  it.each([
    ['en', 'Not ready to restore', 'What is missing', 'The off-device copy is older than 26 hours.', 'Stale', 'Not run yet', 'Niegotowe'],
    ['de', 'Nicht bereit zur Wiederherstellung', 'Was fehlt', 'Die Kopie außerhalb des Geräts ist älter als 26 Stunden.', 'Veraltet', 'Noch nie gelaufen', 'Niegotowe'],
  ])('%s: the same panel is worded in that language', (lang, verdict, missingH, staleGap, stale, never, polish) => {
    render(<BackupReadiness d={notReady()} lang={lang} />);
    const card = screen.getByTestId('backups-readiness');
    expect(screen.getByTestId('backups-readiness-verdict')).toHaveTextContent(verdict);
    expect(screen.getByTestId('backups-readiness-gaps')).toHaveTextContent(missingH);
    expect(card).toHaveTextContent(staleGap);
    expect(screen.getByTestId('backups-component-offsite-status')).toHaveTextContent(stale);
    expect(screen.getByTestId('backups-component-restore_test-status')).toHaveTextContent(never);
    expect(card).not.toHaveTextContent(polish);
    expect(card).not.toHaveTextContent('English API message');
    expect(screen.getByTestId('backups-component-offsite')).toHaveTextContent(fmt(lang, iso(30)));
  });

  it.each([
    ['pl', 'W .env brakuje: ENCRYPTION_KEY, POSTGRES_PASSWORD'],
    ['en', 'Missing in .env: ENCRYPTION_KEY, POSTGRES_PASSWORD'],
    ['de', 'In der .env fehlt: ENCRYPTION_KEY, POSTGRES_PASSWORD'],
  ])('%s: the script’s "w .env brakuje: KEY KEY" is worded in the card’s language, and only the key names are shown', (lang, expected) => {
    const d = panel({ components: CODES.map((c) => c === 'config' ? part('config', 'error', null, 'w .env brakuje: ENCRYPTION_KEY POSTGRES_PASSWORD') : part(c)) });
    render(<BackupReadiness d={d} lang={lang} />);
    expect(screen.getByTestId('backups-component-config-detail')).toHaveTextContent(expected);
    expect(screen.getByTestId('backups-component-config-detail')).not.toHaveTextContent('w .env brakuje');
  });

  it('any other detail of a failing element stays exactly as the server sent it', () => {
    const d = panel({ components: CODES.map((c) => c === 'mongo' ? part('mongo', 'error', null, 'mongodump nieudany dla ns_alpha') : part(c)) });
    render(<BackupReadiness d={d} lang="de" />);
    expect(screen.getByTestId('backups-component-mongo-detail')).toHaveTextContent('mongodump nieudany dla ns_alpha');
  });

  it('a gap code the front does not know yet shows the server’s English message instead of a blank line', () => {
    const d = panel({ disasterRecovery: { ready: false, missing: [{ code: 'future_gap_code', message: 'Something new stops a restore' }] } });
    render(<BackupReadiness d={d} lang="pl" />);
    expect(screen.getByTestId('backups-readiness-gap')).toHaveTextContent('Something new stops a restore');
  });

  it('not ready with no reasons says the server gave none', () => {
    render(<BackupReadiness d={panel({ disasterRecovery: { ready: false, missing: [] } })} lang="pl" />);
    expect(screen.getByTestId('backups-readiness-verdict')).toHaveTextContent('Niegotowe do odtworzenia');
    expect(screen.getByTestId('backups-readiness-gaps')).toHaveTextContent('Serwer nie podał powodu.');
  });

  it('the off-device copy that is not connected reads as not connected, and an element the response omits reads as no data', () => {
    const d = panel({
      components: [part('postgres'), part('config'), part('local_disk'), part('offsite', 'disabled', null), part('restore_test')],
      disasterRecovery: { ready: false, missing: [{ code: 'offsite_not_configured', message: 'x' }] },
    });
    render(<BackupReadiness d={d} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite-status')).toHaveTextContent('Niepołączona');
    expect(screen.getByTestId('backups-readiness-gap')).toHaveTextContent('Kopia poza urządzeniem nie jest jeszcze połączona. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.');
    expect(screen.getByTestId('backups-readiness-gap')).not.toHaveTextContent(/rclone\.conf|\bNAS\b/);
    expect(screen.getByTestId('backups-component-mongo')).toHaveAttribute('data-status', 'unknown');
    expect(screen.getByTestId('backups-component-mongo-status')).toHaveTextContent('Brak danych');
  });

  it('no backup yet: the last backup reads "jeszcze nie było"', () => {
    render(<BackupReadiness d={panel({ backups: [] })} lang="pl" />);
    expect(screen.getByTestId('backups-readiness-last')).toHaveTextContent('Ostatnia kopia: jeszcze nie było');
  });
});

describe('BackupReadiness – a server older than the fields', () => {
  it('renders nothing when the response has neither components nor disasterRecovery', () => {
    const { components: _c, disasterRecovery: _d, ...legacy } = panel();
    const { container } = render(<BackupReadiness d={legacy as unknown as HostBackupPanelDto} lang="pl" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('BackupReadiness – the off-device copy row', () => {
  const withOffsite = (o: HostBackupOffsiteDto | null, over: Partial<HostBackupPanelDto> = {}) => panel({ offsite: o, ...over });
  /** a panel whose off-device copy failed, with the failure class the script wrote */
  const failed = (failureClass: string | null, detail: string | null = 'English detail written by the script') => withOffsite(
    offsite({ failure_class: failureClass }),
    {
      components: CODES.map((c) => (c === 'offsite' ? part('offsite', 'error', 30, detail) : part(c))),
      disasterRecovery: { ready: false, missing: [{ code: 'offsite_failed', message: 'x' }] },
    },
  );

  it('names the store from the manifest next to the element, and only the element when the manifest has no label', () => {
    const { unmount } = render(<BackupReadiness d={withOffsite(offsite({ label: 'Test Store' }))} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite')).toHaveTextContent('Kopia poza urządzeniem (Test Store)');
    unmount();
    render(<BackupReadiness d={withOffsite(offsite({ label: null }))} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite')).toHaveTextContent(/Kopia poza urządzeniem(?! \()/);
  });

  it('a server that sends no offsite object (older container) shows the plain element', () => {
    render(<BackupReadiness d={panel()} lang="pl" />);
    const row = screen.getByTestId('backups-component-offsite');
    expect(row).toHaveTextContent('Kopia poza urządzeniem');
    expect(row).not.toHaveTextContent('(');
    expect(screen.queryByTestId('backups-component-offsite-meta')).not.toBeInTheDocument();
  });

  it.each([
    ['pl', 'Zajęte 4,1 GB z 15 GB (27%)'],
    ['en', 'Used 4.1 GB of 15 GB (27%)'],
    ['de', 'Belegt 4,1 GB von 15 GB (27%)'],
  ])('%s: the quota line says how much of the store is used (total minus free) and the number of snapshots', (lang, expected) => {
    render(<BackupReadiness d={withOffsite(offsite({ quota_used_bytes: 4_400_000_000, quota_total_bytes: 16_106_127_360, snapshots: 31 }))} lang={lang} />);
    expect(screen.getByTestId('backups-component-offsite-quota')).toHaveTextContent(expected);
    expect(screen.getByTestId('backups-component-offsite-quota')).toHaveAttribute('data-level', 'ok');
    expect(screen.getByTestId('backups-component-offsite-meta')).toHaveTextContent('31');
  });

  it.each([
    [50, 'ok'],
    [79, 'ok'],
    [80, 'warning'],
    [81, 'warning'],
    [94, 'warning'],
    [95, 'critical'],
    [100, 'critical'],
  ])('the quota line at %i%% is %s (amber from 80%%, red from 95%%, the API’s thresholds)', (pctUsed, level) => {
    render(<BackupReadiness d={withOffsite(offsite({ quota_used_bytes: pctUsed * 1_000_000, quota_total_bytes: 100_000_000 }))} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite-quota')).toHaveAttribute('data-level', level);
    expect(screen.getByTestId('backups-component-offsite-quota')).toHaveTextContent(`(${pctUsed}%)`);
  });

  it('no total (the script could not read the quota) means no quota line, and the snapshots still show', () => {
    render(<BackupReadiness d={withOffsite(offsite({ quota_used_bytes: 1000, quota_total_bytes: null, snapshots: 9 }))} lang="pl" />);
    expect(screen.queryByTestId('backups-component-offsite-quota')).not.toBeInTheDocument();
    expect(screen.getByTestId('backups-component-offsite-meta')).toHaveTextContent('Migawek w magazynie: 9');
  });

  it.each([
    ['pl', 'auth_expired', 'Token dostępu do magazynu wygasł albo został cofnięty'],
    ['en', 'auth_expired', 'The access token for the store expired or was revoked'],
    ['de', 'auth_expired', 'Das Zugriffstoken für den Speicher ist abgelaufen oder wurde widerrufen'],
    ['pl', 'quota_exceeded', 'W magazynie nie ma już miejsca'],
    ['pl', 'network', 'Brak połączenia z magazynem'],
  ])('%s: a failed copy with the class %s is explained in the card’s language, not by the script’s English detail', (lang, cls, expected) => {
    render(<BackupReadiness d={failed(cls)} lang={lang} />);
    expect(screen.getByTestId('backups-component-offsite-failure')).toHaveTextContent(expected);
    expect(screen.queryByTestId('backups-component-offsite-detail')).not.toBeInTheDocument();
    expect(screen.getByTestId('backups-component-offsite')).not.toHaveTextContent('English detail written by the script');
  });

  it('a failure class the card has no words for yet is shown by its code (never blank)', () => {
    render(<BackupReadiness d={failed('future_class_9')} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite-failure')).toHaveTextContent('kod: future_class_9');
  });

  it.each([
    ['pl', ['zniknął z magazynu', 'niczego nie zapisał', 'kosza Drive', 'zezwól na nowe repozytorium', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md', 'sekcja 6', '§13']],
    ['en', ['gone from the store', 'wrote nothing', 'Drive trash', 'allow a new repository on purpose', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md', 'section 6', 'section 13']],
    ['de', ['aus dem Speicher verschwunden', 'nichts geschrieben', 'Drive-Papierkorb', 'neues Repository bewusst erlauben', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md', 'Abschnitt 6', 'Abschnitt 13']],
  ])('%s: a lost repository (repo_missing) has a text of its own: the Drive trash, the guide and the runbook, not the bare code', (lang, parts) => {
    expect(OFFSITE_FAILURE_CLASSES as readonly string[]).toContain('repo_missing');
    render(<BackupReadiness d={failed('repo_missing')} lang={lang} />);
    const row = screen.getByTestId('backups-component-offsite-failure');
    for (const piece of parts) expect(row).toHaveTextContent(piece);
    expect(row).not.toHaveTextContent('repo_missing');
    expect(row).not.toHaveTextContent(/kod:|code:|Code:/);
  });

  it('policy_eval_failed is gone from the classes (the container no longer writes it); an old one is tolerated and shown by its code', () => {
    expect(OFFSITE_FAILURE_CLASSES as readonly string[]).not.toContain('policy_eval_failed');
    for (const lang of ['pl', 'en', 'de']) expect(Object.keys(backupReadinessText(lang).failure)).not.toContain('policy_eval_failed');
    render(<BackupReadiness d={failed('policy_eval_failed')} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite-failure')).toHaveTextContent('kod: policy_eval_failed');
  });

  /** the login of the off-device store expired: the failure class under the row and the gap in the list of what is missing */
  const expired = () => withOffsite(
    offsite({ failure_class: 'auth_expired' }),
    {
      components: CODES.map((c) => (c === 'offsite' ? part('offsite', 'error', 30, 'English detail written by the script') : part(c))),
      disasterRecovery: { ready: false, missing: [{ code: 'offsite_auth_expired', message: 'x' }] },
    },
  );

  it.each([
    ['pl', ['wygasł albo został cofnięty', 'w trybie Testing', 'co 7 dni', '„Publish app”', 'rclone authorize', 'token =', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md']],
    ['en', ['expired or was revoked', 'is in Testing', 'every 7 days', '“Publish app”', 'rclone authorize', 'token =', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md']],
    ['de', ['abgelaufen oder wurde widerrufen', 'im Status „Testing“', 'alle 7 Tage', '„Publish app“', 'rclone authorize', 'token =', 'backend/docs/OFFSITE-GOOGLE-DRIVE.md']],
  ])('%s: an expired login says the token dies every 7 days while the OAuth project is in Testing, and what to do (failure class and gap alike)', (lang, parts) => {
    render(<BackupReadiness d={expired()} lang={lang} />);
    for (const where of [screen.getByTestId('backups-component-offsite-failure'), screen.getByTestId('backups-readiness-gap')]) {
      for (const piece of parts) expect(where).toHaveTextContent(piece);
    }
  });

  /** the off-device copy is not connected: the container reports the element as disabled, with an English detail of its own */
  const notConnected = (o: HostBackupOffsiteDto | null) => withOffsite(o, {
    components: CODES.map((c) => (c === 'offsite' ? part('offsite', 'disabled', null, 'rclone.conf missing') : part(c))),
    disasterRecovery: { ready: false, missing: [{ code: 'offsite_not_configured', message: 'Offsite copy is not configured.' }] },
  });

  it.each([
    ['pl', 'Test Store nie jest jeszcze połączony. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'Kopia poza urządzeniem nie jest jeszcze połączona. Instrukcja: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'Niepołączona'],
    ['en', 'Test Store is not connected yet. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'The off-device copy is not connected yet. Guide: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'Not connected'],
    ['de', 'Test Store ist noch nicht verbunden. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'Die Kopie außerhalb des Geräts ist noch nicht verbunden. Anleitung: backend/docs/OFFSITE-GOOGLE-DRIVE.md.', 'Nicht verbunden'],
  ])('%s: a copy that is not connected says "{store} is not connected yet" with the guide; with no label the sentence names the copy; no rclone.conf, no NAS', (lang, named, unnamed, pill) => {
    const { unmount } = render(<BackupReadiness d={notConnected(offsite({ label: 'Test Store' }))} lang={lang} />);
    expect(screen.getByTestId('backups-readiness-gap')).toHaveTextContent(named);
    expect(within(screen.getByTestId('backups-component-offsite')).getByTestId('backups-component-offsite-status')).toHaveTextContent(pill);
    // the script's own English detail is not echoed: the pill and the gap already say it
    expect(screen.queryByTestId('backups-component-offsite-detail')).not.toBeInTheDocument();
    expect(screen.getByTestId('backups-readiness')).not.toHaveTextContent(/rclone\.conf|\bNAS\b/);
    unmount();
    render(<BackupReadiness d={notConnected(null)} lang={lang} />);
    expect(screen.getByTestId('backups-readiness-gap')).toHaveTextContent(unnamed);
    expect(screen.getByTestId('backups-readiness')).not.toHaveTextContent(/rclone\.conf|\bNAS\b/);
  });

  it('the detail of an off-device copy that is not disabled (never run, unknown) is still shown', () => {
    const d = withOffsite(offsite(), { components: CODES.map((c) => (c === 'offsite' ? part('offsite', 'never_run', null, 'English detail written by the script') : part(c))) });
    render(<BackupReadiness d={d} lang="pl" />);
    expect(screen.getByTestId('backups-component-offsite-detail')).toHaveTextContent('English detail written by the script');
  });

  it('a failed copy with no class keeps the script’s detail; a copy that is ok shows no failure text even if a class is left in the manifest', () => {
    const { unmount } = render(<BackupReadiness d={failed(null)} lang="pl" />);
    expect(screen.queryByTestId('backups-component-offsite-failure')).not.toBeInTheDocument();
    expect(screen.getByTestId('backups-component-offsite-detail')).toHaveTextContent('English detail written by the script');
    unmount();
    render(<BackupReadiness d={withOffsite(offsite({ failure_class: 'network' }))} lang="pl" />);
    expect(screen.queryByTestId('backups-component-offsite-failure')).not.toBeInTheDocument();
  });

  it.each([
    ['pl', 'Inne źródło', 'nie czytał z kopii poza urządzeniem'],
    ['en', 'Other source', 'did not read from the off-device copy'],
    ['de', 'Andere Quelle', 'nicht von der Kopie außerhalb des Geräts gelesen'],
  ])('%s: a restore test that is ok but did not read from the off-device copy is marked as another source, not as a pass', (lang, pill, gap) => {
    const d = panel({
      last_restore_test: restoreTest({ source: 'local' }),
      disasterRecovery: { ready: false, missing: [{ code: 'restore_test_not_offsite', message: 'x' }] },
    });
    render(<BackupReadiness d={d} lang={lang} />);
    const row = screen.getByTestId('backups-component-restore_test');
    expect(row).toHaveAttribute('data-status', 'not_offsite');
    expect(within(row).getByTestId('backups-component-restore_test-status')).toHaveTextContent(pill);
    expect(screen.getByTestId('backups-readiness-gap')).toHaveTextContent(gap);
  });

  it('the new gap codes are worded in all three languages', () => {
    for (const lang of ['pl', 'en', 'de']) {
      const S = backupReadinessText(lang);
      for (const code of ['offsite_auth_expired', 'offsite_quota', 'restore_test_not_offsite'] as const) expect(S.gaps[code].trim()).not.toBe('');
    }
  });
});

describe('backupReadinessText – no store and no device is written into the copy', () => {
  it.each(['pl', 'en', 'de'])('%s: no NAS, no Google Drive, no rclone.conf (the store is named by the manifest’s label)', (lang) => {
    expect(JSON.stringify(backupReadinessText(lang))).not.toMatch(/\bNAS\b|google drive|rclone\.conf/i);
  });

  it('PL: "odtworzenia" everywhere in the card’s copy (the runbook file name is the only "ODTWARZANIE")', () => {
    expect(JSON.stringify(backupReadinessText('pl')).replace(/RUNBOOK-ODTWARZANIE\.md/g, '')).not.toMatch(/odtwarzani/i);
    expect(backupReadinessText('pl').drillClass.restore_error).toBe('błąd odtworzenia plików');
    expect(backupReadinessText('pl').drillClass.pg_restore_error).toBe('błąd odtworzenia bazy Postgres');
    expect(backupReadinessText('pl').drillClass.mongo_restore_error).toBe('błąd odtworzenia bazy Mongo');
  });

  it.each(['pl', 'en', 'de'])('%s: every failure class of the off-device copy and of a restore drill has a non-empty text, and nothing else is there', (lang) => {
    const S = backupReadinessText(lang);
    expect(Object.keys(S.failure).sort()).toEqual([...OFFSITE_FAILURE_CLASSES].sort());
    expect(Object.keys(S.drillClass).sort()).toEqual([...DRILL_FAILURE_CLASSES].sort());
    for (const t of [...Object.values(S.failure), ...Object.values(S.drillClass), S.failureOther, S.drillClassOther, S.quota, S.snapshots, S.offsiteOff, S.offsiteNotConnected]) expect(t.trim()).not.toBe('');
    expect(S.offsiteNotConnected).toContain('{label}');
    expect(S.failureOther).toContain('{code}');
    expect(S.drillClassOther).toContain('{code}');
    expect(S.quota).toContain('{used}');
    expect(S.quota).toContain('{total}');
    expect(S.quota).toContain('{pct}');
  });
});

describe('BackupReadiness – the brand', () => {
  const original = config.brand;
  afterEach(() => {
    (config as { brand: string }).brand = original;
  });

  it.each(['pl', 'en', 'de'])('%s: the product name is config.brand, never a name written in the copy', (lang) => {
    (config as { brand: string }).brand = 'Acme Care';
    render(<BackupReadiness d={panel()} lang={lang} />);
    const card = screen.getByTestId('backups-readiness');
    expect(card).toHaveTextContent('Acme Care');
    expect(card).not.toHaveTextContent('GlucareHub');
    expect(card).not.toHaveTextContent('{brand}');
  });

  it.each(['pl', 'en', 'de'])('%s: the copy module names no product at all (only the {brand} placeholder)', (lang) => {
    expect(JSON.stringify(backupReadinessText(lang))).not.toMatch(/glucohost|glucarehub/i);
  });
});

describe('backupReadinessText – the contract', () => {
  /** openapi HostBackupDisasterGap.code, copied from backend/openapi.yaml */
  const CONTRACT = [
    'postgres_failed', 'postgres_never_run', 'postgres_unknown', 'postgres_disabled',
    'mongo_failed', 'mongo_never_run', 'mongo_unknown', 'mongo_disabled',
    'config_failed', 'config_never_run', 'config_unknown', 'config_disabled',
    'offsite_not_configured', 'offsite_never_run', 'offsite_failed', 'offsite_unknown', 'offsite_stale', 'offsite_auth_expired', 'offsite_quota',
    'restore_test_never_run', 'restore_test_failed', 'restore_test_unknown', 'restore_test_disabled', 'restore_test_stale', 'restore_test_not_offsite',
  ];

  it('GAP_CODES is the contract’s list of gap codes, without duplicates', () => {
    expect([...GAP_CODES].sort()).toEqual([...CONTRACT].sort());
    expect(new Set(GAP_CODES).size).toBe(GAP_CODES.length);
  });

  it.each(['pl', 'en', 'de'])('%s: every gap code and every element has a non-empty text, and nothing else is there', (lang) => {
    const S = backupReadinessText(lang);
    expect(Object.keys(S.gaps).sort()).toEqual([...CONTRACT].sort());
    expect(Object.keys(S.components).sort()).toEqual([...CODES].sort());
    for (const t of [...Object.values(S.gaps), ...Object.values(S.status), ...Object.values(S.components).flatMap((c) => [c.name, c.covers])]) expect(t.trim()).not.toBe('');
    expect(S.missingKeys).toContain('{keys}');
    expect(S.sub).toContain('{brand}');
  });

  it('the three languages are really three: the verdict differs between them', () => {
    const verdicts = ['pl', 'en', 'de'].map((l) => backupReadinessText(l).ready);
    expect(new Set(verdicts).size).toBe(3);
  });
});

describe('admin console – Kopie zapasowe: the card on the page', () => {
  beforeEach(async () => {
    await setupI18n('pl');
  });

  it('shows the card from the API response (the demo data is ready)', async () => {
    renderApp('/admin/backups', makeApi((db) => seedAdmin(db)));
    const card = await screen.findByTestId('backups-readiness');
    expect(card).toHaveAttribute('data-ready', 'true');
    expect(within(card).getByTestId('backups-readiness-verdict')).toHaveTextContent('Gotowe do odtworzenia');
    expect(within(card).getAllByRole('listitem')).toHaveLength(6);
    expect(card).toHaveTextContent(config.brand);
  });

  it('shows what is missing when the API says the environment cannot be restored yet', async () => {
    renderApp('/admin/backups', makeApi((db) => {
      seedAdmin(db);
      db.hostBackups = notReady();
    }));
    const card = await screen.findByTestId('backups-readiness');
    expect(card).toHaveAttribute('data-ready', 'false');
    expect(within(card).getByTestId('backups-readiness-verdict')).toHaveTextContent('Niegotowe do odtworzenia');
    expect(within(card).getAllByTestId('backups-readiness-gap')).toHaveLength(3);
    expect(within(card).getByTestId('backups-component-config-detail')).toHaveTextContent('ENCRYPTION_KEY');
  });

  it('speaks the language of the console', async () => {
    await setupI18n('de');
    renderApp('/admin/backups', makeApi((db) => {
      seedAdmin(db);
      db.hostBackups = notReady();
    }));
    const card = await screen.findByTestId('backups-readiness');
    expect(within(card).getByTestId('backups-readiness-verdict')).toHaveTextContent('Nicht bereit zur Wiederherstellung');
  });

  it('a stored demo database from before the fields keeps the page working, just without the card', async () => {
    const { components: _c, disasterRecovery: _d, ...legacy } = panel();
    renderApp('/admin/backups', makeApi((db) => {
      seedAdmin(db);
      db.hostBackups = legacy as unknown as HostBackupPanelDto;
    }));
    expect(await screen.findByTestId('backups-fresh')).toBeInTheDocument();
    expect(screen.queryByTestId('backups-readiness')).not.toBeInTheDocument();
  });
});
