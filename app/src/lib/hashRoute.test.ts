import { describe, expect, it } from 'vitest';
import { normalizeHashRoute } from './hashRoute';

function fakeWindow(search: string, hash: string, pathname = '/') {
  const calls: { state: unknown; url: string }[] = [];
  const w = {
    location: { search, hash, pathname },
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

  it('rewrites the address confirmation link /#/auth/verify-email?token=… the same way (AUD-001)', () => {
    const { w, calls } = fakeWindow('', '#/auth/verify-email?token=abc123XYZ');
    expect(normalizeHashRoute(w)).toBe(true);
    expect(calls).toEqual([{ state: null, url: '/auth/verify-email?token=abc123XYZ' }]);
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

  it('the alarm token moves into the URL fragment, never stays in the query (Referer of later requests, access log): /#/alerts/act?token=… (QA Q11)', () => {
    const a = fakeWindow('', '#/alerts/act?token=v1.42.chan.9.sig');
    expect(normalizeHashRoute(a.w)).toBe(true);
    expect(a.calls).toEqual([{ state: null, url: '/alerts/act#token=v1.42.chan.9.sig' }]);
    const b = fakeWindow('?lang=de', '#/alerts/act?token=v1.42.chan.9.sig&action=snooze');
    normalizeHashRoute(b.w);
    expect(b.calls[0]?.url).toBe('/alerts/act?lang=de&action=snooze#token=v1.42.chan.9.sig');
    const c = fakeWindow('', '#/alerts/act');
    expect(normalizeHashRoute(c.w)).toBe(true);
    expect(c.calls[0]?.url).toBe('/alerts/act'); // no token: nothing to hide, the page says the link is dead
    const odd = fakeWindow('', '#/alerts/act?token=a%2Bb%26c');
    normalizeHashRoute(odd.w);
    expect(odd.calls[0]?.url).toBe('/alerts/act#token=a%2Bb%26c');
  });

  it('the path form of the alarm link (a pasted address) gets the same treatment on load; the verify link and other paths keep their query', () => {
    const a = fakeWindow('?token=v1.42.chan.9.sig&action=ack', '', '/alerts/act');
    expect(normalizeHashRoute(a.w)).toBe(true);
    expect(a.calls).toEqual([{ state: null, url: '/alerts/act?action=ack#token=v1.42.chan.9.sig' }]);
    for (const [search, hash, pathname] of [['', '', '/alerts/act'], ['?action=ack', '', '/alerts/act'], ['?token=x', '#token=y', '/alerts/act'], ['?token=x', '', '/auth/verify'], ['?token=x', '', '/alerts/act/extra']] as const) {
      const w = fakeWindow(search, hash, pathname);
      expect(normalizeHashRoute(w.w), `${pathname}${search}${hash}`).toBe(false);
      expect(w.calls).toEqual([]);
    }
  });

  it('the recipient confirmation and unsubscribe links (AUD-006) move their token into the fragment too, also in the path form', () => {
    for (const page of ['confirm', 'unsubscribe']) {
      const a = fakeWindow('', `#/alerts/${page}?token=AbC_123-x`);
      expect(normalizeHashRoute(a.w)).toBe(true);
      expect(a.calls).toEqual([{ state: null, url: `/alerts/${page}#token=AbC_123-x` }]);
      const b = fakeWindow('?token=u1.chan.sig', '', `/alerts/${page}`);
      expect(normalizeHashRoute(b.w)).toBe(true);
      expect(b.calls).toEqual([{ state: null, url: `/alerts/${page}#token=u1.chan.sig` }]);
    }
  });

  it('leaves every other hash alone', () => {
    for (const hash of ['', '#', '#main', '#/dashboard', '#/auth/verifyx', '#/auth/verify/extra']) {
      const { w, calls } = fakeWindow('', hash);
      expect(normalizeHashRoute(w)).toBe(false);
      expect(calls).toEqual([]);
    }
  });
});
