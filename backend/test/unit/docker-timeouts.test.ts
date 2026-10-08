import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MongoClient } from 'mongodb';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { DockerContainerRuntime } from '../../src/infra/docker-runtime.js';
import { mongoAdminClientOptions } from '../../src/infra/mongo-admin.js';
import { S3Storage } from '../../src/infra/s3-storage.js';

/*
 * AUD-112: zawieszony Docker (albo S3) nie może trzymać sagi, purge i pętli bez końca. Atrapa to lokalny serwer HTTP, który przyjmuje
 * połączenie i nie odpowiada (albo odpowiada z opóźnieniem). Prawdziwy dockerode i prawdziwy klient S3, bez Dockera i bez sieci.
 */
type Handler = (req: IncomingMessage, res: ServerResponse) => void;
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});
async function serve(handler: Handler): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`; // nasłuch TCP: address() to AddressInfo, nie ścieżka gniazda
}
const hang: Handler = () => {}; // połączenie przyjęte, odpowiedzi brak (zawieszony demon)
const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const managed = { Id: 'abc', Name: '/ns-anna', State: { Running: true }, Config: { Labels: { saas: 'true', 'saas.instance': 'i1' } } };

describe('DockerContainerRuntime: limity czasu żądań do Dockera (przez docker-guard)', () => {
  it('Docker nie odpowiada → błąd po timeoucie', async () => {
    const url = await serve(hang);
    const rt = new DockerContainerRuntime(url, 1000, 'http', undefined, { requestMs: 300, stopMs: 5000 });
    const t0 = Date.now();
    await expect(rt.inspect('ns-anna')).rejects.toThrow(/docker inspect ns-anna: no response within 300 ms/);
    expect(Date.now() - t0).toBeLessThan(5000);
    await expect(rt.start('ns-anna')).rejects.toThrow(/no response within 300 ms/);
  });

  it('stop, restart i remove mają osobny, dłuższy limit: wolne zatrzymanie kontenera nie pada przez limit ogólny', async () => {
    const seen: string[] = [];
    const url = await serve((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.method === 'GET' && req.url?.startsWith('/containers/ns-anna/json')) return json(res, 200, managed);
      if (req.method === 'GET') return setTimeout(() => json(res, 200, managed), 1000); // wolny odczyt
      setTimeout(() => { res.writeHead(204); res.end(); }, 1000); // stop/restart/remove trwa (Docker czeka na zatrzymanie procesu)
    });
    const rt = new DockerContainerRuntime(url, 1000, 'http', undefined, { requestMs: 300, stopMs: 5000 });
    await rt.stop('ns-anna');
    await rt.restart('ns-anna');
    await rt.remove('ns-anna');
    expect(seen.filter((s) => s.startsWith('POST') || s.startsWith('DELETE'))).toEqual([
      'POST /containers/ns-anna/stop?t=15', 'POST /containers/ns-anna/restart?t=15', 'DELETE /containers/ns-anna?force=true&v=true',
    ]);
    // ten sam serwer, zwykły odczyt dłuższy niż limit ogólny => błąd
    await expect(rt.inspect('ns-wolny')).rejects.toThrow(/no response within 300 ms/);
  });

  it('limity z konfiguracji: domyślnie 30 s ogólny i 90 s dla stop/restart/remove; zmienne środowiskowe je nadpisują, zła wartość nie blokuje startu', () => {
    const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };
    expect(loadConfig(base).ioTimeouts).toEqual({ dockerMs: 30_000, dockerStopMs: 90_000, mongoAdminSocketMs: 60_000, s3SocketMs: 60_000 });
    const c = loadConfig({ ...base, DOCKER_TIMEOUT_MS: '5000', DOCKER_STOP_TIMEOUT_MS: '120000', MONGO_ADMIN_SOCKET_TIMEOUT_MS: '45000', S3_SOCKET_TIMEOUT_MS: '30000' });
    expect(c.ioTimeouts).toEqual({ dockerMs: 5000, dockerStopMs: 120_000, mongoAdminSocketMs: 45_000, s3SocketMs: 30_000 });
    // zła wartość: domyślna i ostrzeżenie z nazwą zmiennej (bez nowej odmowy startu); limit stop nigdy krótszy niż ogólny
    const warns: string[] = [];
    const bad = loadConfig({ ...base, DOCKER_TIMEOUT_MS: '0', S3_SOCKET_TIMEOUT_MS: 'abc', DOCKER_STOP_TIMEOUT_MS: '2000' }, (_o, m) => { warns.push(m ?? ''); });
    expect(bad.ioTimeouts).toEqual({ dockerMs: 30_000, dockerStopMs: 30_000, mongoAdminSocketMs: 60_000, s3SocketMs: 60_000 });
    expect(warns).toEqual([expect.stringContaining('DOCKER_TIMEOUT_MS'), expect.stringContaining('S3_SOCKET_TIMEOUT_MS')]);
  });
});

describe('Mongo i S3: limit bezczynności połączenia', () => {
  it('MongoClient administracji ma socketTimeoutMS z konfiguracji (obok serverSelectionTimeoutMS)', async () => {
    const client = new MongoClient('mongodb://127.0.0.1:1', mongoAdminClientOptions(45_000));
    expect(client.options.socketTimeoutMS).toBe(45_000);
    expect(client.options.serverSelectionTimeoutMS).toBe(5000);
    await client.close();
  });

  it('S3 nie odpowiada → błąd po limicie bezczynności (zamiast wiszenia nocnego backupu)', async () => {
    const url = await serve(hang);
    const s3 = new S3Storage({ endpoint: url, region: 'eu-central-1', bucket: 'b', accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'test-secret-not-real', socketTimeoutMs: 200 });
    const t0 = Date.now();
    await expect(s3.list('instances/')).rejects.toThrow(/timed out/);
    expect(Date.now() - t0).toBeLessThan(10_000);
  });
});
