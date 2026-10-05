import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, makeProblem } from '@/api/problem';
import { seedCustomer } from '@/api/mock/seed';
import type { AapsBuilderDto, AapsStateDto } from '@/api/types';
import { makeApi, renderApp, setupI18n } from '@/test/render';

afterEach(() => vi.restoreAllMocks());

/*
 * The front follows backend-contract/openapi.yaml: problem codes + fields, Idempotency-Key reuse, builder state, one-time download link (qrPng null),
 * version list refresh with throttle, key backup password, upload size.
 */

const subOf = async (api: ReturnType<typeof makeApi>) => (await api.getMe()).subscription!.id;
type U = ReturnType<typeof userEvent.setup>;

/** wizard of a person that has an app: steps 1–3, lands on the summary (step 4) */
async function toSummary(user: U, wiz: HTMLElement) {
  await user.click(within(wiz).getByTestId('aaps-next'));
  await user.click(within(wiz).getByTestId('aaps-next'));
  for (const i of [0, 1, 2]) await user.click(within(wiz).getByTestId(`aaps-consent-${i}`));
  await user.click(within(wiz).getByTestId('aaps-next'));
  await within(wiz).findByTestId('aaps-summary');
}

async function openWizard(user: U) {
  await user.click(await screen.findByTestId('aaps-start'));
  return screen.findByTestId('aaps-wizard');
}

describe('AAPS – builder state (GET /v1/me/aaps/builder)', () => {
  it('builderEnabled=false: the banner "Budowanie chwilowo niedostępne", the start button of the empty screen is off', async () => {
    await setupI18n('pl');
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.aapsBuilderOff = true;
    });
    api.aapsDemo(await subOf(api), 'empty');
    renderApp('/dashboard/aaps', api);
    const b = await screen.findByTestId('aaps-unavailable');
    expect(b).toHaveTextContent('Budowanie chwilowo niedostępne');
    expect(screen.getByTestId('aaps-start')).toBeDisabled();
  });

  it('available=false with the builder on is the same state; in the wizard the last step cannot be submitted', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const real = api.getAapsBuilder.bind(api);
    vi.spyOn(api, 'getAapsBuilder').mockImplementation(async (o) => ({ ...(await real(o)), available: false }));
    const create = vi.spyOn(api, 'createAapsBuild');
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    expect(await screen.findByTestId('aaps-unavailable')).toHaveTextContent('Building is temporarily unavailable');
    await user.click(screen.getByTestId('aaps-start'));
    const wiz = await screen.findByTestId('aaps-wizard');
    await toSummary(user, wiz);
    expect(within(wiz).getByTestId('aaps-next')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
  });

  it('the banner is absent when the builder is fine', async () => {
    await setupI18n('en');
    renderApp('/dashboard/aaps', makeApi((db) => seedCustomer(db, { menu: 'all' })));
    await screen.findByTestId('aaps-overview');
    expect(screen.queryByTestId('aaps-unavailable')).not.toBeInTheDocument();
  });

  describe('queue "Start o"', () => {
    const closed = () => {
      const h = new Date().getUTCHours();
      const at = (n: number) => `${String((h + n) % 24).padStart(2, '0')}:00`;
      return { start: at(3), end: at(5) };
    };
    const queue = async (patch?: (b: AapsBuilderDto) => AapsBuilderDto, etaPlusMin?: number) => {
      const w = closed();
      const api = makeApi((db) => {
        seedCustomer(db, { menu: 'all' });
        db.aapsWindow = { enabled: true, start: w.start, end: w.end, timezone: 'UTC', days: [1, 2, 3, 4, 5, 6, 7] };
      });
      api.aapsDemo(await subOf(api), 'queue');
      if (patch) {
        const real = api.getAapsBuilder.bind(api);
        vi.spyOn(api, 'getAapsBuilder').mockImplementation(async (o) => patch(await real(o)));
      }
      if (etaPlusMin !== undefined) {
        const real = api.getAaps.bind(api);
        vi.spyOn(api, 'getAaps').mockImplementation(async (id, o) => {
          const st: AapsStateDto = await real(id, o);
          if (st.active?.queue) st.active.queue.etaStartAt = new Date(Date.parse(st.active.queue.etaStartAt) + etaPlusMin * 60_000).toISOString();
          return st;
        });
      }
      return { api, w };
    };

    it('inWindow=false → "Starts at <opening>"; the build is not shown as "in N min"', async () => {
      await setupI18n('en');
      const { api, w } = await queue();
      renderApp('/dashboard/aaps', api);
      await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent(`Starts at ${w.start}`));
    });

    it('the queue ETA later than the opening (a window-aware etaStartAt) wins over next_window_start', async () => {
      await setupI18n('en');
      const { api, w } = await queue(undefined, 60);
      renderApp('/dashboard/aaps', api);
      const h = Number(w.start.slice(0, 2));
      const want = `${String((h + 1) % 24).padStart(2, '0')}:00`;
      await waitFor(() => expect(screen.getByTestId('aaps-queue-start')).toHaveTextContent(`Starts at ${want}`));
    });

    it('inWindow=true → "Starts in about N min" (no window text)', async () => {
      await setupI18n('en');
      const { api } = await queue((b) => ({ ...b, inWindow: true }));
      renderApp('/dashboard/aaps', api);
      const q = await screen.findByTestId('aaps-queue');
      await waitFor(() => expect(within(q).getByTestId('aaps-queue-start')).toHaveTextContent(/Starts in about \d+ min|Starts any moment/));
      expect(within(q).queryByTestId('aaps-queue-window')).not.toBeInTheDocument();
    });

    it('no next_window_start → the plain ETA', async () => {
      await setupI18n('en');
      const { api } = await queue((b) => ({ ...b, next_window_start: null }));
      renderApp('/dashboard/aaps', api);
      const q = await screen.findByTestId('aaps-queue');
      await waitFor(() => expect(within(q).getByTestId('aaps-queue-start')).toHaveTextContent(/Starts in about \d+ min|Starts any moment/));
    });
  });
});

describe('AAPS – wizard: errors of the backend', () => {
  it('version_not_allowed (400): back to step 1 with a note, the list is read again and the stable version is chosen', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const versions = vi.spyOn(api, 'getAapsVersions');
    vi.spyOn(api, 'createAapsBuild').mockRejectedValueOnce(new ApiError(makeProblem('version_not_allowed', 400, 'not allowed')));
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    const wiz = await openWizard(user);
    await toSummary(user, wiz);
    const before = versions.mock.calls.length;
    await user.click(within(wiz).getByTestId('aaps-next'));
    expect(await within(wiz).findByTestId('aaps-gone')).toHaveTextContent('nie jest już na liście dozwolonych');
    expect(within(wiz).getByTestId('aaps-versions')).toBeInTheDocument();
    await waitFor(() => expect(versions.mock.calls.length).toBeGreaterThan(before));
    expect(within(wiz).getByRole('radio', { name: /3\.4\.2\.6/ })).toBeChecked();
  });

  it('the mock answers an unknown tag with 400 version_not_allowed (not 422)', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const sub = await subOf(api);
    const keyId = (await api.getAaps(sub)).keys[0]!.id;
    await expect(api.createAapsBuild({ subscriptionId: sub, version: '9.9.9.9', variant: 'full', android: '12+', keyId, consents: { version: '2026-10', accepted: [true, true, true] }, notify: false }, 'version-test-key')).rejects.toMatchObject({ problem: { status: 400, code: 'version_not_allowed' } });
  });

  it('aaps_limit_reached 409 with limit + resetsAt: "limit N per day, renews at HH:MM" (EN / PL / DE)', async () => {
    const resetsAt = '2026-10-03T00:00:00+02:00';
    const hhmm = (lang: string) => new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(Date.parse(resetsAt));
    for (const [lang, text] of [
      ['en', (t: string) => `The limit of 3 builds per day is used up. It renews at ${t}.`],
      ['pl', (t: string) => `Limit 3 buildów na dobę został wykorzystany. Odnowi się o ${t}.`],
      ['de', (t: string) => `Das Limit von 3 Builds pro Tag ist ausgeschöpft. Es erneuert sich um ${t} Uhr.`],
    ] as const) {
      await setupI18n(lang);
      const user = userEvent.setup();
      const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
      vi.spyOn(api, 'createAapsBuild').mockRejectedValueOnce(new ApiError(makeProblem('aaps_limit_reached', 409, 'limit', { limit: 3, resetsAt })));
      const { unmount } = renderApp('/dashboard/aaps', api);
      await screen.findByTestId('aaps-overview');
      const wiz = await openWizard(user);
      await toSummary(user, wiz);
      await user.click(within(wiz).getByTestId('aaps-next'));
      const alert = await within(wiz).findByRole('alert');
      expect(alert).toHaveTextContent(text(hhmm(lang)));
      unmount();
    }
  });

  it('422 validation_error on `variant` (client variant off): step 1, the full variant is chosen, a note says so', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.aapsClientOff = true;
    });
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    const wiz = await openWizard(user);
    await user.click(within(wiz).getAllByRole('radio').find((r) => r.closest('label')?.textContent?.includes(`Client`) || false) ?? within(wiz).getAllByRole('radio').at(-1)!);
    await toSummary(user, wiz);
    await user.click(within(wiz).getByTestId('aaps-next'));
    expect(await within(wiz).findByTestId('aaps-gone')).toHaveTextContent('“client only” variant is not available yet');
  });

  it('a retry repeats the Idempotency-Key and does not create a second key; a changed request gets a new one', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    api.aapsDemo(await subOf(api), 'empty');
    const key = vi.spyOn(api, 'createAapsKey');
    const build = vi.spyOn(api, 'createAapsBuild');
    build.mockRejectedValueOnce(new ApiError(makeProblem('server_error', 503, 'down')));
    renderApp('/dashboard/aaps', api);
    const wiz = await openWizard(user);
    await user.click(within(wiz).getByTestId('aaps-next'));
    await user.type(within(wiz).getByTestId('aaps-key-pw'), 'long-enough-pw');
    await user.click(within(wiz).getByTestId('aaps-next'));
    for (const i of [0, 1, 2]) await user.click(within(wiz).getByTestId(`aaps-consent-${i}`));
    await user.click(within(wiz).getByTestId('aaps-next'));
    await user.click(within(wiz).getByTestId('aaps-next'));
    await within(wiz).findByRole('alert');
    expect(key).toHaveBeenCalledTimes(1);
    await user.click(within(wiz).getByTestId('aaps-next'));
    await screen.findByTestId('aaps-queue');
    expect(key).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledTimes(2);
    const [first, second] = build.mock.calls;
    expect(second![1]).toBe(first![1]);
    expect(second![0].keyId).toBe(first![0].keyId);
    expect(first![1]).toMatch(/^[A-Za-z0-9_:.-]{8,128}$/);
  });
});

describe('AAPS – mock: Idempotency-Key of POST /builds', () => {
  const req = (sub: string, keyId: string, version = '3.4.2.6') => ({ subscriptionId: sub, version, variant: 'full' as const, android: '12+' as const, keyId, consents: { version: '2026-10', accepted: [true, true, true] as [true, true, true] }, notify: false });
  it('the same key + body → the same build (no second one); another body with the key → 422; no key → 400', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const sub = await subOf(api);
    const keyId = (await api.getAaps(sub)).keys[0]!.id;
    const a = await api.createAapsBuild(req(sub, keyId), 'idem-key-0001');
    const b = await api.createAapsBuild(req(sub, keyId), 'idem-key-0001');
    expect(b.id).toBe(a.id);
    expect((await api.listAapsBuilds(sub)).filter((x) => x.id === a.id)).toHaveLength(1);
    await expect(api.createAapsBuild(req(sub, keyId, '3.4.2.5'), 'idem-key-0001')).rejects.toMatchObject({ problem: { status: 422, code: 'idempotency_key_reuse' } });
    await expect(api.createAapsBuild(req(sub, keyId), '')).rejects.toMatchObject({ problem: { status: 400, code: 'idempotency_key_required' } });
  });
});

describe('AAPS – version list refresh (POST /v1/me/aaps/versions/refresh)', () => {
  it('button with a loading state; the second press is throttled: 429 refresh_throttled → disabled with a countdown', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const refresh = vi.spyOn(api, 'refreshAapsVersions');
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    const wiz = await openWizard(user);
    const btn = within(wiz).getByRole('button', { name: 'Refresh the version list' });
    await user.click(btn);
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect((await screen.findAllByText('Version list refreshed')).length).toBeGreaterThan(0);
    await user.click(within(wiz).getByRole('button', { name: 'Refresh the version list' }));
    const wait = await within(wiz).findByTestId('aaps-refresh-wait');
    expect(wait).toHaveTextContent(/You can refresh again in [0-5]:\d\d/);
    expect(within(wiz).getByRole('button', { name: 'Refresh the version list' })).toBeDisabled();
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it('mock: 5 minutes between refreshes, the 429 carries retryAfterSeconds', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const first = await api.refreshAapsVersions();
    expect(first.versions.length).toBeGreaterThan(0);
    await expect(api.refreshAapsVersions()).rejects.toMatchObject({ problem: { status: 429, code: 'refresh_throttled', retryAfterSeconds: expect.any(Number) } });
  });

  it('a generic failure is shown as a problem and does not start a countdown', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    vi.spyOn(api, 'refreshAapsVersions').mockRejectedValue(new ApiError(makeProblem('versions_unavailable', 503, 'down')));
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    const wiz = await openWizard(user);
    await user.click(within(wiz).getByRole('button', { name: 'Refresh the version list' }));
    expect(await within(wiz).findByRole('alert')).toHaveTextContent('temporarily unavailable');
    expect(within(wiz).queryByTestId('aaps-refresh-wait')).not.toBeInTheDocument();
  });
});

describe('AAPS – one-time download link (qrPng is null)', () => {
  const doneApi = async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    api.aapsDemo(await subOf(api), 'done');
    return api;
  };

  it('a link that runs out → "Link wygasł" with the button "Wygenerować nowy link"; it asks the server for a fresh one', async () => {
    await setupI18n('pl');
    const user = userEvent.setup();
    const api = await doneApi();
    const dl = vi.spyOn(api, 'aapsDownload');
    dl.mockResolvedValueOnce({ url: '/v1/aaps/downloads/' + 'a'.repeat(64), expiresAt: new Date(Date.now() + 1200).toISOString(), qrPng: null });
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-done');
    await user.click(screen.getByRole('button', { name: 'Utwórz link na telefon' }));
    expect(await screen.findByTestId('aaps-link-url')).toBeInTheDocument();
    const exp = await screen.findByTestId('aaps-link-expired', undefined, { timeout: 4000 });
    expect(exp).toHaveTextContent('Link wygasł');
    expect(screen.queryByTestId('aaps-link-url')).not.toBeInTheDocument();
    await user.click(within(exp).getByRole('button', { name: 'Wygenerować nowy link' }));
    expect(await screen.findByTestId('aaps-link-url')).toHaveTextContent(/downloads\/[0-9a-f]{64}$/);
    expect(dl).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('aaps-link-expired')).not.toBeInTheDocument();
  });

  it('download_expired (404) from the server is the same state, not a generic error', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = await doneApi();
    vi.spyOn(api, 'aapsDownload').mockRejectedValueOnce(new ApiError(makeProblem('download_expired', 404, 'gone')));
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-done');
    await user.click(screen.getByTestId('aaps-download'));
    expect(await screen.findByTestId('aaps-link-expired')).toHaveTextContent('The link has expired');
    expect(screen.getByRole('button', { name: 'Generate a new link' })).toBeEnabled();
  });

  it('mock: a link works once; a used, unknown or expired token is 404 download_expired', async () => {
    const api = await doneApi();
    const sub = await subOf(api);
    const id = (await api.getAaps(sub)).lastDone!.id;
    const l = await api.aapsDownload(id, sub);
    const token = l.url.split('/').pop()!;
    expect(l.url).toMatch(/^\/v1\/aaps\/downloads\/[0-9a-f]{64}$/);
    expect(l.qrPng).toBeNull();
    expect((await api.redeemAapsDownload(token)).fileName).toMatch(/\.apk$/);
    await expect(api.redeemAapsDownload(token)).rejects.toMatchObject({ problem: { status: 404, code: 'download_expired' } });
    await expect(api.redeemAapsDownload('f'.repeat(64))).rejects.toMatchObject({ problem: { status: 404, code: 'download_expired' } });
  });
});

describe('AAPS – build errors', () => {
  it('aaps_builder_busy: own message (PL / EN / DE), "did not use the limit", retry offered', async () => {
    for (const [lang, h, p] of [
      ['pl', 'Serwer budujący jest zajęty', 'nie zużył dziennego limitu'],
      ['en', 'The build server is busy', 'did not use the daily limit'],
      ['de', 'Der Build-Server ist ausgelastet', 'das Tageslimit nicht verbraucht'],
    ] as const) {
      await setupI18n(lang);
      const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
      const sub = await subOf(api);
      api.aapsDemo(sub, 'error');
      const b = api.getDb().aaps![sub]!.builds[0]!;
      b.error = { code: 'aaps_builder_busy', message: 'The builder is busy', ref: 'build-7f3a', countsToLimit: false };
      const { unmount } = renderApp('/dashboard/aaps', api);
      const err = await screen.findByTestId('aaps-error');
      expect(err).toHaveTextContent(h);
      expect(screen.getByTestId('aaps-error-p')).toHaveTextContent(p);
      expect(screen.getByTestId('aaps-error-p')).toHaveTextContent('build-7f3a');
      expect(screen.getByTestId('aaps-retry')).toBeInTheDocument();
      unmount();
    }
  });
});

describe('AAPS – keys', () => {
  it('backup has no body by default; a 422 on `password` opens the password dialog and the backup is repeated with it', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => {
      seedCustomer(db, { menu: 'all' });
      db.aapsBackupRequirePassword = true;
    });
    const real = api.aapsKeyBackup.bind(api);
    const spy = vi.spyOn(api, 'aapsKeyBackup').mockImplementation(async (id, sub, pw) => ({ ...(await real(id, sub, pw)), url: '#done' }));
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    await user.click(screen.getByRole('button', { name: 'Keys & files' }));
    const row = (await screen.findAllByTestId('aaps-key-row'))[0]!;
    await user.click(within(row).getByRole('button', { name: /backup|copy/i }));
    const dlg = await screen.findByTestId('aaps-backup-pw');
    expect(spy.mock.calls[0]).toEqual([expect.any(String), expect.any(String), undefined]);
    expect(within(dlg).getByTestId('aaps-backup-pw-go')).toBeDisabled();
    await user.type(within(dlg).getByTestId('aaps-backup-pw-input'), 'secret-pw-1');
    await user.click(within(dlg).getByTestId('aaps-backup-pw-go'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    expect(spy.mock.calls[1]).toEqual([expect.any(String), expect.any(String), 'secret-pw-1']);
    await waitFor(() => expect(screen.queryByTestId('aaps-backup-pw')).not.toBeInTheDocument());
  });

  it('a key file over 256 KB is refused in the upload dialog before any request', async () => {
    await setupI18n('en');
    const user = userEvent.setup();
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const up = vi.spyOn(api, 'uploadAapsKey');
    renderApp('/dashboard/aaps', api);
    await screen.findByTestId('aaps-overview');
    await user.click(screen.getByRole('button', { name: 'Keys & files' }));
    await user.click(await screen.findByTestId('aaps-upload-open'));
    const dlg = await screen.findByTestId('aaps-upload');
    await user.upload(within(dlg).getByTestId('aaps-upload-file'), new File([new Uint8Array(300 * 1024)], 'big.jks'));
    await user.type(within(dlg).getByTestId('aaps-upload-pw'), 'pw');
    expect(within(dlg).getByTestId('aaps-upload-big')).toHaveTextContent('max. 256 KB');
    expect(within(dlg).getByTestId('aaps-upload-save')).toBeDisabled();
    expect(up).not.toHaveBeenCalled();
  });

  it('mock: key limit per person → 409 aaps_key_limit_reached with `limit`; an upload over 256 KiB is refused', async () => {
    const api = makeApi((db) => seedCustomer(db, { menu: 'all' }));
    const sub = await subOf(api);
    let err: unknown;
    for (let i = 0; i < 8 && !err; i += 1) await api.createAapsKey({ subscriptionId: sub, name: `k${i}`, password: 'long-enough-pw' }).catch((e: unknown) => { err = e; });
    expect(err).toMatchObject({ problem: { status: 409, code: 'aaps_key_limit_reached', limit: 5 } });
    await expect(api.uploadAapsKey({ subscriptionId: sub, name: 'x', password: 'pw', file: new File([new Uint8Array(300 * 1024)], 'x.jks') })).rejects.toMatchObject({ problem: { status: 413 } });
  });
});
