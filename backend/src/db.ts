import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

// timestamptz -> Date (domyślnie), bigint -> number dla bigserial/count (wartości małe)
pg.types.setTypeParser(20, (v) => Number(v));

export type Queryable = {
  query<R extends pg.QueryResultRow = any>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
};

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export function createPool(connectionString: string, max = 10): Db {
  return new pg.Pool({ connectionString, max });
}

/** Akcje wykonywane dopiero PO commicie (np. enqueue zadań) – nigdy wewnątrz transakcji. */
export type AfterCommit = (fn: () => Promise<void> | void) => void;

export async function withTx<T>(db: Db, fn: (tx: Tx, after: AfterCommit) => Promise<T>): Promise<T> {
  const client = await db.connect();
  const hooks: Array<() => Promise<void> | void> = [];
  let out: T;
  try {
    await client.query('BEGIN');
    out = await fn(client, (f) => hooks.push(f));
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* połączenie mogło paść – i tak je zwalniamy */
    } finally {
      client.release();
    }
    throw err;
  }
  client.release();
  // Po commicie efekt jest trwały. Awaria hooka (np. Redis) NIE może zmienić wyniku operacji – zadania odtwarza
  // scheduler (sweepy: webhooki `received`, provisioning/reconcile bez joba).
  for (const h of hooks) {
    try {
      await h();
    } catch (e) {
      console.error(JSON.stringify({ level: 'error', msg: 'after-commit hook failed (sweeper will recover)', err: (e as Error).message }));
    }
  }
  return out;
}

/** Blokada doradcza sesyjna (nie trzyma transakcji) – np. jedna saga na instancję. */
export async function withAdvisoryLock<T>(db: Db, key: string, fn: () => Promise<T>): Promise<{ acquired: boolean; value?: T }> {
  const client = await db.connect();
  try {
    const r = await client.query('SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok', [key]);
    if (!r.rows[0].ok) return { acquired: false };
    try {
      return { acquired: true, value: await fn() };
    } finally {
      await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key]);
    }
  } finally {
    client.release();
  }
}

export const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export async function migrate(db: Db, dir = MIGRATIONS_DIR): Promise<string[]> {
  const client = await db.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock(727001)');
    await client.query(
      'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(join(dir, f), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
        await client.query('COMMIT');
        applied.push(f);
      } catch (e) {
        await client.query('ROLLBACK');
        throw new Error(`migration ${f} failed: ${(e as Error).message}`);
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => {});
    client.release();
  }
  return applied;
}
