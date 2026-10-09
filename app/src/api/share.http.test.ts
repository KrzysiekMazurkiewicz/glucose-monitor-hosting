import { describe, expect, it } from 'vitest';
import { createHttpApi as createRaw, type HttpOptions } from './http';
import { toProblem } from './problem';

/* The HTTP adapter and the PIN of a sharing link (backend/openapi.yaml: POST /v1/me/share/{id}/unlock, `pinLength` and `blocked` on GET /v1/share/{token} errors, AUD-078). */

const createHttpApi = (o: HttpOptions = {}) => createRaw('', { readCookie: (n) => (n === 'gh_csrf' ? 'csrf-test' : undefined), storage: { removeItem: () => undefined }, ...o });

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(respond: (c: Call) => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const c = { url: String(input), init: init ?? {} };
    calls.push(c);
    return respond(c);
  };
  return { fetchImpl, calls };
}

const json = (body: unknown, status = 200, type = 'application/json') => new Response(JSON.stringify(body), { status, headers: { 'content-type': type } });
const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json({ type: `https://glucarehub.com/problems/${code.replace(/_/g, '-')}`, title: 'x', status, code, ...extra }, status, 'application/problem+json');
const hdr = (c: Call | undefined) => (c?.init.headers ?? {}) as Record<string, string>;

const LINK = {
  id: '5b1f3d0e-1a2b-4c3d-8e4f-0123456789ab', subscriptionId: null, subdomain: 'x', label: 'dr Nowak', scope: 'report', url: 'https://app.example.test/v/tok', hasPin: true,
  pinLength: 6, pinFailed: 0, pinLocks: 0, pinBlocked: false, createdAt: '2026-10-08T10:00:00Z', expiresAt: null, expired: false, viewedAt: null, views: 0,
};

describe('POST /v1/me/share/{id}/unlock', () => {
  it('is a POST with the CSRF token, no body and no idempotency key, and returns the link as it is', async () => {
    const { fetchImpl, calls } = fakeFetch(() => json(LINK));
    expect(await createHttpApi({ fetchImpl }).unlockShare(LINK.id)).toEqual(LINK);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`/v1/me/share/${LINK.id}/unlock`);
    expect(calls[0]?.init.method).toBe('POST');
    expect(hdr(calls[0])['X-CSRF-Token']).toBe('csrf-test');
    expect(hdr(calls[0])['Idempotency-Key']).toBeUndefined();
    expect(calls[0]?.init.body).toBeUndefined();
  });

  it('an unknown or foreign link is 404 share_not_found', async () => {
    const { fetchImpl } = fakeFetch(() => problem(404, 'share_not_found'));
    await expect(createHttpApi({ fetchImpl }).unlockShare(LINK.id)).rejects.toMatchObject({ problem: { status: 404, code: 'share_not_found' } });
  });
});

describe('GET /v1/share/{token}: the PIN answers', () => {
  /** the problem the call rejects with (a call that resolves is a failed test) */
  const view = (respond: () => Response) =>
    createHttpApi({ fetchImpl: fakeFetch(respond).fetchImpl }).getSharedView('tok', '123456').then(
      () => { throw new Error('expected the call to be rejected'); },
      (e: unknown) => toProblem(e),
    );

  it('401 pin_required and pin_invalid carry how many digits the PIN has (and triesLeft)', async () => {
    expect(await view(() => problem(401, 'pin_required', { pinLength: 6 }))).toMatchObject({ status: 401, code: 'pin_required', pinLength: 6 });
    expect(await view(() => problem(401, 'pin_invalid', { triesLeft: 3, pinLength: 4 }))).toMatchObject({ code: 'pin_invalid', triesLeft: 3, pinLength: 4 });
  });

  it('429 pin_locked is either timed (retryAfterSeconds) or, after the third lock, blocked: true without a time', async () => {
    const timed = await view(() => problem(429, 'pin_locked', { retryAfterSeconds: 900 }));
    expect(timed).toMatchObject({ status: 429, code: 'pin_locked', retryAfterSeconds: 900 });
    expect(timed.blocked).toBeUndefined();
    const blocked = await view(() => problem(429, 'pin_locked', { blocked: true }));
    expect(blocked).toMatchObject({ status: 429, code: 'pin_locked', blocked: true });
    expect(blocked.retryAfterSeconds).toBeUndefined();
  });

  it('anything else in those fields is ignored (a string pinLength, blocked: false)', async () => {
    const p = await view(() => problem(401, 'pin_invalid', { pinLength: '6', blocked: false }));
    expect(p.pinLength).toBeUndefined();
    expect(p.blocked).toBeUndefined();
  });
});
