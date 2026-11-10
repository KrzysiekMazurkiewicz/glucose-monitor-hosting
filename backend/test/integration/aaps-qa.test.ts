/*
 * Niezależny przegląd QA backendu AAPS (gałąź feat/aaps-builder-backend, commit z pliku COMMIT).
 * Testy napisane od zera (nie kopiują testów Backend Architecta), wyłącznie lokalnie: atrapy hosta/wersji/Stripe, Postgres w pamięci, zegar sztuczny.
 * Konwencja nazw: [D-xx] = test dowodzący defektu (asercja opisuje ZAMIERZONE zachowanie, więc test jest czerwony do poprawki);
 *                 [OBS] = obserwacja (zachowanie opisane, bez oceny PASS/FAIL).
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { createConsoleLogger } from '../../src/api/logging.js';
import { purgeSubscription } from '../../src/orchestrator/purge.js';
import { aapsDispatcherTick } from '../../src/services/aaps/dispatcher.js';
import { asInt, children, int, parse, seq } from '../../src/services/aaps/asn1.js';
import { generateKeystore, parseKeystore } from '../../src/services/aaps/keystore.js';
import { parseMultipart } from '../../src/services/aaps/multipart.js';
import { sanitizeLogLine } from '../../src/services/aaps/sanitize.js';
import { TAG_RE } from '../../src/services/aaps/vault.js';
import { ProblemError } from '../../src/services/errors.js';
import { createHarness } from '../helpers/harness.js';
import {
  PW, buildBody, buildRow, createKey, freeOrder, makeAdmin, multipart, postBuild, refreshToken, runToEnd, uploadKeyReq, addUser, type AapsFixture,
} from '../helpers/aaps.js';

// ------------------------------------------------------------------------------------------------ pomocnicze
const IN_WINDOW = '2026-01-15T01:30:00.000Z'; // 02:30 Warszawa
const OUT_WINDOW = '2026-01-15T10:00:00.000Z';
let f: AapsFixture | undefined;
afterEach(async () => { await f?.h.close(); f = undefined; });

class Sink extends Writable {
  text = '';
  override _write(chunk: Buffer, _enc: string, cb: () => void) { this.text += chunk.toString('utf8'); cb(); }
}
type Fx = AapsFixture & { sink: Sink; ctxLog: { lines: string[] } };

async function setupQa(env: Record<string, string> = {}, o: { start?: string; logs?: boolean } = {}): Promise<Fx> {
  const sink = new Sink();
  const ctxLog = { lines: [] as string[] };
  const h = await createHarness({ env: { AAPS_BUILDER_ENABLED: 'true', ...(o.logs ? { LOG_LEVEL: 'info' } : {}), ...env }, start: o.start ?? IN_WINDOW, logStream: o.logs ? sink : undefined });
  if (o.logs) (h.ctx as { log: unknown }).log = createConsoleLogger((l) => ctxLog.lines.push(l));
  const u = await h.signup();
  const subscriptionId = await freeOrder(h, u.token);
  const key = await createKey(h, u.token, subscriptionId);
  return { h, token: u.token, accountId: u.accountId, subscriptionId, keyId: key.id, sink, ctxLog };
}

/** kolejna OSOBA (subskrypcja) na TYM SAMYM koncie, z własnym kluczem */
async function addPerson(x: AapsFixture): Promise<{ subscriptionId: string; keyId: string }> {
  await refreshToken(x);
  const subscriptionId = await freeOrder(x.h, x.token);
  const key = await createKey(x.h, x.token, subscriptionId, 'Klucz osoby B');
  return { subscriptionId, keyId: key.id };
}

const count = async (x: AapsFixture, sql: string, p: unknown[] = []) => Number((await x.h.ctx.db.query(sql, p)).rows[0].n);
let idemSeq = 0;
const idem = () => `qa-idem-${++idemSeq}-${randomUUID().slice(0, 8)}`;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const tok = (x: AapsFixture) => x.h.tokenFor(x.accountId);

async function raw(x: AapsFixture, method: string, url: string, headers: Record<string, string> = {}) {
  const r = await x.h.app.inject({ method: method as 'GET', url, headers });
  return { status: r.statusCode, body: r.rawPayload, headers: r.headers, text: r.body };
}
const problem = (r: { text: string }) => { try { return JSON.parse(r.text); } catch { return null; } };

/** gotowy build z plikiem o zadanej wielkości (wynik hosta różni się rozmiarem, więc pliki da się odróżnić) */
async function doneBuild(x: AapsFixture, apkBytes = 64 * 1024, o: Record<string, unknown> = {}, who: { subscriptionId?: string; keyId?: string } = {}) {
  x.h.aaps.runner.host.apkBytes = apkBytes;
  const r = await x.h.api('POST', '/v1/me/aaps/builds', { token: await tok(x), headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: who.subscriptionId ?? x.subscriptionId, keyId: who.keyId ?? x.keyId }, o) });
  if (r.status !== 201) throw new Error(`build failed ${r.status} ${JSON.stringify(r.json)}`);
  await runToEnd(x.h);
  const row = await buildRow(x.h, r.json.id);
  if (row.status !== 'done') throw new Error(`build not done: ${row.status} ${row.error_code}`);
  return { id: r.json.id as string, accountId: x.accountId };
}
async function issue(x: AapsFixture, buildId: string) {
  const r = await x.h.api('POST', `/v1/me/aaps/builds/${buildId}/download`, { token: await tok(x) });
  expect(r.status).toBe(200);
  const url = new URL(r.json.url);
  return { token: url.pathname.split('/').pop()!, path: url.pathname, json: r.json };
}
async function freshKs() { const pw = 'inne-haslo-9999'; const g = await generateKeystore(pw, new Date('2026-01-01T00:00:00Z')); return { pw, p12: g.p12 }; }

// ================================================================================================ 1. IDOR / izolacja
describe('QA-1 IDOR i izolacja (osoba/konto)', () => {
  it('obce konto: wszystkie zasoby → 404 i odpowiedź nieodróżnialna od nieistniejącego UUID (brak wycieku istnienia)', async () => {
    f = await setupQa();
    const a = f;
    const done = await doneBuild(a);
    const other = await addUser(a.h);
    const ghost = randomUUID();
    const strip = (r: { status: number; json: any }) => ({ status: r.status, code: r.json?.code, title: r.json?.title, detail: r.json?.detail });
    const probes: [string, 'build' | 'key', (id: string) => string][] = [
      ['GET', 'build', (id) => `/v1/me/aaps/builds/${id}`],
      ['DELETE', 'build', (id) => `/v1/me/aaps/builds/${id}`],
      ['POST', 'build', (id) => `/v1/me/aaps/builds/${id}/download`],
      ['DELETE', 'build', (id) => `/v1/me/aaps/files/${id}`],
      ['POST', 'key', (id) => `/v1/me/aaps/keys/${id}/backup`],
      ['DELETE', 'key', (id) => `/v1/me/aaps/keys/${id}`],
    ];
    for (const [method, kind, url] of probes) {
      const realId = kind === 'key' ? a.keyId : done.id;
      const foreign = await a.h.api(method, url(realId), { token: other.token });
      const absent = await a.h.api(method, url(ghost), { token: other.token });
      expect(foreign.status, `${method} ${url(realId)}`).toBe(404);
      expect(strip(foreign), `${method} ${url(realId)}`).toEqual(strip(absent));
    }
    expect((await a.h.api('GET', `/v1/me/aaps/builds/${done.id}`, { token: await tok(a) })).status).toBe(200);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE id=$1', [a.keyId])).toBe(1);
  });

  it('obce konto: subscriptionId cudzej osoby (query i body) → 404 jak losowy UUID; cudzy keyId w własnym buildzie → 404 jak nieistniejący', async () => {
    f = await setupQa();
    const a = f;
    const other = await addUser(a.h);
    for (const url of ['/v1/me/aaps', '/v1/me/aaps/builds']) {
      const foreign = await a.h.api('GET', `${url}?subscriptionId=${other.subscriptionId}`, { token: a.token });
      const ghost = await a.h.api('GET', `${url}?subscriptionId=${randomUUID()}`, { token: a.token });
      expect(foreign.status).toBe(404);
      expect(foreign.json.code).toBe(ghost.json.code);
    }
    const r1 = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: other.subscriptionId, keyId: a.keyId }) });
    expect(r1.status).toBe(404);
    const r2 = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: a.subscriptionId, keyId: other.keyId }) });
    const r3 = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: a.subscriptionId, keyId: randomUUID() }) });
    expect(r2.status).toBe(404);
    expect(r2.json.code).toBe(r3.json.code);
    const r4 = await a.h.api('POST', '/v1/me/aaps/keys', { token: a.token, body: { subscriptionId: other.subscriptionId, name: 'x', password: PW } });
    expect(r4.status).toBe(404);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE subscription_id=$1', [other.subscriptionId])).toBe(1);
  });

  it('admin (rola admin) nie ma dostępu do tras klienta /v1/me/aaps/*', async () => {
    f = await setupQa();
    const adm = await makeAdmin(f.h);
    for (const [m, u] of [['GET', '/v1/me/aaps'], ['GET', '/v1/me/aaps/builder'], ['POST', '/v1/me/aaps/versions/refresh']] as const) {
      expect((await f.h.api(m, u, { token: adm.token })).status, u).toBe(403);
    }
  });

  it('dwie osoby tego samego konta: klucz osoby A nie działa w buildzie osoby B (404) i nie ma go na liście osoby B', async () => {
    f = await setupQa();
    const a = f;
    const b = await addPerson(a);
    const t = await tok(a);
    const r = await a.h.api('POST', '/v1/me/aaps/builds', { token: t, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: b.subscriptionId, keyId: a.keyId }) });
    expect(r.status).toBe(404);
    const stB = await a.h.api('GET', `/v1/me/aaps?subscriptionId=${b.subscriptionId}`, { token: t });
    expect(stB.json.keys.map((k: any) => k.id)).toEqual([b.keyId]);
    const stA = await a.h.api('GET', `/v1/me/aaps?subscriptionId=${a.subscriptionId}`, { token: t });
    expect(stA.json.keys.map((k: any) => k.id)).toEqual([a.keyId]);
  });

  it('[OBS] dwie osoby tego samego konta: backup klucza i odczyt buildu po samym ID działają między osobami (autoryzacja tylko po account_id)', async () => {
    f = await setupQa();
    const a = f;
    const b = await addPerson(a);
    const done = await doneBuild(a);
    const rd = await a.h.api('GET', `/v1/me/aaps/builds/${done.id}`, { token: await tok(a) });
    const bk = await a.h.api('POST', `/v1/me/aaps/keys/${b.keyId}/backup`, { token: await tok(a) });
    console.log('[OBS] odczyt buildu osoby A (id) =', rd.status, '| backup klucza osoby B przez sesję konta =', bk.status, '(osoby = jedno konto, decyzja produktowa)');
    expect([200, 404]).toContain(rd.status);
    expect([200, 404]).toContain(bk.status);
  });

  it('limit 5 kluczy na osobę: 8 równoległych POST /keys (różne Idempotency-Key) → dokładnie 4 nowe (1 już jest), reszta 409 aaps_key_limit_reached; w bazie 5', async () => {
    f = await setupQa();
    const a = f;
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => a.h.api('POST', '/v1/me/aaps/keys', { token: a.token, headers: { 'idempotency-key': idem() }, body: { subscriptionId: a.subscriptionId, name: `K${i}`, password: PW } })));
    expect(rs.filter((r) => r.status === 201).length).toBe(4);
    expect(rs.filter((r) => r.status === 409).every((r) => r.json.code === 'aaps_key_limit_reached')).toBe(true);
    expect(rs.filter((r) => ![201, 409].includes(r.status))).toEqual([]);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE subscription_id=$1', [a.subscriptionId])).toBe(5);
  });

  it('limit kluczy jest na OSOBĘ, nie na konto: druga osoba tego samego konta ma własne 5 miejsc', async () => {
    f = await setupQa();
    const a = f;
    const b = await addPerson(a);
    for (let i = 0; i < 4; i++) await createKey(a.h, await tok(a), b.subscriptionId, `B${i}`);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE subscription_id=$1', [b.subscriptionId])).toBe(5);
    const over = await a.h.api('POST', '/v1/me/aaps/keys', { token: await tok(a), body: { subscriptionId: b.subscriptionId, name: 'za dużo', password: PW } });
    expect(over.status).toBe(409);
    expect((await a.h.api('POST', '/v1/me/aaps/keys', { token: await tok(a), body: { subscriptionId: a.subscriptionId, name: 'A2', password: PW } })).status).toBe(201);
  });

  it('limit 3 buildów/dobę jest na KONTO: 5 osób na jednym koncie, 5 równoległych POST /builds → dokładnie 3×201 i 2×409 aaps_limit_reached', async () => {
    f = await setupQa();
    const a = f;
    const people = [{ subscriptionId: a.subscriptionId, keyId: a.keyId }];
    for (let i = 0; i < 4; i++) people.push(await addPerson(a));
    const t = await tok(a);
    const rs = await Promise.all(people.map((p) => a.h.api('POST', '/v1/me/aaps/builds', { token: t, headers: { 'idempotency-key': idem() }, body: buildBody(p) })));
    expect(rs.map((r) => r.status).sort()).toEqual([201, 201, 201, 409, 409]);
    expect(rs.filter((r) => r.status === 409).every((r) => r.json.code === 'aaps_limit_reached' && r.json.limit === 3 && typeof r.json.resetsAt === 'string')).toBe(true);
    expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE account_id=$1 AND counts_to_limit`, [a.accountId])).toBe(3);
  });

  it('limit dzienny nie jest omijany przez anulowanie W TRAKCIE budowania', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '1' });
    const a = f;
    const c = await postBuild(a);
    expect(c.status).toBe(201);
    await aapsDispatcherTick(a.h.ctx); // → building
    expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token: a.token })).status).toBe(204);
    const again = await postBuild(a);
    expect([again.status, again.json.code]).toEqual([409, 'aaps_limit_reached']);
  });

  it('[OBS] anulowanie z KOLEJKI zwraca dobowy limit: pętla create/cancel (10 cykli) nie zużywa limitu, ale zostawia 10 wierszy i wpisów audytu', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '1' }, { start: OUT_WINDOW });
    const a = f;
    for (let i = 0; i < 10; i++) {
      const c = await postBuild(a);
      expect(c.status).toBe(201);
      expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token: a.token })).status).toBe(204);
    }
    const rows = await count(a, 'SELECT count(*) AS n FROM aaps_builds');
    const audit = await count(a, `SELECT count(*) AS n FROM audit_log WHERE action LIKE 'aaps.build.%'`);
    console.log(`[OBS] create/cancel x10: aaps_builds=${rows}, audyt=${audit}, zużyty limit=${await count(a, 'SELECT count(*) AS n FROM aaps_builds WHERE counts_to_limit')}`);
    expect(rows).toBe(10);
  });
});

// ================================================================================================ 2. Idempotency-Key
describe('QA-2 Idempotency-Key na POST /builds', () => {
  it('10 równoległych żądań z tym samym kluczem i ciałem = jeden build i jeden wpis w limicie; wszystkie 201 mają to samo id; powtórka po fakcie = replay', async () => {
    f = await setupQa();
    const a = f;
    const key = 'qa-parallel-key-0001';
    const rs = await Promise.all(Array.from({ length: 10 }, () => a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': key }, body: buildBody(a) })));
    const ok = rs.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(new Set(ok.map((r) => r.json.id)).size).toBe(1);
    expect(rs.filter((r) => r.status !== 201).every((r) => r.status === 409 && ['idempotency_in_progress', 'aaps_build_active'].includes(r.json.code))).toBe(true);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(1);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds WHERE counts_to_limit')).toBe(1);
    const again = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': key }, body: buildBody(a) });
    expect([again.status, again.json.id, again.headers['idempotent-replayed']]).toEqual([201, ok[0]!.json.id, 'true']);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(1);
  });

  it('ten sam klucz z innym ciałem → 422 idempotency_key_reuse; zmiana kolejności pól to nadal to samo żądanie', async () => {
    f = await setupQa();
    const a = f;
    const hd = { 'idempotency-key': 'qa-reuse-key-0001' };
    const first = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: hd, body: buildBody(a) });
    expect(first.status).toBe(201);
    for (const patch of [{ version: '3.4.1.0' }, { notify: true }, { android: '11' }]) {
      const r = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: hd, body: buildBody(a, patch) });
      expect([r.status, r.json.code], JSON.stringify(patch)).toEqual([422, 'idempotency_key_reuse']);
    }
    const reordered = Object.fromEntries(Object.entries(buildBody(a) as Record<string, unknown>).reverse());
    const rr = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: hd, body: reordered });
    expect([rr.status, rr.json.id]).toEqual([201, first.json.id]);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(1);
  });

  it('klucz jest związany z kontem: ten sam napis u innego konta tworzy WŁASNY build; konto B z ciałem konta A i kluczem A nie dostaje buildu A', async () => {
    f = await setupQa();
    const a = f;
    const b = await addUser(a.h);
    const key = 'qa-shared-string-0001';
    const ra = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': key }, body: buildBody(a) });
    const rb = await a.h.api('POST', '/v1/me/aaps/builds', { token: b.token, headers: { 'idempotency-key': key }, body: buildBody(b) });
    expect([ra.status, rb.status]).toEqual([201, 201]);
    expect(rb.json.id).not.toBe(ra.json.id);
    expect(rb.headers['idempotent-replayed']).toBeUndefined();
    expect(rb.json.subscriptionId).toBe(b.subscriptionId);
    const spy = await a.h.api('POST', '/v1/me/aaps/builds', { token: b.token, headers: { 'idempotency-key': key }, body: buildBody(a) });
    expect(spy.status).not.toBe(200);
    expect(JSON.stringify(spy.json)).not.toContain(ra.json.id);
  });

  it('brak klucza = 400 idempotency_key_required; zły format/długość = 400 idempotency_key_invalid; nic nie powstaje', async () => {
    f = await setupQa();
    const a = f;
    const noKey = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, body: buildBody(a) });
    expect([noKey.status, noKey.json.code]).toEqual([400, 'idempotency_key_required']);
    for (const k of ['short', 'a'.repeat(129), 'has space 123', 'zażółć-gęślą-jaźń', 'semi;colon-123', 'a/b\\c-12345']) {
      const r = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: { 'idempotency-key': k }, body: buildBody(a) });
      expect([r.status, r.json?.code], k).toEqual([400, 'idempotency_key_invalid']);
    }
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
  });

  it('nagłówek Idempotency-Key podany dwa razy (tablica) nie powoduje 5xx ani dwóch buildów', async () => {
    f = await setupQa();
    const a = f;
    const r = await a.h.app.inject({ method: 'POST', url: '/v1/me/aaps/builds', headers: { ...bearer(a.token), 'content-type': 'application/json', 'idempotency-key': ['qa-dup-header-1', 'qa-dup-header-2'] as unknown as string }, payload: JSON.stringify(buildBody(a)) });
    expect(r.statusCode).toBeLessThan(500);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBeLessThanOrEqual(1);
  });

  it('nieudane żądanie zwalnia klucz: po 409 (limit) ten sam klucz działa po zwolnieniu miejsca; w tabeli nie zostaje „wiszący” klucz', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '1' });
    const a = f;
    const first = await postBuild(a);
    expect(first.status).toBe(201);
    const hd = { 'idempotency-key': 'qa-release-key-0001' };
    const blocked = await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: hd, body: buildBody(a) });
    expect(blocked.status).toBe(409);
    expect(await count(a, `SELECT count(*) AS n FROM idempotency_keys WHERE key=$1`, ['qa-release-key-0001'])).toBe(0);
    expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${first.json.id}`, { token: a.token })).status).toBe(204);
    expect((await a.h.api('POST', '/v1/me/aaps/builds', { token: a.token, headers: hd, body: buildBody(a) })).status).toBe(201);
  });
});

// ================================================================================================ 3. link pobrania
describe('QA-3 link pobrania (POST …/download, GET /v1/aaps/downloads/:token)', () => {
  it('token: 43 znaki base64url (256 bit), unikalny, w bazie tylko SHA-256 (jawny token nie występuje w tabelach)', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const tokens: string[] = [];
    for (let i = 0; i < 20; i++) tokens.push((await issue(a, d.id)).token);
    expect(new Set(tokens).size).toBe(20);
    for (const t of tokens) expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const hashes = (await a.h.ctx.db.query('SELECT token_hash FROM aaps_download_tokens')).rows.map((r) => r.token_hash);
    expect(hashes).toContain(createHash('sha256').update(tokens[0]!).digest('hex'));
    for (const tbl of ['aaps_download_tokens', 'audit_log', 'aaps_builds', 'idempotency_keys']) {
      const dump = JSON.stringify((await a.h.ctx.db.query(`SELECT * FROM ${tbl}`)).rows);
      for (const t of tokens) expect(dump.includes(t), tbl).toBe(false);
    }
  });

  it('jednorazowy także przy równoległych żądaniach: 6 równoległych GET → dokładnie jedno 200, reszta 404 download_expired', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const { path } = await issue(a, d.id);
    const rs = await Promise.all(Array.from({ length: 6 }, () => raw(a, 'GET', path)));
    expect(rs.filter((r) => r.status === 200).length).toBe(1);
    for (const r of rs.filter((x) => x.status !== 200)) { expect(r.status).toBe(404); expect(problem(r).code).toBe('download_expired'); }
  });

  it('link jest związany z buildem: token buildu 1 zwraca plik buildu 1 (inny rozmiar niż buildu 2), Digest zgodny z treścią; zmiana jednego znaku = 404 download_expired', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '10' });
    const a = f;
    const d1 = await doneBuild(a, 70_000);
    const d2 = await doneBuild(a, 90_000);
    const t1 = await issue(a, d1.id);
    const t2 = await issue(a, d2.id);
    const tamper = t1.path.slice(0, -1) + (t1.path.endsWith('A') ? 'B' : 'A');
    const bad = await raw(a, 'GET', tamper);
    expect([bad.status, problem(bad).code]).toEqual([404, 'download_expired']);
    const r2 = await raw(a, 'GET', t2.path);
    const r1 = await raw(a, 'GET', t1.path);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect([r1.body.length, r2.body.length]).toEqual([70_000 + 3, 90_000 + 3]);
    expect(String(r1.headers.digest)).toBe(`sha-256=${createHash('sha256').update(r1.body).digest('base64')}`);
  });

  it('po terminie (TTL 10 min) – także dokładnie w momencie TTL: 404 download_expired', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const t = await issue(a, d.id);
    a.h.clock.advance(10 * 60_000);
    const r = await raw(a, 'GET', t.path);
    expect([r.status, problem(r)?.code]).toEqual([404, 'download_expired']);
  });

  it('GET przez token działa bez sesji (także z błędnym nagłówkiem Authorization): APK z no-store, nosniff, bezpiecznym Content-Disposition, bez Set-Cookie', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const t = await issue(a, d.id);
    const r = await raw(a, 'GET', t.path, { authorization: 'Bearer zepsuty.token.value' });
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-type']).toBe('application/vnd.android.package-archive');
    expect(String(r.headers['content-disposition'])).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"$/);
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.body.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4]))).toBe(true);
  });

  it('[D-04] token pobrania nie trafia do logów (access-log zapisuje ścieżkę /v1/aaps/downloads/<token>)', async () => {
    f = await setupQa({}, { logs: true });
    const a = f as Fx;
    const d = await doneBuild(a);
    const t = await issue(a, d.id);
    await raw(a, 'GET', t.path);
    await raw(a, 'GET', t.path);
    const all = a.sink.text + a.ctxLog.lines.join('\n');
    expect(all.includes('request completed')).toBe(true);
    expect(all.includes(t.token)).toBe(false);
  });

  it('plik usunięty po wystawieniu linku → 404 download_expired (nie 500)', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const t = await issue(a, d.id);
    expect((await a.h.api('DELETE', `/v1/me/aaps/files/${d.id}`, { token: await tok(a) })).status).toBe(204);
    const r = await raw(a, 'GET', t.path);
    expect([r.status, problem(r)?.code]).toEqual([404, 'download_expired']);
  });

  it('nazwa klucza z cudzysłowem/CRLF/ukośnikami nie wstrzykuje nagłówków w backupie; wynik to poprawny PKCS#12 (dobre hasło otwiera, złe nie)', async () => {
    f = await setupQa();
    const a = f;
    const name = 'evil"; filename*=UTF-8\'\'x\r\nX-Injected: 1\\/..';
    const k = await a.h.api('POST', '/v1/me/aaps/keys', { token: a.token, body: { subscriptionId: a.subscriptionId, name, password: PW } });
    expect(k.status).toBe(201);
    const bk = await a.h.api('POST', `/v1/me/aaps/keys/${k.json.id}/backup`, { token: await tok(a), body: { password: PW } });
    expect(bk.status).toBe(200);
    const r = await raw(a, 'GET', new URL(bk.json.url).pathname);
    expect(r.status).toBe(200);
    expect(r.headers['x-injected']).toBeUndefined();
    expect(String(r.headers['content-disposition'])).toMatch(/^attachment; filename="[A-Za-z0-9._-]+\.p12"$/);
    expect(r.headers['content-type']).toBe('application/x-pkcs12');
    expect(() => parseKeystore(r.body, PW)).not.toThrow();
    expect(() => parseKeystore(r.body, 'zle-haslo-123')).toThrow();
  });

  it('backup klucza: złe hasło → 422 i NIE wystawia tokenu; token po usunięciu klucza → 404 download_expired', async () => {
    f = await setupQa();
    const a = f;
    const k = await createKey(a.h, a.token, a.subscriptionId, 'do usuniecia');
    const bad = await a.h.api('POST', `/v1/me/aaps/keys/${k.id}/backup`, { token: await tok(a), body: { password: 'zle-haslo-xyz' } });
    expect(bad.status).toBe(422);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_download_tokens')).toBe(0);
    const ok = await a.h.api('POST', `/v1/me/aaps/keys/${k.id}/backup`, { token: await tok(a), body: { password: PW } });
    expect(ok.status).toBe(200);
    expect((await a.h.api('DELETE', `/v1/me/aaps/keys/${k.id}`, { token: await tok(a) })).status).toBe(204);
    const r = await raw(a, 'GET', new URL(ok.json.url).pathname);
    expect([r.status, problem(r)?.code]).toEqual([404, 'download_expired']);
  });

  it('ścieżki-pułapki w tokenie (.., %00, %2e%2e, 5000 znaków, SQL) → 4xx, nigdy 5xx', async () => {
    f = await setupQa();
    const a = f;
    for (const t of ['..', '%2e%2e', '..%2f..%2fetc%2fpasswd', '%00', 'a'.repeat(5000), '%20', 'A'.repeat(42) + '%0a', 'A'.repeat(43) + '%00', "A'%3B%20DROP%20TABLE%20aaps_download_tokens%3B--"]) {
      const r = await raw(a, 'GET', `/v1/aaps/downloads/${t}`);
      expect(r.status, t).toBeLessThan(500);
      expect(r.status, t).toBeGreaterThanOrEqual(400);
    }
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_download_tokens')).toBe(0);
  });

  it('[D-05] HEAD na link pobrania nie zużywa jednorazowego tokenu (skanery linków/QR i komunikatory wysyłają HEAD/GET wstępnie)', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const t = await issue(a, d.id);
    await raw(a, 'HEAD', t.path);
    expect((await raw(a, 'GET', t.path)).status).toBe(200);
  });

  it('[OBS] kolejne POST …/download nie unieważniają wcześniejszych tokenów (wiele ważnych linków naraz do TTL)', async () => {
    f = await setupQa();
    const a = f;
    const d = await doneBuild(a);
    const t1 = await issue(a, d.id);
    await issue(a, d.id);
    const r = await raw(a, 'GET', t1.path);
    console.log('[OBS] stary token po wystawieniu nowego → HTTP', r.status);
    expect([200, 404]).toContain(r.status);
  });

  it('POST …/download dla buildu w kolejce/anulowanego → 404 i brak tokenu w bazie', async () => {
    f = await setupQa({}, { start: OUT_WINDOW });
    const a = f;
    const queued = await postBuild(a);
    expect((await a.h.api('POST', `/v1/me/aaps/builds/${queued.json.id}/download`, { token: await tok(a) })).status).toBe(404);
    await a.h.api('DELETE', `/v1/me/aaps/builds/${queued.json.id}`, { token: await tok(a) });
    expect((await a.h.api('POST', `/v1/me/aaps/builds/${queued.json.id}/download`, { token: await tok(a) })).status).toBe(404);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_download_tokens')).toBe(0);
  });
});

// ================================================================================================ 4. vault / ścieżki / multipart
describe('QA-4 vault, ścieżki, wersje, multipart', () => {
  it('wersja: wstrzyknięcia (../, \\n, \\0, spacje, @, github.com.evil.tld, flagi git, URL, unicode) → 400 version_not_allowed lub 422; nic w kolejce ani w jobs/', async () => {
    f = await setupQa();
    const a = f;
    const evil = ['../../x', '3.4.2.0\n', '3.4.2.0\u0000', ' 3.4.2.0', '3.4.2.0 ', '3.4.2.0@evil.tld', 'github.com.evil.tld', '--upload-pack=x', '-c', 'https://github.com/x/y', '3.4.2.0/../../x', '3.4.2.0;id', '$(id)', '`id`', '3.4.2.0|x', '3.4.2.0..', '3.4.3.0-rc1', 'master', 'HEAD', 'refs/heads/main', '３.４.２.０', '3.4.2.0%00'];
    for (const v of evil) {
      const r = await postBuild(a, { version: v });
      expect([400, 422], `${JSON.stringify(v)} → ${r.status}`).toContain(r.status);
      if (r.status === 400) expect(r.json.code).toBe('version_not_allowed');
    }
    for (const v of [123, null, ['3.4.2.0'], { a: 1 }, true]) expect((await postBuild(a, { version: v })).status, JSON.stringify(v)).toBe(422);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
    expect(existsSync(join(a.h.aaps.vault.root, 'jobs')) ? readdirSync(join(a.h.aaps.vault.root, 'jobs')) : []).toEqual([]);
  });

  it('wariant client przy wyłączonej fladze → 422 validation_error z polem variant, nic nie powstaje', async () => {
    f = await setupQa();
    const r = await postBuild(f, { variant: 'client' });
    expect([r.status, r.json.code]).toEqual([422, 'validation_error']);
    expect(r.json.errors.map((e: any) => e.field)).toContain('variant');
    expect(await count(f, 'SELECT count(*) AS n FROM aaps_builds')).toBe(0);
  });

  it('Vault.writeJob: złe account_id/build_id/tag (../, \\0, \\n, wielkie litery, ukośniki, flagi) są odrzucane', async () => {
    f = await setupQa();
    const v = f.h.aaps.vault;
    const ok = { build_id: randomUUID(), account_id: randomUUID(), tag: '3.4.2.0', repo: 'nightscout/AndroidAPS', image: 'glucohost-apk-builder:aaps-3.4' };
    await expect(v.writeJob(ok)).resolves.toBeUndefined();
    const badIds = ['../../etc', 'x', `${randomUUID()}\n`, `${randomUUID()}\u0000`, randomUUID().toUpperCase(), `${randomUUID()}/..`, '', ' '.repeat(36)];
    for (const id of badIds) {
      await expect(v.writeJob({ ...ok, build_id: id }), `build ${JSON.stringify(id)}`).rejects.toThrow();
      await expect(v.writeJob({ ...ok, account_id: id }), `account ${JSON.stringify(id)}`).rejects.toThrow();
    }
    for (const tag of ['../x', '3.4.2.0\n', '3.4.2.0\u0000', '3.4.2.0 x', '-rf', '3.4.2.0/x', '3.4.2.0$(id)', '3.4.2.0;x', 'v3.4.2.0', '', '3.4', '3.4.2.0\\x']) {
      await expect(v.writeJob({ ...ok, build_id: randomUUID(), tag }), `tag ${JSON.stringify(tag)}`).rejects.toThrow();
    }
    expect(readdirSync(join(v.root, 'jobs')).filter((n) => n.includes('tmp'))).toEqual([]);
  });

  it('[D-06] TAG_RE dopuszcza ciągi z „..” (1.2.3...x, 1.2.3.-.. itd.): tag trafia do hosta (git clone --branch), powinien być ściśle X.Y.Z[.W][-suffix]', () => {
    for (const t of ['1.2.3...x', '1.2.3.-..', '1.2.3-..', '1.2.3..', '1.2.3.0--']) expect(TAG_RE.test(t), t).toBe(false);
  });

  it('[D-07] Vault.writeJob nie waliduje pola repo (obrona w głąb): github.com.evil.tld, @, .., spacje, \\n, URL są zapisywane do pliku zlecenia', async () => {
    f = await setupQa();
    const v = f.h.aaps.vault;
    const base = { account_id: randomUUID(), tag: '3.4.2.0', image: 'glucohost-apk-builder:aaps-3.4' };
    const accepted: string[] = [];
    for (const repo of ['github.com.evil.tld/x', 'evil@github.com/x', '../..', 'a b/c', 'x\n/y', 'https://github.com/x/y', 'x/y\u0000', '--upload-pack=a/b', '-c/x']) {
      try { await v.writeJob({ ...base, build_id: randomUUID(), repo }); accepted.push(repo); } catch { /* odrzucone – dobrze */ }
    }
    expect(accepted, `zaakceptowane repo: ${JSON.stringify(accepted)}`).toEqual([]);
  });

  it('[D-07b] konfiguracja AAPS_REPO akceptuje „../..” i nazwy zaczynające się od „-” (regex dopuszcza kropki i myślniki bez ograniczeń)', () => {
    const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), BASE_DOMAIN: 'ns.example.test' };
    const accepted: string[] = [];
    for (const repo of ['../..', './.', '-x/y', 'a/-b']) {
      try { loadConfig({ ...base, AAPS_REPO: repo } as never); accepted.push(repo); } catch { /* odrzucone – dobrze */ }
    }
    expect(accepted, `zaakceptowane AAPS_REPO: ${JSON.stringify(accepted)}`).toEqual([]);
  });

  it('Vault.rmRel: ścieżki poza apk/ i work/, z .., \\0 lub symlinkiem na zewnątrz nie kasują celu', async () => {
    f = await setupQa();
    const v = f.h.aaps.vault;
    await v.ensure();
    const outside = join(v.root, '..', `outside-${randomUUID()}`);
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'victim.txt'), 'x');
    const acc = randomUUID(); const b = randomUUID();
    mkdirSync(join(v.root, 'apk', acc), { recursive: true });
    symlinkSync(outside, join(v.root, 'apk', acc, b));
    for (const rel of ['../x', 'apk/../../x', `apk/${acc}/../..`, 'keys', 'jobs/x', `apk/${acc}/${b}\u0000`, `apk/${acc}/${b}/../..`]) await expect(v.rmRel(rel), rel).rejects.toThrow();
    await v.rmRel(`apk/${acc}/${b}`).catch(() => {});
    expect(existsSync(join(outside, 'victim.txt'))).toBe(true);
    rmSync(outside, { recursive: true, force: true });
  });

  it('[D-01] symlink signed.apk → plik INNEGO konta w vaultcie: finalize nie może przenieść cudzego APK (rename(realpath)); cudzy plik zostaje, build kończy się błędem', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '10' });
    const a = f;
    const victim = await addUser(a.h);
    const vd = await doneBuild(victim, 80_000, {}, { subscriptionId: victim.subscriptionId, keyId: victim.keyId });
    const victimFile = join(a.h.aaps.vault.buildDir(victim.accountId, vd.id), 'app.apk');
    const victimBytes = readFileSync(victimFile);
    a.h.aaps.runner.host.behavior = () => 'noResult';
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.runAll(); await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.runAll();
    symlinkSync(victimFile, join(a.h.aaps.vault.buildDir(a.accountId, c.json.id), 'signed.apk'));
    await aapsDispatcherTick(a.h.ctx);
    const row = await buildRow(a.h, c.json.id);
    expect(existsSync(victimFile), 'plik ofiary został przeniesiony').toBe(true);
    expect(existsSync(victimFile) && readFileSync(victimFile).equals(victimBytes)).toBe(true);
    expect(row.status, `status=${row.status}`).toBe('error');
  });

  it('[D-02] symlink app.apk → plik INNEGO konta w vaultcie: pobranie nie może zwrócić cudzego pliku', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '10' });
    const a = f;
    const victim = await addUser(a.h);
    const vd = await doneBuild(victim, 80_000, {}, { subscriptionId: victim.subscriptionId, keyId: victim.keyId });
    const mine = await doneBuild(a, 50_000);
    const victimFile = join(a.h.aaps.vault.buildDir(victim.accountId, vd.id), 'app.apk');
    const myFile = join(a.h.aaps.vault.buildDir(a.accountId, mine.id), 'app.apk');
    rmSync(myFile); symlinkSync(victimFile, myFile);
    const t = await a.h.api('POST', `/v1/me/aaps/builds/${mine.id}/download`, { token: await tok(a) });
    let leaked = false;
    if (t.status === 200) { const r = await raw(a, 'GET', new URL(t.json.url).pathname); leaked = r.status === 200 && r.body.length === 80_000 + 3; }
    expect(leaked, 'zwrócono plik innego konta przez symlink').toBe(false);
  });

  it('[D-15] symlink app.apk → plik POZA vaultem: odmowa bez 5xx i bez wycieku treści', async () => {
    f = await setupQa();
    const a = f;
    const mine = await doneBuild(a);
    const myFile = join(a.h.aaps.vault.buildDir(a.accountId, mine.id), 'app.apk');
    rmSync(myFile); symlinkSync('/etc/hostname', myFile);
    const t = await a.h.api('POST', `/v1/me/aaps/builds/${mine.id}/download`, { token: await tok(a) });
    expect(t.status, `issue → ${t.status}`).toBeLessThan(500);
    if (t.status === 200) {
      const r = await raw(a, 'GET', new URL(t.json.url).pathname);
      expect(r.status, `redeem → ${r.status}`).toBeLessThan(500);
      expect(r.status).not.toBe(200);
    }
  });

  it('[D-03] symlink build.log → plik WEWNĄTRZ vaultu (np. keys/): jego treść nie może trafić do widocznego dla klienta dziennika buildu', async () => {
    f = await setupQa();
    const a = f;
    const v = a.h.aaps.vault;
    mkdirSync(join(v.root, 'keys'), { recursive: true });
    writeFileSync(join(v.root, 'keys', 'secret.txt'), 'TAJNY-MATERIAL-TESTOWY-123\n');
    a.h.aaps.runner.host.behavior = () => 'fail';
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx);
    await a.h.aaps.runner.host.step();
    const log = join(v.buildDir(a.accountId, c.json.id), 'build.log');
    rmSync(log); symlinkSync(join(v.root, 'keys', 'secret.txt'), log);
    await aapsDispatcherTick(a.h.ctx);
    const row = await buildRow(a.h, c.json.id);
    expect(row.status).toBe('error');
    expect(JSON.stringify(row.logs)).not.toContain('TAJNY-MATERIAL-TESTOWY-123');
  });

  it('multipart: poza /keys/upload zawsze 415 (builds, keys, backup, refresh, window, checkout); bez sesji 401', async () => {
    f = await setupQa();
    const a = f;
    const mp = multipart({ x: '1' });
    for (const [m, u] of [['POST', '/v1/me/aaps/builds'], ['POST', '/v1/me/aaps/keys'], ['POST', `/v1/me/aaps/keys/${a.keyId}/backup`], ['POST', '/v1/me/aaps/versions/refresh'], ['PUT', '/v1/admin/aaps/build-window'], ['POST', '/v1/checkout']] as const) {
      const r = await a.h.app.inject({ method: m, url: u, headers: { ...bearer(a.token), 'content-type': mp.contentType }, payload: mp.payload });
      expect(r.statusCode, `${m} ${u}`).toBe(415);
    }
    const anon = await a.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys/upload', headers: { 'content-type': mp.contentType }, payload: mp.payload });
    expect(anon.statusCode).toBe(401);
  });

  it('multipart: limity – ciało > 320 KB → 413; plik 300 KB → 413; brak boundary / za dużo części → 400; brak pliku → 422; hasło nie wraca w odpowiedzi', async () => {
    f = await setupQa();
    const a = f;
    const fields = { subscriptionId: a.subscriptionId, name: 'Up', password: PW };
    expect((await uploadKeyReq(a, fields, { name: 'k.p12', data: Buffer.alloc(330 * 1024, 1) })).status).toBe(413);
    expect((await uploadKeyReq(a, fields, { name: 'k.p12', data: Buffer.alloc(300 * 1024, 1) })).status).toBe(413);
    const nofile = await uploadKeyReq(a, fields);
    expect(nofile.status).toBe(422);
    expect(JSON.stringify(nofile.json)).not.toContain(PW);
    const nb = await a.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys/upload', headers: { ...bearer(a.token), 'content-type': 'multipart/form-data' }, payload: Buffer.from('x') });
    expect(nb.statusCode).toBe(400);
    const many = multipart(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}`, 'x'])));
    const mr = await a.h.app.inject({ method: 'POST', url: '/v1/me/aaps/keys/upload', headers: { ...bearer(a.token), 'content-type': many.contentType }, payload: many.payload });
    expect(mr.statusCode).toBe(400);
  });

  it('multipart: ukośniki/\\0/../ w filename i „zatrute” nazwy pól (__proto__, constructor) nie dają 5xx ani zapisów poza vaultem', async () => {
    f = await setupQa();
    const a = f;
    const ks = await freshKs();
    for (const filename of ['../../etc/passwd', 'a\u0000b.p12', 'C:\\x\\y.p12', 'x/y/z.p12', '']) {
      const r = await uploadKeyReq(a, { subscriptionId: a.subscriptionId, name: `U-${Math.random().toString(36).slice(2, 6)}`, password: ks.pw }, { name: filename, data: ks.p12 });
      expect(r.status, JSON.stringify(filename)).toBeLessThan(500);
    }
    for (const n of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const r = await uploadKeyReq(a, { subscriptionId: a.subscriptionId, name: 'x', password: PW, [n]: 'x' });
      expect(r.status, n).toBeLessThan(500);
    }
  });

  it('multipart: fuzz 300 zniekształconych ciał (parser jednostkowo) – zawsze wynik albo kontrolowany ProblemError, nigdy inny wyjątek', () => {
    const base = multipart({ subscriptionId: randomUUID(), name: 'n', password: PW }, { name: 'k.p12', data: Buffer.from('abc') });
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 300; i++) {
      const b = Buffer.from(base.payload);
      const n = 1 + Math.floor(rnd() * 6);
      for (let k = 0; k < n; k++) {
        const op = Math.floor(rnd() * 3), pos = Math.floor(rnd() * b.length);
        if (op === 0) b[pos] = Math.floor(rnd() * 256);
        else if (op === 1) b.copy(b, pos, Math.floor(rnd() * b.length));
        else b[pos] = [0x0d, 0x0a, 0x2d, 0x22][Math.floor(rnd() * 4)]!;
      }
      const cut = rnd() < 0.3 ? b.subarray(0, Math.floor(rnd() * b.length)) : b;
      try { parseMultipart(cut, base.contentType); } catch (e) {
        expect(e instanceof ProblemError, `iter ${i}: ${(e as Error).message}`).toBe(true);
      }
    }
  });

  it('SQL w nazwie klucza jest tylko danymi (tabela istnieje, nazwa zapisana dosłownie)', async () => {
    f = await setupQa();
    const a = f;
    const name = "'); DROP TABLE aaps_keys;--";
    const r = await a.h.api('POST', '/v1/me/aaps/keys', { token: a.token, body: { subscriptionId: a.subscriptionId, name, password: PW } });
    expect([r.status, r.json.name]).toEqual([201, name]);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys')).toBeGreaterThanOrEqual(2);
  });

  it('[D-08] upload keystore z liczbą iteracji KDF 2 000 000 blokuje pętlę zdarzeń na kilka sekund (DoS API przez zalogowanego klienta); parser powinien odrzucać > ~600 tys. lub liczyć poza głównym wątkiem', async () => {
    const g = await generateKeystore(PW, new Date('2026-01-01T00:00:00Z'));
    const pfx = children(parse(g.p12));
    const mac = children(pfx[2]!);
    const crafted = seq(pfx[0]!.raw, pfx[1]!.raw, seq(mac[0]!.raw, mac[1]!.raw, int(2_000_000)));
    expect(asInt(children(children(parse(crafted))[2]!)[2]!)).toBe(2_000_000);
    const t0 = Date.now();
    try { parseKeystore(crafted, PW); } catch { /* bad_password – oczekiwane */ }
    const ms = Date.now() - t0;
    console.log(`[D-08] parseKeystore(2M iteracji) zablokował wątek na ${ms} ms`);
    expect(ms).toBeLessThan(1000);
  });
});

// ================================================================================================ 5. dyspozytor, kod 75, awarie
describe('QA-5 dyspozytor: kod 75, awarie, restart, anulowanie, FIFO', () => {
  const jobsLeft = (a: AapsFixture, id: string) => (existsSync(join(a.h.aaps.vault.root, 'jobs')) ? readdirSync(join(a.h.aaps.vault.root, 'jobs')).filter((n) => n.startsWith(id)) : []);
  const hostDirs = (a: AapsFixture, id: string) => ({
    work: existsSync(a.h.aaps.vault.workDir(id)), apk: existsSync(a.h.aaps.vault.buildDir(a.accountId, id)), key: existsSync(join(a.h.aaps.runner.keyDirBase(), id)),
  });

  it('kod 75: backoff 5→10→20 min do AAPS_RETRY_MAX=3, potem aaps_builder_busy; nie liczy się do limitu; po błędzie brak jobs/, work/, apk/, klucza; kolejka wolna', async () => {
    f = await setupQa({ AAPS_RETRY_MAX: '3', AAPS_BUILDS_PER_DAY: '1' });
    const a = f;
    a.h.aaps.runner.host.behavior = () => 'ram';
    const c = await postBuild(a);
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
      const row = await buildRow(a.h, c.json.id);
      if (row.status === 'queued') { const gap = row.not_before.getTime() - a.h.clock.now().getTime(); gaps.push(gap); a.h.clock.advance(gap); }
    }
    expect(gaps).toEqual([5 * 60_000, 10 * 60_000, 20 * 60_000]);
    expect(await buildRow(a.h, c.json.id)).toMatchObject({ status: 'error', error_code: 'aaps_builder_busy', counts_to_limit: false });
    expect(jobsLeft(a, c.json.id)).toEqual([]);
    expect(hostDirs(a, c.json.id)).toEqual({ work: false, apk: false, key: false });
    a.h.aaps.runner.host.behavior = () => 'ok';
    expect((await postBuild(a)).status).toBe(201); // limit=1 niezużyty
    expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE status IN ('queued','building')`)).toBe(1);
  });

  it('kod 75 u pierwszego zlecenia nie blokuje kolejki: późniejsze przechodzą, pierwsze wraca po backoffie i kończy sukcesem (brak zagłodzenia)', async () => {
    f = await setupQa();
    const a = f;
    const b = await addUser(a.h);
    const third = await addUser(a.h);
    a.h.aaps.runner.host.behavior = (job, attempt) => (job.account_id === a.accountId && attempt < 1 ? 'ram' : 'ok');
    const c1 = await postBuild(a); a.h.clock.advance(1000);
    const c2 = await postBuild(b); a.h.clock.advance(1000);
    const c3 = await postBuild(third);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    expect((await buildRow(a.h, c1.json.id)).status).toBe('queued');
    for (let i = 0; i < 12; i++) { await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.runAll(); }
    expect((await buildRow(a.h, c2.json.id)).status).toBe('done');
    expect((await buildRow(a.h, c3.json.id)).status).toBe('done');
    a.h.clock.advance(5 * 60_000);
    await runToEnd(a.h);
    expect((await buildRow(a.h, c1.json.id)).status).toBe('done');
  });

  it('FIFO: równoległe tworzenie przez 4 konta daje unikalne queue_seq, a start następuje dokładnie w kolejności zgłoszeń; zawsze co najwyżej jedno „building”', async () => {
    f = await setupQa();
    const a = f;
    const us = [a, await addUser(a.h), await addUser(a.h), await addUser(a.h)];
    const created = [];
    for (const u of us) { created.push(await postBuild(u)); a.h.clock.advance(1000); }
    const order: string[] = [];
    for (let i = 0; i < 40 && order.length < 4; i++) {
      const ticks = await Promise.all([aapsDispatcherTick(a.h.ctx), aapsDispatcherTick(a.h.ctx), aapsDispatcherTick(a.h.ctx)]);
      for (const t of ticks) if (t.started) order.push(t.started);
      expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE status='building'`)).toBeLessThanOrEqual(1);
      await a.h.aaps.runner.host.runAll();
    }
    expect(order).toEqual(created.map((c) => c.json.id));
  });

  it('awaria hosta (kod 1), zły APK, brak wyniku, błąd podpisu: status error + pełne sprzątanie (jobs, work, apk, klucz), nie liczy się do limitu, bez ścieżek vaultu w błędzie', async () => {
    for (const behavior of ['fail', 'badApk', 'noResult', 'signFail'] as const) {
      f = await setupQa({ AAPS_BUILDS_PER_DAY: '1' });
      const a = f;
      a.h.aaps.runner.host.behavior = () => behavior;
      const c = await postBuild(a);
      await runToEnd(a.h);
      const row = await buildRow(a.h, c.json.id);
      expect(row.status, behavior).toBe('error');
      expect(row.counts_to_limit, behavior).toBe(false);
      expect(jobsLeft(a, c.json.id), behavior).toEqual([]);
      expect(hostDirs(a, c.json.id), behavior).toEqual({ work: false, apk: false, key: false });
      expect(JSON.stringify(row.logs) + row.error_message, behavior).not.toContain(a.h.aaps.vault.root);
      const api = await a.h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await tok(a) });
      expect(api.json.error, behavior).toMatchObject({ countsToLimit: false, ref: expect.stringMatching(/^E-[0-9A-F]{6}$/) });
      await a.h.close(); f = undefined;
    }
  }, 120_000);

  it('[D-09] timeout budowania: API zapisuje sygnał przerwania, ale ten sam tik kasuje plik .cancel razem z jobem – host nie ma szans go zobaczyć', async () => {
    f = await setupQa();
    const a = f;
    a.h.aaps.runner.host.behavior = () => 'hang';
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    a.h.clock.advance(61 * 60_000);
    await aapsDispatcherTick(a.h.ctx);
    expect((await buildRow(a.h, c.json.id)).error_code).toBe('aaps_build_timeout');
    expect(jobsLeft(a, c.json.id).some((n) => n.endsWith('.cancel')), `pliki w jobs/: ${JSON.stringify(jobsLeft(a, c.json.id))}`).toBe(true);
  });

  it('anulowanie W KOLEJCE: 204, host nie dostaje zlecenia; anulowanie W TRAKCIE: marker .cancel, klucz wytarty, dyspozytor nie wskrzesza zlecenia', async () => {
    f = await setupQa();
    const a = f;
    const b = await addUser(a.h);
    const c1 = await postBuild(a);
    const c2 = await postBuild(b);
    expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${c2.json.id}`, { token: b.token })).status).toBe(204);
    expect(jobsLeft(a, c2.json.id)).toEqual([]);
    await aapsDispatcherTick(a.h.ctx);
    expect((await buildRow(a.h, c1.json.id)).status).toBe('building');
    await a.h.aaps.runner.host.step(); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    expect(existsSync(join(a.h.aaps.runner.keyDirBase(), c1.json.id))).toBe(true);
    expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${c1.json.id}`, { token: a.token })).status).toBe(204);
    expect(existsSync(join(a.h.aaps.runner.keyDirBase(), c1.json.id))).toBe(false);
    expect(jobsLeft(a, c1.json.id).some((n) => n.endsWith('.cancel'))).toBe(true);
    await a.h.aaps.runner.host.runAll();
    await aapsDispatcherTick(a.h.ctx);
    expect((await buildRow(a.h, c1.json.id)).status).toBe('canceled');
  });

  it('[D-10] anulowanie W TRAKCIE budowania zostawia work/<id> i apk/<konto>/<id> (z unsigned.apk) do nocnego sprzątania; po anulowaniu nic nie powinno zostać po stronie API', async () => {
    f = await setupQa();
    const a = f;
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx);
    await a.h.aaps.runner.host.step();
    const before = hostDirs(a, c.json.id);
    expect(before.work || before.apk).toBe(true);
    expect((await a.h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token: a.token })).status).toBe(204);
    await a.h.aaps.runner.host.runAll();
    await aapsDispatcherTick(a.h.ctx);
    const left = hostDirs(a, c.json.id);
    expect(left, `po anulowaniu zostało: ${JSON.stringify(left)}, jobs: ${JSON.stringify(jobsLeft(a, c.json.id))}`).toEqual({ work: false, apk: false, key: false });
  });

  it('restart dyspozytora: utrata zlecenia po oznaczeniu „building” → następny tik zapisuje je raz (bez duplikatu i osieroconego wiersza)', async () => {
    f = await setupQa();
    const a = f;
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx);
    rmSync(a.h.aaps.vault.jobPath(c.json.id, 'json'));
    await aapsDispatcherTick(a.h.ctx);
    expect(jobsLeft(a, c.json.id).filter((n) => n.endsWith('.json')).length).toBe(1);
    expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE status='building'`)).toBe(1);
    await runToEnd(a.h);
    expect((await buildRow(a.h, c.json.id)).status).toBe('done');
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds')).toBe(1);
  });

  it('restart w trakcie podpisu (tmpfs hosta wyczyszczony): kontrolowany błąd aaps_sign_timeout, nie liczy się do limitu', async () => {
    f = await setupQa();
    const a = f;
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    rmSync(join(a.h.aaps.runner.keyDirBase(), c.json.id), { recursive: true, force: true });
    a.h.aaps.runner.host.behavior = () => 'hang';
    a.h.clock.advance(11 * 60_000);
    await aapsDispatcherTick(a.h.ctx);
    expect(await buildRow(a.h, c.json.id)).toMatchObject({ status: 'error', error_code: 'aaps_sign_timeout', counts_to_limit: false });
  });

  it('wyścig anulowania z dyspozytorem (12 prób): stan końcowy spójny – brak aktywnych, brak klucza na dysku, brak 5xx', async () => {
    for (let i = 0; i < 12; i++) {
      f = await setupQa();
      const a = f;
      const c = await postBuild(a);
      const [del, tick] = await Promise.all([a.h.api('DELETE', `/v1/me/aaps/builds/${c.json.id}`, { token: a.token }), aapsDispatcherTick(a.h.ctx).catch((e) => e)]);
      expect(del.status, `iter ${i}`).toBeLessThan(500);
      expect(tick instanceof Error, `iter ${i}: ${String(tick)}`).toBe(false);
      for (let k = 0; k < 4; k++) { await a.h.aaps.runner.host.runAll(); await aapsDispatcherTick(a.h.ctx); }
      const row = await buildRow(a.h, c.json.id);
      expect(['canceled', 'done'], `iter ${i}: ${row.status}`).toContain(row.status);
      expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE status IN ('queued','building')`)).toBe(0);
      expect(existsSync(join(a.h.aaps.runner.keyDirBase(), c.json.id))).toBe(false);
      await a.h.close(); f = undefined;
    }
  }, 180_000);

  it('wyścig usunięcia klucza z tworzeniem buildu (10 prób): nigdy aktywny build bez klucza i nigdy oba sukcesy', async () => {
    for (let i = 0; i < 10; i++) {
      f = await setupQa();
      const a = f;
      const [del, mk] = await Promise.all([a.h.api('DELETE', `/v1/me/aaps/keys/${a.keyId}`, { token: a.token }), postBuild(a)]);
      expect(del.status, `iter ${i}`).toBeLessThan(500);
      expect(mk.status, `iter ${i}`).toBeLessThan(500);
      expect(await count(a, `SELECT count(*) AS n FROM aaps_builds WHERE status IN ('queued','building') AND key_id IS NULL`), `iter ${i}: del=${del.status} mk=${mk.status}`).toBe(0);
      expect(del.status === 204 && mk.status === 201, `iter ${i}: oba się udały`).toBe(false);
      await a.h.close(); f = undefined;
    }
  }, 180_000);

  it('klucz do podpisu: katalog 0700, pliki 0600; po buildzie w vaultcie ani w katalogu kluczy nie ma hasła (grep po plikach)', async () => {
    f = await setupQa();
    const a = f;
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    const kd = join(a.h.aaps.runner.keyDirBase(), c.json.id);
    expect((statSync(kd).mode & 0o777).toString(8)).toBe('700');
    for (const n of readdirSync(kd)) expect((statSync(join(kd, n)).mode & 0o777).toString(8), n).toBe('600');
    await runToEnd(a.h);
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
    const roots = [a.h.aaps.vault.root, a.h.aaps.runner.keyDirBase()].filter((p) => existsSync(p));
    for (const p of roots.flatMap(walk)) expect(readFileSync(p).toString('latin1').includes(PW), p).toBe(false);
  });
});

// ================================================================================================ 6. okno budowania
describe('QA-6 okno budowania (admin)', () => {
  const win = (o: Record<string, unknown> = {}) => ({ enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7], ...o });

  it('uprawnienia: klient GET/PUT → 403 aaps_window_forbidden; admin bez 2FA → 403 admin_2fa_required; bez sesji 401; okno bez zmian', async () => {
    f = await setupQa();
    const a = f;
    const adm = await makeAdmin(a.h);
    const before = (await a.h.api('GET', '/v1/admin/aaps/build-window', { token: adm.token })).json;
    for (const m of ['GET', 'PUT'] as const) {
      const r = await a.h.api(m, '/v1/admin/aaps/build-window', { token: a.token, body: m === 'PUT' ? win({ start: '01:00' }) : undefined });
      expect([r.status, r.json.code], m).toEqual([403, 'aaps_window_forbidden']);
    }
    const no2fa = await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.tokenNo2fa, body: win({ start: '01:00' }) });
    expect([no2fa.status, no2fa.json.code]).toEqual([403, 'admin_2fa_required']);
    expect((await a.h.api('PUT', '/v1/admin/aaps/build-window', { body: win() })).status).toBe(401);
    expect((await a.h.api('GET', '/v1/admin/aaps/build-window', { token: adm.token })).json.start).toBe(before.start);
  });

  it('walidacja: złe HH:MM, start=end, dni, strefa, enabled, ciała nie-obiektowe → 422 aaps_window_invalid z errors[], nigdy 5xx, brak wpisu w audycie; poprawne warianty → 200', async () => {
    f = await setupQa();
    const a = f;
    const adm = await makeAdmin(a.h);
    const cases: [Record<string, unknown>, string][] = [
      [win({ start: '24:00' }), 'start'], [win({ start: '2:00' }), 'start'], [win({ start: '02:60' }), 'start'], [win({ start: ' 02:00' }), 'start'], [win({ start: '02:00\n' }), 'start'],
      [win({ start: 200 }), 'start'], [win({ end: '' }), 'end'], [win({ end: null }), 'end'], [win({ start: '03:00', end: '03:00' }), 'end'],
      [win({ days: [] }), 'days'], [win({ days: [0] }), 'days'], [win({ days: [8] }), 'days'], [win({ days: [1, 1] }), 'days'], [win({ days: [1.5] }), 'days'], [win({ days: ['1'] }), 'days'], [win({ days: [true] }), 'days'], [win({ days: 'all' }), 'days'], [win({ days: [1, 2, 3, 4, 5, 6, 7, 7] }), 'days'],
      [win({ timezone: 'Mars/Phobos' }), 'timezone'], [win({ timezone: 'europe/warsaw' }), 'timezone'], [win({ timezone: '' }), 'timezone'], [win({ timezone: 'UTC+2' }), 'timezone'], [win({ timezone: 5 }), 'timezone'],
      [win({ enabled: 'yes' }), 'enabled'], [win({ enabled: 1 }), 'enabled'], [win({ enabled: undefined }), 'enabled'],
    ];
    for (const [body, field] of cases) {
      const r = await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.token, body });
      expect([r.status, r.json.code], JSON.stringify(body)).toEqual([422, 'aaps_window_invalid']);
      expect(r.json.errors.map((e: any) => e.field), JSON.stringify(body)).toContain(field);
    }
    for (const rawBody of ['null', '"x"', '[]', '123']) {
      const r = await a.h.app.inject({ method: 'PUT', url: '/v1/admin/aaps/build-window', headers: { ...bearer(adm.token), 'content-type': 'application/json' }, payload: rawBody });
      expect(r.statusCode, rawBody).toBeLessThan(500);
    }
    expect(await count(a, `SELECT count(*) AS n FROM audit_log WHERE action='aaps.build_window.update'`)).toBe(0);
    for (const ok of [win({ start: '22:00', end: '04:00' }), win({ start: '00:00', end: '23:59' }), win({ timezone: 'UTC' }), win({ timezone: 'America/New_York', days: [7] })]) {
      expect((await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.token, body: ok })).status, JSON.stringify(ok)).toBe(200);
    }
  });

  it('audyt: poprawny PUT zapisuje aaps.build_window.update (aktor=admin, przed/po) bez sekretów; widok klienta pokazuje to samo okno i tylko pola publiczne', async () => {
    f = await setupQa();
    const a = f;
    const adm = await makeAdmin(a.h);
    expect((await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.token, body: win({ start: '23:00', end: '03:30', days: [5, 6] }) })).status).toBe(200);
    const rows = (await a.h.ctx.db.query(`SELECT actor_type, actor_id, meta FROM audit_log WHERE action='aaps.build_window.update'`)).rows;
    expect(rows.length).toBe(1);
    expect([rows[0].actor_type, rows[0].actor_id]).toEqual(['admin', adm.id]);
    expect(rows[0].meta.before.start).toBe('02:00');
    expect(rows[0].meta.after).toMatchObject({ start: '23:00', end: '03:30', days: [5, 6] });
    const me = await a.h.api('GET', '/v1/me/aaps/builder', { token: await tok(a) });
    expect(me.json.window).toEqual({ enabled: true, start: '23:00', end: '03:30', timezone: 'Europe/Warsaw', days: [5, 6] });
    expect(Object.keys(me.json).sort()).toEqual(['available', 'builderEnabled', 'inWindow', 'next_window_start', 'queue', 'window']);
  });

  it('enabled=false = cała doba: next_window_start null, builder startuje poza „oknem”', async () => {
    f = await setupQa({}, { start: OUT_WINDOW });
    const a = f;
    const adm = await makeAdmin(a.h);
    const c = await postBuild(a);
    expect((await aapsDispatcherTick(a.h.ctx)).skipped).toBe('outside_window');
    const off = await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.token, body: win({ enabled: false }) });
    expect(off.json.next_window_start).toBeNull();
    expect((await aapsDispatcherTick(a.h.ctx)).started).toBe(c.json.id);
    await runToEnd(a.h);
    expect((await buildRow(a.h, c.json.id)).status).toBe('done');
  });

  it('zmiana okna NIE przerywa trwającego budowania (zamknięcie okna w trakcie), a nowe zlecenia czekają', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '5' });
    const a = f;
    const b = await addUser(a.h);
    const adm = await makeAdmin(a.h);
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx);
    expect((await buildRow(a.h, c.json.id)).status).toBe('building');
    expect((await a.h.api('PUT', '/v1/admin/aaps/build-window', { token: adm.token, body: win({ start: '12:00', end: '13:00' }) })).status).toBe(200);
    const second = await postBuild(b);
    for (let i = 0; i < 6; i++) { await a.h.aaps.runner.host.runAll(); await aapsDispatcherTick(a.h.ctx); }
    expect((await buildRow(a.h, c.json.id)).status).toBe('done');
    expect((await buildRow(a.h, second.json.id)).status).toBe('queued');
  });

  it('DST wiosna (29.03.2026): zlecenie z 28.03 wieczorem startuje dopiero o 03:00 CEST = 01:00 UTC (nie o 00:59); ETA i next_window_start zgodne', async () => {
    f = await setupQa({}, { start: '2026-03-28T20:00:00.000Z' });
    const a = f;
    const c = await postBuild(a);
    expect(c.json.queue.etaStartAt).toBe('2026-03-29T01:00:00.000Z');
    expect((await a.h.api('GET', '/v1/me/aaps/builder', { token: a.token })).json.next_window_start).toBe('2026-03-29T03:00:00+02:00');
    a.h.clock.set('2026-03-29T00:59:00.000Z');
    expect((await aapsDispatcherTick(a.h.ctx)).skipped).toBe('outside_window');
    a.h.clock.set('2026-03-29T01:00:00.000Z');
    expect((await aapsDispatcherTick(a.h.ctx)).started).toBe(c.json.id);
  });

  it('DST jesień (25.10.2026): okno otwiera się 00:00 UTC (02:00 CEST); next_window_start=02:00+02:00; start 23:59 UTC jeszcze nie, 00:00 UTC tak; po cofnięciu zegara okno trwa do 04:00 UTC', async () => {
    f = await setupQa({}, { start: '2026-10-24T20:00:00.000Z' });
    const a = f;
    const c = await postBuild(a);
    console.log(`[OBS][DST jesień] etaStartAt=${c.json.queue.etaStartAt}`);
    a.h.clock.set('2026-10-24T23:59:00.000Z');
    expect((await aapsDispatcherTick(a.h.ctx)).skipped).toBe('outside_window');
    a.h.clock.set('2026-10-25T00:00:00.000Z');
    expect((await aapsDispatcherTick(a.h.ctx)).started).toBe(c.json.id);
    const { isInWindow } = await import('../../src/services/aaps/window.js');
    const w = { enabled: true, start: '02:00', end: '05:00', timezone: 'Europe/Warsaw', days: [1, 2, 3, 4, 5, 6, 7] };
    expect(isInWindow(w, new Date('2026-10-25T01:30:00Z'))).toBe(true);
    expect(isInWindow(w, new Date('2026-10-25T03:59:00Z'))).toBe(true);
    expect(isInWindow(w, new Date('2026-10-25T04:00:00Z'))).toBe(false);
  });

  it('[D-13] DST jesień (25.10.2026): etaStartAt i next_window_start wskazują DRUGIE wystąpienie 02:00 (01:00 UTC), choć okno otwiera się już o 00:00 UTC', async () => {
    f = await setupQa({}, { start: '2026-10-24T20:00:00.000Z' });
    const a = f;
    const c = await postBuild(a);
    expect(c.json.queue.etaStartAt).toBe('2026-10-25T00:00:00.000Z');
    expect((await a.h.api('GET', '/v1/me/aaps/builder', { token: a.token })).json.next_window_start).toBe('2026-10-25T02:00:00+02:00');
  });

  it('okno przez północ 22:00–04:00 i dni: poniedziałkowe okno trwa do wtorku 04:00; dni liczone w strefie okna, nie w UTC', async () => {
    const { isInWindow } = await import('../../src/services/aaps/window.js');
    const w = { enabled: true, start: '22:00', end: '04:00', timezone: 'Europe/Warsaw', days: [1] };
    expect(isInWindow(w, new Date('2026-01-19T21:30:00Z'))).toBe(true);
    expect(isInWindow(w, new Date('2026-01-20T02:59:00Z'))).toBe(true);
    expect(isInWindow(w, new Date('2026-01-20T03:00:00Z'))).toBe(false);
    expect(isInWindow(w, new Date('2026-01-20T21:30:00Z'))).toBe(false);
    expect(isInWindow(w, new Date('2026-01-18T23:30:00Z'))).toBe(false);
  });
});

// ================================================================================================ 7. sekrety
describe('QA-7 sekrety i szyfrowanie', () => {
  it('hasło/PKCS#12 nie występują w: odpowiedziach (także błędach), logach API i ctx.log, audycie, idempotency_keys, aaps_builds.logs, kolejce maili, jobs/*.json', async () => {
    f = await setupQa({}, { logs: true });
    const a = f as Fx;
    const SECRET = 'sekretne-haslo-QA-777';
    const bodies: string[] = [];
    const rec = <T extends { json: any }>(r: T): T => { bodies.push(JSON.stringify(r.json)); return r; };
    const t = await tok(a);
    const k = rec(await a.h.api('POST', '/v1/me/aaps/keys', { token: t, headers: { 'idempotency-key': idem() }, body: { subscriptionId: a.subscriptionId, name: 'tajny', password: SECRET } }));
    rec(await a.h.api('POST', '/v1/me/aaps/keys', { token: t, body: { subscriptionId: a.subscriptionId, name: 'x', password: SECRET, extra: SECRET } }));
    rec(await a.h.api('POST', '/v1/me/aaps/keys', { token: t, body: { subscriptionId: 'nie-uuid', name: '', password: SECRET } }));
    rec(await a.h.api('POST', `/v1/me/aaps/keys/${k.json.id}/backup`, { token: t, body: { password: SECRET + 'x' } }));
    bodies.push(JSON.stringify((await uploadKeyReq(a, { subscriptionId: a.subscriptionId, name: 'u', password: SECRET }, { name: 'k.p12', data: Buffer.from('to nie jest keystore') })).json));
    const ks = await generateKeystore(SECRET, new Date('2026-01-01T00:00:00Z'));
    bodies.push(JSON.stringify((await uploadKeyReq(a, { subscriptionId: a.subscriptionId, name: 'u2', password: SECRET + 'zle' }, { name: 'k.p12', data: ks.p12 })).json));
    const b = rec(await a.h.api('POST', '/v1/me/aaps/builds', { token: t, headers: { 'idempotency-key': idem() }, body: buildBody({ subscriptionId: a.subscriptionId, keyId: k.json.id }, { notify: true }) }));
    await runToEnd(a.h);
    rec(await a.h.api('GET', `/v1/me/aaps/builds/${b.json.id}`, { token: await tok(a) }));
    rec(await a.h.api('GET', '/v1/me/aaps', { token: await tok(a) }));
    const p12b64 = ks.p12.toString('base64').slice(0, 60);
    const dump = async (sql: string) => JSON.stringify((await a.h.ctx.db.query(sql)).rows);
    const jobsDir = join(a.h.aaps.vault.root, 'jobs');
    const hay: Record<string, string> = {
      responses: bodies.join('\n'), apiLog: a.sink.text, ctxLog: a.ctxLog.lines.join('\n'),
      audit: await dump('SELECT * FROM audit_log'), idem: await dump('SELECT * FROM idempotency_keys'), buildLogs: await dump('SELECT logs, error_message FROM aaps_builds'),
      outbox: await dump('SELECT * FROM email_outbox'),
      jobs: existsSync(jobsDir) ? readdirSync(jobsDir).map((n) => readFileSync(join(jobsDir, n), 'latin1')).join('\n') : '',
    };
    for (const [where, text] of Object.entries(hay)) {
      expect(text.includes(SECRET), `hasło w: ${where}`).toBe(false);
      expect(text.includes(p12b64), `p12 w: ${where}`).toBe(false);
    }
    expect(hay.apiLog!.length).toBeGreaterThan(100);
  });

  it('[D-11] log hosta z JAWNYM hasłem klucza (np. komunikat apksigner bez „password=”) trafia do aaps_builds.logs i API – hasło powinno być zamaskowane', async () => {
    f = await setupQa();
    const a = f;
    a.h.aaps.runner.host.behavior = () => 'signFail';
    const c = await postBuild(a);
    await aapsDispatcherTick(a.h.ctx); await a.h.aaps.runner.host.step(); await a.h.aaps.runner.host.step(); await aapsDispatcherTick(a.h.ctx);
    writeFileSync(join(a.h.aaps.vault.buildDir(a.accountId, c.json.id), 'build.log'), `Keystore was tampered with, or password was incorrect: ${PW}\nFailed to sign with ${PW}\n`);
    await a.h.aaps.runner.host.step();
    await aapsDispatcherTick(a.h.ctx);
    const row = await buildRow(a.h, c.json.id);
    expect(row.status).toBe('error');
    const api = await a.h.api('GET', `/v1/me/aaps/builds/${c.json.id}`, { token: await tok(a) });
    expect(JSON.stringify(row.logs)).not.toContain(PW);
    expect(JSON.stringify(api.json)).not.toContain(PW);
  });

  it('sanitizeLogLine: typowe formy sekretów (--ks-pass pass:, storepass=, PASSWORD:, Bearer, PEM, ścieżki klucza, znana wartość) maskowane; sterujące/ANSI usuwane; długość ograniczona', () => {
    const cases: [string, string[]][] = [
      ['apksigner --ks-pass pass:Tajne123 --key-pass pass:Tajne123 app.apk', ['Tajne123']],
      ['storepass=Tajne123 keypass=Tajne123', ['Tajne123']],
      ['ANDROID_KEYSTORE_PASSWORD: Tajne123', ['Tajne123']],
      ['token=abc123xyz789', ['abc123xyz789']],
      ['-----BEGIN PRIVATE KEY-----\nMIIEvQ...\n-----END PRIVATE KEY-----', ['MIIEvQ']],
      ['reading /run/gh-aaps-keys/0b0f/keystore.p12 failed', ['/run/gh-aaps-keys']],
      ['\u001b[31mczerwone\u001b[0m\u0007\u0000', ['\u001b', '\u0007', '\u0000']],
    ];
    for (const [input, banned] of cases) {
      const out = sanitizeLogLine(input);
      for (const bn of banned) expect(out.includes(bn), `${JSON.stringify(input)} → ${JSON.stringify(out)}`).toBe(false);
    }
    expect(sanitizeLogLine('hasło to Zażółć-Gęślą-9 ok', ['Zażółć-Gęślą-9'])).not.toContain('Zażółć');
    expect(sanitizeLogLine('x'.repeat(5000)).length).toBeLessThanOrEqual(241);
  });

  it('[D-14] sanitizeLogLine: „Authorization: Bearer <token>” – maskuje słowo Bearer, a sam token zostaje w logu', () => {
    const out = sanitizeLogLine('Authorization: Bearer abcdefghijklmnop');
    expect(out, out).not.toContain('abcdefghijklmnop');
  });

  it('szyfrowanie: osobny DEK na klucz, blob bez jawnych danych, AAD wiąże wiersz (zamiana blobów między wierszami → błąd, nie cudzy klucz)', async () => {
    f = await setupQa();
    const a = f;
    await createKey(a.h, a.token, a.subscriptionId, 'drugi');
    const rows = (await a.h.ctx.db.query('SELECT id, wrapped_dek, blob FROM aaps_keys ORDER BY created_at')).rows;
    expect(rows.length).toBe(2);
    expect(rows[0].wrapped_dek).not.toBe(rows[1].wrapped_dek);
    expect(Buffer.compare(rows[0].blob, rows[1].blob)).not.toBe(0);
    for (const r of rows) {
      const s = (r.blob as Buffer).toString('latin1');
      expect(s.includes(PW) || s.includes('PKCS')).toBe(false);
      expect(String(r.wrapped_dek).includes(PW)).toBe(false);
    }
    await a.h.ctx.db.query('UPDATE aaps_keys SET wrapped_dek=$2, blob=$3 WHERE id=$1', [rows[0].id, rows[1].wrapped_dek, rows[1].blob]);
    const r = await a.h.api('POST', `/v1/me/aaps/keys/${rows[0].id}/backup`, { token: await tok(a), body: { password: PW } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(r.json)).not.toContain(PW);
  });

  it('[OBS] enc_version jest zapisywane, ale decryptKey() go nie używa – rotacja ENCRYPTION_KEY wymagałaby ręcznego ponownego owijania DEK', async () => {
    f = await setupQa();
    const src = readFileSync(join(process.cwd(), 'src/services/aaps/service.ts'), 'utf8');
    const fn = src.slice(src.indexOf('export function decryptKey'), src.indexOf('export async function deleteKey'));
    console.log('[OBS] decryptKey używa enc_version:', /enc_version/.test(fn));
    expect(fn.length).toBeGreaterThan(0);
  });

  it('purge osoby: klucze (DEK), buildy, tokeny i pliki zniknęły; druga osoba tego samego konta zachowuje swoje; ostatnia osoba zabiera też katalog konta', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '10' });
    const a = f;
    const b = await addPerson(a);
    const da = await doneBuild(a);
    const db = await doneBuild(a, 64 * 1024, {}, { subscriptionId: b.subscriptionId, keyId: b.keyId });
    await issue(a, da.id);
    const dirA = a.h.aaps.vault.buildDir(a.accountId, da.id);
    expect(existsSync(dirA)).toBe(true);
    await a.h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [a.subscriptionId, a.h.clock.now()]);
    expect(await purgeSubscription(a.h.ctx, a.subscriptionId)).toBe('deleted');
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE subscription_id=$1', [a.subscriptionId])).toBe(0);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_builds WHERE subscription_id=$1', [a.subscriptionId])).toBe(0);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_download_tokens')).toBe(0);
    expect(existsSync(dirA)).toBe(false);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE subscription_id=$1', [b.subscriptionId])).toBe(1);
    expect(existsSync(a.h.aaps.vault.buildDir(a.accountId, db.id))).toBe(true);
    await a.h.ctx.db.query(`UPDATE subscriptions SET status='scheduled_deletion', deletion_reason='gdpr', delete_after=$2 WHERE id=$1`, [b.subscriptionId, a.h.clock.now()]);
    // B ma płatny Standard (okres próbny jest jeden na konto, AUD-058): purge po RODO najpierw zleca anulowanie u dostawcy i czeka na nie (PR-14), następny przebieg kasuje
    expect(await purgeSubscription(a.h.ctx, b.subscriptionId)).toBe('waiting_for_provider');
    expect(await purgeSubscription(a.h.ctx, b.subscriptionId)).toBe('deleted');
    expect(existsSync(join(a.h.aaps.vault.root, 'apk', a.accountId))).toBe(false);
    expect(await count(a, 'SELECT count(*) AS n FROM aaps_keys WHERE account_id=$1', [a.accountId])).toBe(0);
  });
});

// ================================================================================================ 8. przegląd kodu
describe('QA-8 przegląd kodu: powłoka, SSRF, wyścigi, N+1', () => {
  const root = process.cwd();
  const srcFiles = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? srcFiles(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));

  it('brak wywołań powłoki w kodzie AAPS (child_process, exec*, spawn, eval, new Function) – komunikacja z hostem tylko plikami (spool)', () => {
    for (const p of [...srcFiles('src/services/aaps'), 'src/api/routes/aaps.ts']) {
      expect(/child_process|\bexecSync\b|\bexecFile\b|(?<![.\w])exec\(|\bspawn\b|\beval\(|new Function\(/.test(readFileSync(join(root, p), 'utf8')), p).toBe(false);
    }
  });

  it('brak logowania ciał/nagłówków/haseł w kodzie AAPS (log.*(…req.body|headers|password|storePass|keyPass|p12…))', () => {
    const hits: string[] = [];
    for (const p of [...srcFiles('src/services/aaps'), 'src/api/routes/aaps.ts']) readFileSync(join(root, p), 'utf8').split('\n').forEach((line, i) => {
      if (/\blog\.(info|warn|error|debug)\(/.test(line) && /(req\.(body|headers)|password|storePass|keyPass|\bp12\b|payload|secret)/i.test(line)) hits.push(`${p}:${i + 1}: ${line.trim()}`);
    });
    expect(hits).toEqual([]);
  });

  it('SSRF: źródło wersji woła wyłącznie https://api.github.com/repos/<AAPS_REPO>/… (stały host, repo z konfiguracji); trasa refresh nie czyta niczego z żądania', () => {
    const urls = [...readFileSync(join(root, 'src/services/aaps/versions.ts'), 'utf8').matchAll(/https?:\/\/[^\s`'")]+/g)].map((m) => m[0]);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((u) => u.startsWith('https://api.github.com/repos/'))).toBe(true);
    const route = readFileSync(join(root, 'src/api/routes/aaps.ts'), 'utf8');
    const i = route.indexOf('versions/refresh');
    expect(/req\.(body|query|params|headers)/.test(route.slice(i, route.indexOf('});', i) + 3))).toBe(false);
  });

  it('odświeżanie wersji: pierwsze 200, kolejne 429 refresh_throttled z Retry-After > 0', async () => {
    f = await setupQa();
    const a = f;
    expect((await a.h.api('POST', '/v1/me/aaps/versions/refresh', { token: await tok(a) })).status).toBe(200);
    const r2 = await a.h.api('POST', '/v1/me/aaps/versions/refresh', { token: await tok(a) });
    expect([r2.status, r2.json.code]).toEqual([429, 'refresh_throttled']);
    expect(Number(r2.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('[D-12] throttling odświeżania wersji jest odporny na równoległość: 8 równoległych POST /versions/refresh → dokładnie jedno 200, reszta 429', async () => {
    f = await setupQa();
    const a = f;
    const tokens = await Promise.all(Array.from({ length: 8 }, () => tok(a)));
    const rs = await Promise.all(tokens.map((t) => a.h.api('POST', '/v1/me/aaps/versions/refresh', { token: t })));
    const ok = rs.filter((r) => r.status === 200).length;
    expect(ok, `200 x${ok}, 429 x${rs.filter((r) => r.status === 429).length}`).toBe(1);
  });

  it('brak N+1: liczba zapytań SQL dla GET /v1/me/aaps i /builds nie rośnie z historią (2 vs 60 buildów)', async () => {
    f = await setupQa({ AAPS_BUILDS_PER_DAY: '100' });
    const a = f;
    let n = 0;
    const db = a.h.ctx.db as unknown as { query: (...args: unknown[]) => unknown };
    const orig = db.query.bind(db);
    db.query = (...args: unknown[]) => { n++; return orig(...args); };
    const measure = async () => {
      const res: Record<string, number> = {};
      for (const [k, url] of [['state', '/v1/me/aaps'], ['list', '/v1/me/aaps/builds']] as const) {
        const t = await tok(a);
        n = 0; await a.h.api('GET', url, { token: t }); res[k] = n;
      }
      return res;
    };
    await doneBuild(a); await doneBuild(a);
    const small = await measure();
    for (let i = 0; i < 58; i++) {
      await a.h.ctx.db.query(`INSERT INTO aaps_builds(id, account_id, subscription_id, key_id, key_name, version, variant, android, status, stage, consent_version, consent_at, created_at, finished_at, started_at, error_code, error_message, error_ref, counts_to_limit)
        VALUES ($1,$2,$3,$4,'k','3.4.2.0','full','12+','error','queued','2026-10',now(),now() - ($5 || ' minutes')::interval,now(),now(),'aaps_build_failed','x','E-AAAAAA',false)`, [randomUUID(), a.accountId, a.subscriptionId, a.keyId, String(i + 10)]);
    }
    const big = await measure();
    console.log('[N+1] zapytań (2 buildy)', JSON.stringify(small), '(60 buildów)', JSON.stringify(big));
    expect(big).toEqual(small);
  });

  it('transakcje i blokady: createBuild blokuje wiersz konta (limity) i subskrypcji (klucze), FOR SHARE na kluczu; dispatcher: advisory lock + unikalne indeksy „jeden building” i „jeden aktywny na osobę”', () => {
    const s = readFileSync(join(root, 'src/services/aaps/service.ts'), 'utf8');
    expect(s).toMatch(/SELECT id FROM accounts WHERE id=\$1 FOR UPDATE/);
    expect(s).toMatch(/SELECT id FROM subscriptions WHERE id=\$1 FOR UPDATE/);
    expect(s).toMatch(/FROM aaps_keys WHERE id=\$1 FOR SHARE/);
    expect(readFileSync(join(root, 'src/services/aaps/dispatcher.ts'), 'utf8')).toMatch(/pg_try_advisory_xact_lock/);
    const m = readFileSync(join(root, 'migrations/011_aaps_builder.sql'), 'utf8');
    expect(m).toMatch(/aaps_builds_one_building/);
    expect(m).toMatch(/aaps_builds_one_active_per_sub/);
  });
});
