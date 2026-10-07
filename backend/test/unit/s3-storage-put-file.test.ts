import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import { S3Storage } from '../../src/infra/s3-storage.js';

/* AUD-120: S3Storage.putFile wysyła plik strumieniem (PutObject z ContentLength), bez wczytania go do pamięci i bez @aws-sdk/lib-storage.
   Zamiast S3 – lokalny serwer HTTP, który zapisuje, co przyszło. */
let server: Server | null = null;
let dir = '';
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

async function fakeS3() {
  const got: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders; body: Buffer }> = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      got.push({ method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
      res.writeHead(200, { ETag: '"etag"' });
      res.end();
    });
  });
  await new Promise<void>((r) => server!.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as AddressInfo; // listen na porcie TCP zwraca AddressInfo
  return { got, endpoint: `http://127.0.0.1:${port}` };
}

describe('S3Storage.putFile', () => {
  it('PutObject ze strumieniem pliku i ContentLength; ciało bez kodowania aws-chunked, z sumą SHA-256 do sprawdzenia po stronie S3', async () => {
    const { got, endpoint } = await fakeS3();
    dir = mkdtempSync(join(tmpdir(), 'ghs3-'));
    const file = join(dir, 'x.enc');
    const body = randomBytes(200_000);
    writeFileSync(file, body);
    const send = vi.spyOn(S3Client.prototype, 'send');
    const s = new S3Storage({ endpoint, region: 'us-east-1', bucket: 'bk', accessKeyId: 'test-key', secretAccessKey: 'test-secret' });
    await s.putFile('backups/i1/x.enc', file);

    const input = (send.mock.calls[0]![0] as { input: { Body?: unknown; ContentLength?: number } }).input; // PutObjectCommand
    expect(Buffer.isBuffer(input.Body)).toBe(false);
    expect(input.Body).toBeInstanceOf(Readable);
    expect(input.ContentLength).toBe(body.length);
    expect(got).toHaveLength(1);
    expect(got[0]!.method).toBe('PUT');
    expect(got[0]!.url?.split('?')[0]).toBe('/bk/backups/i1/x.enc'); // SDK dokleja ?x-id=PutObject
    expect(got[0]!.headers['content-length']).toBe(String(body.length));
    expect(got[0]!.headers['content-encoding']).toBeUndefined();
    expect(got[0]!.headers['x-amz-checksum-sha256']).toBe(createHash('sha256').update(body).digest('base64'));
    expect(got[0]!.body.equals(body)).toBe(true);
  });
});
