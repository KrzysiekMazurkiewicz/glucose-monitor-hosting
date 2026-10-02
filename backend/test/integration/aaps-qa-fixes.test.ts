/*
 * Testy poprawek po przeglądzie QA (D-04, D-05, D-08, "link wygasły → front") oraz izolacji OSÓB (subskrypcji) w obrębie jednego konta.
 * Reszta defektów D-xx jest w aaps-qa.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { buildRow, freeOrder, runToEnd, setup, buildBody, type AapsFixture } from '../helpers/aaps.js';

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
async function link(x: AapsFixture, buildId: string) {
  const r = await x.h.api('POST', `/v1/me/aaps/builds/${buildId}/download`, { token: x.token });
  expect(r.status).toBe(200);
  return new URL(r.json.url).pathname;
}

describe('link pobrania: HEAD nie zużywa tokenu, wygasły link kieruje przeglądarkę na front', () => {
  it('HEAD: 200 bez ciała i bez zużycia tokenu; potem GET pobiera plik; kolejny GET → 404; HEAD na zużyty/nieznany → 404', async () => {
    f = await setup();
    const id = await doneBuild(f);
    const path = await link(f, id);
    const head = await f.h.app.inject({ method: 'HEAD', url: path });
    expect(head.statusCode).toBe(200);
    expect(head.rawPayload.length).toBe(0);
    expect((await f.h.app.inject({ method: 'HEAD', url: path })).statusCode).toBe(200);
    const get = await f.h.app.inject({ method: 'GET', url: path });
    expect(get.statusCode).toBe(200);
    expect(get.rawPayload.length).toBeGreaterThan(1000);
    expect((await f.h.app.inject({ method: 'GET', url: path })).statusCode).toBe(404);
    expect((await f.h.app.inject({ method: 'HEAD', url: path })).statusCode).toBe(404);
    expect((await f.h.app.inject({ method: 'HEAD', url: '/v1/aaps/downloads/nieznany-token' })).statusCode).toBe(404);
  });

  it('wygasły/zużyty/nieznany token: Accept text/html → 303 na {APP_URL}/aaps?download=expired (no-store); klient API → problem+json download_expired', async () => {
    f = await setup();
    const id = await doneBuild(f);
    const path = await link(f, id);
    expect((await f.h.app.inject({ method: 'GET', url: path })).statusCode).toBe(200); // zużycie
    const expected = `${f.h.config.appUrl.replace(/\/+$/, '')}/aaps?download=expired`;
    for (const url of [path, '/v1/aaps/downloads/nieznany-token']) {
      const html = await f.h.app.inject({ method: 'GET', url, headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
      expect(html.statusCode).toBe(303);
      expect(html.headers.location).toBe(expected);
      expect(String(html.headers['cache-control'])).toContain('no-store');
      for (const accept of ['application/json', '*/*', undefined]) {
        const api = await f.h.app.inject({ method: 'GET', url, headers: accept ? { accept } : {} });
        expect(api.statusCode).toBe(404);
        expect(api.headers['content-type']).toContain('application/problem+json');
        expect(JSON.parse(api.body).code).toBe('download_expired');
      }
    }
  });
});

describe('D-08: limity KDF i limit liczby kluczy', () => {
  it('limit żądań generowania/wgrywania kluczy na konto → 429 z Retry-After (inne konto nie jest ograniczone)', async () => {
    f = await setup({ AAPS_KEY_RATE_MAX: '3' }); // setup już utworzył 1 klucz
    const mk = (token: string, subscriptionId: string) => f!.h.api('POST', '/v1/me/aaps/keys', { token, body: { subscriptionId, name: 'k', password: 'korzystne-haslo-123' } });
    expect((await mk(f.token, f.subscriptionId)).status).toBe(201);
    expect((await mk(f.token, f.subscriptionId)).status).toBe(201);
    const limited = await mk(f.token, f.subscriptionId);
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    const u2 = await f.h.signup();
    const sub2 = await freeOrder(f.h, u2.token);
    expect((await mk(u2.token, sub2)).status).toBe(201);
  });
});
