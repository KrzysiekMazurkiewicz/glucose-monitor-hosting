import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import { isAliveStatus } from '../../src/infra/docker-runtime.js';
import { buildContainerSpec } from '../../src/services/instance-spec.js';

describe('isAliveStatus (sonda Nightscouta przy AUTH_DEFAULT_ROLES=denied)', () => {
  it.each([[200, true], [401, true], [403, false], [404, false], [500, false], [502, false], [503, false], [301, false]])(
    'status %i => %s', (code, expected) => { expect(isAliveStatus(code)).toBe(expected); },
  );
});

describe('healthcheck kontenera (to samo polecenie, uruchomione naprawdę)', () => {
  let server: http.Server; let port = 0; let code = 200;
  beforeAll(async () => {
    server = http.createServer((_q, r) => { r.statusCode = code; r.end('{}'); });
    await new Promise<void>((res) => server.listen(0, '127.0.0.1', res));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => new Promise<void>((res) => server.close(() => res())));

  // Wyciąga skrypt z `node -e "..."` i podmienia port 1337 na testowy.
  async function exitCodeFor(statusCode: number): Promise<number> {
    code = statusCode;
    const { execFile } = await import('node:child_process');
    const script = healthScript().replace('127.0.0.1:1337', `127.0.0.1:${port}`);
    return new Promise((res) => { execFile(process.execPath, ['-e', script], (e) => res(e ? ((e as { code?: number }).code ?? 1) : 0)); });
  }
  it('200 => zdrowy', async () => { expect(await exitCodeFor(200)).toBe(0); });
  it('401 (denied) => zdrowy', async () => { expect(await exitCodeFor(401)).toBe(0); });
  it('403 => niezdrowy', async () => { expect(await exitCodeFor(403)).toBe(1); });
  it('503 => niezdrowy', async () => { expect(await exitCodeFor(503)).toBe(1); });
});

import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
function healthScript(): string {
  const cfg = loadConfig({ DATABASE_URL: 'x', JWT_SECRET: 'x'.repeat(40), ENCRYPTION_KEY: generateKeyB64(), BASE_DOMAIN: 'ns.example.test' });
  const spec = buildContainerSpec(cfg, { id: 'iid', subdomain: 'anna-cgm', memLimitMb: 192, mongoDb: 'ns_anna_cgm', mongoUser: 'u_anna_cgm', mongoPassword: 'pw', apiSecret: 's3cretvalue123', settings: { units: 'mmol' } });
  const m = /node -e "(.*)"$/.exec(spec.healthcheck.test[1]!);
  return m![1]!;
}
