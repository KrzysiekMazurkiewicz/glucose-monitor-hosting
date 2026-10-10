import { migrate } from '../db.js';
import { startWorker } from '../queue/bullmq.js';
import { buildFromEnv } from '../runtime.js';
import { createHandlers } from './handlers.js';
import { createLiveLoop, createLoops, HEALTH_SERVER_LIMITS, loopSettingsFromEnv, startHealthServer } from './loops.js';
import { latestQueueHealth } from './queue-health.js';
import { heartbeatStartupWarning } from './heartbeat-ping.js';
import { checkTelegramBot } from './telegram-check.js';
import { startNightlyBackups, tenantBackupDays } from './nightly-backup.js';
import { assertHostIdKnown } from './host-id-check.js';
import { runBackups, MongodumpDumper } from '../backup/service.js';
import { ensureLocalServer } from '../services/server-registry.js';
import { applyGlucoseChange } from '../services/glucose.js';
import { createGlucoseStream } from '../services/glucose-stream.js';

const { ctx, config, redis } = buildFromEnv('orchestrator');
const settings = loopSettingsFromEnv();
const heartbeatWarning = heartbeatStartupWarning(config);
if (heartbeatWarning) ctx.log.warn({ check: 'alerts-heartbeat' }, heartbeatWarning);
await migrate(ctx.db);
// HOST_ID spoza rejestru przy osieroconych instancjach innego hosta = odmowa startu (AUD-092), przed rejestracją tego HOST_ID
await assertHostIdKnown(ctx);
await ensureLocalServer(ctx);
// token bota przy starcie (AUD-008): cofnięty = log error; bez czekania na wynik – start pętli nie zależy od Telegrama
void checkTelegramBot(ctx).catch(() => undefined);
// GLUCOSE_SOURCE=changestream: zdarzenia z Mongo zamiast odpytywania co tick; bez replica set – ostrzeżenie i odpytywanie (nie błąd startu)
const glucoseStream = createGlucoseStream(ctx, (c) => applyGlucoseChange(ctx, c));
if (glucoseStream) {
  ctx.glucoseFeed = glucoseStream;
  glucoseStream.start();
}
const worker = startWorker(redis as any, createHandlers(ctx), Number(process.env.WORKER_CONCURRENCY ?? 4), ctx.log);
worker.on('failed', (job, err) => ctx.log.error({ job: job?.name, attempt: job?.attemptsMade, err: err.message }, 'job failed'));

const stop = new AbortController();
const loops = createLoops(ctx, settings);
for (const l of loops) l.start(stop.signal);
// push do telefonów z cukrem na blokadzie (tylko z FCM_SERVICE_ACCOUNT_FILE); poza sondą zdrowia
const liveLoop = createLiveLoop(ctx);
liveLoop?.start(stop.signal);
const health = settings.healthPort ? await startHealthServer(settings.healthPort, loops, () => ctx.clock.now().getTime(), settings.healthHost, HEALTH_SERVER_LIMITS, latestQueueHealth) : null;

// nocny backup per instancja do S3 (godz. wg BACKUP_HOUR_UTC, domyślnie 02:xx UTC) – tylko z S3_BUCKET i BACKUP_PASSPHRASE (AUD-120);
// doba przebiegu w admin_settings: restart w tej samej dobie nie powtarza backupu
const backupTimer = startNightlyBackups(ctx, config, () => runBackups(ctx, new MongodumpDumper(config.mongoInternalHost)), tenantBackupDays(ctx));

console.log(JSON.stringify({
  level: 'info', msg: 'orchestrator started', hostId: config.hostId, loops: loops.map((l) => ({ loop: l.name, intervalMs: l.state.intervalMs })),
  healthPort: settings.healthPort || null, healthHost: settings.healthPort ? settings.healthHost : null, glucoseSource: glucoseStream ? 'changestream' : 'poll', livePush: liveLoop ? 'fcm' : 'off',
}));

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    stop.abort();
    if (backupTimer) clearInterval(backupTimer);
    await Promise.all([...loops, ...(liveLoop ? [liveLoop] : [])].map((l) => l.stop()));
    await glucoseStream?.stop();
    health?.close();
    await worker.close();
    await ctx.db.end();
    process.exit(0);
  });
}
