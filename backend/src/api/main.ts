import { migrate } from '../db.js';
import { buildDevFromEnv, devFakesRequested } from '../dev-runtime.js';
import { seedPlans } from '../seed.js';
import { buildFromEnv } from '../runtime.js';
import { buildApp } from './app.js';

const dev = devFakesRequested() ? buildDevFromEnv() : null; // tryb dev: fake'i + worker InProcessQueue (odmowa przy NODE_ENV=production, chyba że ALLOW_FAKES_IN_PRODUCTION=true – tylko staging)
const { ctx, config } = dev ?? buildFromEnv('api');
if (process.env.AUTO_MIGRATE !== 'false') await migrate(ctx.db);
if (dev) await seedPlans(ctx.db); // idempotentny upsert planów (dev nie wymaga osobnego `npm run seed`)
const app = await buildApp(ctx);
const stopBackground = dev?.startBackground();
await app.listen({ port: config.port, host: '0.0.0.0' });
console.log(JSON.stringify({ level: 'info', msg: 'api listening', port: config.port, ...(dev ? { mode: 'dev-fakes', webhookSecret: ctx.config.stripeWebhookSecret ? 'from STRIPE_WEBHOOK_SECRET' : 'whsec_fake_test_secret' } : {}) }));
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { await app.close(); await stopBackground?.(); await ctx.db.end(); process.exit(0); });
