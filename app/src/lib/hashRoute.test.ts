import { describe, expect, it } from 'vitest';
import { normalizeHashRoute } from './hashRoute';

function fakeWindow(search: string, hash: string) {
  const calls: { state: unknown; url: string }[] = [];
  const w = {
    location: { search, hash },
    history: { replaceState: (state: unknown, _t: string, url: string) => void calls.push({ state, url }) },
  } as unknown as Pick<Window, 'location' | 'history'>;
  return { w, calls };
}

describe('normalizeHashRoute', () => {
  it('rewrites /#/auth/verify?token=… to /auth/verify?token=… with replaceState (no history entry)', () => {
    const { w, calls } = fakeWindow('', '#/auth/verify?token=abc123XYZ');
    expect(normalizeHashRoute(w)).toBe(true);
    expect(calls).toEqual([{ state: null, url: '/auth/verify?token=abc123XYZ' }]);
  });

  it('keeps a hash route without token (→ "missing token" screen) and merges a pre-existing query', () => {
    expect(fakeWindow('', '#/auth/verify').calls).toEqual([]);
    const a = fakeWindow('', '#/auth/verify');
    normalizeHashRoute(a.w);
    expect(a.calls[0]?.url).toBe('/auth/verify');
    const b = fakeWindow('?lang=de', '#/auth/verify?token=t0k3n-value');
    normalizeHashRoute(b.w);
    expect(b.calls[0]?.url).toBe('/auth/verify?lang=de&token=t0k3n-value');
  });

  it('leaves every other hash alone', () => {
    for (const hash of ['', '#', '#main', '#/dashboard', '#/auth/verifyx', '#/auth/verify/extra']) {
      const { w, calls } = fakeWindow('', hash);
      expect(normalizeHashRoute(w)).toBe(false);
      expect(calls).toEqual([]);
    }
  });
});
