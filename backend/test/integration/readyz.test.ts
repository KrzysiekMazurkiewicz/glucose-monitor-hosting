import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/api/app.js';
import { runReadyChecks } from '../../src/api/readiness.js';
import { createHarness, type Harness } from '../helpers/harness.js';

let h: Harness | undefined;
const extra: FastifyInstance[] = [];
afterEach(async () => {
  for (const a of extra.splice(0)) await a.close();
  await h?.close();
  h = undefined;
});

const memStream = () => {
  const lines: string[] = [];
  const stream = new Writable({ write(chunk, _e, cb) { lines.push(...String(chunk).split('\n').filter(Boolean)); cb(); } });
  return { stream, records: () => lines.map((l) => JSON.parse(l)) };
};

describe('GET /readyz (P1-7)', () => {
  it('bez autoryzacji: 200 {ok, checks.postgres=ok}; /healthz bez zmian', async () => {
    h = await createHarness();
    const r = await h.api('GET', '/readyz');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true, checks: { postgres: 'ok' } });
    expect((await h.api('GET', '/healthz')).json).toEqual({ ok: true });
  });

  it('Postgres nie odpowiada: 503 problem+json not_ready ze stanem każdej zależności, bez treści błędu; /healthz nadal 200', async () => {
    h = await createHarness();
    const failingDb = Object.create(h.ctx.db, { query: { value: async () => { throw new Error('connect ECONNREFUSED 10.0.0.5:5432 password=hunter2'); } } });
    const app = await buildApp({ ...h.ctx, db: failingDb }, { readyChecks: { redis: async () => 'PONG' } });
    extra.push(app);
    const r = await app.inject({ method: 'GET', url: '/readyz' });
    expect(r.statusCode).toBe(503);
    expect(r.headers['content-type']).toContain('application/problem+json');
    expect(r.json()).toMatchObject({ status: 503, code: 'not_ready', checks: { postgres: 'fail', redis: 'ok' } });
    expect(r.body).not.toMatch(/ECONNREFUSED|hunter2|10\.0\.0\.5/);
    expect((await app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
  });

  it('Redis (dodatkowe sprawdzenie z prawdziwego runtime\'u) nie odpowiada: 503; odpowiada: 200 z checks.redis=ok', async () => {
    h = await createHarness();
    const down = await buildApp(h.ctx, { readyChecks: { redis: async () => { throw new Error('Stream isn\'t writeable and enableOfflineQueue options is false'); } } });
    const up = await buildApp(h.ctx, { readyChecks: { redis: async () => 'PONG' } });
    extra.push(down, up);
    const d = await down.inject({ method: 'GET', url: '/readyz' });
    expect([d.statusCode, d.json().checks]).toEqual([503, { postgres: 'ok', redis: 'fail' }]);
    const u = await up.inject({ method: 'GET', url: '/readyz' });
    expect([u.statusCode, u.json()]).toEqual([200, { ok: true, checks: { postgres: 'ok', redis: 'ok' } }]);
  });

  it('access-log sondy tylko na debug (jak /healthz); nieudane sprawdzenie = jedna linia warn z przyczyną w logu serwera', async () => {
    const m = memStream();
    h = await createHarness({ env: { LOG_LEVEL: 'info' } });
    const app = await buildApp(h.ctx, { logStream: m.stream, logLevel: 'info', readyChecks: { redis: async () => { throw new Error('redis down'); } } });
    extra.push(app);
    await app.inject({ method: 'GET', url: '/readyz' });
    await app.inject({ method: 'GET', url: '/healthz' });
    await app.inject({ method: 'GET', url: '/v1/plans' });
    const recs = m.records();
    expect(recs.filter((x) => x.msg === 'request completed').map((x) => x.path)).toEqual(['/v1/plans']);
    const warn = recs.filter((x) => x.msg === 'readiness check failed');
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatchObject({ level: 40, checks: { postgres: 'ok', redis: 'fail' }, errors: { redis: 'redis down' } });
  });

  it('runReadyChecks: zależność, która wisi, kończy się po limicie czasu jako fail; pozostałe są sprawdzane równolegle', async () => {
    const t0 = Date.now();
    const r = await runReadyChecks({ hang: () => new Promise(() => {}), ok: async () => 1, bad: async () => { throw new Error('x'); } }, 80);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r).toMatchObject({ ok: false, status: { hang: 'fail', ok: 'ok', bad: 'fail' } });
    expect(r.errors.hang).toMatch(/timeout/);
    expect((await runReadyChecks({ a: async () => 1 })).ok).toBe(true);
  });
});
