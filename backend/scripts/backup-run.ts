// Jednorazowy backup wszystkich instancji węzła (to samo co nocne zadanie orchestratora). Użycie: npm run backup:run
import { buildFromEnv } from '../src/runtime.js';
import { MongodumpDumper, runBackups } from '../src/backup/service.js';
const { ctx, config, redis, bull } = buildFromEnv('orchestrator');
const rep = await runBackups(ctx, new MongodumpDumper(config.mongoInternalHost));
console.log(JSON.stringify(rep, null, 2));
await bull.close(); redis.disconnect(); await ctx.db.end();
process.exit(rep.failed.length ? 1 : 0);
