import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpNightscoutReader } from '../../src/infra/nightscout-reader.js';

/* AUD-080: timeout czytnika mówi, które żądanie nie zdążyło; AUD-015: dłuższy limit dla pojedynczego żądania (backfill). */
let server: Server | undefined;
afterEach(() => { server?.close(); server = undefined; });

/** Nightscout odpowiadający po `delayMs` (pustą listą) */
async function slowNightscout(delayMs: number): Promise<string> {
  server = createServer((_req, res) => { setTimeout(() => { res.setHeader('content-type', 'application/json'); res.end('[]'); }, delayMs); });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
  // serwer TCP po listen(): address() to AddressInfo, nie ścieżka gniazda
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const inst = { subdomain: 'kamil', apiSecret: 'very-secret-api-key' };

describe('HttpNightscoutReader: limit czasu', () => {
  it('timeout: błąd ze ścieżką (bez zapytania i bez sekretu) zamiast samego „This operation was aborted”', async () => {
    const reader = new HttpNightscoutReader(50, 'http', await slowNightscout(1_000));
    const err = await reader.get(inst, '/api/v1/entries/sgv.json?count=27000&find[date][$gte]=1').then(() => null, (e: Error) => e);
    expect(err?.message).toBe('nightscout /api/v1/entries/sgv.json: timeout after 50 ms');
    expect(err?.message).not.toContain('very-secret');
  });

  it('własny limit żądania (opts.timeoutMs) zastępuje domyślny limit czytnika', async () => {
    const reader = new HttpNightscoutReader(50, 'http', await slowNightscout(200));
    await expect(reader.get(inst, '/api/v1/entries/sgv.json?count=27000', { timeoutMs: 2_000 })).resolves.toEqual([]);
    await expect(reader.get(inst, '/api/v1/devicestatus.json?count=5')).rejects.toThrow('nightscout /api/v1/devicestatus.json: timeout after 50 ms');
  });
});
