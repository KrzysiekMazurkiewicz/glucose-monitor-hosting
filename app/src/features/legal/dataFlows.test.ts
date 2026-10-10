import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import de from '@/i18n/locales/de.json';
import en from '@/i18n/locales/en.json';
import pl from '@/i18n/locales/pl.json';
import { BACKUP_TAIL_MONTHS, PROCESSORS, RETENTION, retentionParams, type ProcessorId } from './dataFlows';

/*
 * AUD-185: the list of recipients and the retention periods of the privacy policy are checked against the repository itself (backend sources, deployment
 * files). When the code changes under the policy, this test fails until the policy and the lawyer's material (docs/legal/PRZEPLYWY-DANYCH.md) follow.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..', '..'); // repository root: app/src/features/legal → four levels up
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const LOCALES = { en, pl, de } as const;

/** every file of backend/src/infra is a decision: a recipient of the list, or a reason why it is none */
const INFRA: Record<string, ProcessorId[] | { internal: string } | { notActive: string }> = {
  'cgm-cloud.ts': ['abbott', 'dexcom'],
  'resend-mailer.ts': ['resend'],
  'stripe-provider.ts': ['stripe'],
  'telegram.ts': ['telegram'],
  'twilio.ts': ['twilio'],
  'web-push.ts': ['webpush'],
  'fcm.ts': ['fcm'],
  's3-storage.ts': { notActive: 'S3_* is empty in production (the old per-instance backups write nothing without it, TEST-MODE-QNAP.md); the day it is switched on it becomes an entry here' },
  'docker-guard-main.ts': { internal: 'local Docker socket proxy' },
  'docker-guard.ts': { internal: 'local Docker socket proxy' },
  'docker-runtime.ts': { internal: 'local Docker' },
  'mail-templates.ts': { internal: 'templates, no network' },
  'mailer-factory.ts': { internal: 'chooses the mailer (resend-mailer.ts)' },
  'mongo-admin.ts': { internal: 'own MongoDB' },
  'nightscout-reader.ts': { internal: 'reads the customer instances on the same server' },
  'traefik-file.ts': { internal: 'local routing files' },
};

describe('the list of recipients and processors', () => {
  it('has unique ids, and every entry points at a file of the repository that exists', () => {
    expect(new Set(PROCESSORS.map((p) => p.id)).size).toBe(PROCESSORS.length);
    for (const p of PROCESSORS) expect(existsSync(join(ROOT, p.evidence)), `${p.id}: ${p.evidence}`).toBe(true);
  });

  it('covers every external integration of backend/src/infra: a new file there must be classified here (and then in the policy)', () => {
    const files = readdirSync(join(ROOT, 'backend', 'src', 'infra')).filter((f) => f.endsWith('.ts')).sort();
    expect(files).toEqual(Object.keys(INFRA).sort());
    const named = new Set<ProcessorId>();
    for (const rule of Object.values(INFRA)) if (Array.isArray(rule)) for (const id of rule) named.add(id);
    for (const id of named) expect(PROCESSORS.some((p) => p.id === id), id).toBe(true);
    // the other direction: every recipient that lives in backend/src/infra is the answer of some file
    for (const p of PROCESSORS.filter((x) => x.evidence.startsWith('backend/src/infra/'))) expect(named.has(p.id), p.id).toBe(true);
  });

  it('the hosts the backend calls from backend/src are all accounted for (Resend, Twilio, Telegram, GitHub for AAPS builds, the CGM clouds)', () => {
    const calls = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (e.name.endsWith('.ts')) for (const m of read(rel).matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) calls.add(m[1]!.toLowerCase());
      }
    };
    walk('backend/src');
    const KNOWN: Record<string, string> = {
      'api.resend.com': 'resend', 'resend.com': 'resend (documentation link)',
      'api.twilio.com': 'twilio', 'www.twilio.com': 'twilio (documentation link)',
      'api.telegram.org': 'telegram', 'core.telegram.org': 'telegram (documentation link)', 't.me': 'telegram (link to the bot)',
      'share2.dexcom.com': 'dexcom', 'shareous1.dexcom.com': 'dexcom',
      'api.github.com': 'GitHub: AAPS release list, no customer data (docs/legal/PRZEPLYWY-DANYCH.md)', 'github.com': 'GitHub: AAPS sources, no customer data',
      'fcm.googleapis.com': 'fcm', 'oauth2.googleapis.com': 'fcm (access token for the server key)', 'www.googleapis.com': 'fcm (name of the OAuth scope, not called)',
      'glucarehub.com': 'our own domain', 'checkout.fake.invalid': 'test double', 'billing.fake.invalid': 'test double', 'ns.invalid': 'test double',
    };
    expect([...calls].filter((h) => !(h in KNOWN)).sort()).toEqual([]);
  });

  it('Cloudflare is still in front of the panel, the API and the instances (the deployment files say "Cloudflare only")', () => {
    const edge = read('backend/deploy/edge-proxy/dynamic/10-glucarehub.yml');
    expect(edge).toMatch(/gh-protect:[\s\S]*?cloudflare-only/);
    expect(edge).toMatch(/gh-instance:[\s\S]*?cloudflare-only/);
    expect(read('backend/deploy/DOMENA-GLUCAREHUB.md')).toMatch(/rekordy proxied/);
  });

  it('Web Push: the operators named in the policy are the push services the backend accepts', () => {
    const hosts = read('backend/src/domain/push-endpoint.ts');
    for (const h of ['fcm.googleapis.com', 'push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com']) expect(hosts, h).toContain(h);
    for (const lang of ['en', 'pl', 'de'] as const) for (const op of ['Google', 'Mozilla', 'Apple', 'Microsoft']) expect(LOCALES[lang].privacy_proc_webpush, `${lang}: ${op}`).toContain(op);
  });

  it('what the policy says the mobile app gets through Firebase: the live signal without a glucose value (pinned by a backend test) and, with alarms on, the alarm content', () => {
    const sends = [...read('backend/src/services/app-live-push.ts').matchAll(/sender\.send\(d\.push_token, (\{[^}]*\})/g)].map((m) => m[1]);
    expect(sends).toEqual(["{ t: 'live' }", "{ t: 'live', test: '1' }"]);
    expect(read('backend/test/integration/app-live-push.test.ts')).toContain("data: { t: 'live' }, opts:");
    for (const lang of ['en', 'pl', 'de'] as const) expect(LOCALES[lang].privacy_proc_fcm, lang).toMatch(/Firebase/);
    // alarmy na telefonie: treść jak Web Push (z wartością glikemii) – polityka mówi o tym w każdym języku
    expect(read('backend/src/services/alerts.ts')).toMatch(/export function appAlarmData\(/);
    expect([LOCALES.pl.privacy_proc_fcm, LOCALES.en.privacy_proc_fcm, LOCALES.de.privacy_proc_fcm].map((t) => /glikemii|glucose value|Glukosewert/.test(t))).toEqual([true, true, true]);
  });

  it('what the policy says an SMS contains is pinned by a backend test (no glucose value), and the person label is the instance name', () => {
    expect(read('backend/test/unit/alert-channels.test.ts')).toContain("describe('SMS: treść bez wartości glikemii'");
    expect(read('backend/src/services/alerts.ts')).toMatch(/const personOf = \(subdomain: string\) => subdomain\.charAt\(0\)\.toUpperCase\(\)/);
  });

  it('the CSV files the texts about export send people to exist in the backend, and a backend test pins them for a suspended account', () => {
    const routes = read('backend/src/api/routes/me.ts');
    expect(routes).toContain("'/v1/me/reports/export.csv'");
    expect(routes).toContain("'/v1/me/meds/export.csv'");
    expect(read('backend/test/integration/csv-after-suspension.test.ts')).toContain('AUD-184');
  });
});

describe('the retention periods are the defaults of the code', () => {
  const num = (src: string, re: RegExp): number => {
    const m = re.exec(src);
    if (!m) throw new Error(`pattern not found: ${re}`);
    return Number(m[1]);
  };
  const cfgDefault = (name: string) => num(read('backend/src/config.ts'), new RegExp(`\\b${name}:[^\\n]*?\\.default\\((\\d+)\\)`));

  it('after a suspension, before the warning, after the warning, after a request to delete', () => {
    expect(RETENTION.suspendDays).toBe(num(read('backend/src/domain/retention-days.ts'), /RETENTION_DAYS_DEFAULT = (\d+);/));
    const limits = read('backend/src/services/admin-limits.ts');
    expect(RETENTION.suspendMinDays).toBe(num(limits, /dataAfterSuspendDays: \{ min: (\d+), max: \d+ \}/));
    expect(RETENTION.suspendMaxDays).toBe(num(limits, /dataAfterSuspendDays: \{ min: \d+, max: (\d+) \}/));
    expect(RETENTION.warnDays).toBe(cfgDefault('DELETION_WARNING_DAYS'));
    expect(RETENTION.gdprHours).toBe(cfgDefault('GDPR_DELETE_DELAY_HOURS'));
  });

  it('accounts that were never confirmed, logs and histories', () => {
    expect(RETENTION.unverifiedDays).toBe(cfgDefault('UNVERIFIED_ACCOUNT_TTL_DAYS'));
    expect(RETENTION.alertLogDays).toBe(cfgDefault('ALERT_LOG_RETENTION_DAYS'));
    expect(RETENTION.auditLogDays).toBe(cfgDefault('AUDIT_LOG_RETENTION_DAYS'));
    expect(RETENTION.outboxDays).toBe(cfgDefault('OUTBOX_RETENTION_DAYS'));
    expect(RETENTION.webhookEventsDays).toBe(cfgDefault('WEBHOOK_EVENTS_RETENTION_DAYS'));
    expect(RETENTION.smsInboundDays).toBe(num(read('backend/src/services/retention.ts'), /SMS_INBOUND_KEEP_DAYS = (\d+);/));
    expect(RETENTION.archiveDays).toBe(num(read('backend/src/services/glucose.ts'), /export const ARCHIVE_DAYS = (\d+);/));
    expect(RETENTION.schoolLinkDays).toBe(cfgDefault('SCHOOL_LINK_TTL_DAYS'));
    expect(RETENTION.shareLinkKeepDays).toBe(num(read('backend/src/services/retention.ts'), /SHARE_LINK_KEEP_DAYS = (\d+);/));
  });

  it('backups: on the disk 7 daily, 4 weekly, 6 monthly; on Google Drive 30 daily and 12 monthly plus the 30-day trash', () => {
    const common = read('backend/ops/backup/container/scripts/common.sh');
    expect(RETENTION.backupLocal.daily).toBe(num(common, /^KEEP_DAILY=\$\{KEEP_DAILY:-(\d+)\}/m));
    expect(RETENTION.backupLocal.weekly).toBe(num(common, /^KEEP_WEEKLY=\$\{KEEP_WEEKLY:-(\d+)\}/m));
    expect(RETENTION.backupLocal.monthly).toBe(num(common, /^KEEP_MONTHLY=\$\{KEEP_MONTHLY:-(\d+)\}/m));
    expect(RETENTION.backupOffsite.daily).toBe(num(common, /^KEEP_B_DAILY=\$\(offsite_cfg KEEP_B_DAILY (\d+)\)/m));
    expect(RETENTION.backupOffsite.monthly).toBe(num(common, /^KEEP_B_MONTHLY=\$\(offsite_cfg KEEP_B_MONTHLY (\d+)\)/m));
    // the compose file of the backup container passes the same local values
    const compose = read('backend/ops/backup/container/docker-compose.yml');
    expect(compose).toContain(`KEEP_DAILY: "${RETENTION.backupLocal.daily}"`);
    expect(compose).toContain(`KEEP_WEEKLY: "${RETENTION.backupLocal.weekly}"`);
    expect(compose).toContain(`KEEP_MONTHLY: "${RETENTION.backupLocal.monthly}"`);
    expect(read('backend/docs/OFFSITE-GOOGLE-DRIVE.md')).toContain(`The ${RETENTION.driveTrashDays}-day trash`);
    expect(read('backend/ops/backup/RUNBOOK-ODTWARZANIE.md')).toContain(`do ok. ${BACKUP_TAIL_MONTHS} miesięcy`);
  });

  it('every placeholder of a privacy_ret_* message has a value (no literal {{name}} reaches the page), in all three languages', () => {
    const params = retentionParams();
    const forKey: Record<string, Record<string, number>> = {
      privacy_ret_suspend: params.suspend, privacy_ret_gdpr: params.gdpr, privacy_ret_unverified: params.unverified,
      privacy_ret_logs: params.logs, privacy_ret_archive: params.archive, privacy_ret_links: params.links, privacy_ret_backup: params.backup,
    };
    for (const lang of ['en', 'pl', 'de'] as const) {
      for (const [key, values] of Object.entries(forKey)) {
        // the cast is safe: the three locale files have the same keys, all strings (locales.test.ts)
        const text = (LOCALES[lang] as Record<string, string>)[key]!;
        const names = [...text.matchAll(/{{\s*(\w+)\s*}}/g)].map((m) => m[1]!);
        expect(names.length, `${lang}.${key}`).toBeGreaterThan(0);
        for (const n of names) expect(values, `${lang}.${key}: {{${n}}}`).toHaveProperty(n);
      }
    }
  });
});

describe("the lawyer's material (docs/legal/PRZEPLYWY-DANYCH.md) follows the same list and the same numbers", () => {
  const doc = existsSync(join(ROOT, 'docs', 'legal', 'PRZEPLYWY-DANYCH.md')) ? read('docs/legal/PRZEPLYWY-DANYCH.md') : '';

  it('exists and names every recipient of the list', () => {
    expect(doc.length).toBeGreaterThan(1000);
    for (const p of PROCESSORS) expect(doc, p.name).toContain(p.name);
  });

  it('prints the retention numbers of the code and marks the ones the owner must confirm', () => {
    const r = RETENTION;
    for (const n of [r.suspendDays, r.warnDays, r.gdprHours, r.unverifiedDays, r.alertLogDays, r.auditLogDays, r.outboxDays, r.webhookEventsDays, r.smsInboundDays, r.archiveDays, r.backupLocal.daily, r.backupLocal.weekly, r.backupLocal.monthly, r.backupOffsite.daily, r.backupOffsite.monthly, r.driveTrashDays]) {
      expect(doc, String(n)).toMatch(new RegExp(`(^|\\D)${n}(\\D|$)`));
    }
    expect(doc).toContain('do potwierdzenia przez właściciela');
  });
});
