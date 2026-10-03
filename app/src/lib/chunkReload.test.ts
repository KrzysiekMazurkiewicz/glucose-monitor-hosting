import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_RELOAD_WINDOW_MS, isChunkLoadError, page, reloadOnceForNewVersion } from './chunkReload';

describe('isChunkLoadError', () => {
  it.each([
    ['Chrome', 'Failed to fetch dynamically imported module: https://app.example.com/assets/TodayPage-3f1a.js'],
    ['Firefox', 'error loading dynamically imported module: https://app.example.com/assets/TodayPage-3f1a.js'],
    ['Safari', 'Importing a module script failed.'],
    ['Vite CSS preload', 'Unable to preload CSS for /assets/TodayPage-3f1a.css'],
  ])('%s', (_browser, message) => {
    expect(isChunkLoadError(new TypeError(message))).toBe(true);
  });

  it('other errors and non-errors are not chunk failures', () => {
    for (const e of [new Error('Cannot read properties of undefined'), new TypeError('Failed to fetch'), 'Failed to fetch dynamically imported module', null, undefined, 42, {}]) {
      expect(isChunkLoadError(e), String(e)).toBe(false);
    }
  });
});

describe('reloadOnceForNewVersion', () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    window.sessionStorage.clear();
    reload = vi.spyOn(page, 'reload').mockImplementation(() => undefined);
  });
  afterEach(() => reload.mockRestore());

  it('reloads once, then not again within the window (no loop when the files are really missing)', () => {
    const t0 = 1_800_000_000_000;
    expect(reloadOnceForNewVersion(window.sessionStorage, t0)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadOnceForNewVersion(window.sessionStorage, t0 + 2_000)).toBe(false);
    expect(reloadOnceForNewVersion(window.sessionStorage, t0 + CHUNK_RELOAD_WINDOW_MS - 1)).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    // a later deploy in the same tab gets its own automatic reload
    expect(reloadOnceForNewVersion(window.sessionStorage, t0 + CHUNK_RELOAD_WINDOW_MS)).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('no sessionStorage, or storage that throws: no automatic reload (the error screen has a button)', () => {
    expect(reloadOnceForNewVersion(null)).toBe(false);
    const broken = { getItem: () => { throw new Error('SecurityError'); }, setItem: () => undefined } as unknown as Storage;
    expect(reloadOnceForNewVersion(broken)).toBe(false);
    const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } } as unknown as Storage;
    expect(reloadOnceForNewVersion(full)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
