import { describe, expect, it } from 'vitest';
import { isSystemVersion, parseSystemVersion } from './systemVersion';

const ok = {
  version: '0.9.0-beta.1',
  commit: 'a1b2c3d4e5f6',
  builtAt: '2026-03-15T14:30:00.000Z',
  env: 'staging',
};

describe('parseSystemVersion', () => {
  it('keeps the four contract fields and drops anything else', () => {
    expect(parseSystemVersion({ ...ok, extra: 'nope' })).toEqual(ok);
    expect(parseSystemVersion({ ...ok, builtAt: null })).toEqual({ ...ok, builtAt: null });
    expect(parseSystemVersion({ ...ok, commit: 'unknown', env: 'production', builtAt: '2026-10-03T07:00:00+02:00' })).toEqual({
      version: '0.9.0-beta.1',
      commit: 'unknown',
      builtAt: '2026-10-03T07:00:00+02:00',
      env: 'production',
    });
  });

  it('rejects a body the UI must not render', () => {
    const bad = [
      null,
      [],
      { ...ok, version: 'v0.9.0' },
      { ...ok, commit: 'NOPE' },
      { ...ok, commit: 'abc' },
      { ...ok, builtAt: 'unknown' },
      { ...ok, builtAt: '2026-03-15' },
      { ...ok, builtAt: '' },
      { ...ok, env: 'staging.internal' },
      { ...ok, env: 'api-secret' },
      { ...ok, env: '' },
    ];
    for (const body of bad) {
      expect(isSystemVersion(body)).toBe(false);
      expect(() => parseSystemVersion(body)).toThrowError(/Invalid version response/);
    }
  });
});
