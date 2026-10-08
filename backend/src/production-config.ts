import type { AppConfig } from './config.js';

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

/**
 * Reguły startu przy NODE_ENV=production; w innym środowisku pusty raport. Komunikaty podają tylko nazwy zmiennych, nigdy wartości.
 * `fakes`: proces na fake'ach (DEV_FAKES + ALLOW_FAKES_IN_PRODUCTION, staging) – bez prawdziwych płatności, kontenerów i S3.
 */
export function checkProductionConfig(config: AppConfig, o: { fakes: boolean }): ProductionConfigReport {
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
export function assertProductionConfig(config: AppConfig, o: { fakes: boolean }, warn: (obj: object, msg: string) => void): void {
  const { errors, warnings } = checkProductionConfig(config, o);
  for (const w of warnings) warn({ check: 'production-config' }, w);
  if (errors.length) throw new Error(`Refusing to start with NODE_ENV=production:\n- ${errors.join('\n- ')}`);
}
