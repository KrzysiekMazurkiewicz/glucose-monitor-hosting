import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/*
 * public/sw.js (the one service worker of the app: Web Push only). Loaded into a sandbox with a fake `self`: the alarm is shown with its two buttons,
 * the buttons answer POST <act> with the token from the payload (no session), a tap opens the app, and there is no `fetch` handler (nothing cached).
 */

const code = readFileSync(join(process.cwd(), 'public', 'sw.js'), 'utf8'); // vitest runs in app/

interface ShownOptions { body?: string; tag?: string; renotify?: boolean; requireInteraction?: boolean; lang?: string; data?: unknown; actions?: { action: string; title: string }[] }
type WorkerEvent = Record<string, unknown>;

function loadWorker(opts: { windows?: { url: string; navigate?: (u: string) => Promise<unknown>; focus: () => Promise<unknown> }[]; fetchResult?: () => Promise<unknown> } = {}) {
  const handlers: Record<string, (e: WorkerEvent) => void> = {};
  const shown: { title: string; options: ShownOptions }[] = [];
  const opened: string[] = [];
  const fetched: { url: string; init: { method?: string; headers?: Record<string, string>; body: string } }[] = [];
  const self = {
    location: { origin: 'https://app.example.test' },
    addEventListener: (type: string, fn: (e: WorkerEvent) => void) => { handlers[type] = fn; },
    skipWaiting: () => undefined,
    clients: { claim: () => Promise.resolve(), matchAll: async () => opts.windows ?? [], openWindow: async (u: string) => { opened.push(u); } },
    registration: { showNotification: async (title: string, options: ShownOptions) => { shown.push({ title, options }); } },
  };
  const fetchFn = async (url: string, init: { method?: string; headers?: Record<string, string>; body: string }) => {
    fetched.push({ url, init });
    // CONTRACT CHANGE (QA Q3): the default answer is a real 200 (`ok: true`); sw.js now treats a response without `ok` as an HTTP error
    return opts.fetchResult ? opts.fetchResult() : { ok: true, status: 200, json: async () => ({ ok: true, reason: 'acked', message: 'Zapisano: zajmujesz się tym.' }) };
  };
  runInNewContext(code, { self, fetch: fetchFn, URL, JSON, Promise, Array });
  /** fires a handler and waits for everything the worker handed to event.waitUntil */
  const fire = async (type: string, event: WorkerEvent) => {
    const pending: Promise<unknown>[] = [];
    handlers[type]!({ ...event, waitUntil: (p: Promise<unknown>) => pending.push(p) });
    await Promise.all(pending);
  };
  return { handlers, shown, opened, fetched, fire };
}

const ALERT = {
  v: 1, kind: 'alert', id: '42', rule: 'low', tag: 'alert-42', title: '🟠 Zosia: 62 mg/dL – niski cukier', body: '−4 mg/dL / 5 min', locale: 'pl', renotify: true,
  url: 'https://app.example.test/dashboard/today', act: 'https://app.example.test/v1/alerts/act', token: 'v1.42.chan.9.sig',
  actions: [{ action: 'ack', title: '✋ Zajmuję się' }, { action: 'snooze', title: '😴 Drzemka 15 min' }, { action: 'extra', title: 'ignored' }],
};
const pushEvent = (payload: unknown) => ({ data: { json: () => payload, text: () => String(payload) } });
const clickEvent = (data: unknown, action = '') => ({ action, notification: { data, close: () => undefined } });

describe('public/sw.js', () => {
  it('handles push and notification clicks only: no fetch handler, nothing cached', () => {
    const w = loadWorker();
    expect(Object.keys(w.handlers).sort()).toEqual(['activate', 'install', 'notificationclick', 'push']);
    expect(code).not.toMatch(/caches\./);
  });

  it('shows the alarm in the recipient language with two buttons at most, stays until dismissed and renotifies on a repeat', async () => {
    const w = loadWorker();
    await w.fire('push', pushEvent(ALERT));
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe(ALERT.title);
    expect(w.shown[0]!.options).toMatchObject({ body: ALERT.body, tag: 'alert-42', renotify: true, requireInteraction: true, lang: 'pl', data: ALERT });
    expect(w.shown[0]!.options.actions).toEqual([{ action: 'ack', title: '✋ Zajmuję się' }, { action: 'snooze', title: '😴 Drzemka 15 min' }]);
  });

  it('a note (not an alarm) is a plain notification without buttons; a payload that is not JSON still shows its text', async () => {
    const w = loadWorker();
    await w.fire('push', pushEvent({ kind: 'note', title: 'Kamil zajmuje się', tag: 'alert-42', actions: [], renotify: false }));
    expect(w.shown[0]!.options).toMatchObject({ requireInteraction: false, renotify: false, actions: [] });
    const broken = { data: { json: () => { throw new Error('not json'); }, text: () => 'raw text' } };
    await w.fire('push', broken);
    expect(w.shown[1]!.title).toBe('raw text');
  });

  it('"On it" and "Snooze" post the token from the payload to the act URL (no session) and report what the server answered', async () => {
    const w = loadWorker();
    await w.fire('notificationclick', clickEvent(ALERT, 'ack'));
    expect(w.fetched).toHaveLength(1);
    expect(w.fetched[0]!.url).toBe(ALERT.act);
    expect(w.fetched[0]!.init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json' } });
    expect(JSON.parse(w.fetched[0]!.init.body)).toEqual({ token: ALERT.token, action: 'ack' });
    expect(w.shown.at(-1)).toMatchObject({ title: 'GlucareHub', options: { body: 'Zapisano: zajmujesz się tym.', tag: 'alert-42-done' } });
    await w.fire('notificationclick', clickEvent(ALERT, 'snooze'));
    expect(JSON.parse(w.fetched[1]!.init.body).action).toBe('snooze');
    expect(w.opened).toEqual([]); // the app is not opened by a button
  });

  it('a failed answer says so (in the alarm language) instead of staying silent', async () => {
    const w = loadWorker({ fetchResult: () => Promise.reject(new Error('offline')) });
    await w.fire('notificationclick', clickEvent(ALERT, 'ack'));
    expect(w.shown.at(-1)!.options.body).toBe('Nie udało się zapisać – otwórz aplikację.');
    const en = loadWorker({ fetchResult: () => Promise.reject(new Error('offline')) });
    await en.fire('notificationclick', clickEvent({ ...ALERT, locale: 'en' }, 'ack'));
    expect(en.shown.at(-1)!.options.body).toBe('Could not save – open the app.');
    const de = loadWorker({ fetchResult: () => Promise.reject(new Error('offline')) });
    await de.fire('notificationclick', clickEvent({ ...ALERT, locale: 'de' }, 'ack'));
    expect(de.shown.at(-1)!.options.body).toBe('Speichern fehlgeschlagen – öffne die App.');
  });

  it('an HTTP error answer (expired link, rate limit, API restarting behind nginx) is reported as a failure, never as "Saved" (QA Q3)', async () => {
    const answers: [string, () => Promise<unknown>][] = [
      ['401 problem+json (expired token)', async () => ({ ok: false, status: 401, json: async () => ({ status: 401, code: 'invalid_token', detail: 'The link has expired or is invalid' }) })],
      ['429 problem+json (rate limit)', async () => ({ ok: false, status: 429, json: async () => ({ status: 429, code: 'rate_limited' }) })],
      ['502 HTML from nginx (API restarting)', async () => ({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); } })],
    ];
    for (const [label, fetchResult] of answers) {
      const w = loadWorker({ fetchResult });
      await w.fire('notificationclick', clickEvent(ALERT, 'ack'));
      expect(w.shown.at(-1)!.options.body, label).toBe('Nie udało się zapisać – otwórz aplikację.');
      const en = loadWorker({ fetchResult });
      await en.fire('notificationclick', clickEvent({ ...ALERT, locale: 'en' }, 'snooze'));
      expect(en.shown.at(-1)!.options.body, label).toBe('Could not save – open the app.');
    }
    // a 200 that says "already saved" is the server's own answer and is shown as is; a 200 without a message falls back to "Saved."
    const already = loadWorker({ fetchResult: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, reason: 'already', message: 'To już zapisane' }) }) });
    await already.fire('notificationclick', clickEvent(ALERT, 'ack'));
    expect(already.shown.at(-1)!.options.body).toBe('To już zapisane');
    const bare = loadWorker({ fetchResult: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('empty'); } }) });
    await bare.fire('notificationclick', clickEvent(ALERT, 'ack'));
    expect(bare.shown.at(-1)!.options.body).toBe('Zapisano.');
    const bareDe = loadWorker({ fetchResult: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('empty'); } }) });
    await bareDe.fire('notificationclick', clickEvent({ ...ALERT, locale: 'de' }, 'ack'));
    expect(bareDe.shown.at(-1)!.options.body).toBe('Gespeichert.');
  });

  it('a tap on the notification opens the app at its URL, or focuses and navigates a window that is already open', async () => {
    const closed = loadWorker();
    await closed.fire('notificationclick', clickEvent({ ...ALERT, url: '/dashboard/alerts' }));
    expect(closed.opened).toEqual(['https://app.example.test/dashboard/alerts']);
    expect(closed.fetched).toEqual([]);

    const calls: string[] = [];
    const open = loadWorker({ windows: [{ url: 'https://app.example.test/dashboard', navigate: async (u) => { calls.push(`navigate ${u}`); return { focus: async () => { calls.push('focus'); } }; }, focus: async () => { calls.push('focus-open'); } }] });
    await open.fire('notificationclick', clickEvent(ALERT));
    expect(calls).toEqual(['navigate https://app.example.test/dashboard/today', 'focus']);
    expect(open.opened).toEqual([]);
  });

  it('a tap on a window that cannot be navigated or focused still ends in the app: it opens in a new window (QA F5)', async () => {
    const calls: string[] = [];
    const refusing = { url: 'https://app.example.test/dashboard', navigate: async () => { throw new Error('Cannot navigate'); }, focus: async () => { calls.push('focus-open'); } };
    const failedNavigate = loadWorker({ windows: [refusing] });
    await failedNavigate.fire('notificationclick', clickEvent(ALERT));
    expect(failedNavigate.opened).toEqual(['https://app.example.test/dashboard/today']);

    const focusFails = loadWorker({ windows: [{ url: 'https://app.example.test/dashboard', navigate: async () => ({ focus: async () => { throw new Error('closed meanwhile'); } }), focus: async () => undefined }] });
    await focusFails.fire('notificationclick', clickEvent(ALERT));
    expect(focusFails.opened).toEqual(['https://app.example.test/dashboard/today']);

    // a client without navigate(): plain focus, no new window
    const plain = loadWorker({ windows: [{ url: 'https://app.example.test/dashboard', focus: async () => { calls.push('focus-plain'); } }] });
    await plain.fire('notificationclick', clickEvent(ALERT));
    expect(plain.opened).toEqual([]);
    expect(calls).toEqual(['focus-plain']);
  });

  it('a tap opens only pages of this app: a foreign, protocol-relative or unparsable url in the payload falls back to /dashboard (QA F5)', async () => {
    // blob: and filesystem: URLs of this very origin report that origin but are not pages of the app (QA F5)
    for (const url of ['https://evil.example/phish', '//evil.example/phish', 'javascript:alert(1)', 'http://app.example.test.evil.example/', 'https://app.example.test:8443/dashboard', 'blob:https://app.example.test/3f7a0c1e-52b4-4e0a-9d3b-1f6c8a2e7b90', 'filesystem:https://app.example.test/temporary/x.html']) {
      const w = loadWorker();
      await w.fire('notificationclick', clickEvent({ ...ALERT, url }));
      expect(w.opened, url).toEqual(['https://app.example.test/dashboard']);
    }
    // the same applies to the notification that confirms a button ("Saved"): its own tap goes through the same check
    const w = loadWorker();
    await w.fire('notificationclick', clickEvent({ ...ALERT, url: 'https://evil.example/x' }, 'ack'));
    expect((w.shown.at(-1)!.options.data as { url: string }).url).toBe('https://app.example.test/dashboard');
    // own pages, relative or absolute, are kept
    const own = loadWorker();
    await own.fire('notificationclick', clickEvent({ ...ALERT, url: '/dashboard/alerts?i=1#x' }));
    expect(own.opened).toEqual(['https://app.example.test/dashboard/alerts?i=1#x']);
  });

  it('a button without a token in the payload falls back to opening the app', async () => {
    const w = loadWorker();
    await w.fire('notificationclick', clickEvent({ kind: 'note', url: '/dashboard' }, 'ack'));
    expect(w.fetched).toEqual([]);
    expect(w.opened).toEqual(['https://app.example.test/dashboard']);
  });
});
