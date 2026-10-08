import { DEFAULT_APP_URL, DEFAULT_BASE_DOMAIN, type AppConfig } from './config.js';

export interface ProductionConfigReport { errors: string[]; warnings: string[] }

/** Przypięty obraz = digest `@sha256:` albo tag inny niż `latest`. Port rejestru (`host:5000/obraz`) to nie tag. */
export function isPinnedImage(ref: string): boolean {
  const s = ref.trim();
  if (/@sha256:[0-9a-f]{64}$/i.test(s)) return true;
  const name = s.slice(s.lastIndexOf('/') + 1);
  const i = name.lastIndexOf(':');
  if (i < 0) return false;
  const tag = name.slice(i + 1);
  return tag !== '' && tag.toLowerCase() !== 'latest';
}

/** URI z danymi logowania (`scheme://user:pass@host` albo `redis://:pass@host`); nieparsowalne = bez nich */
function hasCredentials(uri: string): boolean {
  try {
    const u = new URL(uri.trim());
    return u.password !== '';
  } catch {
    return false;
  }
}

/**
 * Reguły startu przy NODE_ENV=production; w innym środowisku pusty raport. Komunikaty podają tylko nazwy zmiennych, nigdy wartości.
 * `fakes`: proces na fake'ach (DEV_FAKES + ALLOW_FAKES_IN_PRODUCTION, staging) – bez prawdziwych płatności, kontenerów i S3.
 * `role`: proces, który startuje. Reguła zmiennej obowiązuje tylko tam, gdzie proces jej używa: API nie łączy się z Mongo (runtime.ts daje mu atrapę),
 * a compose stagingu podaje MONGO_ADMIN_URI tylko orchestratorowi.
 */
export function checkProductionConfig(config: AppConfig, o: { fakes: boolean; role: 'api' | 'orchestrator' }): ProductionConfigReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (config.env !== 'production') return { errors, warnings };

  if (!o.fakes && !config.freePlanOnlyTestMode) {
    for (const [name, value] of [['STRIPE_SECRET_KEY', config.stripeSecretKey], ['STRIPE_WEBHOOK_SECRET', config.stripeWebhookSecret]] as const) {
      if (!value.trim()) errors.push(`${name} is empty while paid plans are enabled (set it, or FREE_PLAN_ONLY_TEST_MODE=true)`);
    }
  }
  if (config.hostBackup.manifestPath && !config.hostBackup.alertEmail) {
    errors.push('BACKUP_ALERT_EMAIL is empty while BACKUP_MANIFEST_PATH is set (a stale or failed host backup, or an unreadable manifest, would alert nobody)');
  }
  if (config.s3.bucket.trim() && !config.backupPassphrase.trim()) {
    errors.push('BACKUP_PASSPHRASE is empty while S3_BUCKET is set (backups cannot be encrypted, so none would be stored)');
  } else if (config.backupLocalDir && !config.backupPassphrase.trim()) {
    errors.push('BACKUP_PASSPHRASE is empty while BACKUP_LOCAL_DIR is set (backups cannot be encrypted, so none would be stored)');
  }
  // Konfiguracja, która po cichu wyłącza maile, kopie albo izolację instancji (AUD-114, AUD-217); fake'i (staging na atrapach) jej nie potrzebują
  if (!o.fakes) {
    if (!config.resendApiKey.trim()) {
      errors.push('RESEND_API_KEY is empty: alarm e-mails, sign-in links and deletion warnings would only be logged, never sent (set the Resend key)');
    }
    if (config.baseDomain === DEFAULT_BASE_DOMAIN) errors.push(`BASE_DOMAIN is the default ${DEFAULT_BASE_DOMAIN}: Nightscout addresses in e-mails and routes would point nowhere (set the real domain)`);
    if (config.appUrl === DEFAULT_APP_URL) errors.push(`APP_URL is the default ${DEFAULT_APP_URL}: links in e-mails would point to localhost (set the public URL of the panel)`);
    if (config.traefik.mode === 'labels' && !config.allowTraefikLabels) {
      errors.push('TRAEFIK_MODE=labels: Traefik would read the environment of instance containers (API secret, Mongo password); use TRAEFIK_MODE=file, or ALLOW_TRAEFIK_LABELS=true as a deliberate exception');
    }
    // tylko orchestrator: wymaganie od API zatrzymało jego start przy wdrożeniu 8.10.2026 (compose nie podaje mu MONGO_ADMIN_URI i dobrze – API nie zna hasła admina Mongo)
    if (o.role === 'orchestrator' && !hasCredentials(config.mongoAdminUri)) errors.push('MONGO_ADMIN_URI has no user and password (set mongodb://user:password@host)');
    if (!hasCredentials(config.redisUrl)) errors.push('REDIS_URL has no password (set redis://:password@host)');
    // Backup per instancja (S3_BUCKET / BACKUP_LOCAL_DIR) nie jest wymagany: pełną kopię środowiska do odtworzenia po całkowitej awarii robi kontener
    // kopii hosta (restic, alarm przez BACKUP_MANIFEST_PATH + BACKUP_ALERT_EMAIL) – decyzja właściciela 8.10.2026. Bez celu zapisu backup per instancja
    // nie startuje i jest jedno ostrzeżenie przy starcie orchestratora (startNightlyBackups), nigdy cichy zapis do katalogu w kontenerze (AUD-217).
  }
  if (!o.fakes && config.instanceRuntime === 'docker' && !config.allowUnpinnedNsImage && !isPinnedImage(config.nsImage)) {
    errors.push('NS_IMAGE must be pinned to a version tag or digest, not untagged or :latest (e.g. nightscout/cgm-remote-monitor:15.0.8); deliberate exception: ALLOW_UNPINNED_NS_IMAGE=true');
  }
  if (!config.cookieSecure && /^https:\/\//i.test(config.appUrl.trim())) {
    errors.push('COOKIE_SECURE=false with an https APP_URL: the session cookie would also be sent over plain http (remove COOKIE_SECURE or set it to true)');
  }

  if (config.sessionBearerEnabled) {
    warnings.push('SESSION_BEARER_ENABLED=true in production: the session JWT is returned in response bodies and Authorization: Bearer is accepted without CSRF; the web app needs only the cookie');
  }
  return { errors, warnings };
}

/** Ostrzeżenia do logu, błędy = wyjątek z listą wszystkich naruszeń naraz. */
export function assertProductionConfig(config: AppConfig, o: { fakes: boolean; role: 'api' | 'orchestrator' }, warn: (obj: object, msg: string) => void): void {
  const { errors, warnings } = checkProductionConfig(config, o);
  for (const w of warnings) warn({ check: 'production-config' }, w);
  if (errors.length) throw new Error(`Refusing to start with NODE_ENV=production:\n- ${errors.join('\n- ')}`);
}
