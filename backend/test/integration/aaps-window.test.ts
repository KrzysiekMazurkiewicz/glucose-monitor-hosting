import { afterEach, describe, expect, it } from 'vitest';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { buildRow, makeAdmin, postBuild, runToEnd, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

const W = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };

describe('okno budowania: panel admina (GET/PUT /v1/admin/aaps/build-window)', () => {
  it('domyślne okno z env (02:00–05:00 Europe/Warsaw, codziennie) + next_window_start z offsetem strefy okna', async () => {
    f = await setup({}, '2026-10-02T10:00:00.000Z'); // 12:00 CEST
    const admin = await makeAdmin(f.h);
    const r = await f.h.api('GET', '/v1/admin/aaps/build-window', { token: admin.token });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ...W, next_window_start: '2026-10-03T02:00:00+02:00' });
  });

  it('PUT zapisuje okno, zwraca je z next_window_start, wpis w dzienniku audytu bez sekretów; GET i widok klienta pokazują to samo', async () => {
    f = await setup({}, '2026-10-02T10:00:00.000Z');
    const { h, token } = f;
    const admin = await makeAdmin(h);
    const body = { enabled: true, start: '23:30', end: '06:15', timezone: 'Europe/London', days: [5, 1, 3] };
    const put = await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body });
    expect(put.status).toBe(200);
    expect(put.json).toMatchObject({ enabled: true, start: '23:30', end: '06:15', timezone: 'Europe/London', days: [1, 3, 5] });
    expect(put.json.next_window_start).toBe('2026-10-02T23:30:00+01:00'); // piątek, BST
    expect((await h.api('GET', '/v1/admin/aaps/build-window', { token: admin.token })).json).toEqual(put.json);
    const view = await h.api('GET', '/v1/me/aaps/builder', { token });
    expect(view.status).toBe(200);
    expect(view.json.window).toEqual({ enabled: true, start: '23:30', end: '06:15', timezone: 'Europe/London', days: [1, 3, 5] });
    expect(view.json.next_window_start).toBe('2026-10-02T23:30:00+01:00');
    expect(view.json).toMatchObject({ builderEnabled: true, available: true, inWindow: false, queue: { running: 0, waiting: 0 } });
    const aud = (await h.ctx.db.query(`SELECT * FROM audit_log WHERE action='aaps.build_window.update'`)).rows;
    expect(aud).toHaveLength(1);
    expect(aud[0]).toMatchObject({ actor_type: 'admin', actor_id: admin.id, entity_type: 'aaps_settings' });
    expect(aud[0].meta.before).toMatchObject(W);
    expect(aud[0].meta.after.days).toEqual([1, 3, 5]);
  });

  it('enabled=false = cała doba: next_window_start null, ETA = teraz, zlecenie startuje poza „oknem”', async () => {
    f = await setup({}, '2026-10-02T10:00:00.000Z');
    const { h, token } = f;
    const admin = await makeAdmin(h);
    const put = await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body: { ...W, enabled: false } });
    expect(put.json).toMatchObject({ enabled: false, next_window_start: null });
    const c = await postBuild(f);
    expect(Math.abs(Date.parse(c.json.queue.etaStartAt) - h.clock.now().getTime())).toBeLessThan(1000);
    expect((await h.api('GET', '/v1/me/aaps/builder', { token })).json).toMatchObject({ next_window_start: null, inWindow: true });
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
  });

  it.each([
    [{ start: '2:00' }, 'start', 'format'], [{ start: '24:00' }, 'start', 'format'], [{ start: '' }, 'start', 'required'], [{ end: '05:60' }, 'end', 'format'],
    [{ start: '05:00', end: '05:00' }, 'end', 'same'], [{ timezone: 'Mars/Olympus' }, 'timezone', 'invalid'], [{ timezone: '+01:00' }, 'timezone', 'invalid'],
    [{ days: [] }, 'days', 'empty'], [{ days: [0, 1] }, 'days', 'invalid'], [{ days: [1, 1] }, 'days', 'invalid'], [{ days: [8] }, 'days', 'invalid'], [{ enabled: 'tak' }, 'enabled', 'invalid'],
  ])('PUT %j → 422 aaps_window_invalid z errors[] {field:%s, code:%s}; nic się nie zapisuje', async (patch, field, code) => {
    f = await setup();
    const { h } = f;
    const admin = await makeAdmin(h);
    const r = await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body: { ...W, ...patch } });
    expect(r.status).toBe(422);
    expect(r.json.code).toBe('aaps_window_invalid');
    expect(r.json.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field, code })]));
    expect(Number((await h.ctx.db.query(`SELECT count(*) AS n FROM aaps_settings WHERE key='build_window'`)).rows[0].n)).toBe(0);
    expect(Number((await h.ctx.db.query(`SELECT count(*) AS n FROM audit_log WHERE action='aaps.build_window.update'`)).rows[0].n)).toBe(0);
  });

  it('brakujące pola → required; okno przez północ (start > end) jest poprawne', async () => {
    f = await setup();
    const { h } = f;
    const admin = await makeAdmin(h);
    const r = await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body: {} });
    expect(r.status).toBe(422);
    expect(r.json.errors.map((e: any) => `${e.field}:${e.code}`).sort()).toEqual(['days:required', 'enabled:required', 'end:required', 'start:required', 'timezone:required']);
    expect((await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body: { ...W, start: '22:00', end: '06:00' } })).status).toBe(200);
  });

  it('klient → 403 aaps_window_forbidden (GET i PUT), admin bez 2FA → 403 admin_2fa_required, brak sesji → 401; okno się nie zmienia', async () => {
    f = await setup();
    const { h, token } = f;
    const admin = await makeAdmin(h);
    for (const [m, body] of [['GET', undefined], ['PUT', { ...W, start: '01:00' }]] as const) {
      const r = await h.api(m, '/v1/admin/aaps/build-window', { token, body });
      expect(r.status, m).toBe(403);
      expect(r.json.code).toBe('aaps_window_forbidden');
      const r2 = await h.api(m, '/v1/admin/aaps/build-window', { token: admin.tokenNo2fa, body });
      expect(r2.status, m).toBe(403);
      expect(r2.json.code).toBe('admin_2fa_required');
      expect((await h.api(m, '/v1/admin/aaps/build-window', { body })).status, m).toBe(401);
    }
    expect((await h.api('GET', '/v1/admin/aaps/build-window', { token: admin.token })).json.start).toBe('02:00');
  });

  it('widok klienta jest tylko do odczytu: PUT/POST/DELETE na /v1/me/aaps/builder nie istnieją', async () => {
    f = await setup();
    const { h, token } = f;
    for (const m of ['PUT', 'POST', 'DELETE', 'PATCH']) expect((await h.api(m, '/v1/me/aaps/builder', { token, body: W })).status, m).toBe(404);
  });
});

describe('okno budowania: dyspozytor', () => {
  it('start tylko w oknie: granice 02:00 (włącznie) i 05:00 (wyłącznie) w czasie Warszawy', async () => {
    f = await setup({}, '2026-01-15T00:59:00.000Z'); // 01:59
    const { h } = f;
    const c = await postBuild(f);
    expect((await aapsDispatcherTick(h.ctx)).skipped).toBe('outside_window');
    h.clock.set('2026-01-15T01:00:00.000Z'); // 02:00
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
  });

  it('po 05:00 kolejne zlecenie czeka do następnego okna', async () => {
    f = await setup({}, '2026-01-15T03:59:00.000Z'); // 04:59
    const { h } = f;
    await postBuild(f);
    h.clock.set('2026-01-15T04:00:00.000Z'); // 05:00
    const t = await aapsDispatcherTick(h.ctx);
    expect(t.skipped).toBe('outside_window');
    expect(t.started).toBeNull();
  });

  it('zmiana okna NIE przerywa trwającego budowania (kończy się mimo zamkniętego okna), a nowe zlecenie czeka', async () => {
    f = await setup();
    const { h } = f;
    const admin = await makeAdmin(h);
    const c = await postBuild(f);
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
    expect((await h.api('PUT', '/v1/admin/aaps/build-window', { token: admin.token, body: { ...W, start: '12:00', end: '13:00' } })).status).toBe(200); // 02:30 jest już poza oknem
    await runToEnd(h);
    expect((await buildRow(h, c.json.id)).status).toBe('done');
    const d = await postBuild(f);
    expect(d.status).toBe(201);
    expect((await aapsDispatcherTick(h.ctx)).skipped).toBe('outside_window');
  });

  it('dni tygodnia liczone w strefie okna (nie UTC): okno tylko w poniedziałek – niedziela 23:30 UTC to już poniedziałek 00:30 w Warszawie', async () => {
    f = await setup({ AAPS_BUILD_WINDOW: '00:00-01:00', AAPS_BUILD_WINDOW_DAYS: '1' }, '2026-01-11T23:30:00.000Z');
    const { h } = f;
    const c = await postBuild(f);
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
  });

  it('dni tygodnia: wtorek poza listą → czeka; ETA wskazuje najbliższy poniedziałek', async () => {
    f = await setup({ AAPS_BUILD_WINDOW: '02:00-05:00', AAPS_BUILD_WINDOW_DAYS: '1' }, '2026-01-13T01:30:00.000Z'); // wtorek 02:30
    const { h } = f;
    const c = await postBuild(f);
    expect(c.json.queue.etaStartAt).toBe('2026-01-19T01:00:00.000Z');
    expect((await aapsDispatcherTick(h.ctx)).skipped).toBe('outside_window');
  });

  it('DST marzec: w dniu przestawienia (29.03.2026) okno 02–05 otwiera się o 03:00 lokalnie (01:00 UTC)', async () => {
    f = await setup({}, '2026-03-29T00:30:00.000Z'); // 01:30 CET
    const { h } = f;
    const c = await postBuild(f);
    expect(c.json.queue.etaStartAt).toBe('2026-03-29T01:00:00.000Z');
    expect((await aapsDispatcherTick(h.ctx)).skipped).toBe('outside_window');
    h.clock.set('2026-03-29T01:00:00.000Z');
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
  });

  it('DST październik: 25.10.2026 okno jest otwarte od 00:00 UTC (02:00 CEST), a po przestawieniu zamyka się o 04:00 UTC (05:00 CET)', async () => {
    f = await setup({}, '2026-10-25T03:59:00.000Z');
    const { h } = f;
    const c = await postBuild(f);
    expect((await aapsDispatcherTick(h.ctx)).started).toBe(c.json.id);
    expect((await buildRow(h, c.json.id)).status).toBe('building');
  });

  it('ETA z kolejką: drugie zlecenie startuje po mediane czasu pierwszego i w oknie; poza oknem – następny start okna', async () => {
    f = await setup({ AAPS_DEFAULT_BUILD_MINUTES: '60' }, '2026-01-15T03:30:00.000Z'); // 04:30 – pół godziny do końca okna
    const { h, token } = f;
    const c1 = await postBuild(f);
    expect(c1.json.queue.etaStartAt).toBe('2026-01-15T03:30:00.000Z'); // w oknie: teraz
    const u2 = await h.signup();
    const { freeOrder, createKey, buildBody } = await import('../helpers/aaps.js');
    const sub2 = await freeOrder(h, u2.token);
    const k2 = await createKey(h, u2.token, sub2);
    const c2 = await h.api('POST', '/v1/me/aaps/builds', { token: u2.token, headers: { 'idempotency-key': 'second-user-key-1' }, body: buildBody({ subscriptionId: sub2, keyId: k2.id }) });
    expect(c2.status).toBe(201);
    // pierwsze kończy się najwcześniej 05:30 (po oknie) → drugie dopiero w następnym oknie, 02:00 CET następnego dnia
    expect(c2.json.queue).toMatchObject({ position: 2, waiting: 1 });
    expect(c2.json.queue.etaStartAt).toBe('2026-01-16T01:00:00.000Z');
    expect(c2.json.etaFinishAt).toBe('2026-01-16T02:00:00.000Z');
    void token;
  });
});
