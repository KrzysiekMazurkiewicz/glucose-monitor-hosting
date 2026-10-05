import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { createHarness, type Harness } from '../helpers/harness.js';

const spec = parse(readFileSync(new URL('../../openapi.yaml', import.meta.url), 'utf8'));
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };

describe('GET /v1/version', () => {
  let h: Harness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });

  it('bez logowania i bez APP_COMMIT/APP_BUILT_AT: pola, typy, zgodność z openapi, brak wycieku', async () => {
    h = await createHarness();
    const op = spec.paths['/v1/version'].get;
    expect(op, 'GET /v1/version w openapi.yaml').toBeDefined();
    expect(op.security).toEqual([]);
    expect(op.responses['401']).toBeUndefined();
    expect(op.responses['403']).toBeUndefined();
    expect(op.responses['429'].$ref).toBe('#/components/responses/RateLimited');
    expect(op.responses['500'].$ref).toBe('#/components/responses/InternalError');
    const schema = spec.components.schemas.SystemVersion;
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(['version', 'commit', 'builtAt', 'env']);
    expect(schema.properties.version.type).toBe('string');
    expect(schema.properties.commit.type).toBe('string');
    expect(schema.properties.builtAt.type).toEqual(['string', 'null']);
    expect(schema.properties.env.type).toBe('string');
    expect(pkg.version).toMatch(new RegExp(`^(?:${schema.properties.version.pattern})$`));

    const anon = await h.api('GET', '/v1/version');
    expect(anon.status).toBe(200);
    expect(anon.headers['cache-control']).toBe('no-store');
    expect(Object.keys(anon.json).sort()).toEqual(['builtAt', 'commit', 'env', 'version']);
    expect(anon.json).toEqual({ version: pkg.version, commit: 'unknown', builtAt: null, env: 'development' });
    expect(typeof anon.json.version).toBe('string');
    expect(typeof anon.json.commit).toBe('string');
    expect(anon.json.builtAt).toBeNull();
    expect(typeof anon.json.env).toBe('string');

    const withCookie = await h.app.inject({ method: 'GET', url: '/v1/version', headers: { cookie: 'gh_session=not-a-session; gh_csrf=nope' } });
    expect(withCookie.statusCode).toBe(200);
    expect(JSON.parse(withCookie.body)).toEqual(anon.json);

    const user = await h.signup();
    expect((await h.api('GET', '/v1/version', { token: user.token })).json).toEqual(anon.json);

    const raw = JSON.stringify(anon.json);
    expect(raw).not.toContain(h.config.databaseUrl);
    expect(raw).not.toContain(h.config.jwtSecret);
    expect(raw).not.toContain(h.config.encryptionKey);
    expect(raw).not.toContain(h.config.appUrl);
    expect(raw).not.toContain(h.aaps.dir);
    expect(raw).not.toMatch(/[/\\]/);
  });

  it('ustawione APP_COMMIT i APP_BUILT_AT; sekret, host i ścieżka nie wchodzą do JSON', async () => {
    const leak = 'jwt-leak-marker-0123456789abcdefXXXX';
    h = await createHarness({
      env: {
        APP_COMMIT: 'ABCDEF1234567890DEADBEEF',
        APP_BUILT_AT: '2026-10-03T07:00:00.000Z',
        NODE_ENV: 'staging',
        JWT_SECRET: leak,
        APP_URL: 'http://secret-host.internal.example',
        CORS_ORIGIN: 'http://secret-host.internal.example',
      },
    });
    const res = await h.api('GET', '/v1/version');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      version: pkg.version,
      commit: 'abcdef123456',
      builtAt: '2026-10-03T07:00:00.000Z',
      env: 'staging',
    });
    const raw = JSON.stringify(res.json);
    expect(raw).not.toContain(leak);
    expect(raw).not.toContain('secret-host');
    expect(raw).not.toContain('internal.example');
    expect(raw).not.toContain(h.config.databaseUrl);
    expect(raw).not.toContain(h.config.encryptionKey);
    expect(raw).not.toContain(h.aaps.dir);
    expect(raw).not.toMatch(/[/\\]/);
  });

  it('zły APP_COMMIT i APP_BUILT_AT nie zatrzymują API; NODE_ENV=localhost to unknown', async () => {
    h = await createHarness({
      env: {
        APP_COMMIT: 'not-a-hash',
        APP_BUILT_AT: '2026-02-31T07:00:00Z',
        NODE_ENV: 'localhost',
      },
    });
    const res = await h.api('GET', '/v1/version');
    expect(res.status).toBe(200);
    expect(res.json.commit).toBe('unknown');
    expect(res.json.builtAt).toBeNull();
    expect(res.json.env).toBe('unknown');
    const raw = JSON.stringify(res.json);
    expect(raw).not.toContain('not-a-hash');
    expect(raw).not.toContain('2026-02-31');
    expect(raw).not.toContain('localhost');
  });

  it('NODE_ENV ze ścieżką daje env unknown i nie cytuje ścieżki', async () => {
    h = await createHarness({ env: { NODE_ENV: '/opt/qnap/secret-path' } });
    const res = await h.api('GET', '/v1/version');
    expect(res.status).toBe(200);
    expect(res.json.env).toBe('unknown');
    expect(res.json.commit).toBe('unknown');
    expect(res.json.builtAt).toBeNull();
    const raw = JSON.stringify(res.json);
    expect(raw).not.toContain('/opt/qnap');
    expect(raw).not.toContain('secret-path');
  });

  it('limit jest taki sam jak GET /v1/status (globalny), nie ostrzejszy limit auth', async () => {
    // since P4 /v1/version and /v1/status are public cached paths limited per IP by RATE_LIMIT_PUBLIC_IP_MAX, not by the anonymous RATE_LIMIT_MAX
    const env = { RATE_LIMIT_MAX: '3', RATE_LIMIT_PUBLIC_IP_MAX: '3', RATE_LIMIT_AUTH_MAX: '1' };
    const hit = async (path: string) => {
      const hx = await createHarness({ env });
      try {
        const codes: number[] = [];
        for (let i = 0; i < 5; i++) codes.push((await hx.api('GET', path)).status);
        return codes;
      } finally {
        await hx.close();
      }
    };
    expect(await hit('/v1/version')).toEqual([200, 200, 200, 429, 429]);
    expect(await hit('/v1/status')).toEqual([200, 200, 200, 429, 429]);
  });
});
