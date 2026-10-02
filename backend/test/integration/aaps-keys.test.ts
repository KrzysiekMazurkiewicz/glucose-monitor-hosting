import { afterEach, describe, expect, it } from 'vitest';
import { buildJksForTest, parseKeystore } from '../../src/services/aaps/keystore.js';
import { PW, addUser, buildRow, createKey, freshKeystore, postBuild, runToEnd, setup, uploadKeyReq, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

describe('AAPS: klucze podpisu', () => {
  it('klucz zaszyfrowany w bazie (koperta); hasło/PKCS#12 nie występuje w API, audycie ani dzienniku; lista kluczy bez materiału', async () => {
    f = await setup();
    const { h, token } = f;
    const row = (await h.ctx.db.query('SELECT * FROM aaps_keys')).rows[0];
    expect(row.blob.includes(Buffer.from(PW))).toBe(false);
    expect(row.blob.includes(Buffer.from('aaps'))).toBe(false); // alias też tylko w szyfrogramie
    const st = await h.api('GET', '/v1/me/aaps', { token });
    const dump = JSON.stringify(st.json);
    for (const needle of [PW, 'p12', 'wrapped', 'storepass', 'PRIVATE KEY']) expect(dump).not.toContain(needle);
    expect(st.json.keys[0].fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    await postBuild(f);
    await runToEnd(h);
    const audit = JSON.stringify((await h.ctx.db.query('SELECT * FROM audit_log')).rows);
    expect(audit).not.toContain(PW);
    const builds = JSON.stringify((await h.ctx.db.query('SELECT * FROM aaps_builds')).rows);
    expect(builds).not.toContain(PW);
    expect(JSON.stringify((await h.ctx.db.query('SELECT payload FROM email_outbox')).rows)).not.toContain(PW);
  });

  it('wgranie PKCS#12 i JKS (multipart) → 201 origin=uploaded, ten sam odcisk; klucz da się potem użyć do zlecenia', async () => {
    f = await setup();
    const { h } = f;
    const g = await freshKeystore('upload-pass-123');
    const r1 = await uploadKeyReq(f, { subscriptionId: f.subscriptionId, name: 'Mój p12', password: 'upload-pass-123' }, { name: 'a.p12', data: g.p12 });
    expect(r1.status).toBe(201);
    expect(r1.json).toMatchObject({ name: 'Mój p12', origin: 'uploaded', fingerprint: g.fingerprint });
    const parsed = parseKeystore(g.p12, 'upload-pass-123');
    const jks = buildJksForTest(parsed.pkcs8, parsed.certDer, 'moj', 'jks-pass-1234');
    const r2 = await uploadKeyReq(f, { subscriptionId: f.subscriptionId, name: 'Mój jks', password: 'jks-pass-1234' }, { name: 'a.jks', data: jks });
    expect(r2.status).toBe(201);
    expect(r2.json.fingerprint).toBe(g.fingerprint);
    const dbRow = (await h.ctx.db.query('SELECT blob FROM aaps_keys WHERE id=$1', [r1.json.id])).rows[0];
    expect(dbRow.blob.includes(Buffer.from('upload-pass-123'))).toBe(false);
    const c = await postBuild(f, { keyId: r1.json.id });
    expect(c.status).toBe(201);
    await runToEnd(h);
    expect(h.aaps.runner.host.lastKey?.storePass).toBe('upload-pass-123');
  });

  it('zły plik / złe hasło → 422 aaps_key_invalid (cause), brak pliku → 422 validation_error(file); nic się nie zapisuje; hasło nie wraca w odpowiedzi', async () => {
    f = await setup();
    const { h } = f;
    const g = await freshKeystore('upload-pass-123');
    const base = { subscriptionId: f.subscriptionId, name: 'x' };
    const wrong = await uploadKeyReq(f, { ...base, password: 'zle-haslo-9999' }, { name: 'a.p12', data: g.p12 });
    expect(wrong.status).toBe(422);
    expect(wrong.json).toMatchObject({ code: 'aaps_key_invalid', cause: 'bad_password' });
    expect(JSON.stringify(wrong.json)).not.toContain('zle-haslo-9999');
    const junk = await uploadKeyReq(f, { ...base, password: 'upload-pass-123' }, { name: 'a.txt', data: Buffer.from('to na pewno nie jest keystore, tylko zwykły tekst') });
    expect(junk.status).toBe(422);
    expect(junk.json).toMatchObject({ code: 'aaps_key_invalid', cause: 'not_keystore' });
    const none = await uploadKeyReq(f, { ...base, password: 'upload-pass-123' });
    expect(none.status).toBe(422);
    expect(none.json.errors[0]).toMatchObject({ field: 'file' });
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM aaps_keys')).rows[0].n)).toBe(1);
  });

  it('upload: za duży plik → 413; multipart na innej trasie → 415; bez sesji → 401', async () => {
    f = await setup();
    const big = await uploadKeyReq(f, { subscriptionId: f.subscriptionId, name: 'x', password: 'upload-pass-123' }, { name: 'a.p12', data: Buffer.alloc(300 * 1024, 1) });
    expect([413]).toContain(big.status);
    const mp = (await import('../helpers/aaps.js')).multipart({ a: 'b' });
    const other = await f.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys', headers: { authorization: `Bearer ${f.token}`, 'content-type': mp.contentType }, payload: mp.payload });
    expect(other.statusCode).toBe(415);
    const anon = await f.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys/upload', headers: { 'content-type': mp.contentType }, payload: mp.payload });
    expect(anon.statusCode).toBe(401);
  });

  it('limit liczby kluczy na osobę → 409 aaps_key_limit_reached; walidacja nazwy i hasła', async () => {
    f = await setup({ AAPS_KEYS_MAX: '2' });
    const { h, token, subscriptionId } = f;
    await createKey(h, token, subscriptionId, 'Drugi');
    const r = await h.api('POST', '/v1/me/aaps/keys', { token, body: { subscriptionId, name: 'Trzeci', password: PW } });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'aaps_key_limit_reached', limit: 2 });
    for (const body of [{ subscriptionId, name: '', password: PW }, { subscriptionId, name: 'ok', password: 'krotkie' }, { subscriptionId, name: 'ok', password: PW, extra: 1 }, { name: 'ok', password: PW }]) {
      const v = await h.api('POST', '/v1/me/aaps/keys', { token, body });
      expect(v.status).toBe(422);
      expect(v.json.code).toBe('validation_error');
    }
  });

  it('idempotencja POST /keys: ten sam Idempotency-Key = jeden klucz (replay), inne ciało = 422 idempotency_key_reuse', async () => {
    f = await setup();
    const { h, token, subscriptionId } = f;
    const hd = { 'idempotency-key': 'key-create-0001' };
    const a = await h.api('POST', '/v1/me/aaps/keys', { token, headers: hd, body: { subscriptionId, name: 'Idem', password: PW } });
    const b = await h.api('POST', '/v1/me/aaps/keys', { token, headers: hd, body: { subscriptionId, name: 'Idem', password: PW } });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.json.id).toBe(a.json.id);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(Number((await h.ctx.db.query(`SELECT count(*) AS n FROM aaps_keys WHERE name='Idem'`)).rows[0].n)).toBe(1);
    const c = await h.api('POST', '/v1/me/aaps/keys', { token, headers: hd, body: { subscriptionId, name: 'Inny', password: PW } });
    expect(c.status).toBe(422);
    expect(c.json.code).toBe('idempotency_key_reuse');
  });

  it('kopia zapasowa: bez hasła (domyślnie) i z hasłem; złe hasło = 422; link jednorazowy z poprawnym PKCS#12; znacznik backup_exported_at', async () => {
    f = await setup();
    const { h, token, keyId } = f;
    const bad = await h.api('POST', `/v1/me/aaps/keys/${keyId}/backup`, { token, body: { password: 'zle-haslo-9999' } });
    expect(bad.status).toBe(422);
    expect(bad.json.errors[0].field).toBe('password');
    const ok = await h.api('POST', `/v1/me/aaps/keys/${keyId}/backup`, { token, body: { password: PW } });
    expect(ok.status).toBe(200);
    const path = new URL(ok.json.url).pathname;
    const res = await h.app.inject({ method: 'GET', url: path });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/x-pkcs12');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(parseKeystore(res.rawPayload, PW).alias).toBe('aaps');
    expect((await h.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    expect((await h.ctx.db.query('SELECT backup_exported_at FROM aaps_keys WHERE id=$1', [keyId])).rows[0].backup_exported_at).not.toBeNull();
    const nopw = await h.api('POST', `/v1/me/aaps/keys/${keyId}/backup`, { token });
    expect(nopw.status).toBe(200);
  });

  it('AAPS_BACKUP_REQUIRE_PASSWORD=true: kopia bez hasła → 422', async () => {
    f = await setup({ AAPS_BACKUP_REQUIRE_PASSWORD: 'true' });
    const r = await f.h.api('POST', `/v1/me/aaps/keys/${f.keyId}/backup`, { token: f.token });
    expect(r.status).toBe(422);
    expect(r.json.errors[0].field).toBe('password');
  });

  it('usuwanie klucza: 409 aaps_key_in_use przy zleceniu w kolejce; po anulowaniu 204 i wiersz znika (crypto-shred); powtórka = 404', async () => {
    f = await setup();
    const { h, token, keyId } = f;
    const c = await postBuild(f);
    const used = await h.api('DELETE', `/v1/me/aaps/keys/${keyId}`, { token });
    expect(used.status).toBe(409);
    expect(used.json.code).toBe('aaps_key_in_use');
    expect((await h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token })).status).toBe(204);
    expect((await h.api('DELETE', `/v1/me/aaps/keys/${keyId}`, { token })).status).toBe(204);
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM aaps_keys WHERE id=$1', [keyId])).rows[0].n)).toBe(0);
    expect((await h.api('DELETE', `/v1/me/aaps/keys/${keyId}`, { token })).json.code).toBe('aaps_key_not_found');
  });
});

describe('AAPS: izolacja kont (brak IDOR)', () => {
  it('cudze: klucz, zlecenie, plik, pobranie, anulowanie, kopia, usuwanie → 404; własne zasoby nietknięte', async () => {
    f = await setup();
    const { h } = f;
    const c = await postBuild(f);
    await runToEnd(h);
    await (await import('../helpers/aaps.js')).refreshToken(f);
    const other = await addUser(h);
    const t = other.token;
    const id = c.json.id as string;
    const checks: [string, string, string][] = [
      ['GET', `/v1/me/aaps/builds/${id}`, 'aaps_build_not_found'],
      ['DELETE', `/v1/me/aaps/builds/${id}`, 'aaps_build_not_found'],
      ['POST', `/v1/me/aaps/builds/${id}/download`, 'aaps_build_not_found'],
      ['DELETE', `/v1/me/aaps/files/${id}`, 'aaps_build_not_found'],
      ['POST', `/v1/me/aaps/keys/${f.keyId}/backup`, 'aaps_key_not_found'],
      ['DELETE', `/v1/me/aaps/keys/${f.keyId}`, 'aaps_key_not_found'],
    ];
    for (const [m, u, code] of checks) {
      const r = await h.api(m, u, { token: t });
      expect(r.status, `${m} ${u}`).toBe(404);
      expect(r.json.code).toBe(code);
    }
    // własne zlecenie z cudzym kluczem / cudza subskrypcja
    const mine = await h.api('POST', '/v1/me/aaps/builds', { token: t, headers: { 'idempotency-key': 'other-user-key-1' }, body: { subscriptionId: other.subscriptionId, version: '3.4.2.0', variant: 'full', android: '12+', keyId: f.keyId, consents: { version: '2026-10', accepted: [true, true, true] }, notify: false } });
    expect(mine.status).toBe(404);
    expect(mine.json.code).toBe('aaps_key_not_found');
    const foreignSub = await h.api('GET', `/v1/me/aaps?subscriptionId=${f.subscriptionId}`, { token: t });
    expect(foreignSub.status).toBe(404);
    const keyForeignSub = await h.api('POST', '/v1/me/aaps/keys', { token: t, body: { subscriptionId: f.subscriptionId, name: 'x', password: PW } });
    expect(keyForeignSub.status).toBe(404);
    // listy tylko własne
    expect((await h.api('GET', '/v1/me/aaps/builds', { token: t })).json).toEqual([]);
    expect((await h.api('GET', '/v1/me/aaps', { token: t })).json.keys).toHaveLength(1);
    expect((await buildRow(h, id)).status).toBe('done');
    expect(Number((await h.ctx.db.query('SELECT count(*) AS n FROM aaps_keys WHERE id=$1', [f.keyId])).rows[0].n)).toBe(1);
  });

  it('zły UUID w ścieżce = 404 z kodem zasobu (nie 500/422); trasy wymagają sesji klienta (401 bez sesji)', async () => {
    f = await setup();
    const { h, token } = f;
    expect((await h.api('GET', '/v1/me/aaps/builds/nie-uuid', { token })).json.code).toBe('aaps_build_not_found');
    expect((await h.api('DELETE', '/v1/me/aaps/keys/..%2F..%2Fetc', { token })).status).toBe(404);
    for (const [m, u] of [['GET', '/v1/me/aaps'], ['GET', '/v1/me/aaps/builder'], ['GET', '/v1/me/aaps/versions'], ['POST', '/v1/me/aaps/builds'], ['POST', '/v1/me/aaps/keys']] as const)
      expect((await h.api(m, u)).status, u).toBe(401);
  });

  it('token pobrania: nie do odgadnięcia (zły format = 404 download_expired), wygasa po TTL, jest jednorazowy', async () => {
    f = await setup();
    const { h, token } = f;
    const c = await postBuild(f);
    await runToEnd(h);
    const dl = await h.api('POST', `/v1/me/aaps/builds/${c.json.id}/download`, { token });
    const p = new URL(dl.json.url).pathname;
    expect((await h.app.inject({ method: 'GET', url: '/v1/aaps/downloads/abc' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: `/v1/aaps/downloads/${'A'.repeat(43)}` })).json().code).toBe('download_expired');
    h.clock.advance(11 * 60_000);
    const late = await h.app.inject({ method: 'GET', url: p });
    expect(late.statusCode).toBe(404);
    expect(late.json().code).toBe('download_expired');
    const dl2 = await h.api('POST', `/v1/me/aaps/builds/${c.json.id}/download`, { token: await h.tokenFor(f.accountId) });
    expect((await h.app.inject({ method: 'GET', url: new URL(dl2.json.url).pathname })).statusCode).toBe(200);
  });
});
