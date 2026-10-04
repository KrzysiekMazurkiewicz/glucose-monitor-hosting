import type { AppConfig } from '../config.js';
import { instanceLabel } from '../domain/subdomain.js';
import { withTx, type Db, type Queryable } from '../db.js';
import { hostsInRoute } from '../infra/traefik-file.js';
import type { RouteWriter } from '../ports.js';
import { enqueueEmail } from './outbox.js';
import { hostOnDomain, isHostName, legacyLabelMatches } from './instance-address.js';
import { instanceHost } from './instance-spec.js';
import { legacyAccepted } from '../orchestrator/routing.js';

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
  /** Subdomeny albo etykiety legacy (`zosiam`, `zosiam-gh`), które cutover pomija. */
  except: string[];
  /** Subdomeny albo etykiety legacy, które `--apply` może ruszyć. Pusta lista znaczy: brak allowlisty. */
  only: string[];
  /** Zapis wszystkich instancji spoza denylisty. Nie łączy się z `--only`. */
  allConfirmed: boolean;
  /** Ponowienie maila, gdy poprzedni wiersz outboxu jest `failed` (albo go nie ma), a znacznik już stoi. */
  renotify: boolean;
}

const FLAGS = new Set(['--dry-run', '--apply', '--rollback', '--expire', '--notify', '--renotify', '--all-confirmed', '--help', '-h']);

function pushList(target: string[], raw: string | undefined, flag: '--except' | '--only'): void {
  if (!raw || raw.startsWith('--')) throw new Error(`${flag} needs a comma-separated list of subdomains or legacy labels`);
  for (const part of raw.split(',')) {
    const name = part.trim().toLowerCase();
    if (name) target.push(name);
  }
}

/** Domyślnie migracja w trybie dry-run. Zapis dopiero z `--apply`. `--dry-run` wygrywa z `--apply`. Jedna akcja naraz. */
export function parseCutoverArgs(argv: string[]): CutoverArgs {
  const except: string[] = [];
  const only: string[] = [];
  const flags: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--except' || a.startsWith('--except=')) {
      pushList(except, a === '--except' ? argv[++i] : a.slice('--except='.length), '--except');
      continue;
    }
    if (a === '--only' || a.startsWith('--only=')) {
      pushList(only, a === '--only' ? argv[++i] : a.slice('--only='.length), '--only');
      continue;
    }
    flags.push(a);
  }
  const unknown = flags.filter((a) => !FLAGS.has(a));
  if (unknown.length) throw new Error(`unknown argument: ${unknown.join(' ')}`);
  const rollback = flags.includes('--rollback');
  const expire = flags.includes('--expire');
  const notify = flags.includes('--notify');
  const renotify = flags.includes('--renotify');
  const allConfirmed = flags.includes('--all-confirmed');
  const picked = [rollback, expire, notify || renotify].filter(Boolean).length;
  if (picked > 1) throw new Error('choose one of --rollback, --expire, --notify (default action is migrate)');
  if (allConfirmed && only.length) throw new Error('choose one of --only or --all-confirmed');
  const action: CutoverAction = rollback ? 'rollback' : expire ? 'expire' : (notify || renotify) ? 'notify' : 'migrate';
  return {
    action,
    dryRun: flags.includes('--dry-run') || !flags.includes('--apply'),
    help: flags.includes('--help') || flags.includes('-h'),
    except,
    only,
    allConfirmed,
    renotify,
  };
}

/** Konfiguracja skryptu: proces musi znać nową domenę. Kod wyjścia 2. */
export class CutoverConfigError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'CutoverConfigError';
  }
}

/** Migracja odmówiła zapisu, bo plik nie pokazuje nowej domeny. Kod wyjścia 1. */
export class CutoverRefused extends Error {
  readonly exitCode = 1;
  constructor(message: string) {
    super(message);
    this.name = 'CutoverRefused';
  }
}

/** `--apply` bez listy instancji albo bez denylisty przy `--all-confirmed`. Kod wyjścia 2. Sprawdzane przed pulą bazy. */
export class CutoverScopeError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = 'CutoverScopeError';
  }
}

function names(values: readonly string[] | undefined): string[] {
  return (values ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function hasScopeToken(values: readonly string[]): boolean {
  return values.some((token) => token.trim().length > 0);
}

/**
 * Zapis (`dryRun: false`) wymaga `--only` albo `--all-confirmed` z denylistą
 * (`--except` / `CUTOVER_EXCLUDE` / `RESERVED_SUBDOMAINS_EXTRA`).
 * Dry-run wraca od razu. Niepuste `--only` przechodzi: denylista i tak działa na wierszach.
 */
export function assertApplyScope(o: {
  dryRun: boolean;
  only: readonly string[];
  allConfirmed: boolean;
  except: readonly string[];
  reservedSubdomainsExtra: readonly string[];
  cutoverExclude: readonly string[];
}): void {
  if (o.dryRun) return;
  const only = names(o.only);
  if (only.length > 0 && o.allConfirmed) throw new CutoverScopeError('domain:cutover: choose one of --only or --all-confirmed');
  if (only.length > 0) return;
  if (o.allConfirmed && (hasScopeToken(o.except) || hasScopeToken(o.reservedSubdomainsExtra) || hasScopeToken(o.cutoverExclude))) return;
  throw new CutoverScopeError(
    'domain:cutover: --apply requires --only or --all-confirmed together with a denylist (--except, CUTOVER_EXCLUDE, or RESERVED_SUBDOMAINS_EXTRA)',
  );
}

/**
 * Adapter skryptu. Tick schedulera (`maintenance`) pomija bramkę.
 * `--only` i `--all-confirmed` naraz są odrzucane, zanim lista trafi do `assertApplyScope`.
 */
export function assertCutoverScope(o: {
  dryRun: boolean;
  only?: readonly string[];
  allConfirmed?: boolean;
  except?: readonly string[];
  maintenance?: boolean;
  config?: { reservedSubdomainsExtra?: readonly string[]; cutoverExclude?: readonly string[] };
}): void {
  if (o.maintenance) return;
  const only = names(o.only);
  const allConfirmed = o.allConfirmed === true;
  if (!o.dryRun && allConfirmed && only.length) throw new CutoverScopeError('domain:cutover: choose one of --only or --all-confirmed');
  assertApplyScope({
    dryRun: o.dryRun,
    only,
    allConfirmed,
    except: names(o.except),
    reservedSubdomainsExtra: names(o.config?.reservedSubdomainsExtra),
    cutoverExclude: names(o.config?.cutoverExclude),
  });
}

/** `BASE_DOMAIN` ma się różnić od niepustego `LEGACY_BASE_DOMAIN`. Inaczej proces nie zna nowej domeny. */
export function assertCutoverDomains(config: { baseDomain: string; legacyBaseDomain: string }): void {
  if (!config.legacyBaseDomain || config.legacyBaseDomain === config.baseDomain) {
    throw new CutoverConfigError(
      'domain:cutover: BASE_DOMAIN must differ from LEGACY_BASE_DOMAIN. This process does not know the new domain. Run a one-off container with the new env already set (BASE_DOMAIN is the new domain, INSTANCE_HOST_SUFFIX is empty, LEGACY_BASE_DOMAIN and LEGACY_INSTANCE_HOST_SUFFIX are the old domain and suffix) and the full staging env. Do not docker exec into the old API.',
    );
  }
}

export interface CutoverHeld {
  subdomain: string;
  reason: 'suspended' | 'scheduled_deletion';
}

export interface CutoverResult {
  action: CutoverAction;
  dryRun: boolean;
  examined: number;
  changed: number;
  skipped: number;
  notified: number;
  /** Subdomeny pominięte przez --except, RESERVED_SUBDOMAINS_EXTRA albo CUTOVER_EXCLUDE. Denylista wygrywa z --only. */
  excluded: string[];
  /** Instancje pominięte, bo subskrypcja jest suspended albo scheduled_deletion (także przy instances.status=running). */
  held: CutoverHeld[];
  /** Błędy pojedynczych wierszy. Nie przerywają reszty. CutoverRefused nadal jest fatalny przed zapisem. */
  errors: number;
}

/** Kod procesu po przebiegu, który nie rzucił: 1 gdy któryś wiersz się wywrócił, inaczej 0. */
export function exitCodeAfterCutover(result: { errors: number }): number {
  return result.errors > 0 ? 1 : 0;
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
  subscription_status: string;
}

const SELECT = `SELECT i.id, i.subdomain, i.status, i.canonical_host, i.legacy_host, i.legacy_until, i.domain_notice_sent_at, a.email, a.locale, s.status AS subscription_status
  FROM instances i
  JOIN accounts a ON a.id = i.account_id
  JOIN subscriptions s ON s.id = i.subscription_id
  WHERE i.host_id = $1 AND i.status <> 'deleted'`;

function addDays(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

function exclusionTokens(cfg: AppConfig, except: readonly string[]): string[] {
  return [...except, ...cfg.reservedSubdomainsExtra, ...cfg.cutoverExclude].map((s) => s.trim().toLowerCase()).filter(Boolean);
}

function tokenMatches(subdomain: string, token: string): boolean {
  const host = token.includes('.') ? token : `${token}.skip.test`;
  return legacyLabelMatches(subdomain, host);
}

function hostSuffixes(cfg: AppConfig): string[] {
  return [cfg.instanceHostSuffix, cfg.legacyHostSuffix];
}

/** Subdomena albo etykieta legacy (`<sub>` / `<sub>-gh`) z listy wyłączeń. */
export function isCutoverExcluded(subdomain: string, cfg: AppConfig, except: readonly string[] = []): boolean {
  return exclusionTokens(cfg, except).some((token) => tokenMatches(subdomain, token));
}

function holdReason(status: string): CutoverHeld['reason'] | null {
  if (status === 'suspended' || status === 'scheduled_deletion') return status;
  return null;
}

function soleHostOnProcessDomain(fileHosts: string[], baseDomain: string): boolean {
  return fileHosts.length === 1 && hostOnDomain(fileHosts[0]!, baseDomain);
}

/**
 * Przejście domeny instancji Nightscout. Nie rusza kontenerów, Mongo ani sekretów.
 * Nie woła Nightscouta po HTTP. Mail (`notify`) tylko kolejkuje outbox – nie wysyła przy starcie procesu.
 */
export async function runDomainCutover(o: {
  db: Db;
  writer: CutoverWriter;
  config: AppConfig;
  now: Date;
  dryRun: boolean;
  action: CutoverAction;
  except?: readonly string[];
  only?: readonly string[];
  allConfirmed?: boolean;
  /** Tick schedulera (wygaszanie). Nie podlega bramce operatora `--only` / `--all-confirmed`. */
  maintenance?: boolean;
  renotify?: boolean;
  log?: (entry: Record<string, unknown>) => void;
}): Promise<CutoverResult> {
  const log = o.log ?? (() => undefined);
  const except = names(o.except);
  const only = names(o.only);
  if (!o.maintenance) {
    assertApplyScope({
      dryRun: o.dryRun,
      only,
      allConfirmed: o.allConfirmed === true,
      except,
      reservedSubdomainsExtra: o.config.reservedSubdomainsExtra,
      cutoverExclude: o.config.cutoverExclude,
    });
  }
  const result: CutoverResult = {
    action: o.action, dryRun: o.dryRun, examined: 0, changed: 0, skipped: 0, notified: 0, excluded: [], held: [], errors: 0,
  };
  const rows = (await o.db.query(SELECT, [o.config.hostId])).rows as Row[];
  const inOnly = (subdomain: string): boolean => only.length === 0 || only.some((token) => tokenMatches(subdomain, token));
  const skip = (row: Row): boolean => {
    if (!isCutoverExcluded(row.subdomain, o.config, except)) return false;
    if (!result.excluded.includes(row.subdomain)) result.excluded.push(row.subdomain);
    log({ action: o.action, dryRun: o.dryRun, subdomain: row.subdomain, result: 'excluded' });
    return true;
  };
  const noteHeld = (row: Row): boolean => {
    const reason = holdReason(row.subscription_status);
    if (!reason) return false;
    if (!result.held.some((h) => h.subdomain === row.subdomain)) result.held.push({ subdomain: row.subdomain, reason });
    result.skipped++;
    log({ action: o.action, dryRun: o.dryRun, subdomain: row.subdomain, result: 'held', reason });
    return true;
  };
  const outOfOnly = (row: Row): boolean => {
    if (inOnly(row.subdomain)) return false;
    log({ action: o.action, dryRun: o.dryRun, subdomain: row.subdomain, result: 'out-of-only' });
    return true;
  };
  /** Denylista wygrywa z `--only`. Zawieszona subskrypcja też: bez pliku, bazy i maila. */
  const blocked = (row: Row): boolean => skip(row) || noteHeld(row) || outOfOnly(row);
  const guard = async (row: Row, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof CutoverRefused) throw err;
      result.errors++;
      log({
        action: o.action, dryRun: o.dryRun, subdomain: row.subdomain, result: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  if (o.action === 'migrate') {
    if (!o.writer.readRoute || !o.writer.render) throw new Error('domain migrate requires a file route writer');
    for (const row of rows) {
      if (row.status !== 'running' && row.status !== 'stopped') continue;
      if (holdReason(row.subscription_status) || isCutoverExcluded(row.subdomain, o.config, except) || !inOnly(row.subdomain)) continue;
      const fresh = instanceHost(o.config, row.subdomain);
      if (row.canonical_host === fresh) continue;
      const current = await o.writer.readRoute(row.subdomain);
      const fileHosts = current ? hostsInRoute(current) : [];
      if (soleHostOnProcessDomain(fileHosts, o.config.baseDomain)) {
        throw new CutoverRefused(
          `domain:cutover: the only Host in ns-${row.subdomain}.yml is ${fileHosts[0]}, on the same domain as BASE_DOMAIN (${o.config.baseDomain}). This process does not know the new domain, so canonical_host was not written. Run a one-off container with the new BASE_DOMAIN. Do not docker exec into the old API.`,
        );
      }
    }
    for (const row of rows) {
      if (row.status !== 'running' && row.status !== 'stopped') continue;
      if (blocked(row)) continue;
      result.examined++;
      await guard(row, async () => {
        const changed = await migrateOne(o, row, log);
        if (changed) result.changed++;
        else result.skipped++;
      });
    }
  } else if (o.action === 'rollback') {
    for (const row of rows) {
      if ((row.status !== 'running' && row.status !== 'stopped') || !row.legacy_host) {
        // założona po cutoverze (albo po wygaszeniu): nie ma starego hosta, rollback jej nie cofnie. Tylko ostrzeżenie w logu.
        if (row.canonical_host && hostOnDomain(row.canonical_host, o.config.baseDomain) && !isCutoverExcluded(row.subdomain, o.config, except)) {
          log({ action: 'rollback', dryRun: o.dryRun, subdomain: row.subdomain, result: 'no-legacy-host', canonical: row.canonical_host });
        }
        continue;
      }
      // rollback jest całkowity: zawieszona subskrypcja go nie blokuje (wiersz mógł zostać zawieszony już po migracji)
      if (skip(row) || outOfOnly(row)) continue;
      result.examined++;
      await guard(row, async () => {
        if (!isHostName(row.legacy_host!) || !legacyLabelMatches(row.subdomain, row.legacy_host!, hostSuffixes(o.config)) || (o.config.legacyBaseDomain && !hostOnDomain(row.legacy_host!, o.config.legacyBaseDomain))) {
          log({ action: 'rollback', dryRun: o.dryRun, subdomain: row.subdomain, result: 'rejected-legacy', legacy: row.legacy_host });
          result.skipped++;
          return;
        }
        if (o.dryRun) {
          log({ action: 'rollback', dryRun: true, subdomain: row.subdomain, restore: row.legacy_host });
          result.changed++;
          return;
        }
        const dropped = o.writer.canonicalHost?.(row.subdomain) ?? null;
        // stopped: bez pliku (migracja też go nie ruszała), cofamy tylko bazę; publishRoute po wznowieniu złoży stary host
        if (row.status === 'running') await o.writer.writeRoute(row.subdomain, { primaryHost: row.legacy_host });
        await o.db.query(
          `UPDATE instances SET canonical_host=$2, legacy_host=NULL, legacy_until=NULL, updated_at=$3 WHERE id=$1`,
          [row.id, row.legacy_host, o.now],
        );
        log({ action: 'rollback', dryRun: false, subdomain: row.subdomain, canonical: row.legacy_host, dropped });
        result.changed++;
      });
    }
  } else if (o.action === 'expire') {
    for (const row of rows) {
      if (!row.legacy_host || !row.legacy_until || new Date(row.legacy_until).getTime() > o.now.getTime()) continue;
      if (blocked(row)) continue;
      result.examined++;
      await guard(row, async () => {
        if (o.dryRun) {
          log({ action: 'expire', dryRun: true, subdomain: row.subdomain, drop: row.legacy_host });
          result.changed++;
          return;
        }
        const outcome = await expireLocked(o, row);
        if (outcome === 'skipped') result.skipped++;
        else result.changed++;
        log({ action: 'expire', dryRun: false, subdomain: row.subdomain, result: outcome, drop: row.legacy_host });
      });
    }
  } else {
    for (const row of rows) {
      if (row.status !== 'running' && row.status !== 'stopped') continue;
      if (blocked(row)) continue;
      if (!row.legacy_host || !row.legacy_until) continue;
      if (new Date(row.legacy_until).getTime() <= o.now.getTime()) continue;
      if (!row.canonical_host) continue;
      result.examined++;
      await guard(row, async () => {
        const sent = await notifyOne(o, row, log);
        if (sent) result.notified++;
        else result.skipped++;
      });
    }
  }
  log({
    action: o.action, dryRun: o.dryRun, summary: true,
    examined: result.examined, changed: result.changed, skipped: result.skipped, notified: result.notified,
    excluded: result.excluded, held: result.held, errors: result.errors,
  });
  return result;
}

/** Pod blokadą wiersza: wygaszenie albo stwierdzenie, że ktoś już je zrobił. Plik bez legacy piszemy po commicie, nigdy z powrotem ze starym Host. */
async function expireLocked(o: { db: Db; writer: CutoverWriter; config: AppConfig; now: Date }, row: Row): Promise<'changed' | 'skipped'> {
  const outcome = await withTx(o.db, async (tx) => {
    const locked = (await tx.query(
      `SELECT status, canonical_host, legacy_host, legacy_until FROM instances WHERE id=$1 FOR UPDATE`,
      [row.id],
    )).rows[0] as Pick<Row, 'status' | 'canonical_host' | 'legacy_host' | 'legacy_until'> | undefined;
    const stillDue = !!locked?.legacy_host && !!locked.legacy_until && new Date(locked.legacy_until).getTime() <= o.now.getTime();
    if (!stillDue) return { kind: 'skipped' as const, status: locked?.status ?? row.status, canonical_host: locked?.canonical_host ?? row.canonical_host };
    await tx.query(`UPDATE instances SET legacy_host=NULL, legacy_until=NULL, updated_at=$2 WHERE id=$1`, [row.id, o.now]);
    return { kind: 'changed' as const, status: locked.status, canonical_host: locked.canonical_host };
  });
  if (outcome.status === 'running') {
    await o.writer.writeRoute(row.subdomain, await primaryOnly(o, { ...row, canonical_host: outcome.canonical_host, status: outcome.status }));
  }
  return outcome.kind;
}

async function notifyOne(
  o: { db: Db; config: AppConfig; now: Date; dryRun: boolean; renotify?: boolean },
  row: Row,
  log: (entry: Record<string, unknown>) => void,
): Promise<boolean> {
  const key = `domain-moved:${row.id}`;
  if (row.domain_notice_sent_at) {
    if (!o.renotify) {
      log({ action: 'notify', dryRun: o.dryRun, subdomain: row.subdomain, result: 'already-sent' });
      return false;
    }
    const existing = (await o.db.query(`SELECT status FROM email_outbox WHERE dedupe_key=$1`, [key])).rows[0] as { status: string } | undefined;
    if (existing && existing.status !== 'failed') {
      log({ action: 'notify', dryRun: o.dryRun, subdomain: row.subdomain, result: existing.status === 'sent' ? 'already-sent' : 'in-flight' });
      return false;
    }
    if (o.dryRun) {
      log({ action: 'notify', dryRun: true, subdomain: row.subdomain, result: 'would-renotify' });
      return true;
    }
    await withTx(o.db, async (tx) => {
      await tx.query(`DELETE FROM email_outbox WHERE dedupe_key=$1 AND status='failed'`, [key]);
      await tx.query(`UPDATE instances SET domain_notice_sent_at=NULL, updated_at=$2 WHERE id=$1`, [row.id, o.now]);
      await enqueueNotice(tx, o, row);
    });
    log({ action: 'notify', dryRun: false, subdomain: row.subdomain, result: 'renotified' });
    return true;
  }
  if (o.dryRun) {
    log({ action: 'notify', dryRun: true, subdomain: row.subdomain, result: 'would-enqueue' });
    return true;
  }
  const inserted = await enqueueNotice(o.db, o, row);
  log({ action: 'notify', dryRun: false, subdomain: row.subdomain, result: inserted ? 'enqueued' : 'already-queued' });
  return true;
}

async function enqueueNotice(db: Queryable, o: { now: Date }, row: Row): Promise<boolean> {
  const url = `https://${row.canonical_host}`;
  const inserted = await enqueueEmail(db, o.now, {
    to: row.email,
    template: 'domain_moved',
    payload: { url, legacyHost: row.legacy_host, legacyUntil: new Date(row.legacy_until!).toISOString(), locale: row.locale ?? 'en' },
    dedupeKey: `domain-moved:${row.id}`,
  });
  await db.query(`UPDATE instances SET domain_notice_sent_at=$2, updated_at=$2 WHERE id=$1 AND domain_notice_sent_at IS NULL`, [row.id, o.now]);
  return inserted;
}

async function primaryOnly(o: { db: Db; config: AppConfig }, row: Row): Promise<{ primaryHost?: string }> {
  const stored = (await o.db.query(`SELECT canonical_host FROM instances WHERE id=$1`, [row.id])).rows[0] as { canonical_host: string | null } | undefined;
  const host = stored?.canonical_host?.trim().toLowerCase() || row.canonical_host;
  const computed = instanceHost(o.config, row.subdomain);
  if (!host || host === computed || !isHostName(host) || !legacyLabelMatches(row.subdomain, host, hostSuffixes(o.config)) || !hostOnDomain(host, o.config.baseDomain)) return {};
  return { primaryHost: host };
}

async function migrateOne(
  o: { db: Db; writer: CutoverWriter; config: AppConfig; now: Date; dryRun: boolean },
  row: Row,
  log: (entry: Record<string, unknown>) => void,
): Promise<boolean> {
  if (!o.writer.readRoute || !o.writer.render) throw new Error('domain migrate requires a file route writer');
  const fresh = instanceHost(o.config, row.subdomain);
  const current = await o.writer.readRoute(row.subdomain);
  const fileHosts = current ? hostsInRoute(current) : [];
  const until = row.legacy_until ? new Date(row.legacy_until) : null;
  const windowOpen = !!row.legacy_host && !!until && until.getTime() > o.now.getTime();
  const touchFile = row.status === 'running';

  if (row.canonical_host === fresh && windowOpen && row.legacy_host) {
    if (!touchFile) {
      log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'unchanged', canonical: fresh, legacy: row.legacy_host });
      return false;
    }
    if (!legacyAccepted(o.config, row.subdomain, row.legacy_host)) {
      log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'rejected-legacy', legacy: row.legacy_host });
      return false;
    }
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
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: old ? 'same-host' : 'no-previous-host', canonical: fresh });
    return false;
  }
  if (!legacyAccepted(o.config, row.subdomain, old)) {
    log({ action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: 'rejected-legacy', legacy: old });
    return false;
  }

  const legacyUntil = until && row.legacy_host === old ? until : addDays(o.now, o.config.legacyHostDays);
  if (!o.dryRun) {
    if (touchFile) await o.writer.writeRoute(row.subdomain, { legacyHost: old });
    await o.db.query(
      `UPDATE instances SET canonical_host=$2, legacy_host=$3, legacy_until=$4, updated_at=$5 WHERE id=$1`,
      [row.id, fresh, old, legacyUntil, o.now],
    );
  }
  log({
    action: 'migrate', dryRun: o.dryRun, subdomain: row.subdomain, result: touchFile ? 'dual-host' : 'db-only',
    canonical: fresh, legacy: old, until: legacyUntil.toISOString(),
  });
  return true;
}

function previousHost(cfg: AppConfig, row: Row, fresh: string, fileHosts: string[]): string | null {
  if (row.canonical_host && row.canonical_host !== fresh && isHostName(row.canonical_host) && legacyLabelMatches(row.subdomain, row.canonical_host, hostSuffixes(cfg))) return row.canonical_host;
  const others = fileHosts.filter((h) => h !== fresh);
  if (others.length === 1) return others[0]!;
  if (others.length > 1) return others.find((h) => h === row.legacy_host) ?? others[0]!;
  if (cfg.legacyBaseDomain) {
    const built = `${instanceLabel(row.subdomain, cfg.legacyHostSuffix)}.${cfg.legacyBaseDomain}`;
    return built !== fresh && isHostName(built) ? built : null;
  }
  return null;
}
