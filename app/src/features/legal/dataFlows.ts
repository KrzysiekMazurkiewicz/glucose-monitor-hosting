/*
 * AUD-185: who receives the data and how long we keep it. ONE source for the privacy policy page (LegalPage → PrivacyDetails) and for its tests.
 * The facts come from the code and the deployment files of this repository, not from memory; every entry says where. dataFlows.test.ts checks them
 * against those files: an integration added to backend/src/infra without an entry here, or a retention default changed in the backend, fails the test
 * until the policy (and docs/legal/PRZEPLYWY-DANYCH.md for the lawyer) is updated.
 */

export type ProcessorId = 'stripe' | 'resend' | 'twilio' | 'telegram' | 'webpush' | 'fcm' | 'gdrive' | 'cloudflare' | 'abbott' | 'dexcom';

export interface Processor {
  id: ProcessorId;
  /** the name shown in the policy: a brand, not translated. What the party receives and why: the message `privacy_proc_<id>` */
  name: string;
  /** where the integration lives in the repository (path from the repository root; dataFlows.test.ts checks that the file exists) */
  evidence: string;
}

/**
 * The parties that receive personal data. Some work only after the customer turns a feature on (SMS, Telegram, push, e-mail alerts, the mobile app,
 * a CGM cloud as the data source); the text of each entry says so. Healthchecks.io (a ping without any data) and GitHub (AAPS builds, no customer data) are not here:
 * they receive no personal data of customers, see docs/legal/PRZEPLYWY-DANYCH.md.
 */
export const PROCESSORS: readonly Processor[] = [
  { id: 'stripe', name: 'Stripe', evidence: 'backend/src/infra/stripe-provider.ts' },
  { id: 'resend', name: 'Resend', evidence: 'backend/src/infra/resend-mailer.ts' },
  { id: 'twilio', name: 'Twilio', evidence: 'backend/src/infra/twilio.ts' },
  { id: 'telegram', name: 'Telegram', evidence: 'backend/src/infra/telegram.ts' },
  { id: 'webpush', name: 'Web Push', evidence: 'backend/src/infra/web-push.ts' },
  { id: 'fcm', name: 'Firebase Cloud Messaging (Google)', evidence: 'backend/src/infra/fcm.ts' },
  { id: 'gdrive', name: 'Google Drive', evidence: 'backend/docs/OFFSITE-GOOGLE-DRIVE.md' },
  { id: 'cloudflare', name: 'Cloudflare', evidence: 'backend/deploy/edge-proxy/dynamic/cloudflare-ips.yml' },
  { id: 'abbott', name: 'Abbott LibreLinkUp', evidence: 'backend/src/infra/cgm-cloud.ts' },
  { id: 'dexcom', name: 'Dexcom Share', evidence: 'backend/src/infra/cgm-cloud.ts' },
];

/**
 * Retention periods: the DEFAULTS of the code (the production environment may set other values; the owner confirms them, see the lawyer's material).
 * Next to each number: the setting and the file that dataFlows.test.ts compares it with.
 */
export const RETENTION = {
  /** RETENTION_DAYS (backend/src/domain/retention-days.ts): days of data after a suspension, before the warning message */
  suspendDays: 60,
  /** the admin console sets it within these bounds (backend/src/services/admin-limits.ts, LIMIT_BOUNDS.dataAfterSuspendDays) */
  suspendMinDays: 30,
  suspendMaxDays: 90,
  /** DELETION_WARNING_DAYS (backend/src/config.ts): at least this many days between the warning message and the deletion */
  warnDays: 14,
  /** GDPR_DELETE_DELAY_HOURS (backend/src/config.ts): from the request to delete the account to the deletion */
  gdprHours: 72,
  /** UNVERIFIED_ACCOUNT_TTL_DAYS (backend/src/config.ts) */
  unverifiedDays: 7,
  /** ALERT_LOG_RETENTION_DAYS (backend/src/config.ts): alert history and its deliveries */
  alertLogDays: 90,
  /** AUDIT_LOG_RETENTION_DAYS (backend/src/config.ts) */
  auditLogDays: 365,
  /** OUTBOX_RETENTION_DAYS (backend/src/config.ts): sent e-mails (address and content) */
  outboxDays: 30,
  /** WEBHOOK_EVENTS_RETENTION_DAYS (backend/src/config.ts): events from the payment provider */
  webhookEventsDays: 90,
  /** SMS_INBOUND_KEEP_DAYS (backend/src/services/retention.ts): replies of alert recipients (number and text) */
  smsInboundDays: 30,
  /** SCHOOL_LINK_TTL_DAYS (backend/src/config.ts): the link for the teacher expires by itself */
  schoolLinkDays: 180,
  /** SHARE_LINK_KEEP_DAYS (backend/src/services/retention.ts): an expired link from Sharing stays this long, then it is deleted */
  shareLinkKeepDays: 30,
  /** ARCHIVE_DAYS (backend/src/services/glucose.ts): working copy of the glucose readings behind the reports */
  archiveDays: 90,
  /** KEEP_DAILY / KEEP_WEEKLY / KEEP_MONTHLY (backend/ops/backup/container/scripts/common.sh): snapshots on the disk of the server */
  backupLocal: { daily: 7, weekly: 4, monthly: 6 },
  /** KEEP_B_DAILY / KEEP_B_MONTHLY (the same file): snapshots on Google Drive (no weekly ones) */
  backupOffsite: { daily: 30, monthly: 12 },
  /** the Google Drive trash holds deleted files this long (backend/docs/OFFSITE-GOOGLE-DRIVE.md, section 6) */
  driveTrashDays: 30,
} as const;

/** twelve monthly snapshots reach back about thirteen months (RUNBOOK-ODTWARZANIE.md §14: "do ok. 13 miesięcy") */
export const BACKUP_TAIL_MONTHS = RETENTION.backupOffsite.monthly + 1;

/** the values of the placeholders of the `privacy_ret_*` messages */
export function retentionParams() {
  const r = RETENTION;
  return {
    suspend: { days: r.suspendDays, min: r.suspendMinDays, max: r.suspendMaxDays, warn: r.warnDays },
    gdpr: { hours: r.gdprHours },
    unverified: { days: r.unverifiedDays },
    logs: { alerts: r.alertLogDays, audit: r.auditLogDays, mail: r.outboxDays, hooks: r.webhookEventsDays, sms: r.smsInboundDays },
    archive: { days: r.archiveDays },
    links: { school: r.schoolLinkDays, share: r.shareLinkKeepDays },
    backup: {
      ld: r.backupLocal.daily, lw: r.backupLocal.weekly, lm: r.backupLocal.monthly,
      od: r.backupOffsite.daily, om: r.backupOffsite.monthly, trash: r.driveTrashDays, months: BACKUP_TAIL_MONTHS,
    },
  };
}
