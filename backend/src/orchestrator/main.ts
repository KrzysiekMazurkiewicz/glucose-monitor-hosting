import { migrate } from '../db.js';
import { startWorker } from '../queue/bullmq.js';
import { buildFromEnv } from '../runtime.js';
import { createHandlers } from './handlers.js';
import { runSchedulerTick } from './scheduler.js';
import { runBackups, MongodumpDumper } from '../backup/service.js';

const { ctx, config, redis } = buildFromEnv('orchestrator');
await migrate(ctx.db);
const worker = startWorker(redis as any, createHandlers(ctx), Number(process.env.WORKER_CONCURRENCY ?? 4));
worker.on('failed', (job, err) => ctx.log.error({ job: job?.name, attempt: job?.attemptsMade, err: err.message }, 'job failed'));

const TICK_MS = Number(process.env.SCHEDULER_TICK_SECONDS ?? 60) * 1000;
let ticking = false;
const tick = async () => {
  if (ticking) return;
  ticking = true;
  try {
    const r = await runSchedulerTick(ctx);
    if (r.errors.length) ctx.log.warn({ errors: r.errors }, 'tick finished with errors');
  } finally {
    ticking = false;
  }
};
const timer = setInterval(tick, TICK_MS);
void tick();

// nocny backup (godz. wg BACKUP_HOUR_UTC, domyślnie 02:xx UTC); wiele kopii orchestratora nie zaszkodzi (klucz obiektu zawiera czas, ale zalecany jest jeden orchestrator na węzeł)
let lastBackupDay = '';
const backupTimer = setInterval(async () => {
  const n = ctx.clock.now();
  const day = n.toISOString().slice(0, 10);
  if (n.getUTCHours() !== Number(process.env.BACKUP_HOUR_UTC ?? 2) || lastBackupDay === day) return;
  lastBackupDay = day;
  const rep = await runBackups(ctx, new MongodumpDumper(config.mongoInternalHost)).catch((e) => ({ error: (e as Error).message }));
  ctx.log.info(rep, 'backup run');
}, 60_000);

console.log(JSON.stringify({ level: 'info', msg: 'orchestrator started', hostId: config.hostId }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { clearInterval(timer); clearInterval(backupTimer); await worker.close(); await ctx.db.end(); process.exit(0); });
