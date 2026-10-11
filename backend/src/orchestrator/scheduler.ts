import { pollGlucose } from '../services/glucose.js';
import { syncJournal } from '../services/ns-sync.js';
import type { Ctx } from '../ctx.js';
import { withAdvisoryLock, withTx } from '../db.js';
import { DAY_MS } from '../domain/time.js';
import { applyEvent, lockSub, type SubRow } from '../services/subscriptions.js';
import { audit } from '../services/audit.js';
import { checkStaleSources } from '../services/data-sources.js';
import { syncSupplies } from '../services/supplies.js';
import { evaluateAlerts, flushAlerts, flushBackups, flushFollowups, pollTelegram } from '../services/alerts.js';
import { warnExpiringPhones } from '../services/app-auth.js';
import { maintainChannelVerification } from '../services/alert-verify.js';
import { sendNightReports } from '../services/shifts.js';
import { activeGrantSql, endedGrantUntil } from '../services/grants.js';
import { enqueueEmail, flushOutbox } from '../services/outbox.js';
import { sweepUnprocessedWebhooks } from '../services/webhooks.js';
import { purgeExpiredIdempotencyKeys } from '../services/idempotency.js';
import { runRetention } from '../services/retention.js';
import { capacitySnapshot } from './capacity.js';
import { runDomainCutover } from '../services/domain-cutover.js';
import { reconcileRoutes } from './routing.js';
import { purgeSubscription } from './purge.js';
import { RECONCILE_FAILED_AFTER } from './reconcile.js';
import { aapsDispatcherTick, type TickResult as AapsTick } from '../services/aaps/dispatcher.js';
import { aapsHousekeeping, type HousekeepingReport } from '../services/aaps/cleanup.js';
import { containerNameFor } from '../services/instance-spec.js';
import { checkHostBackupAlerts, type HostBackupAlertReport } from '../backup/host-alert.js';
import { checkGlucoseOutage } from '../services/glucose-outage.js';
import { sendAttentionDigest, type AttentionDigestReport } from '../services/attention-digest.js';
import { pollMlPreview } from '../services/ml-preview.js';
import { randomUUID } from 'node:crypto';
import { pingAlertsHeartbeat } from './heartbeat-ping.js';
import { checkQueueHealth } from './queue-health.js';
import {
  PROVIDER_ACTION_FAIL_AFTER, enqueueProviderAction, providerCancellationCounts, providerSubsOf, runProviderCancellations, type ProviderCancellationsReport,
} from '../services/provider-cancellations.js';

export interface TickReport {
  overdue: number;
  suspended: number;
  warned: number;
  purged: number;
  reminders: number;
  checkoutsExpired: number;
  waitlistInvited: number;
  health: { checked: number; unhealthy: number };
  /** skróty glukozy odświeżone / nieudane (panel „Dziś”) */
  glucose?: { polled: number; failed: number };
  /** budowanie APK AAPS: tik dyspozytora i sprzątanie (tylko gdy skonfigurowane `ctx.aaps`) */
  aaps?: { dispatcher: AapsTick; housekeeping: HousekeepingReport };
  /** podgląd prognozy AI (eksperyment, services/ml-preview.ts): instancje do policzenia, udane, bez prognozy */
  mlPreview?: { due: number; ok: number; failed: number };
  journalSync?: { written: number; deleted: number; failed: number; profiles: number };
  /** Źródła danych: ucichłe pobieranie z chmury sprawdzone u producenta */
  sources?: { checked: number; errors: number };
  /** Sprzęt i zapasy: wymiany z Nightscouta odjęte od stanu, wysłane przypomnienia */
  supplies?: { used: number; reminded: number };
  nightReports?: number;
  /**
   * Powiadomienia: wiadomości do bota, alarmy zakolejkowane / wysłane / czekające na ponowienie.
   * `standby`: ocenę reguł robi teraz inny orchestrator (blokada `orchestrator:alerts`) – ten tylko wysyła kolejkę.
   */
  alerts?: { telegram: number; queued: number; sent: number; failed: number; retrying: number; standby?: true };
  emails: { sent: number; failed: number };
  /** Panel backupów hosta: sprawdzenie manifestu (co 30 min) i mail do admina (raz na 24 h). */
  hostBackup?: HostBackupAlertReport;
  /** Dzienny mail do właściciela o sprawach płatniczych czekających na człowieka (PR-19): liczba spraw i czy mail poszedł. */
  attentionDigest?: AttentionDigestReport;
  webhooksSwept: number;
  recovered: number;
  idempotencyPurged: number;
  /** Instancje, którym skończył się okres starego hosta (router legacy zdjęty, kolumny wyzerowane). */
  legacyExpired: number;
  /** Zlecenia do dostawcy płatności (anulowanie, wstrzymanie i wznowienie pobierania) wykonane w tym ticku (AUD-009, AUD-056). */
  providerCancellations?: ProviderCancellationsReport;
  /**
   * Subskrypcje, na których zadanie na liście (zaległości, karencja, retencja, purge, wygasanie zamówień) rzuciło wyjątek; reszta listy przeszła
   * (AUD-038). Takie zadanie jest w `errors` z liczbą nieudanych i id pierwszej, a jego własny licznik (np. `purged`) zostaje niewpisany.
   */
  itemErrors: number;
  errors: string[];
}

export type MaintenanceReport = Omit<TickReport, 'glucose' | 'journalSync' | 'sources' | 'supplies' | 'nightReports' | 'alerts'>;
export type CareReport = Pick<TickReport, 'glucose' | 'journalSync' | 'sources' | 'supplies' | 'nightReports' | 'alerts' | 'emails' | 'errors'>;
export interface TelegramReport { updates: number; linked: number; standby: boolean; errors: string[]; /** 429 z getUpdates: następne odpytanie nie wcześniej */ retryAfterMs?: number }

/** jeden orchestrator naraz ocenia reguły i czyta bota (dwa getUpdates = 409 z Telegrama, dwie oceny = podwójne alarmy) */
export const ALERTS_LOCK = 'orchestrator:alerts';
export const TELEGRAM_LOCK = 'orchestrator:telegram';

type Safe = (name: string, fn: () => Promise<void>) => Promise<void>;
function safeRunner(ctx: Ctx, errors: string[], tally?: { itemErrors: number }): Safe {
  return async (name, fn) => {
    try {
      await fn();
    } catch (e) {
      if (e instanceof ItemErrors && tally) tally.itemErrors += e.failed.length;
      errors.push(`${name}: ${(e as Error).message}`);
      ctx.log.error({ task: name, err: (e as Error).message }, 'scheduler task failed');
    }
  };
}

/**
 * Wszystkie zadania jednym przebiegiem (testy, tryb jednej pętli): rozliczenia i utrzymanie, potem Telegram bez
 * czekania i opieka. Orchestrator uruchamia te części w osobnych pętlach (`loops.ts`).
 * Czas: wszystkie porównania na instantach (UTC). Progi „N dni” = N*24h (DST nie przesuwa terminów).
 */
export async function runSchedulerTick(ctx: Ctx): Promise<TickReport> {
  const m = await runMaintenanceTick(ctx);
  const c = await runCareTick(ctx, { telegram: true });
  return { ...m, ...c, emails: { sent: m.emails.sent + c.emails.sent, failed: m.emails.failed + c.emails.failed }, errors: [...m.errors, ...c.errors] };
}

/**
 * Rozliczenia i utrzymanie – czysta logika względem `ctx.clock`. Każde zadanie jest idempotentne i bezpieczne dla wielu
 * równoległych instancji schedulera (FOR UPDATE + ponowna weryfikacja warunku pod blokadą).
 */
export async function runMaintenanceTick(ctx: Ctx): Promise<MaintenanceReport> {
  const rep: MaintenanceReport = {
    overdue: 0, suspended: 0, warned: 0, purged: 0, reminders: 0, checkoutsExpired: 0, waitlistInvited: 0,
    health: { checked: 0, unhealthy: 0 }, emails: { sent: 0, failed: 0 }, webhooksSwept: 0, recovered: 0, idempotencyPurged: 0, legacyExpired: 0,
    itemErrors: 0, errors: [],
  };
  const safe = safeRunner(ctx, rep.errors, rep);
  await safe('overdue', async () => { rep.overdue = await markOverdue(ctx); });
  await safe('graceExpired', async () => { rep.suspended = await suspendAfterGrace(ctx); });
  await safe('retentionWarning', async () => { rep.warned = await warnBeforeDeletion(ctx); });
  // zlecenia do dostawcy płatności przed purge: purge po RODO czeka na anulowanie, więc to zakończone w tym ticku nie czeka do następnego.
  // Zlecenie po progu prób (`failed`) = zadanie z błędem w każdym ticku, aż support poprawi je w Stripe (AUD-009, AUD-056)
  await safe('providerCancellations', async () => {
    rep.providerCancellations = await runProviderCancellations(ctx);
    const open = await providerCancellationCounts(ctx.db);
    if (open.failed) throw new Error(`${open.failed} payment provider action(s) failed ${PROVIDER_ACTION_FAIL_AFTER}+ times – check in Stripe`);
  });
  await safe('purge', async () => { rep.purged = await purgeDue(ctx); });
  await safe('reminders', async () => { rep.reminders = await sendRenewalReminders(ctx); });
  await safe('grantReminders', async () => { rep.reminders += await sendGrantEndingReminders(ctx); });
  await safe('checkoutExpiry', async () => { rep.checkoutsExpired = await expireAbandonedCheckouts(ctx); });
  await safe('waitlist', async () => { rep.waitlistInvited = await retryWaitlisted(ctx); });
  await safe('legacyHosts', async () => {
    if (ctx.config.traefik.mode !== 'file' || !ctx.routes) return;
    const r = await runDomainCutover({
      db: ctx.db, writer: ctx.routes, config: ctx.config, now: ctx.clock.now(), dryRun: false, action: 'expire',
      maintenance: true,
    });
    rep.legacyExpired = r.changed;
  });
  await safe('routes', async () => { await reconcileRoutes(ctx); });
  await safe('health', async () => { rep.health = await healthCheck(ctx); });
  await safe('webhookSweep', async () => { rep.webhooksSwept = await sweepUnprocessedWebhooks(ctx); });
  await safe('jobSweep', async () => { rep.recovered = await sweepLostJobs(ctx); });
  // kolejka zadań stoi (webhooki nieprzetworzone, saga bez postępu): zadanie z błędem w heartbeat i /healthz 503 (AUD-119); sam pomiar, bez naprawy
  await safe('queueHealth', async () => {
    const q = await checkQueueHealth(ctx);
    if (q.problems.length) throw new Error(`stalled: ${q.problems.join(', ')} (oldest received webhook ${q.oldestReceivedWebhookMin ?? '-'} min, provisioning without progress ${q.stuckProvisioningMin ?? '-'} min)`);
  });
  await safe('idempotencyPurge', async () => { rep.idempotencyPurged = await purgeExpiredIdempotencyKeys(ctx); });
  await safe('retention', async () => { await runRetention(ctx); });
  // przed opróżnieniem outboxu, żeby mail o backupie wyszedł w tym samym ticku
  await safe('hostBackup', async () => { rep.hostBackup = await checkHostBackupAlerts(ctx); });
  // dzienny mail o sprawach płatniczych czekających na człowieka (manual_review, nieudane webhooki, tworzenie usługi, zlecenia do dostawcy): też przed outboxem
  await safe('attentionDigest', async () => { rep.attentionDigest = await sendAttentionDigest(ctx); });
  // kanały odbiorców (AUD-006): prośba o potwierdzenie dla kanałów sprzed 056, wyłączenie po 14 dniach bez potwierdzenia, kody SMS czekające na Twilio
  await safe('alertChannelVerification', async () => { await maintainChannelVerification(ctx); });
  // telefony z alarmami, które od dawna się nie odzywają: e-mail do właściciela przed końcem ich sesji (potem przestają dzwonić)
  await safe('phoneExpiry', async () => { await warnExpiringPhones(ctx); });
  await safe('outbox', async () => { rep.emails = await flushOutbox(ctx); });
  await safe('aaps', async () => {
    if (!ctx.aaps) return;
    const dispatcher = await aapsDispatcherTick(ctx);
    rep.aaps = { dispatcher, housekeeping: await aapsHousekeeping(ctx) };
  });
  // podgląd prognozy AI (eksperyment): w pętli utrzymania, nie opieki – sieć do instancji i serwisu modelu nie może opóźniać alarmów
  await safe('mlPreview', async () => { rep.mlPreview = await pollMlPreview(ctx); });
  return rep;
}

/** e-maile alarmów wysyłane w ticku opieki: najwyżej tyle i tyle czasu; resztę (i wszystkie inne maile) wysyła pętla utrzymania */
const CARE_ALERT_MAIL_LIMIT = 10;
const CARE_ALERT_MAIL_BUDGET_MS = 15_000;

/**
 * Opieka: skróty glukozy (sieć do instancji, budżet czasu), od razu potem powiadomienia ze świeżych odczytów (ocena i wysyłka,
 * z e-mailami samych alarmów), a dopiero na końcu wolniejsze rzeczy: następstwa przycisków, zapasy, sondy chmur CGM (budżet czasu),
 * raporty z nocy (limit kont i budżet) i dziennik – żeby awaria LibreView, Resend albo poranne raporty nie opóźniały alarmów (AUD-016, AUD-071, AUD-046).
 * `telegram: true` – najpierw przyciski z bota bez czekania (gdy nie działa osobna pętla Telegrama).
 * Ocena reguł pod blokadą (jeden orchestrator); wysyłka kolejki bez – wiersze są zajmowane atomowo.
 */
export async function runCareTick(ctx: Ctx, opts: { telegram?: boolean } = {}): Promise<CareReport> {
  const rep: CareReport = { emails: { sent: 0, failed: 0 }, errors: [] };
  const safe = safeRunner(ctx, rep.errors);
  await safe('glucose', async () => { rep.glucose = await pollGlucose(ctx); });
  // masowa awaria pobierania (AUD-030): jeden sygnał dla operatora – log error i mail z odstępem (checkGlucoseOutage) oraz zadanie z błędem
  // w heartbeat i `/v1/status`; alarmy rodzin (także SMS) idą bez zmian
  await safe('glucoseOutage', async () => {
    if (!rep.glucose) return;
    const o = await checkGlucoseOutage(ctx, rep.glucose);
    if (o.mass) rep.errors.push(`glucoseOutage: mass fetch failure: ${o.failed} of ${o.attempted} instances`);
  });
  const tg = opts.telegram ? await runTelegramTick(ctx) : undefined;
  if (tg?.errors.length) rep.errors.push(...tg.errors);
  const ev = { queued: 0, standby: false };
  /** id ticku w logach decyzji silnika i wyników wysyłki (AUD-032) – łączy ocenę z wysyłką tego samego przebiegu */
  const tickId = randomUUID().slice(0, 8);
  await safe('alertsEvaluate', async () => {
    const r = await withAdvisoryLock(ctx.db, ALERTS_LOCK, () => evaluateAlerts(ctx, { tickId }));
    ev.queued = r.value?.queued ?? 0;
    ev.standby = !r.acquired;
    // błąd pojedynczej instancji: reszta oceniona, w heartbeat zadanie z błędem (failed_tasks)
    for (const e of r.value?.errors ?? []) rep.errors.push(`alertsEvaluate: ${e}`);
  });
  // wysyłka zawsze, także po błędzie oceny: alarmy już w kolejce (ponowienia, inne konta) nie mogą czekać na naprawę oceny (AUD-014)
  await safe('alertsFlush', async () => {
    const fl = await flushAlerts(ctx, { tickId });
    for (const e of fl.errors ?? []) rep.errors.push(`alertsFlush: ${e}`);
    rep.alerts = { telegram: tg?.updates ?? 0, queued: ev.queued, sent: fl.sent, failed: fl.failed, retrying: fl.retrying, ...(ev.standby ? { standby: true as const } : {}) };
    // e-mail alarmu od razu, także gdy Telegram czeka na ponowienie – wtedy e-mail jest jedynym kanałem, który doszedł. Tylko e-maile alarmów
    // (dedupe `alert:*`), z limitem i budżetem: zwykłe maile i wiszący Resend nie mogą wstrzymać kolejnej oceny alarmów (AUD-071)
    if (fl.emails) {
      const e = await flushOutbox(ctx, CARE_ALERT_MAIL_LIMIT, { dedupePrefix: 'alert', budgetMs: CARE_ALERT_MAIL_BUDGET_MS });
      rep.emails = { sent: rep.emails.sent + e.sent, failed: rep.emails.failed + e.failed };
    }
  });
  // zewnętrzny strażnik (AUD-018): ping, gdy ten węzeł ocenił i wysłał alarmy bez błędu; błąd oceny albo wysyłki = `/fail`; standby (ocenia inny
  // węzeł) – bez pingu. Wiszący ping kończy się po HEARTBEAT_PING_TIMEOUT_MS i niczego nie przerywa.
  if (!ev.standby) await pingAlertsHeartbeat(ctx, !rep.errors.some((e) => e.startsWith('alertsEvaluate') || e.startsWith('alertsFlush')));
  // następstwa akcji przyjętych przez API (SMS, push, link w e-mailu): edycje kopii w Telegramie i notki dla rodziny; osobny krok, żeby błąd nie dotknął wysyłki alarmów
  await safe('followups', async () => { await flushFollowups(ctx); });
  // zapas za telefonem z aplikacją (B11): telefon nie potwierdził alarmu w ustawionym czasie – Telegram i SMS; częściej robi to też pętla `live` (co 15 s)
  await safe('backups', async () => {
    const r = await flushBackups(ctx, { tickId });
    for (const e of r.errors) rep.errors.push(`backups: ${e}`);
  });
  await safe('supplies', async () => { rep.supplies = await syncSupplies(ctx); });
  // sondy chmur CGM po alarmach: z budżetem czasu i po kilka naraz (logowanie u producenta potrafi wisieć 15–30 s)
  await safe('sources', async () => { rep.sources = await checkStaleSources(ctx); });
  await safe('nightReports', async () => { rep.nightReports = (await sendNightReports(ctx)).reports; });
  await safe('journalSync', async () => { rep.journalSync = await syncJournal(ctx); });
  return rep;
}

/**
 * Bot Telegrama: /start, /stop i przyciski („Zajmuję się”, drzemka). `timeoutSec` > 0 = long polling (pętla Telegrama;
 * odpowiedź przychodzi od razu, gdy ktoś coś kliknie). Inny orchestrator trzyma blokadę ⇒ `standby`.
 */
export async function runTelegramTick(ctx: Ctx, opts: { timeoutSec?: number; signal?: AbortSignal } = {}): Promise<TelegramReport> {
  const rep: TelegramReport = { updates: 0, linked: 0, standby: false, errors: [] };
  if (!ctx.telegram) return rep;
  await safeRunner(ctx, rep.errors)('telegram', async () => {
    const r = await withAdvisoryLock(ctx.db, TELEGRAM_LOCK, () => pollTelegram(ctx, opts));
    if (!r.acquired) rep.standby = true;
    else Object.assign(rep, r.value);
  });
  return rep;
}

/** Wyjątki części subskrypcji z listy zadania (`eachIsolated`); `failed`: „id: komunikat” każdej z nich. */
class ItemErrors extends Error {
  constructor(readonly failed: string[], total: number) {
    super(`${failed.length} of ${total} subscriptions failed (first ${failed[0]})`);
    this.name = 'ItemErrors';
  }
}

/**
 * Każda subskrypcja z listy osobno (AUD-038): wyjątek jednej (np. kontener „removal already in progress”, błąd zapisu) idzie do logu z jej id,
 * a reszta listy przechodzi w tym samym ticku; jej transakcja się wycofuje i następny tick próbuje znowu. Po całej liście ItemErrors: zadanie
 * dalej jest z błędem w raporcie (errors, heartbeat), a liczba nieudanych trafia do `itemErrors`.
 */
async function eachIsolated(ctx: Ctx, ids: string[], fn: (id: string) => Promise<void>): Promise<void> {
  const failed: string[] = [];
  for (const id of ids) {
    try {
      await fn(id);
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      failed.push(`${id}: ${err}`);
      ctx.log.error({ subscriptionId: id, err }, 'scheduler: subscription failed, the rest of the list continues');
    }
  }
  if (failed.length) throw new ItemErrors(failed, ids.length);
}

async function forEachLocked(ctx: Ctx, ids: string[], fn: (tx: any, after: any, sub: any) => Promise<boolean>): Promise<number> {
  let n = 0;
  await eachIsolated(ctx, ids, async (id) => {
    const ok = await withTx(ctx.db, async (tx, after) => {
      const sub = await lockSub(tx, id);
      return sub ? fn(tx, after, sub) : false;
    });
    if (ok) n++;
  });
  return n;
}

/** manual_renewal: koniec okresu bez wpłaty => past_due (grace liczony od końca okresu). Anulowanie na koniec okresu => suspended. */
export async function markOverdue(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const ids = (
    await ctx.db.query(
      // dostęp przyznany przez admina (aktywny grant) trzyma subskrypcję w active mimo końca okresu
      `SELECT s.id FROM subscriptions s WHERE s.status='active' AND s.current_period_end IS NOT NULL AND s.current_period_end <= $1
         AND (s.billing_mode='manual_renewal' OR s.cancel_at_period_end) AND NOT ${activeGrantSql('s', '$1')} ORDER BY s.id`,
      [now],
    )
  ).rows.map((r) => r.id);
  return forEachLocked(ctx, ids, async (tx, after, sub) => {
    if (sub.status !== 'active' || !sub.current_period_end || sub.current_period_end.getTime() > now.getTime()) return false;
    if (sub.cancel_at_period_end) {
      // klient anulował: dostęp do końca okresu, potem zawieszenie (dane zostają)
      return (await applyEvent(ctx, tx, after, sub, 'SUBSCRIPTION_ENDED', { actor: { type: 'system' }, reason: 'cancel_at_period_end', set: { cancel_at_period_end: false } })).applied;
    }
    // po końcu grantu z datą karencja biegnie od końca grantu (inaczej klient trafiłby od razu do zawieszenia)
    const grantEnd = await endedGrantUntil(tx, sub.id);
    const graceBase = grantEnd && grantEnd.getTime() > sub.current_period_end.getTime() ? grantEnd : sub.current_period_end;
    return (await applyEvent(ctx, tx, after, sub, 'PAYMENT_OVERDUE', { graceBase, actor: { type: 'system' }, reason: 'manual_renewal_not_paid' })).applied;
  });
}

export async function suspendAfterGrace(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const ids = (await ctx.db.query(`SELECT id FROM subscriptions WHERE status='past_due' AND grace_until <= $1 AND NOT ${activeGrantSql('subscriptions', '$1')} ORDER BY id`, [now])).rows.map((r) => r.id); // aktywny grant: bez zawieszenia (AUD-017)
  return forEachLocked(ctx, ids, async (tx, after, sub) => (await applyEvent(ctx, tx, after, sub, 'GRACE_EXPIRED', { actor: { type: 'system' } })).applied);
}

export async function warnBeforeDeletion(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const ids = (
    await ctx.db.query(
      // także suspended_by_admin: zawieszenie przez admina nie jest bezterminowe (ten sam zegar: warn_deletion_at = suspended_at + RETENTION_DAYS)
      `SELECT id FROM subscriptions WHERE status='suspended' AND deletion_reason='retention' AND warn_deletion_at <= $1 AND NOT ${activeGrantSql('subscriptions', '$1')} ORDER BY id`,
      [now],
    )
  ).rows.map((r) => r.id);
  return forEachLocked(ctx, ids, async (tx, after, sub) => (await applyEvent(ctx, tx, after, sub, 'RETENTION_WARNING_DUE', { actor: { type: 'system' } })).applied);
}

export async function purgeDue(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const ids = (await ctx.db.query(`SELECT id FROM subscriptions WHERE status='scheduled_deletion' AND delete_after <= $1 AND (deletion_reason='gdpr' OR NOT ${activeGrantSql('subscriptions', '$1')}) ORDER BY id`, [now])).rows.map((r) => r.id); // grant wstrzymuje usunięcie z retencji, nie żądanie RODO
  let n = 0;
  // każda subskrypcja osobno: wyjątek jednej nie zatrzymuje purge pozostałych, także żądań RODO (AUD-038)
  await eachIsolated(ctx, ids, async (id) => { if ((await purgeSubscription(ctx, id)) === 'deleted') n++; });
  return n;
}

/** 7/3/1 dzień przed końcem okresu (manual_renewal, active, bez anulowania). Wysyłany tylko najbardziej aktualny próg; dedupe po (sub, okres, próg). */
export async function sendRenewalReminders(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const maxDays = Math.max(...ctx.config.reminderDays);
  const rows = (
    await ctx.db.query(
      `SELECT s.id, s.current_period_end, a.email, a.locale, COALESCE(s.locked_price_minor, 0) AS price_minor FROM subscriptions s JOIN accounts a ON a.id=s.account_id
        WHERE s.status='active' AND s.billing_mode='manual_renewal' AND NOT s.cancel_at_period_end
          AND s.current_period_end > $1 AND s.current_period_end <= $2 AND NOT ${activeGrantSql('s', '$1')}`,
      [now, new Date(now.getTime() + maxDays * DAY_MS)],
    )
  ).rows;
  let n = 0;
  for (const r of rows) {
    const left = r.current_period_end.getTime() - now.getTime();
    const passed = ctx.config.reminderDays.filter((d) => left <= d * DAY_MS);
    if (!passed.length) continue;
    const d = Math.min(...passed);
    const inserted = await enqueueEmail(ctx.db, now, {
      to: r.email, template: 'renewal_reminder',
      payload: { daysBefore: d, periodEnd: r.current_period_end, locale: r.locale, ...(r.price_minor === 0 ? { freePlan: true } : {}) },
      dedupeKey: `renewal:${r.id}:${r.current_period_end.toISOString()}:${d}`,
    });
    if (inserted) n++;
  }
  return n;
}

/** Ile dni przed końcem dostępu przyznanego przez admina (z datą) klient dostaje mail o wyborze planu. */
export const GRANT_REMINDER_DAYS = 7;

/**
 * Dostęp przyznany z datą końca: na `GRANT_REMINDER_DAYS` dni przed nią mail „wybierz plan i zapłać”, żeby nikt nie został bez opieki
 * (obietnica z panelu admina i z ekranów klienta). Raz na parę (grant, termin): przedłużenie grantu zmienia termin, więc dostaje nowe
 * przypomnienie. Bez daty końca nie ma czego przypominać. Subskrypcja zawieszona przez admina nie dostaje maila (nic by to nie zmieniło).
 */
export async function sendGrantEndingReminders(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const rows = (
    await ctx.db.query(
      `SELECT g.id, g.plan, g.until, a.email, a.locale
         FROM admin_grants g JOIN subscriptions s ON s.id=g.subscription_id JOIN accounts a ON a.id=s.account_id
        WHERE g.until IS NOT NULL AND g.until > $1 AND g.until <= $2 AND s.status IN ('active','past_due') AND NOT s.suspended_by_admin
        ORDER BY g.id`,
      [now, new Date(now.getTime() + GRANT_REMINDER_DAYS * DAY_MS)],
    )
  ).rows as { id: string; plan: string; until: Date; email: string; locale: string }[];
  let n = 0;
  for (const r of rows) {
    const inserted = await enqueueEmail(ctx.db, now, {
      to: r.email, template: 'admin_access_ending',
      payload: { plan: r.plan, until: r.until.toISOString(), locale: r.locale, panelUrl: `${ctx.config.appUrl}/dashboard/billing` },
      dedupeKey: `grant-ending:${r.id}:${r.until.toISOString()}`,
    });
    if (inserted) n++;
  }
  return n;
}

/**
 * pending_payment bez wpłaty: po CHECKOUT_TTL_HOURS od ostatniej sesji Checkout, a gdy wpłata jest w drodze (sesja zakończona przed obciążeniem, SEPA) –
 * po PENDING_PAYMENT_MAX_DAYS od jej zakończenia (AUD-004, AUD-037). Brak zasobów do sprzątania – zwalniamy subdomenę (wiersz instancji) i zamykamy
 * subskrypcję; po commicie zamykamy sesję u dostawcy, a anulowanie subskrypcji u dostawcy (przypiętej albo oczekującej) trafia w tej transakcji do
 * trwałej kolejki (ponawiane do skutku, PR-14), żeby nic jej już nie opłaciło ani nie obciążało klienta. Błąd zamknięcia sesji = audyt.
 */
export async function expireAbandonedCheckouts(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const cutoff = new Date(now.getTime() - ctx.config.checkoutTtlHours * 3_600_000);
  const pendingCutoff = new Date(now.getTime() - ctx.config.pendingPaymentMaxDays * DAY_MS);
  const due = (s: SubRow) => s.status === 'pending_payment' && (s.checkout_session_at ?? s.created_at).getTime() < cutoff.getTime()
    && (!s.payment_pending_at || s.payment_pending_at.getTime() < pendingCutoff.getTime());
  const ids = (await ctx.db.query(
    `SELECT id FROM subscriptions WHERE status='pending_payment' AND COALESCE(checkout_session_at, created_at) < $1
        AND (payment_pending_at IS NULL OR payment_pending_at < $2) ORDER BY id`,
    [cutoff, pendingCutoff],
  )).rows.map((r) => r.id);
  return forEachLocked(ctx, ids, async (tx, after, sub: SubRow) => {
    // warunek jeszcze raz pod blokadą: w międzyczasie mogła powstać nowa sesja albo dojść informacja o wpłacie w drodze
    if (!due(sub)) return false;
    const r = await applyEvent(ctx, tx, after, sub, 'CHECKOUT_EXPIRED', { actor: { type: 'system' }, reason: 'checkout_ttl' });
    if (!r.applied) return false;
    await tx.query(`DELETE FROM instances WHERE subscription_id=$1 AND status IN ('requested','waitlisted') AND container_id IS NULL AND mongo_db IS NULL`, [sub.id]);
    const providerSub = sub.provider_sub_id ?? sub.pending_provider_sub_id;
    await audit(tx, now, { actorType: 'system', action: 'checkout.expired', entityType: 'subscription', entityId: sub.id, meta: { sessionId: sub.checkout_session_id, providerSubId: providerSub, paymentPending: !!sub.payment_pending_at } });
    after(() => closeExpiredAtProvider(ctx, sub.id, sub.checkout_session_id));
    for (const providerSubId of providerSubsOf(sub)) await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId, action: 'cancel', reason: 'checkout_expired' });
    return true;
  });
}

/**
 * Po wygaśnięciu zamówienia: sesja Checkout zamknięta. Zwykle wygasła już sama (`expires_at` godzinę przed TTL zamówienia), więc to tylko
 * zabezpieczenie: jedna próba, błąd = audyt, bez wyjątku. Anulowanie subskrypcji u dostawcy idzie trwałą kolejką (expireAbandonedCheckouts).
 */
async function closeExpiredAtProvider(ctx: Ctx, subscriptionId: string, sessionId: string | null): Promise<void> {
  if (sessionId) {
    try { await ctx.payments.expireCheckout({ sessionId }); } catch (e) {
      ctx.log.error({ err: (e as Error).message, subscriptionId }, 'expired order: checkout session expire failed');
      await audit(ctx.db, ctx.clock.now(), { actorType: 'system', action: 'checkout.expire_failed', entityType: 'subscription', entityId: subscriptionId, meta: { sessionId } }).catch(() => {});
    }
  }
}

/** Zwolniło się miejsce => zapłacone, czekające instancje dostają ponowną próbę (kolejność FIFO). */
export async function retryWaitlisted(ctx: Ctx): Promise<number> {
  const cap = await capacitySnapshot(ctx);
  if (cap.free <= 0) return 0;
  const rows = (
    await ctx.db.query(
      `SELECT i.id FROM instances i JOIN subscriptions s ON s.id=i.subscription_id
        WHERE i.status='waitlisted' AND s.status='provisioning' AND i.host_id=$1 ORDER BY i.created_at, i.id LIMIT $2`,
      [ctx.config.hostId, cap.free],
    )
  ).rows;
  const tick = Math.floor(ctx.clock.now().getTime() / 60_000);
  for (const r of rows) {
    await ctx.queue.enqueue('instance.provision', { instanceId: r.id }, { jobId: `prov-${r.id}-wl${tick}` });
    await ctx.db.query(`UPDATE waitlist SET invited_at=$2 WHERE instance_id=$1 AND invited_at IS NULL`, [r.id, ctx.clock.now()]);
  }
  return rows.length;
}

const HEALTH_CONCURRENCY = 8;
const HEALTH_BUDGET_MS = 20_000;

/**
 * Sonda `/api/v1/status` instancji tego hosta: kilka naraz, w budżecie czasu (wiszące instancje nie trzymają pętli).
 * Najdawniej sprawdzane najpierw – czego nie zdążymy teraz, idzie na początek następnego przebiegu.
 */
export async function healthCheck(ctx: Ctx, opts: { budgetMs?: number; concurrency?: number } = {}): Promise<{ checked: number; unhealthy: number }> {
  const rows = (await ctx.db.query(
    `SELECT id, subdomain FROM instances WHERE status='running' AND host_id=$1 ORDER BY last_health_at NULLS FIRST, id`,
    [ctx.config.hostId],
  )).rows as { id: string; subdomain: string }[];
  const started = Date.now();
  const budget = opts.budgetMs ?? HEALTH_BUDGET_MS;
  let next = 0;
  let checked = 0;
  let unhealthy = 0;
  const worker = async () => {
    while (next < rows.length && Date.now() - started < budget) {
      const r = rows[next++]!;
      const p = await ctx.runtime.probeStatus(containerNameFor(r.subdomain)).catch(() => ({ ok: false }));
      checked++;
      if (!p.ok) unhealthy++;
      await ctx.db.query(`UPDATE instances SET last_health_at=$2, health_ok=$3 WHERE id=$1`, [r.id, ctx.clock.now(), p.ok]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? HEALTH_CONCURRENCY, rows.length) }, worker));
  return { checked, unhealthy };
}

/** Po RECONCILE_FAILED_AFTER nieudanych zadaniach z rzędu sweep ponawia reconcile instancji najwyżej co tyle, a nie co minutę (admin ma już wpis). */
const RECONCILE_RETRY_AFTER_FAILED_MS = 15 * 60_000;

/**
 * Odtwarza zadania zgubione po commicie (awaria Redisa między COMMIT a enqueue):
 *  - instancje zapłaconych subskrypcji (provisioning) bez postępu > 2 min -> instance.provision (jobId z minutą, zadania są idempotentne)
 *  - instancje, których stan kontenera nie zgadza się ze stanem subskrypcji, oraz działające instancje, których sonda nie odpowiada, a Docker nie zna
 *    ich kontenera albo ten stoi (AUD-010) -> instance.reconcile ze stałym jobId na instancję: dopóki zadanie czeka albo jest ponawiane, sweep niczego
 *    nie dokłada, a zakończone znika z kolejki (nie leży 14 dni w Redisie). Po RECONCILE_FAILED_AFTER porażkach z rzędu (licznik w instances,
 *    audit instance.reconcile_failed) ponowienie najwyżej co RECONCILE_RETRY_AFTER_FAILED_MS.
 */
export async function sweepLostJobs(ctx: Ctx): Promise<number> {
  const now = ctx.clock.now();
  const minute = Math.floor(now.getTime() / 60_000);
  const stale = new Date(now.getTime() - 120_000);
  let n = 0;
  const prov = (
    await ctx.db.query(
      `SELECT i.id FROM instances i JOIN subscriptions s ON s.id=i.subscription_id
        WHERE s.status='provisioning' AND i.status IN ('requested','provisioning') AND i.updated_at < $1 AND i.host_id=$2 ORDER BY i.created_at LIMIT 100`,
      [stale, ctx.config.hostId],
    )
  ).rows;
  for (const r of prov) {
    await ctx.queue.enqueue('instance.provision', { instanceId: r.id }, { jobId: `prov-sweep-${r.id}-${minute}` });
    n++;
  }
  const retry = `(i.reconcile_failures < $2 OR i.reconcile_failed_at IS NULL OR i.reconcile_failed_at <= $3)`;
  const retryParams = [ctx.config.hostId, RECONCILE_FAILED_AFTER, new Date(now.getTime() - RECONCILE_RETRY_AFTER_FAILED_MS)];
  const drift = (
    await ctx.db.query(
      `SELECT i.id FROM instances i JOIN subscriptions s ON s.id=i.subscription_id
        WHERE i.host_id=$1 AND ((i.status='running' AND s.status IN ('suspended','scheduled_deletion'))
                             OR (i.status='stopped' AND s.status IN ('active','past_due'))) AND ${retry} LIMIT 100`,
      retryParams,
    )
  ).rows;
  const unhealthy = (
    await ctx.db.query(
      `SELECT i.id, i.subdomain FROM instances i JOIN subscriptions s ON s.id=i.subscription_id
        WHERE i.host_id=$1 AND i.status='running' AND s.status IN ('active','past_due') AND i.health_ok = false AND ${retry} LIMIT 100`,
      retryParams,
    )
  ).rows;
  const reconcile = (id: string) => ctx.queue.enqueue('instance.reconcile', { instanceId: id }, { jobId: `rec-sweep-${id}`, removeWhenDone: true });
  for (const r of drift) {
    await reconcile(r.id);
    n++;
  }
  // po dryfie z bazy: niedostępny Docker przerywa pętlę pierwszym błędem (jeden limit czasu na przebieg, nie jeden na instancję)
  for (const r of unhealthy) {
    if ((await ctx.runtime.inspect(containerNameFor(r.subdomain)))?.running) continue;
    await reconcile(r.id);
    n++;
  }
  return n;
}
