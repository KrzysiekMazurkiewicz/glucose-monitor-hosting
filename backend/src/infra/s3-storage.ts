import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createReadStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { sha256File } from '../backup/crypto.js';
import type { ObjectStorage } from '../ports.js';

/** S3-kompatybilny magazyn (AWS S3, Backblaze B2, MinIO, Hetzner Object Storage). Nieuruchamiany na boxie (brak MinIO). */
export class S3Storage implements ObjectStorage {
  private s3: S3Client;
  constructor(private o: { endpoint?: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; socketTimeoutMs?: number }) {
    this.s3 = new S3Client({
      region: o.region, endpoint: o.endpoint || undefined, forcePathStyle: !!o.endpoint,
      credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey },
      // AUD-112: limit bezczynności połączenia, nie całego żądania – putFile wysyła kopię strumieniem i może trwać długo. `requestTimeout` w tej wersji
      // SDK bez `throwOnRequestTimeout` tylko ostrzega, a z nim ucinałby długą, prawidłową wysyłkę.
      requestHandler: { connectionTimeout: 10_000, socketTimeout: o.socketTimeoutMs ?? 60_000 },
    });
  }
  async put(key: string, body: Buffer) {
    await this.s3.send(new PutObjectCommand({ Bucket: this.o.bucket, Key: key, Body: body, ServerSideEncryption: undefined }));
  }
  /**
   * Plik strumieniem, jednym PutObject z ContentLength (bez @aws-sdk/lib-storage; limit S3 dla jednego PUT to 5 GB). Własna suma SHA-256
   * w nagłówku: S3 odrzuci obiekt uszkodzony w drodze, a SDK nie przełącza ciała na kodowanie aws-chunked (z sumą w trailerze), którego
   * część magazynów zgodnych z S3 nie obsługuje. Nieudany zapis = porażka tej instancji w raporcie backupu (log error).
   */
  async putFile(key: string, path: string) {
    const { size } = await stat(path);
    const checksum = await sha256File(path, 'base64');
    await this.s3.send(new PutObjectCommand({ Bucket: this.o.bucket, Key: key, Body: createReadStream(path), ContentLength: size, ChecksumSHA256: checksum }));
  }
  async get(key: string) {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.o.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async delete(key: string) {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.o.bucket, Key: key }));
  }
  async list(prefix: string) {
    const out: Array<{ key: string; size: number; lastModified: Date }> = [];
    let token: string | undefined;
    do {
      const r = await this.s3.send(new ListObjectsV2Command({ Bucket: this.o.bucket, Prefix: prefix, ContinuationToken: token }));
      for (const c of r.Contents ?? []) out.push({ key: c.Key!, size: c.Size ?? 0, lastModified: c.LastModified ?? new Date(0) });
      token = r.NextContinuationToken;
    } while (token);
    return out;
  }
}

/** Lokalny katalog jako „S3” – tryb dev/testy przepływu backupu bez MinIO. */
export class LocalDirStorage implements ObjectStorage {
  constructor(private root: string) {}
  private p(key: string) {
    if (key.includes('..')) throw new Error('bad key');
    return join(this.root, key);
  }
  async put(key: string, body: Buffer) {
    await mkdir(dirname(this.p(key)), { recursive: true });
    await writeFile(this.p(key), body);
  }
  async putFile(key: string, path: string) {
    const dst = this.p(key);
    await mkdir(dirname(dst), { recursive: true });
    await copyFile(path, dst);
  }
  async get(key: string) {
    return readFile(this.p(key));
  }
  async delete(key: string) {
    await rm(this.p(key), { force: true });
  }
  async list(prefix: string) {
    const out: Array<{ key: string; size: number; lastModified: Date }> = [];
    const walk = async (dir: string, rel: string) => {
      let ents;
      try {
        ents = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of ents) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(join(dir, e.name), r);
        else if (r.startsWith(prefix)) {
          const s = await stat(join(dir, e.name));
          out.push({ key: r, size: s.size, lastModified: s.mtime });
        }
      }
    };
    await walk(this.root, '');
    return out;
  }
}
