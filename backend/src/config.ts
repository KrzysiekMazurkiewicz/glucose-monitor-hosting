import { z } from 'zod';

const bool = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const urlTemplate = (name: string, required: string[] = []) =>
  z.string().default('').refine((v) => v === '' || /^https?:\/\//i.test(v), `${name} must start with http:// or https://`)
    .refine((v) => v === '' || required.every((r) => v.includes(r)), `${name} must contain ${required.join(', ')}`);

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  BASE_DOMAIN: z.string().min(3).default('ns.example.test'),
  APP_URL: z.string().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  HOST_ID: z.string().default('node-1'),
  JWT_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().min(1), // base64, 32 bajty
  SESSION_TTL_HOURS: z.coerce.number().default(12),
  MAGIC_LINK_TTL_MINUTES: z.coerce.number().default(15),

  STRIPE_SECRET_KEY: z.string().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().default(''),
  BLIK_RECURRING_ENABLED: bool.default(false),
  PAYPAL_ENABLED: bool.default(false),
  // Tryb deweloperski API bez Stripe/Redisa/Dockera (fake'i + worker InProcessQueue). Odmowa startu przy NODE_ENV=production (patrz src/dev-runtime.ts).
  DEV_FAKES: bool.default(false),
  DEV_WORKER_INTERVAL_MS: z.coerce.number().int().min(50).max(60000).default(500),
  // Szablony URL (puste = domyślny oparty o APP_URL). Patrz docs/WEBHOOKS.md i .env.example.
  MAGIC_LINK_URL_TEMPLATE: urlTemplate('MAGIC_LINK_URL_TEMPLATE', ['{token}']),
  CHECKOUT_SUCCESS_URL_TEMPLATE: urlTemplate('CHECKOUT_SUCCESS_URL_TEMPLATE'),
  CHECKOUT_CANCEL_URL_TEMPLATE: urlTemplate('CHECKOUT_CANCEL_URL_TEMPLATE'),

  NODE_MEMORY_MB: z.coerce.number().int().default(24576),
  NODE_RESERVE_MB: z.coerce.number().int().default(12800),
  INSTANCE_MEM_LIMIT_MB: z.coerce.number().int().default(192),

  GRACE_DAYS: z.coerce.number().int().default(7),
  RETENTION_DAYS: z.coerce.number().int().default(60),
  DELETION_WARNING_DAYS: z.coerce.number().int().default(14),
  GDPR_DELETE_DELAY_HOURS: z.coerce.number().int().default(72),
  CHECKOUT_TTL_HOURS: z.coerce.number().int().default(24),
  IDEMPOTENCY_TTL_HOURS: z.coerce.number().int().positive().default(24),
  IDEMPOTENCY_STALE_SECONDS: z.coerce.number().int().positive().default(300),
  REMINDER_DAYS: z.string().default('7,3,1'),

  NS_IMAGE: z.string().default('nightscout/cgm-remote-monitor:latest'),
  DOCKER_NETWORK: z.string().default('ns-saas'),
  DOCKER_HOST_URL: z.string().default('http://docker-socket-proxy:2375'),
  MONGO_ADMIN_URI: z.string().default('mongodb://mongo-saas:27017'),
  MONGO_INTERNAL_HOST: z.string().default('mongo-saas:27017'),
  TRAEFIK_CERT_RESOLVER: z.string().default('cf'),

  S3_ENDPOINT: z.string().default(''),
  S3_REGION: z.string().default('eu-central-1'),
  S3_BUCKET: z.string().default(''),
  S3_ACCESS_KEY_ID: z.string().default(''),
  S3_SECRET_ACCESS_KEY: z.string().default(''),
  BACKUP_PASSPHRASE: z.string().default(''),
  BACKUP_RETENTION_DAYS: z.coerce.number().int().default(14),

  RATE_LIMIT_MAX: z.coerce.number().int().default(120),
  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().default(10),
  RATE_LIMIT_WINDOW: z.string().default('1 minute'),
});

export type AppConfig = {
  env: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  baseDomain: string;
  appUrl: string;
  corsOrigin: string;
  hostId: string;
  jwtSecret: string;
  encryptionKey: string;
  sessionTtlHours: number;
  magicLinkTtlMinutes: number;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  blikRecurringEnabled: boolean;
  paypalEnabled: boolean;
  devFakes: boolean;
  devWorkerIntervalMs: number;
  magicLinkUrlTemplate: string;
  checkoutSuccessUrlTemplate: string;
  checkoutCancelUrlTemplate: string;
  capacity: { nodeMemoryMb: number; nodeReserveMb: number; instanceMemLimitMb: number };
  graceDays: number;
  retentionDays: number;
  deletionWarningDays: number;
  gdprDeleteDelayHours: number;
  checkoutTtlHours: number;
  /** po tylu godzinach klucz Idempotency-Key jest usuwany przez scheduler (jak w Stripe: 24 h) */
  idempotencyTtlHours: number;
  /** klucz „w trakcie” starszy niż tyle sekund = porzucony (crash procesu); powtórka może go przejąć zamiast wiecznego 409 */
  idempotencyStaleSeconds: number;
  reminderDays: number[];
  nsImage: string;
  dockerNetwork: string;
  dockerHostUrl: string;
  mongoAdminUri: string;
  mongoInternalHost: string;
  traefikCertResolver: string;
  s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
  backupPassphrase: string;
  backupRetentionDays: number;
  rateLimit: { max: number; authMax: number; window: string };
};

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const e = schema.parse(env);
  const appBase = e.APP_URL.replace(/\/+$/, '');
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    baseDomain: e.BASE_DOMAIN,
    appUrl: e.APP_URL,
    corsOrigin: e.CORS_ORIGIN,
    hostId: e.HOST_ID,
    jwtSecret: e.JWT_SECRET,
    encryptionKey: e.ENCRYPTION_KEY,
    sessionTtlHours: e.SESSION_TTL_HOURS,
    magicLinkTtlMinutes: e.MAGIC_LINK_TTL_MINUTES,
    stripeSecretKey: e.STRIPE_SECRET_KEY,
    stripeWebhookSecret: e.STRIPE_WEBHOOK_SECRET,
    blikRecurringEnabled: e.BLIK_RECURRING_ENABLED,
    paypalEnabled: e.PAYPAL_ENABLED,
    devFakes: e.DEV_FAKES,
    devWorkerIntervalMs: e.DEV_WORKER_INTERVAL_MS,
    magicLinkUrlTemplate: e.MAGIC_LINK_URL_TEMPLATE || `${appBase}/#/auth/verify?token={token}`,
    checkoutSuccessUrlTemplate: e.CHECKOUT_SUCCESS_URL_TEMPLATE || `${appBase}/payment/return?ctx={ctx}&session_id={CHECKOUT_SESSION_ID}`,
    checkoutCancelUrlTemplate: e.CHECKOUT_CANCEL_URL_TEMPLATE || `${appBase}/payment/return?ctx={ctx}&canceled=1`,
    capacity: {
      nodeMemoryMb: e.NODE_MEMORY_MB,
      nodeReserveMb: e.NODE_RESERVE_MB,
      instanceMemLimitMb: e.INSTANCE_MEM_LIMIT_MB,
    },
    graceDays: e.GRACE_DAYS,
    retentionDays: e.RETENTION_DAYS,
    deletionWarningDays: e.DELETION_WARNING_DAYS,
    gdprDeleteDelayHours: e.GDPR_DELETE_DELAY_HOURS,
    checkoutTtlHours: e.CHECKOUT_TTL_HOURS,
    idempotencyTtlHours: e.IDEMPOTENCY_TTL_HOURS,
    idempotencyStaleSeconds: e.IDEMPOTENCY_STALE_SECONDS,
    reminderDays: e.REMINDER_DAYS.split(',').map((x) => Number(x.trim())).filter((n) => n > 0).sort((a, b) => b - a),
    nsImage: e.NS_IMAGE,
    dockerNetwork: e.DOCKER_NETWORK,
    dockerHostUrl: e.DOCKER_HOST_URL,
    mongoAdminUri: e.MONGO_ADMIN_URI,
    mongoInternalHost: e.MONGO_INTERNAL_HOST,
    traefikCertResolver: e.TRAEFIK_CERT_RESOLVER,
    s3: {
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      bucket: e.S3_BUCKET,
      accessKeyId: e.S3_ACCESS_KEY_ID,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY,
    },
    backupPassphrase: e.BACKUP_PASSPHRASE,
    backupRetentionDays: e.BACKUP_RETENTION_DAYS,
    rateLimit: { max: e.RATE_LIMIT_MAX, authMax: e.RATE_LIMIT_AUTH_MAX, window: e.RATE_LIMIT_WINDOW },
  };
}
