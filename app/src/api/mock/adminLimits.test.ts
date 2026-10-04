import { describe, expect, it } from 'vitest';
import { overallStatus, suggestRelief } from '@/features/admin/limits/model';
import { MOCK_LIMIT_BOUNDS, MOCK_LIMIT_DEFAULTS, previewAdminLimits } from './adminLimits';
import { MockApi } from './mockApi';
import { emptyDb, seedAdmin } from './seed';

function api() {
  const mock = new MockApi(emptyDb({ latencyMs: 0 }), () => undefined);
  seedAdmin(mock.getDb());
  return mock;
}

describe('mock limits preview and writes', () => {
  it('today is ok, every beta seat is warn, a large crowd is over, and an unmeasured disk is unknown', async () => {
    const mock = api();
    const today = await mock.previewAdminLimits({});
    expect(today.assumptions.accounts).toBe(6);
    expect(today.assumptions.avgApkMb.source).toBe('measured');
    expect(today.assumptions.buildWindow).toEqual({ start: '02:00', end: '05:00', tz: 'Europe/Warsaw', minutes: 180 });
    expect(today.impacted.byLimit).toEqual({
      buildsPerDay: 0,
      apkFiles: 0,
      apkStorageMb: 0,
      fileDays: 0,
      dataAfterSuspendDays: 2,
    });
    expect(overallStatus(today)).toBe('ok');

    const seats = await mock.previewAdminLimits({ accounts: (await mock.getAdminSettings()).seats.total });
    expect(seats.assumptions.accounts).toBe(100);
    expect(overallStatus(seats)).toBe('warn');
    expect(seats.disk.status).not.toBe('over');
    expect(seats.builders.status).not.toBe('over');

    const crowd = await mock.previewAdminLimits({ accounts: 200 });
    expect(overallStatus(crowd)).toBe('over');
    const relief = suggestRelief(crowd, MOCK_LIMIT_DEFAULTS, MOCK_LIMIT_BOUNDS);
    expect(relief.field).toBe('buildsPerDay');
    expect(relief.value).toBe(1);

    mock.getDb().limitsProbe = 'unknown';
    const unknown = await mock.previewAdminLimits({});
    expect(unknown.disk.status).toBe('unknown');
    expect(unknown.disk.freeAfterWorstCaseMb).toBeNull();
    expect(Number.isFinite(unknown.disk.currentUsedMb)).toBe(true);
    expect(Number.isFinite(unknown.disk.worstCaseMb)).toBe(true);
    expect(unknown.assumptions.diskFreeMb).toBeNull();
    expect(unknown.assumptions.diskTotalMb).toBeNull();
    expect(Number.isFinite(unknown.builders.worstCaseMinutes)).toBe(true);
    expect(unknown.builders).not.toHaveProperty('fitsAccounts');

    mock.getDb().limitsProbe = 'assumed';
    const assumed = await mock.previewAdminLimits({});
    expect(assumed.assumptions.avgApkMb).toEqual({ value: 25, source: 'assumed' });
    expect(assumed.assumptions.avgBuildMinutes.source).toBe('assumed');
  });

  it('PUT bumps the version, rejects a stale version, a value outside bounds, and Support', async () => {
    const mock = api();
    await expect(mock.updateAdminLimits({ version: 0, buildsPerDay: 4 })).rejects.toMatchObject({
      problem: { status: 409, code: 'stale_version', version: 1 },
    });
    await expect(mock.updateAdminLimits({ version: 1, buildsPerDay: 99 })).rejects.toMatchObject({
      problem: {
        status: 422,
        code: 'validation_failed',
        errors: [{ field: 'buildsPerDay', code: 'max', message: 'Must be at most 20' }],
        bounds: { buildsPerDay: { min: 1, max: 20 } },
      },
    });
    await expect(mock.updateAdminLimits({ version: 1, fileDays: 1.5 })).rejects.toMatchObject({
      problem: { status: 422, code: 'validation_failed', errors: [{ field: 'fileDays', code: 'type' }] },
    });
    expect((await mock.getAdminSettings()).limits).toMatchObject({ buildsPerDay: 3, version: 1 });

    const saved = await mock.updateAdminLimits({ version: 1, buildsPerDay: 4 });
    expect(saved).toEqual({
      value: { buildsPerDay: 4, apkFiles: 5, apkStorageMb: 500, fileDays: 30, dataAfterSuspendDays: 30 },
      version: 2,
    });
    expect(saved).not.toHaveProperty('limits');
    expect((await mock.getAdminSettings()).limits.version).toBe(2);

    mock.getDb().adminStaffRole = 'finance';
    await expect(mock.updateAdminLimits({ version: 2, apkFiles: 2 })).rejects.toMatchObject({ problem: { status: 403, code: 'forbidden' } });
    expect((await mock.getAdminSettings()).limits.apkFiles).toBe(5);
    expect((await mock.getAdminSettings()).admins[0]?.role).toBe('finance');
  });

  it('accepts 1000000 accounts and rejects 1000001 with field accounts code max', async () => {
    const mock = api();
    const ok = await mock.previewAdminLimits({ accounts: 1_000_000 });
    expect(ok.assumptions.accounts).toBe(1_000_000);
    const rejected = await mock.previewAdminLimits({ accounts: 1_000_001 }).then(
      () => null,
      (e: { problem: { status: number; code: string; errors?: { field: string; code: string; message?: string }[]; bounds?: unknown } }) => e,
    );
    expect(rejected?.problem).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'accounts', code: 'max', message: 'Must be at most 1000000' }],
    });
    expect(rejected?.problem.bounds).toBeUndefined();
  });

  it('support and finance are forbidden from the preview', async () => {
    const mock = api();
    mock.getDb().adminStaffRole = 'support';
    await expect(mock.previewAdminLimits({})).rejects.toMatchObject({ problem: { status: 403, code: 'forbidden' } });
    mock.getDb().adminStaffRole = 'finance';
    await expect(mock.previewAdminLimits({ accounts: 1 })).rejects.toMatchObject({ problem: { status: 403, code: 'forbidden' } });
  });

  it('a preview does not change the stored limits', async () => {
    const mock = api();
    await mock.previewAdminLimits({ limits: { apkStorageMb: 2000 }, accounts: 3 });
    expect((await mock.getAdminSettings()).limits).toMatchObject({ apkStorageMb: 500, version: 1 });
  });
});

describe('suggestRelief from a preview', () => {
  it('names the disk driver and a value that fits, and stays quiet when the floor is already too high', () => {
    const disk = previewAdminLimits({
      saved: { ...MOCK_LIMIT_DEFAULTS, apkFiles: 10 },
      accounts: 100,
      activeAccounts: 6,
    });
    expect(disk.disk.status).toBe('over');
    expect(disk.builders.status).not.toBe('over');
    const hint = suggestRelief(disk, { ...MOCK_LIMIT_DEFAULTS, apkFiles: 10 }, MOCK_LIMIT_BOUNDS);
    expect(hint).toEqual({ field: 'apkFiles', value: 7 });

    const hopeless = previewAdminLimits({
      saved: { ...MOCK_LIMIT_DEFAULTS, buildsPerDay: 1, apkFiles: 1 },
      accounts: 400,
      activeAccounts: 6,
    });
    expect(hopeless.builders.status).toBe('over');
    expect(hopeless.disk.status).not.toBe('over');
    expect(suggestRelief(hopeless, { ...MOCK_LIMIT_DEFAULTS, buildsPerDay: 1, apkFiles: 1 }, MOCK_LIMIT_BOUNDS)).toEqual({
      field: 'buildsPerDay',
      value: null,
    });
  });
});
