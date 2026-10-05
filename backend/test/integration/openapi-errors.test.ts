import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, placeOrder, stripeEvent, type Harness } from '../helpers/harness.js';
import { SUB_STATUSES, TRANSITIONS } from '../../src/domain/state-machine.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const login = (hh: Harness) => hh.api('POST', '/v1/auth/login', { body: { email: 'nobody@example.test', password: 'whatever12345' } });

describe('openapi <-> backend conformance: 429/500, Problem.code, provisionStep, DELETE /v1/me (QA N5, N6, N7, N10, v4 M3)', () => {
  const ops = () => Object.entries<any>(spec.paths).flatMap(([p, item]) => Object.entries<any>(item).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([m, op]) => ({ p, m, op })));

  it('429 carries Retry-After (seconds, equals retryAfterSeconds) as problem+json', async () => {
    h = await createHarness({ env: { RATE_LIMIT_AUTH_MAX: '2', RATE_LIMIT_MAX: '1000' } });
    for (let i = 0; i < 2; i++) await login(h);
    const r = await login(h);
    expect(r.status).toBe(429);
    expect(r.headers['content-type']).toContain('application/problem+json');
    const ra = Number(r.headers['retry-after']);
    expect(Number.isInteger(ra) && ra >= 1).toBe(true);
    expect(r.json.code).toBe('rate_limited');
    expect(r.json.retryAfterSeconds).toBe(ra);
  });

  it('M3: every operation (incl. /healthz and the Stripe webhook) declares 500 = components.responses.InternalError (Problem, internal_error, X-Request-Id), and the backend really answers like that', async () => {
    const ie = spec.components.responses.InternalError;
    expect(ie.content['application/problem+json'].schema.$ref).toBe('#/components/schemas/Problem');
    expect(ie.headers['X-Request-Id']).toBeDefined();
    expect(spec.components.schemas.Problem.properties.code.description).toContain('500 `internal_error`');
    const missing: string[] = [];
    for (const [p, item] of Object.entries<any>(spec.paths)) for (const [m, op] of Object.entries<any>(item)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(m)) continue;
      if (op.responses?.['500']?.$ref !== '#/components/responses/InternalError') missing.push(`${m} ${p}`);
    }
    expect(missing).toEqual([]);
    h = await createHarness();
    h.ctx.db.query = (async () => { throw new Error('db down'); }) as any;
    const res = await h.api('GET', '/v1/plans');
    expect(res.status).toBe(500);
    expect(res.headers['content-type']).toContain('application/problem+json');
    expect(res.json).toMatchObject({ status: 500, code: 'internal_error' });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });
  it('every 429 in the spec is components.responses.RateLimited with a Retry-After header; every operation except the webhooks (Stripe, Twilio) declares it', () => {
    const rl = spec.components.responses.RateLimited;
    expect(rl.headers['Retry-After'].$ref).toBe('#/components/headers/RetryAfter');
    expect(spec.components.headers.RetryAfter.schema).toMatchObject({ type: 'integer', minimum: 1 });
    expect(rl.content['application/problem+json']).toBeDefined();
    const missing: string[] = [];
    for (const { p, m, op } of ops()) {
      const r429 = op.responses['429'];
      if (p.startsWith('/v1/webhooks/') && m === 'post') { expect(r429, 'webhook is not rate limited').toBeUndefined(); continue; }
      if (r429?.$ref !== '#/components/responses/RateLimited') missing.push(`${m} ${p}`);
    }
    expect(missing).toEqual([]);
  });

  it('the global limit really answers 429 on a route that used to be undocumented (GET /v1/plans), and the Stripe webhook never does', async () => {
    // since P4 GET /v1/plans is a public cached path: its "global" limit is RATE_LIMIT_PUBLIC_IP_MAX (the anonymous RATE_LIMIT_MAX no longer applies to it)
    h = await createHarness({ env: { RATE_LIMIT_MAX: '3', RATE_LIMIT_PUBLIC_IP_MAX: '3', RATE_LIMIT_AUTH_MAX: '1000' } });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await h.api('GET', '/v1/plans')).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
    expect(Number((await h.api('GET', '/v1/plans')).headers['retry-after'])).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < 6; i++) expect((await h.postWebhook(stripeEvent('customer.created', {}, { created: h.clock.now() }))).status).toBe(200);
  });

  it('DELETE /v1/me does not declare 409 (backend never returns it) and really answers 202 from any state', async () => {
    expect(spec.paths['/v1/me'].delete.responses['409']).toBeUndefined();
    expect(Object.keys(spec.paths['/v1/me'].delete.responses).sort()).toEqual(['202', '401', '403', '422', '429', '500']);
    h = await createHarness();
    const o = await placeOrder(h); // pending_payment
    const r = await h.api('DELETE', '/v1/me', { token: o.token, body: { confirm: 'DELETE' } });
    expect(r.status).toBe(202);
    // brak gałęzi 409: GDPR_DELETE_REQUESTED jest dozwolone z każdego stanu subskrypcji poza `deleted` (a ten jest odfiltrowany w zapytaniu)
    for (const st of SUB_STATUSES.filter((x) => x !== 'deleted')) expect(TRANSITIONS[st].GDPR_DELETE_REQUESTED, st).toBeDefined();
    expect(collectSrc().some((f) => /deletion_not_allowed/.test(f.text))).toBe(false);
  });

  const collectSrc = () => {
    const out: Array<{ file: string; text: string }> = [];
    const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && out.push({ file: p, text: readFileSync(p, 'utf8') }); } };
    walk(new URL('../../src', import.meta.url).pathname);
    return out;
  };

  it('Problem.code description lists EVERY code the backend can emit (scans src/ for ProblemError codes and problem.ts mappings), incl. bad_request, payload_too_large, unsupported_media_type', () => {
    const desc: string = spec.components.schemas.Problem.properties.code.description;
    const emitted = new Set<string>();
    for (const { text } of collectSrc()) {
      for (const m of text.matchAll(/ProblemError\(\s*\d+\s*,\s*'([a-z0-9_]+)'/g)) emitted.add(m[1]!);
      for (const m of text.matchAll(/failCode\s*[:=]\s*[^;\n]*/g)) for (const k of m[0].matchAll(/'([a-z_]+)'/g)) emitted.add(k[1]!);
    }
    const problemTs = collectSrc().find((f) => f.file.endsWith('api/problem.ts'))!.text;
    for (const m of problemTs.matchAll(/code = ([^;]*);/g)) for (const k of m[1]!.matchAll(/'([a-z_]+)'/g)) emitted.add(k[1]!);
    for (const c of ['bad_request', 'payload_too_large', 'unsupported_media_type', 'rate_limited', 'internal_error', 'validation_error']) expect(emitted.has(c), `scanner finds ${c}`).toBe(true);
    const notDocumented = [...emitted].filter((c) => !new RegExp(`(^|[^a-z_])${c}([^a-z_]|$)`).test(desc)).sort();
    expect(notDocumented).toEqual([]);
  });

  it('Problem.type uses the default ERROR_TYPE_BASE_URL (contract: https://glucarehub.com/problems/)', async () => {
    expect(spec.components.schemas.Problem.properties.type.description).toContain('https://glucarehub.com/problems/');
    expect(spec.components.schemas.Problem.properties.type.description).toContain('glucohost.example');
    h = await createHarness();
    const bad = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().type).toBe('https://glucarehub.com/problems/bad_request');
  });

  it('ERROR_TYPE_BASE_URL overrides Problem.type, including a base without a trailing slash', async () => {
    h = await createHarness({ env: { ERROR_TYPE_BASE_URL: 'https://errors.example.test/p' } });
    const bad = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect(bad.json().type).toBe('https://errors.example.test/p/bad_request');
  });

  it('the three generic HTTP codes are really emitted as documented (400 bad JSON, 413 oversize, 415 unsupported media type)', async () => {
    h = await createHarness();
    const bad = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect([bad.statusCode, bad.json().code]).toEqual([400, 'bad_request']);
    const big = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ email: 'a@b.co', password: 'x'.repeat(70_000) }) });
    expect([big.statusCode, big.json().code]).toEqual([413, 'payload_too_large']);
    const mt = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'content-type': 'application/xml' }, payload: '<x/>' });
    expect([mt.statusCode, mt.json().code]).toEqual([415, 'unsupported_media_type']);
  });

  it('provisionStep enum = every value the orchestrator writes (scans provisioning.ts), incl. rolled_back', () => {
    const en: Array<string | null> = spec.components.schemas.AdminInstance?.properties?.provisionStep?.enum
      ?? Object.values<any>(spec.components.schemas).map((s) => s?.properties?.provisionStep?.enum).find(Boolean);
    expect(en).toBeDefined();
    expect(en).toContain('rolled_back');
    const prov = collectSrc().find((f) => f.file.endsWith('orchestrator/provisioning.ts'))!.text;
    const written = new Set<string>();
    for (const m of prov.matchAll(/step\(ctx,\s*[\w.]+,\s*'([a-z_]+)'\)/g)) written.add(m[1]!);
    for (const m of prov.matchAll(/provision_step='([a-z_]+)'/g)) written.add(m[1]!);
    expect([...written].sort()).toEqual(expect.arrayContaining(['capacity', 'mongo', 'container', 'probe', 'done', 'rolling_back', 'rolled_back']));
    expect([...written].filter((s) => !en.includes(s))).toEqual([]);
  });
});
