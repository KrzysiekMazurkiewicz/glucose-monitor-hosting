// Lokalny Postgres bez Dockera (embedded-postgres, binaria PG w node_modules). Tylko dev/test.
import EmbeddedPostgres from 'embedded-postgres';
const dir = process.env.PGDATA_DIR ?? './.pgdata';
const port = Number(process.env.PGPORT ?? 54329);
const pg = new EmbeddedPostgres({ databaseDir: dir, user: 'glucohost', password: 'glucohost', port, persistent: true, onLog: () => {} });
import { existsSync } from 'node:fs';
if (!existsSync(`${dir}/PG_VERSION`)) await pg.initialise();
await pg.start();
try { await pg.createDatabase('glucohost'); } catch { /* już istnieje */ }
console.log(`Postgres ready: postgres://glucohost:glucohost@localhost:${port}/glucohost  (Ctrl+C aby zatrzymać)`);
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, async () => { await pg.stop(); process.exit(0); });
