import { Redis } from 'ioredis';
import { migrate } from '../db.js';
import { buildDevFromEnv, devFakesRequested } from '../dev-runtime.js';
import { seedPlans } from '../seed.js';
import { buildFromEnv } from '../runtime.js';
import { ensureLocalServer } from '../services/server-registry.js';
import { buildApp } from './app.js';

const dev = devFakesRequested() ? buildDevFromEnv() : null; // tryb dev: fake'i + worker InProcessQueue (odmowa przy NODE_ENV=production, chyba że ALLOW_FAKES_IN_PRODUCTION=true – tylko staging)
const { ctx, config } = dev ?? buildFromEnv('api');
if (process.env.AUTO_MIGRATE !== 'false') {
  await migrate(ctx.db);
  await ensureLocalServer(ctx); // host tego procesu musi być w rejestrze serwerów przed pierwszym checkoutem; wymaga schematu z migracji, więc idzie razem z nią
}
if (dev) await seedPlans(ctx.db); // idempotentny upsert planów (dev nie wymaga osobnego `npm run seed`)
// Osobne połączenie dla limitu żądań: bez kolejki offline i z krótkim timeoutem, więc niedostępny Redis daje szybki błąd (żądanie przechodzi bez limitu),
// a nie wiszące żądanie (połączenie BullMQ ma maxRetriesPerRequest=null i czeka w nieskończoność).
const rateLimitRedis = dev ? undefined : new Redis(config.redisUrl, { connectionName: 'glucohost-api-rate-limit', enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 2000, commandTimeout: 500 });
rateLimitRedis?.on('error', (e: Error) => ctx.log.warn({ err: e.message }, 'rate-limit redis error'));
const app = await buildApp(ctx, { rateLimitRedis, ...(rateLimitRedis ? { readyChecks: { redis: () => rateLimitRedis.ping() } } : {}) });
const stopBackground = dev?.startBackground();
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(JSON.stringify({ level: 'info', msg: 'api listening', port: config.port, ...(dev ? { mode: 'dev-fakes', webhookSecret: ctx.config.stripeWebhookSecret ? 'from STRIPE_WEBHOOK_SECRET' : 'whsec_fake_test_secret' } : {}) }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await app.close(); await stopBackground?.(); rateLimitRedis?.disconnect(); await ctx.db.end(); process.exit(0); });
