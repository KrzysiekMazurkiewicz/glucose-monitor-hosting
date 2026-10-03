import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GlucoApi } from '@/api/ports';
import type { SystemVersionDto } from '@/api/types';
import { formatBuiltAt, shortCommit, systemVersionCopyLine, versionTooltip } from './format';
import { SYSTEM_VERSION_TTL_MS, clearSystemVersionCache, loadSystemVersion } from './useSystemVersion';

const version: SystemVersionDto = {
  version: '0.9.0-beta.1',
  commit: 'a1b2c3d4e5f6',
  builtAt: '2026-03-15T14:30:00.000Z',
  env: 'staging',
};

function api(getSystemVersion: GlucoApi['getSystemVersion']): GlucoApi {
  return { getSystemVersion } as GlucoApi;
}

describe('system version cache', () => {
  afterEach(() => {
    clearSystemVersionCache();
    vi.useRealTimers();
  });

  it('shares one request and reuses the result until the TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));
    let resolve!: (v: SystemVersionDto) => void;
    const pending = new Promise<SystemVersionDto>((r) => {
      resolve = r;
    });
    const getSystemVersion = vi.fn<GlucoApi['getSystemVersion']>(() => pending);
    const client = api(getSystemVersion);
    const first = loadSystemVersion(client);
    const second = loadSystemVersion(client);
    resolve(version);
    await expect(first).resolves.toEqual(version);
    await expect(second).resolves.toEqual(version);
    await loadSystemVersion(client);
    expect(getSystemVersion).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(Date.now() + SYSTEM_VERSION_TTL_MS - 1));
    await loadSystemVersion(client);
    expect(getSystemVersion).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date(Date.now() + 2));
    await loadSystemVersion(client);
    expect(getSystemVersion).toHaveBeenCalledTimes(2);
  });

  it('does not cache a failure or a body outside the contract', async () => {
    const getSystemVersion = vi.fn<GlucoApi['getSystemVersion']>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ ...version, builtAt: 'unknown' })
      .mockResolvedValueOnce(version);
    const client = api(getSystemVersion);
    await expect(loadSystemVersion(client)).rejects.toThrow(/down/);
    await expect(loadSystemVersion(client)).rejects.toThrow(/Invalid version response/);
    await expect(loadSystemVersion(client)).resolves.toEqual(version);
    expect(getSystemVersion).toHaveBeenCalledTimes(3);
  });

  it('keeps a separate entry per API instance', async () => {
    const first = vi.fn<GlucoApi['getSystemVersion']>().mockResolvedValue(version);
    const second = vi.fn<GlucoApi['getSystemVersion']>().mockResolvedValue({ ...version, env: 'production' });
    await loadSystemVersion(api(first));
    await expect(loadSystemVersion(api(second))).resolves.toMatchObject({ env: 'production' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('version formatting', () => {
  it('uses the browser time zone and the UI language', () => {
    const spy = vi.spyOn(Intl, 'DateTimeFormat');
    const iso = '2026-03-15T14:30:00.000Z';
    expect(formatBuiltAt(iso, 'pl')).toBe(new Intl.DateTimeFormat('pl', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)));
    expect(spy).toHaveBeenCalledWith('pl', { dateStyle: 'medium', timeStyle: 'short' });
    expect(spy.mock.calls.some((c) => c[1] && 'timeZone' in (c[1] as object))).toBe(false);
    spy.mockRestore();
  });

  it('shows 7 commit characters in the tooltip and the full commit in the copied line', () => {
    expect(shortCommit(version.commit)).toBe('a1b2c3d');
    expect(shortCommit('unknown')).toBe('unknown');
    const tip = versionTooltip(version, 'en', 'Build date', 'unknown');
    expect(tip.startsWith('a1b2c3d · ')).toBe(true);
    expect(tip).not.toContain('a1b2c3d4e5f6');
    expect(versionTooltip({ ...version, builtAt: null }, 'en', 'Build date', 'unknown')).toBe('a1b2c3d · Build date unknown');
    const line = systemVersionCopyLine(version, 'en', {
      version: 'Version',
      commit: 'Commit',
      builtAt: 'Build date',
      builtAtUnknown: 'unknown',
      env: 'Environment',
    });
    expect(line).not.toMatch(/\n/);
    expect(line).toBe(`Version 0.9.0-beta.1 · Commit a1b2c3d4e5f6 · Build date ${formatBuiltAt(version.builtAt!, 'en')} · Environment staging`);
  });
});
