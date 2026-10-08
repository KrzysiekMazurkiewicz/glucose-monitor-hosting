import { writeFile } from 'node:fs/promises';
import type { TenantDumper } from '../backup/service.js';

/** Fake „Mongo”: dane tenanta w pamięci; dump = JSON. Pozwala przetestować pełny przepływ backup → szyfrowanie → S3 → restore lokalnie. */
export class FakeTenantDumper implements TenantDumper {
  data = new Map<string, Record<string, unknown>>(); // db -> dokumenty
  restored = new Map<string, Record<string, unknown>>(); // targetUri/db -> dokumenty
  async dumpToFile(i: { db: string }, out: string) {
    await writeFile(out, JSON.stringify(this.data.get(i.db) ?? {}));
  }
  async restore(i: { targetUri: string; db: string; data: Buffer }) {
    this.restored.set(`${i.targetUri}/${i.db}`, JSON.parse(i.data.toString()));
  }
}
