import { afterEach, describe, expect, it } from 'vitest';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { PW, buildRow, postBuild, runToEnd, setup, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

describe('AAPS: pełna ścieżka zlecenia (klucz → zlecenie → budowanie → podpis → pobranie)', () => {
  it('stan, wersje, klucz zaszyfrowany, zlecenie, host, pobranie jednorazowe, mail', async () => {
    f = await setup();
    const { h, token, subscriptionId } = f;
    const st = await h.api('GET', `/v1/me/aaps?subscriptionId=${subscriptionId}`, { token });
    expect(st.status).toBe(200);
    expect(st.json).toMatchObject({ subscriptionId, eligible: true, installed: null, active: null, last: null, lastDone: null, consentVersion: '2026-10', notify: ['email'] });
    expect(st.json.latest).toMatchObject({ version: '3.4.2.0', channel: 'stable' });
    expect(st.json.limits).toMatchObject({ buildsToday: 0, buildsPerDay: 3, storageLimitMb: 500, filesMax: 5, fileDays: 30 });
    expect(st.json.keys).toHaveLength(1);
    expect(st.json.keys[0]).toMatchObject({ name: 'Klucz testowy', origin: 'generated', usedInBuilds: 0, inUse: false });

    // klucz w bazie: tylko szyfrogram, bez hasła i bez PKCS#12 w jawnej postaci
    const kr = (await h.ctx.db.query('SELECT * FROM aaps_keys')).rows[0];
    expect(kr.blob.includes(Buffer.from(PW))).toBe(false);
    expect(kr.wrapped_dek.startsWith('v1:')).toBe(true);
    expect(JSON.stringify(kr)).not.toContain(PW);

    const created = await postBuild(f, { notify: true });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ status: 'queued', stage: 'queued', keyName: 'Klucz testowy', queue: { position: 1, running: 0, waiting: 0 } });
    const id = created.json.id as string;

    await runToEnd(h);
    const done = await h.api('GET', `/v1/me/aaps/builds/${id}`, { token });
    expect(done.json).toMatchObject({ status: 'done', stage: 'done', progress: 100, error: null, queue: null });
    expect(done.json.file).toMatchObject({ fileName: 'aaps-3.4.2.0-full.apk' });
    expect(done.json.file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(done.json.source).toMatchObject({ tag: '3.4.2.0', url: expect.stringContaining('github.com/nightscout/AndroidAPS/tree/3.4.2.0') });
    expect(JSON.stringify(done.json.logs)).not.toContain(PW);
    // klucz został przekazany hostowi dopiero na etapie podpisu i zniknął; w vaultcie jest tylko app.apk
    expect(h.aaps.runner.host.lastKey?.storePass).toBe(PW);
    expect(await h.aaps.runner.keyDirExists(id)).toBe(false);

    const stDone = await h.api('GET', '/v1/me/aaps', { token });
    expect(stDone.json.lastDone.id).toBe(id);
    expect(stDone.json.files).toHaveLength(1);
    expect(stDone.json.keys[0]).toMatchObject({ usedInBuilds: 1, inUse: true });
    expect(stDone.json.limits.buildsToday).toBe(1);

    // mail „gotowe”: bez linku do pobrania
    const mail = (await h.ctx.db.query(`SELECT template, payload FROM email_outbox WHERE template='aaps_build_done'`)).rows;
    expect(mail).toHaveLength(1);
    expect(JSON.stringify(mail[0].payload)).not.toContain('/downloads/');

    // pobranie: link jednorazowy
    const dl = await h.api('POST', `/v1/me/aaps/builds/${id}/download`, { token });
    expect(dl.status).toBe(200);
    expect(dl.json.qrPng).toBeNull();
    const path = new URL(dl.json.url).pathname;
    expect(path).toMatch(/^\/v1\/aaps\/downloads\//);
    const res = await h.app.inject({ method: 'GET', url: path });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.rawPayload.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))).toBe(true);
    expect(res.headers['content-disposition']).toContain('aaps-3.4.2.0-full.apk');
    const again = await h.app.inject({ method: 'GET', url: path });
    expect(again.statusCode).toBe(404);
    expect(again.json().code).toBe('download_expired');
  });

  it('okno budowania: poza oknem zlecenie czeka w kolejce, w oknie startuje; ETA uwzględnia okno', async () => {
    f = await setup({}, '2026-01-15T10:00:00.000Z'); // 11:00 w Warszawie
    const { h } = f;
    const c = await postBuild(f);
    expect(c.status).toBe(201);
    expect(c.json.queue.etaStartAt).toBe('2026-01-16T01:00:00.000Z'); // następne 02:00 w Warszawie
    const t1 = await aapsDispatcherTick(h.ctx);
    expect(t1.skipped).toBe('outside_window');
    expect((await buildRow(h, c.json.id)).status).toBe('queued');
    h.clock.set('2026-01-16T01:00:00.000Z');
    const t2 = await aapsDispatcherTick(h.ctx);
    expect(t2.started).toBe(c.json.id);
    const b = await h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await h.tokenFor(f.accountId) });
    expect(b.json).toMatchObject({ status: 'building', stage: 'fetch', queue: null, waitedMin: 900 });
  });
});
