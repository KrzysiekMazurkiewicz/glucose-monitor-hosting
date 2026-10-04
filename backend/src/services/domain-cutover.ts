import type { AppConfig } from '../config.js';
import { instanceLabel } from '../domain/subdomain.js';
import type { Queryable } from '../db.js';
import { hostsInRoute } from '../infra/traefik-file.js';
import type { RouteWriter } from '../ports.js';
import { enqueueEmail } from './outbox.js';
import { isHostName, legacyLabelMatches } from './instance-address.js';
import { instanceHost } from './instance-spec.js';

/** Zapis pliku Traefika. `readRoute` / `render` są potrzebne migracji; wygaszanie woła tylko `writeRoute`. */
export interface CutoverWriter extends RouteWriter {
  readRoute?(subdomain: string): Promise<string | null>;
  render?(subdomain: string, opts?: { legacyHost?: string | null; primaryHost?: string | null }): string;
  canonicalHost?(subdomain: string): string;
}

export type CutoverAction = 'migrate' | 'rollback' | 'expire' | 'notify';

export interface CutoverArgs {
  action: CutoverAction;
  dryRun: boolean;
  help: boolean;
}

const FLAGS = new Set(['--dry-run', '--apply', '--rollback', '--expire', '--notify', '--help', '-h']);

/** Domyślnie migracja w trybie dry-run. Zapis dopiero z `--apply`. `--dry-run` wygrywa z `--apply`. Jedna akcja naraz. */
export function parseCutoverArgs(argv: string[]): CutoverArgs {
  const unknown = argv.filter((a) => !FLAGS.has(a));
  if (unknown.length) throw new Error(`unknown argument: ${unknown.join(' ')}`);
  const rollback = argv.includes('--rollback');
  const expire = argv.includes('--expire');
  const notify = argv.includes('--notify');
  const picked = [rollback, expire, notify].filter(Boolean).length;
  if (picked > 1) throw new Error('choose one of --rollback, --expire, --notify (default action is migrate)');
  const action: CutoverAction = rollback ? 'rollback' : expire ? 'expire' : notify ? 'notify' : 'migrate';
  return { action, dryRun: argv.includes('--dry-run') || !argv.includes('--apply'), help: argv.includes('--help') || argv.includes('-h') };
}

export interface CutoverResult {
  action: CutoverAction;
  dryRun: boolean;
  examined: number;
  changed: number;
  skipped: number;
  notified: number;
}

interface Row {
  id: string;
  subdomain: string;
  status: string;
  canonical_host: string | null;
  legacy_host: string | null;
  legacy_until: Date | null;
  domain_notice_sent_at: Date | null;
  email: string;
  locale: string | null;
}

const SELECT = `SELECT i.id, i.subdomain, i.status, i.canonical_host, i.legacy_host, i.legacy_until, i.domain_notice_sent_at, a.email, a.locale
  FROM instances i JOIN accounts a ON a.id = i.account_id
  WHERE i.host_id = $1 AND i.status <> 'deleted'`;

function addDays(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

/**
 * Przejście domeny instancji Nightscout. Nie rusza kontenerów, Mongo ani sekretów.
 * Nie woła Nightscouta po HTTP. Mail (`notify`) tylko kolejkuje outbox – nie wysyła przy starcie procesu.
 */
export async function runDomainCutover(o: {
  db: Queryable;
  writer: CutoverWriter;
  config: AppConfig;
  now: Date;
  dryRun: boolean;
  action: CutoverAction;
  log?: (entry: Record<string, unknown>) => void;
}): Promise<CutoverResult> {
  const log = o.log ?? (() => undefined);
  const result: CutoverResult = { action: o.action, dryRun: o.dryRun, examined: 0, changed: 0, skipped: 0, notified: 0 };
  const rows = (await o.db.query(SELECT, [o.config.hostId])).rows as Row[];
  if (o.action === 'migrate') {
    for (const row of rows) {
      if (row.status !== 'running') continue;
      result.examined++;
      const changed = await migrateOne(o, row, log);
      if (changed) result.changed++;
      else result.skipped++;
    }
  } else if (o.action === 'rollback') {
    for (const row of rows) {
      if (row.status !== 'running' || !row.legacy_host) continue;
      result.examined++;
      if (o.dryRun) {
        log({ action: 'rollback', dryRun: true, subdomain: row.subdomain, restore: row.legacy_host });
        result.changed++;
        continue;
      }
      const dropped = o.writer.canonicalHost?.(row.subdomain) ?? null;
      await o.writer.writeRoute(row.subdomain, { primaryHost: row.legacy_host });
      await o.db.query(
        `UPDATE instances SET canonical_host=$2, legacy_host=NULL, legacy_until=NULL, updated_at=$3 WHERE id=$1`,
        [row.id, row.legacy_host, o.now],
      );
      log({ action: 'rollback', dryRun: false, subdomain: row.subdomain, canonical: row.legacy_host, dropped });
      result.changed++;
    }
  } else if (o.action === 'expire') {
    for (const row of rows) {
      if (!row.legacy_host || !row.legacy_until || new Date(row.legacy_until).getTime() > o.now.getTime()) continue;
      result.examined++;
      if (o.dryRun) {
        log({ action: 'expire', dryRun: true, subdomain: row.subdomain, drop: row.legacy_host });
        result.changed++;
        continue;
      }
      const legacy = row.legacy_host;
      const until = row.legacy_until;
      if (row.status === 'running') await o.writer.writeRoute(row.subdomain, await primaryOnly(o, row));
      try {
        const updated = await o.db.query(
          `UPDATE instances SET legacy_host=NULL, legacy_until=NULL, updated_at=$2 WHERE id=$1 AND legacy_until <= $2`,
          [row.id, o.now],
        );
        if ((updated.rowCount ?? 0) !== 1) {
          if (row.status === 'running') await o.writer.writeRoute(row.subdomain, { legacyHost: legacy, ...await primaryOnly(o, row) });
          result.skipped++;
          log({ action: 'expire', dryRun: false, subdomain: row.subdomain, result: 'row-changed' });
          continue;
        }
      } catch (err) {
        if (row.status === 'running') await o.writer.writeRoute(row.subdomain, { legacyHost: legacy, ...await primaryOnly(o, row) });
        throw err;
      }
      log({ action: 'expire', dryRun: false, subdomain: row.subdomain, drop: legacy, until: new Date(until).toISOString() });
      result.changed++;
    }
  } else {
    for (const row of rows) {
      if (row.status !== 'running' || !row.legacy_host || !row.legacy_until) continue;
      if (new Date(row.legacy_until).getTime() <= o.now.getTime()) continue;
      if (!row.canonical_host) continue;
      result.examined++;
      if (row.domain_notice_sent_at) {
        result.skipped++;
        log({ action: 'notify', dryRun: o.dryRun, subdomain: row.subdomain, result: 'already-sent' });
        continue;
      }
      if (o.dryRun) {
        result.notified++;
        log({ action: 'notify', dryRun: true, subdomain: row.subdomain, result: 'would-enqueue' });
        continue;
      }
      const url = `https://${row.canonical_host}`;
      const inserted = await enqueueEmail(o.db, o.now, {
        to: row.email,
        template: 'domain_moved',
        payload: { url, legacyHost: row.legacy_host, legacyUntil: new Date(row.legacy_until).toISOString(), locale: row.locale ?? 'en' },
        dedupeKey: `domain-moved:${row.id}`,
      });
      await o.db.query(`UPDATE instances SET domain_notice_sent_at=$2, updated_at=$2 WHERE id=$1 AND domain_notice_sent_at IS NULL`, [row.id, o.now]);
      result.notified++;
      log({ action: 'notify', dryRun: false, subdomain: row.subdomain, result: inserted ? 'enqueued' : 'already-queued' });
    }
  }
  log({ action: o.action, dryRun: o.dryRun, summary: true, examined: result.examined, changed: result.changed, skipped: result.skipped, notified: result.notified });
  return result;
}

async function primaryOnly(o: { db: Queryable; config: AppConfig }, row: Row): Promise<{ primaryHost?: string }> {
  const stored = (await o.db.query(`SELECT canonical_host FROM instances WHERE id=$1`, [row.id])).rows[0] as { canonical_host: string | null } | undefined;
  const host = stored?.canonical_host?.trim().toLowerCase() || row.canonical_host;
  const computed = instanceHost(o.config, row.subdomain);
  return host && host !== computed ? { primaryHost: host } : {};
}

async function migrateOne(
  o: { db: Queryable; writer: CutoverWriter; config: AppConfig; now: Date; dryRun: boolean },
  row: Row,
  log: (entry: Record<string, unknown>) => void,
): Promise<boolean> {
  if (!o.writer.readRoute || !o.writer.render) throw new Error('domain migrate requires a file route writer');
  const fresh = instanceHost(o.config, row.subdomain);
  const current = await o.writer.readRoute(row.subdomain);
  const fileHosts = current ? hostsInRoute(current) : [];
  const until = row.legacy_until ? new Date(row.legacy_until) : null;
  const windowOpen = !!row.legacy_host && !!until && until.getTime() > o.now.getTime();

  if (row.canonical_host === fresh && windowOpen && row.legacy_host) {
    const desired = o.writer.render!(row.subdomain, { legacyHost: row.legacy_host });
    if (current === desired) {
      log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'unchanged', canonical: fresh, legacy: row.legacy_host });
      return false;
    }
    if (!o.dryRun) await o.writer.writeRoute(row.subdomain, { legacyHost: row.legacy_host });
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'repair-file', canonical: fresh, legacy: row.legacy_host });
    return true;
  }

  if (row.canonical_host === fresh && !row.legacy_host) {
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'already-canonical', canonical: fresh });
    return false;
  }

  if (row.legacy_host && until && until.getTime() <= o.now.getTime()) {
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'window-closed' });
    return false;
  }

  const old = previousHost(o.config, row, fresh, fileHosts);
  if (!old || old === fresh) {
    if (!row.canonical_host && !o.dryRun) {
      await o.db.query(`UPDATE instances SET canonical_host=$2, updated_at=$3 WHERE id=$1 AND canonical_host IS NULL`, [row.id, fresh, o.now]);
    }
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: old ? 'same-host' : 'no-previous-host', canonical: fresh });
    return !row.canonical_host;
  }
  if (!legacyLabelMatches(row.subdomain, old) || !isHostName(old)) {
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'rejected-legacy', legacy: old });
    return false;
  }

  const legacyUntil = until && row.legacy_host === old ? until : addDays(o.now, o.config.legacyHostDays);
  if (!o.dryRun) {
    await o.writer.writeRoute(row.subdomain, { legacyHost: old });
    await o.db.query(
      `UPDATE instances SET canonical_host=$2, legacy_host=$3, legacy_until=$4, updated_at=$5 WHERE id=$1`,
      [row.id, fresh, old, legacyUntil, o.now],
    );
  }
  log({
    action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'dual-host',
    canonical: fresh, legacy: old, until: legacyUntil.toISOString(),
  });
  return true;
}

function previousHost(cfg: AppConfig, row: Row, fresh: string, fileHosts: string[]): string | null {
  if (row.canonical_host && row.canonical_host !== fresh && isHostName(row.canonical_host)) return row.canonical_host;
  const others = fileHosts.filter((h) => h !== fresh);
  if (others.length === 1) return others[0]!;
  if (others.length > 1) return others.find((h) => h === row.legacy_host) ?? others[0]!;
  if (cfg.legacyBaseDomain) {
    const built = `${instanceLabel(row.subdomain, cfg.legacyHostSuffix)}.${cfg.legacyBaseDomain}`;
    return built !== fresh && isHostName(built) ? built : null;
  }
  return null;
}
