/*
 * Izolacja OSÓB (subskrypcji) w obrębie jednego konta: każda osoba widzi tylko swoje klucze, zlecenia, logi, pliki i linki (kontekst: ?subscriptionId=).
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRow, createKey, freeOrder, refreshToken, runToEnd, setup, buildBody, type AapsFixture } from '../helpers/aaps.js';

let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

const idem = () => `fx-idem-${randomUUID().slice(0, 12)}`;
async function doneBuild(x: AapsFixture, who: { subscriptionId?: string; keyId?: string } = {}) {
  const r = await x.h.api('POST', '/v1/me/aaps/builds', { token: x.token, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: who.subscriptionId ?? x.subscriptionId, keyId: who.keyId ?? x.keyId }) });
  expect(r.status).toBe(201);
  await runToEnd(x.h);
  expect((await buildRow(x.h, r.json.id)).status).toBe('done');
  return r.json.id as string;
}

describe('osoby (subskrypcje) jednego konta: każda widzi tylko swoje klucze, zlecenia, logi, pliki i linki', () => {
  async function twoPeople() {
    const a = await setup();
    await refreshToken(a);
    const subB = await freeOrder(a.h, a.token);
    const keyB = await createKey(a.h, a.token, subB, 'Klucz osoby B');
    const buildA = await doneBuild(a);
    const buildB = await doneBuild(a, { subscriptionId: subB, keyId: keyB.id });
    return { a, subA: a.subscriptionId, keyA: a.keyId, subB, keyB: keyB.id, buildA, buildB };
  }
  const q = (sub: string) => `?subscriptionId=${sub}`;

  it('osoba B (kontekst ?subscriptionId=B) dostaje 404 na cudzy klucz, zlecenie, log, plik i link; własne zasoby działają', async () => {
    const t = await twoPeople();
    f = t.a;
    const api = (m: string, url: string, body?: unknown) => t.a.h.api(m, url, { token: t.a.token, body });
    const nf = (r: { status: number; json: any }, code: string) => { expect(r.status).toBe(404); expect(r.json.code).toBe(code); };

    nf(await api('GET', `/v1/me/aaps/builds/${t.buildA}${q(t.subB)}`), 'aaps_build_not_found'); // zlecenie i jego log (logs w DTO)
    nf(await api('POST', `/v1/me/aaps/builds/${t.buildA}/download${q(t.subB)}`), 'aaps_build_not_found'); // link
    nf(await api('DELETE', `/v1/me/aaps/builds/${t.buildA}${q(t.subB)}`), 'aaps_build_not_found');
    nf(await api('DELETE', `/v1/me/aaps/files/${t.buildA}${q(t.subB)}`), 'aaps_build_not_found'); // plik
    nf(await api('POST', `/v1/me/aaps/keys/${t.keyA}/backup${q(t.subB)}`, { password: 'korzystne-haslo-123' }), 'aaps_key_not_found'); // kopia klucza
    nf(await api('DELETE', `/v1/me/aaps/keys/${t.keyA}${q(t.subB)}`), 'aaps_key_not_found'); // klucz
    // odpowiedź jest taka sama jak dla nieistniejącego id (brak wycieku istnienia)
    const ghost = await api('GET', `/v1/me/aaps/builds/${randomUUID()}${q(t.subB)}`);
    const real = await api('GET', `/v1/me/aaps/builds/${t.buildA}${q(t.subB)}`);
    expect({ ...real.json, instance: undefined, requestId: undefined, request_id: undefined }).toEqual({ ...ghost.json, instance: undefined, requestId: undefined, request_id: undefined });

    // nic nie zostało ruszone: właściciel nadal ma plik i klucz
    expect((await api('GET', `/v1/me/aaps/builds/${t.buildA}${q(t.subA)}`)).status).toBe(200);
    expect((await api('POST', `/v1/me/aaps/builds/${t.buildA}/download${q(t.subA)}`)).status).toBe(200);
    expect((await api('POST', `/v1/me/aaps/keys/${t.keyA}/backup${q(t.subA)}`, { password: 'korzystne-haslo-123' })).status).toBe(200);
    expect((await t.a.h.ctx.db.query('SELECT 1 FROM aaps_keys WHERE id=$1', [t.keyA])).rowCount).toBe(1);
    // zasoby własne osoby B w jej kontekście
    expect((await api('GET', `/v1/me/aaps/builds/${t.buildB}${q(t.subB)}`)).status).toBe(200);
    expect((await api('POST', `/v1/me/aaps/builds/${t.buildB}/download${q(t.subB)}`)).status).toBe(200);
    expect((await api('POST', `/v1/me/aaps/keys/${t.keyB}/backup${q(t.subB)}`)).status).toBe(200);
  });

  it('stan, lista zleceń i pliki osoby zawierają wyłącznie jej zasoby; kolejka pokazuje tylko liczniki', async () => {
    const t = await twoPeople();
    f = t.a;
    const get = (sub: string, url = '/v1/me/aaps') => t.a.h.api('GET', `${url}${q(sub)}`, { token: t.a.token });
    const sb = await get(t.subB);
    expect(sb.json.keys.map((k: { id: string }) => k.id)).toEqual([t.keyB]);
    expect(sb.json.files.map((x: { buildId: string }) => x.buildId)).toEqual([t.buildB]);
    expect(sb.json.lastDone.id).toBe(t.buildB);
    const lb = await get(t.subB, '/v1/me/aaps/builds');
    expect(lb.json.map((b: { id: string }) => b.id)).toEqual([t.buildB]);
    const la = await get(t.subA, '/v1/me/aaps/builds');
    expect(la.json.map((b: { id: string }) => b.id)).toEqual([t.buildA]);
    // licznik ogólny kolejki zostaje (bez identyfikatorów cudzych zleceń)
    const info = await t.a.h.api('GET', '/v1/me/aaps/builder', { token: t.a.token });
    expect(Object.keys(info.json.queue).sort()).toEqual(['running', 'waiting']);
  });

  it('bez ?subscriptionId trasy po ID działają jak dotąd w obrębie konta (zgodność z klientem, który nie wysyła kontekstu); obce konto nadal 404', async () => {
    const t = await twoPeople();
    f = t.a;
    expect((await t.a.h.api('GET', `/v1/me/aaps/builds/${t.buildA}`, { token: t.a.token })).status).toBe(200);
    const other = await t.a.h.signup();
    expect((await t.a.h.api('GET', `/v1/me/aaps/builds/${t.buildA}`, { token: other.token })).status).toBe(404);
    const foreignSub = await freeOrder(t.a.h, other.token);
    expect((await t.a.h.api('GET', `/v1/me/aaps/builds/${t.buildA}${q(foreignSub)}`, { token: other.token })).status).toBe(404);
  });
});
