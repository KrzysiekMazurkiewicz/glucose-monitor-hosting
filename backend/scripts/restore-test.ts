// Test odtworzenia: odszyfrowuje backup, sprawdza sha256 i odtwarza na CZYSTEJ instancji Mongo (RESTORE_TARGET_URI).
// Użycie: RESTORE_TARGET_URI=mongodb://localhost:27099 npm run restore:test -- <backupId|latest:<instanceId>>
// Skrypt ops/backup/restore-test.sh uruchamia jednorazowy kontener mongo i woła ten skrypt.
import { buildFromEnv } from '../src/runtime.js';
import { MongodumpDumper, restoreTest } from '../src/backup/service.js';
const target = process.env.RESTORE_TARGET_URI;
if (!target) throw new Error('RESTORE_TARGET_URI is required (a CLEAN throw-away Mongo, never production)');
const arg = process.argv[2];
if (!arg) throw new Error('usage: restore-test <backupId | latest:<instanceId>>');
const { ctx, redis, bull } = buildFromEnv('orchestrator');
let id = arg;
if (arg.startsWith('latest:')) {
  const r = await ctx.db.query('SELECT id FROM backups WHERE instance_id=$1 ORDER BY created_at DESC LIMIT 1', [arg.slice(7)]);
  if (!r.rows[0]) throw new Error('no backups for that instance');
  id = r.rows[0].id;
}
const res = await restoreTest(ctx, new MongodumpDumper(target.replace(/^mongodb:\/\//, '').replace(/\/.*$/, '')), id, target);
console.log('restore ok:', res);
await bull.close(); redis.disconnect(); await ctx.db.end();
