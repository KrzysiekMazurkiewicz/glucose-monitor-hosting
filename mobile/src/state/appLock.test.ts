import { LOCK_GRACE_MS, shouldLock } from './appLock';

jest.mock('expo-local-authentication', () => ({ authenticateAsync: jest.fn(), getEnrolledLevelAsync: jest.fn(), SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 } }));
jest.mock('expo-secure-store', () => ({ getItemAsync: jest.fn(async () => null), setItemAsync: jest.fn(async () => undefined) }));

describe('fingerprint lock: when to close the app again', () => {
  const t0 = Date.UTC(2026, 9, 10, 21, 0);
  it('off: never', () => {
    expect(shouldLock(false, t0, t0 + 10 * LOCK_GRACE_MS)).toBe(false);
  });
  it('a short trip out (reading an SMS) keeps it open; longer than a minute locks', () => {
    expect(shouldLock(true, t0, t0 + LOCK_GRACE_MS)).toBe(false);
    expect(shouldLock(true, t0, t0 + LOCK_GRACE_MS + 1)).toBe(true);
  });
  it('coming back without having been in the background (e.g. a system dialog) does not lock', () => {
    expect(shouldLock(true, null, t0)).toBe(false);
  });
});
