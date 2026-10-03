import type EmbeddedPostgres from 'embedded-postgres';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { migrate } from '../../src/db.js';

/**
 * Jeden prawdziwy serwer PostgreSQL na cały przebieg testów (embedded-postgres: binaria PG 18 z npm – na boxie nie ma Dockera,
 * więc Testcontainers nie da się użyć). Baza-szablon z migracjami; każdy plik testowy klonuje ją (CREATE DATABASE ... TEMPLATE).
 * Jeśli ustawiono TEST_DATABASE_URL (np. Postgres z Testcontainers/CI), używamy go zamiast embedded.
 */
let server: EmbeddedPostgres | null = null;
let dir = '';

/**
 * embedded-postgres przy imporcie rejestruje async-exit-hook: obsługa `beforeExit` woła process.exit(0) i nadpisuje kod
 * wyjścia Vitesta (padające testy kończyły się kodem 0, CI było zielone), a obsługa `exit` woła asynchroniczny hook bez
 * callbacku i rzuca. Serwer zatrzymuje teardown poniżej, więc zdejmujemy oba listenery; SIGINT/SIGTERM zostają (Ctrl+C
 * dalej zatrzymuje Postgresa).
 */
async function loadEmbeddedPostgres(): Promise<typeof EmbeddedPostgres> {
  const beforeExit = process.listeners('beforeExit');
  const exit = process.listeners('exit');
  const mod = await import('embedded-postgres');
  for (const l of process.listeners('beforeExit')) if (!beforeExit.includes(l)) process.off('beforeExit', l);
  for (const l of process.listeners('exit')) if (!exit.includes(l)) process.off('exit', l);
  return mod.default;
}

export default async function setup({ provide }: { provide: (k: string, v: string) => void }) {
  let adminUrl = process.env.TEST_DATABASE_URL;
  if (!adminUrl) {
    const Embedded = await loadEmbeddedPostgres();
    dir = mkdtempSync(join(tmpdir(), 'ghpg-'));
    const port = 54000 + Math.floor(Math.random() * 900);
    server = new Embedded({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: false, onLog: () => {}, onError: () => {} });
    await server.initialise();
    await server.start();
    adminUrl = `postgres://postgres:pw@localhost:${port}/postgres`;
  }
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS gh_template');
  await admin.query('CREATE DATABASE gh_template');
  await admin.end();
  const tUrl = adminUrl.replace(/\/[^/]*$/, '/gh_template');
  const pool = new pg.Pool({ connectionString: tUrl, max: 1 });
  await migrate(pool);
  await pool.end();
  provide('pgAdminUrl', adminUrl);
  return async () => {
    if (server) {
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    pgAdminUrl: string;
  }
}
