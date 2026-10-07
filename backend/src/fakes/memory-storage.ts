import { readFile } from 'node:fs/promises';
import type { ObjectStorage } from '../ports.js';

export class MemoryStorage implements ObjectStorage {
  objects = new Map<string, { body: Buffer; lastModified: Date }>();
  constructor(private now: () => Date = () => new Date()) {}
  async put(key: string, body: Buffer) {
    this.objects.set(key, { body: Buffer.from(body), lastModified: this.now() });
  }
  async putFile(key: string, path: string) {
    this.objects.set(key, { body: await readFile(path), lastModified: this.now() });
  }
  async get(key: string) {
    const o = this.objects.get(key);
    if (!o) throw new Error(`no such key ${key}`);
    return Buffer.from(o.body);
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
  async list(prefix: string) {
    return [...this.objects.entries()]
      .filter(([k]) => k.startsWith(prefix))
      .map(([key, o]) => ({ key, size: o.body.length, lastModified: o.lastModified }));
  }
}
