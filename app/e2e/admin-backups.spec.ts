import { expect, test, type Page } from '@playwright/test';
import { noHorizontalOverflow } from './helpers';

/**
 * System › Kopie zapasowe at a phone width (400 px): the four header tiles stay in view, nothing makes the page scroll sideways
 * (the table of copies scrolls inside its own region, by design), in the states with the longest texts: no off-device copy connected,
 * and an expired login with a full store and a store label as long as the API allows (60 characters).
 */

const HOUR = 3_600_000;
const iso = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const NO_TEST = {
  at: null, ok: null, detail: null, outcome: null, failure_class: null, duration_s: null, snapshot: null, instance_ref: null,
  source: null, password_source: null, started_utc: null, finished_utc: null, last_attempt: null,
};
const part = (code: string, status = 'ok', lastOkHoursAgo: number | null = 3, detail: string | null = null) => ({ code, status, last_ok_utc: lastOkHoursAgo === null ? null : iso(lastOkHoursAgo), detail });
const target = (name: string, status: string) => ({ name, status, error: null });
const copy = (id: string, hoursAgo: number, status: string, offsite: string | null) => ({
  id, created_at: iso(hoursAgo), kind: 'daily', size_bytes: 180_000_000, sha256: id.slice(0, 1).repeat(64), status, error: null,
  targets: [target('external_disk', 'ok'), ...(offsite ? [target('offsite', offsite)] : [])],
});
const NULL_OFFSITE = {
  snapshots: null, last_attempt_utc: null, last_duration_s: null, quota_used_bytes: null, quota_total_bytes: null, quota_trashed_bytes: null,
  repo_bytes: null, failure_class: null, retention: null,
};
const PANEL = {
  configured: true, updated_at: iso(3), stale: false, last_restore_test: NO_TEST, pending_requests: [], last_run: null, last_request: null,
  alerts: [],
};

/** the disk holds the copies and no off-device copy is connected: the status says "tylko dysk", the restore test waits for the connection */
const DISK_ONLY = {
  ...PANEL,
  backups: [copy('aaaa1111', 3, 'ok', 'unverified'), copy('bbbb2222', 27, 'ok', 'unverified')],
  storage: { external_disk: 'ok', offsite: 'not_configured' },
  components: [part('postgres'), part('mongo'), part('config'), part('local_disk'), part('offsite', 'disabled', null, 'rclone.conf missing'), part('restore_test', 'never_run', null)],
  disasterRecovery: { ready: false, missing: [{ code: 'offsite_not_configured', message: 'x' }, { code: 'restore_test_never_run', message: 'x' }] },
  offsite: { kind: 'rclone', label: 'Google Drive', ...NULL_OFFSITE },
};

/** the longest copy: a stale manifest, an expired login (the long 7-day text twice), a 96% full store with a 60-character label, a failed restore test */
const LONGEST = {
  ...PANEL,
  stale: true,
  last_restore_test: { ...NO_TEST, at: iso(200), ok: false, outcome: 'failed', failure_class: 'count_mismatch', source: 'offsite', finished_utc: iso(200) },
  backups: [copy('aaaa1111', 30, 'partial', 'error'), copy('bbbb2222', 54, 'partial', 'missing'), copy('cccc3333', 78, 'ok', 'ok')],
  storage: { external_disk: 'ok', offsite: 'error' },
  components: [part('postgres'), part('mongo'), part('config'), part('local_disk'), part('offsite', 'error', 30, 'x'), part('restore_test', 'error', 200)],
  disasterRecovery: { ready: false, missing: [{ code: 'offsite_auth_expired', message: 'x' }, { code: 'restore_test_failed', message: 'x' }] },
  offsite: {
    kind: 'rclone', label: 'Backup store with a label that is as long as the API allows!', ...NULL_OFFSITE, snapshots: 31,
    quota_used_bytes: 4_800_000_000_000, quota_total_bytes: 5_000_000_000_000, failure_class: 'auth_expired',
  },
  alerts: [],
};

async function open(page: Page, lang: 'pl' | 'en', width: number, panel?: unknown) {
  await page.addInitScript((code) => window.localStorage.setItem('gh-lang', code), lang);
  await page.setViewportSize({ width, height: 900 });
  await page.goto('/admin/backups?mock=admin');
  await expect(page.getByTestId('backups-last')).toBeVisible();
  if (panel) {
    // the mock database lives in sessionStorage: put the panel there and look again (the `mock` parameter is gone from the address by now)
    await page.evaluate((p) => {
      const db = JSON.parse(window.sessionStorage.getItem('gh-mock-db-v3') ?? '{}');
      db.hostBackups = p;
      window.sessionStorage.setItem('gh-mock-db-v3', JSON.stringify(db));
    }, panel);
    await page.reload();
    await expect(page.getByTestId('backups-last')).toBeVisible();
  }
  await page.evaluate(() => document.fonts.ready);
}

/** the four tiles of the header and every element that is not inside the table's own scroll region sit inside the viewport */
async function expectFitsTheViewport(page: Page, width: number) {
  for (const id of ['backups-last', 'backups-fresh', 'backups-restore', 'backups-storage']) {
    const box = await page.getByTestId(id).boundingBox();
    expect(box, id).not.toBeNull();
    expect(box!.x, id).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width, id).toBeLessThanOrEqual(width + 0.5);
  }
  await noHorizontalOverflow(page);
  const outside = await page.getByTestId('admin-screen-backups').evaluate((root, w) => {
    const bad: string[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('*')) {
      if (el.closest('[role="region"]') || el.closest('.sr-only')) continue;
      const b = el.getBoundingClientRect();
      if (b.width > 0 && (b.right > w + 0.5 || b.left < -0.5)) bad.push(`${el.tagName.toLowerCase()} ${(el.textContent ?? '').slice(0, 30)}`);
    }
    return bad;
  }, width);
  expect(outside).toEqual([]);
}

const WIDTHS = [400, 360] as const;

test.describe('backups screen at a phone width', () => {
  for (const lang of ['pl', 'en'] as const) {
    for (const width of WIDTHS) {
      test(`[${lang}] ${width}px: the demo data (store connected) fits, four tiles in view`, async ({ page }) => {
        await open(page, lang, width);
        await expect(page.getByTestId('backups-storage')).toContainText('Google Drive');
        await expectFitsTheViewport(page, width);
      });

      test(`[${lang}] ${width}px: no off-device copy connected ("tylko dysk", the hint under the restore test, the guide in the gap) fits`, async ({ page }) => {
        await open(page, lang, width, DISK_ONLY);
        await expect(page.getByTestId('backups-last-status')).toHaveText(lang === 'pl' ? 'tylko dysk' : 'disk only');
        await expect(page.getByTestId('backups-restore-hint')).toContainText(lang === 'pl' ? 'pierwszy test po połączeniu Google Drive' : 'first test once Google Drive is connected');
        await expect(page.getByTestId('backups-readiness-gap').first()).toContainText('OFFSITE-GOOGLE-DRIVE.md');
        await expect(page.getByTestId('backups-readiness')).not.toContainText(/rclone\.conf|\bNAS\b/);
        await expectFitsTheViewport(page, width);
      });

      test(`[${lang}] ${width}px: the longest texts (stale, expired login, 96% full, a 60-character store label) fit`, async ({ page }) => {
        await open(page, lang, width, LONGEST);
        await expect(page.getByTestId('backups-component-offsite-failure')).toContainText('rclone authorize');
        await expect(page.getByTestId('backups-component-offsite-quota')).toHaveAttribute('data-level', 'critical');
        await expectFitsTheViewport(page, width);
      });
    }
  }
});
