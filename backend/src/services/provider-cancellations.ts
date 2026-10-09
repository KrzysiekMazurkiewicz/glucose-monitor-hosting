import type { Ctx } from '../ctx.js';
import { withTx, type AfterCommit, type Queryable, type Tx } from '../db.js';
import { audit } from './audit.js';

/*
 * Trwała kolejka zleceń do dostawcy płatności (PR-14, AUD-009, AUD-056, migracja 058). Zakończenie usługi bez płatności zapisuje zlecenie w tej
 * samej transakcji co przejście subskrypcji, a nie w hooku po commicie (tam błąd Stripe'a albo restart procesu gubił je bez śladu):
 *  - cancel: RODO, purge (po retencji i po RODO), wygaśnięcie zamówienia, subskrypcja zastąpiona nową (ponowione zamówienie, przejście na Plus),
 *  - pause / resume: nieudane zakładanie po wpłacie wstrzymuje pobieranie, udane po ponowieniu je wznawia; zawieszenie przez admina wstrzymuje
 *    pobieranie subskrypcji cyklicznej, a wznowienie przez admina je wznawia (decyzja właściciela 9.10.2026).
 * Zaraz po commicie jedna próba (bez czekania na tick), potem pętla maintenance orchestratora z backoffem do skutku. Po PROVIDER_ACTION_FAIL_AFTER
 * nieudanych próbach wiersz dostaje `failed` (audyt `subscription.provider_cancel_failed`, log `error`, zadanie z błędem w heartbeat) i jest
 * ponawiany dalej co najwyżej co godzinę – sprawa zamyka się sama, gdy support poprawi ją w Stripe.
 */

export type ProviderAction = 'cancel' | 'pause' | 'resume';

/** po tylu nieudanych próbach zlecenie jest `failed` (z backoffem to ok. 15 min ponowień) */
export const PROVIDER_ACTION_FAIL_AFTER = 5;
/** wiersz zajęty przez przebieg, który padł w trakcie wywołania dostawcy, wraca do kolejki po tym czasie */
export const PROVIDER_ACTION_LEASE_MS = 10 * 60_000;
const BACKOFF_CAP_MS = 60 * 60_000;
/** przebieg pętli: najwyżej tyle zleceń i tyle czasu (Stripe odpowiada zwykle w ułamku sekundy, wiszący ma limit SDK) */
const BATCH_LIMIT = 25;
const BATCH_BUDGET_MS = 30_000;

/** opóźnienie kolejnej próby po `attempts` nieudanych: 1, 2, 4, 8, 16… min, najwyżej 1 h */
export function providerActionBackoffMs(attempts: number): number {
  return Math.min(BACKOFF_CAP_MS, 60_000 * 2 ** Math.max(0, attempts - 1));
}

const DONE_AUDIT: Record<ProviderAction, string> = {
  cancel: 'subscription.provider_cancelled',
  pause: 'subscription.provider_collection_paused',
  resume: 'subscription.provider_collection_resumed',
};

/** Każda subskrypcja u dostawcy związana z naszą: przypięta, oczekująca (SEPA w drodze) i odpięta przejściem na płatność jednorazową. */
export function providerSubsOf(sub: { provider_sub_id: string | null; pending_provider_sub_id: string | null; previous_provider_sub_id: string | null }): string[] {
  return [...new Set([sub.provider_sub_id, sub.pending_provider_sub_id, sub.previous_provider_sub_id].filter((x): x is string => !!x))];
}

/**
 * Powody zleceń zawieszenia przez admina (decyzja właściciela 9.10.2026). Wstrzymanie ma właściciela: wznowienie zdejmuje tylko wstrzymanie swojego
 * rodzaju, więc wznowienie przez admina nie wznowi pobierania wstrzymanego z innego powodu (nieudane zakładanie), a udane zakładanie – wstrzymanego
 * przez zawieszenie.
 */
export const ADMIN_PAUSE_REASON = 'admin_suspend';
export const ADMIN_RESUME_REASON = 'admin_resume';

/** Zawieszenie przez admina wstrzymuje tylko subskrypcję cykliczną u dostawcy; płatność jednorazowa (BLIK, P24) i trial nie mają czego wstrzymać. */
export function adminPausesBilling<T extends { billing_mode: string; provider_sub_id: string | null }>(sub: T): sub is T & { provider_sub_id: string } {
  return sub.billing_mode === 'recurring' && !!sub.provider_sub_id;
}

/** Ostatnie zlecenie subskrypcji u dostawcy, anulowanie przed wszystkim (po nim nic się już nie zmienia): stan pobierania i kto go ustawił. */
export async function lastProviderAction(q: Queryable, providerSubId: string): Promise<{ action: ProviderAction; reason: string } | null> {
  const r = (await q.query(
    `SELECT action, reason FROM provider_cancellations WHERE provider_sub_id=$1 ORDER BY (action = 'cancel') DESC, id DESC LIMIT 1`, [providerSubId],
  )).rows[0];
  return r ? { action: r.action, reason: r.reason } : null;
}

/** Podgląd okna „Wznów” w panelu: czy wznowienie przez admina zapisze wznowienie pobierania (to samo sprawdzenie co `enqueueProviderAction`). */
export async function adminResumeResumesBilling(q: Queryable, providerSubId: string | null): Promise<boolean> {
  if (!providerSubId) return false;
  const last = await lastProviderAction(q, providerSubId);
  return last?.action === 'pause' && last.reason === ADMIN_PAUSE_REASON;
}

/**
 * Zlecenie w transakcji wywołującego, który trzyma FOR UPDATE subskrypcji (dwa przejścia tej samej subskrypcji nie zapiszą sprzecznych zleceń).
 * Anulowanie danej subskrypcji u dostawcy jest jedno na zawsze (unikalny indeks; anulowanej Stripe nie wznawia), więc RODO, a potem purge tej
 * samej subskrypcji nie dublują go. Wstrzymanie tylko wtedy, gdy ostatnim zleceniem nie jest już wstrzymanie, wznowienie tylko po wstrzymaniu
 * swojego rodzaju (ADMIN_RESUME_REASON po ADMIN_PAUSE_REASON, inne po innych), po anulowaniu żadne. Po commicie jedna próba od razu; gdy się nie
 * uda (albo proces padnie), ponowi pętla maintenance.
 */
export async function enqueueProviderAction(
  ctx: Ctx, tx: Tx, after: AfterCommit,
  a: { subscriptionId: string; providerSubId: string; action: ProviderAction; reason: string },
): Promise<boolean> {
  const now = ctx.clock.now();
  if (a.action !== 'cancel') {
    const last = await lastProviderAction(tx, a.providerSubId);
    if (last?.action === 'cancel' || (a.action === 'pause' ? last?.action === 'pause' : last?.action !== 'pause')) return false;
    // pobieranie wstrzymane z innego powodu zostaje wstrzymane: zdjęcie zawieszenia nie zdejmuje wstrzymania po nieudanym zakładaniu i odwrotnie
    if (a.action === 'resume' && (a.reason === ADMIN_RESUME_REASON) !== (last?.reason === ADMIN_PAUSE_REASON)) return false;
  }
  const id: number | undefined = (await tx.query(
    `INSERT INTO provider_cancellations(subscription_id, provider_sub_id, action, reason, next_attempt_at, created_at) VALUES ($1,$2,$3,$4,$5,$5)
     ON CONFLICT (provider_sub_id) WHERE action = 'cancel' DO NOTHING RETURNING id`,
    [a.subscriptionId, a.providerSubId, a.action, a.reason, now],
  )).rows[0]?.id; // bigserial: db.ts zamienia bigint na number
  if (id === undefined) return false;
  after(async () => { await runProviderCancellations(ctx, { ids: [id] }); });
  return true;
}

interface QueueRow {
  id: number; subscription_id: string; provider_sub_id: string; action: ProviderAction; reason: string;
  status: 'pending' | 'done' | 'failed'; attempts: number; next_attempt_at: Date;
}

export interface ProviderCancellationsReport { done: number; retrying: number; failed: number }

/**
 * Wykonuje zlecenia, którym minął termin, po jednym. Zajęcie to jedna instrukcja (UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED) RETURNING):
 * liczy próbę i przesuwa termin o dzierżawę, więc drugi przebieg (drugi orchestrator, próba zaraz po commicie) nie weźmie tego samego wiersza,
 * a wiersz przebiegu, który padł w trakcie wywołania, wraca po PROVIDER_ACTION_LEASE_MS. Wynik zapisuje tylko właściciel dzierżawy. Wywołania
 * u dostawcy są idempotentne (anulowanie anulowanej = sukces), więc powtórka po awarii niczego nie psuje. Wstrzymanie i wznowienie tej samej
 * subskrypcji u dostawcy idą w kolejności zapisu (wznowienie czeka na wcześniejsze wstrzymanie); anulowanie na nic nie czeka.
 * `ids`: tylko te wiersze (próba zaraz po commicie).
 */
export async function runProviderCancellations(ctx: Ctx, o: { ids?: number[] } = {}): Promise<ProviderCancellationsReport> {
  const rep: ProviderCancellationsReport = { done: 0, retrying: 0, failed: 0 };
  const started = Date.now();
  for (let n = 0; n < BATCH_LIMIT && (n === 0 || Date.now() - started < BATCH_BUDGET_MS); n++) {
    const row = await claim(ctx, o.ids);
    if (!row) break;
    rep[await execute(ctx, row)]++;
  }
  return rep;
}

async function claim(ctx: Ctx, ids?: number[]): Promise<QueueRow | null> {
  const now = ctx.clock.now();
  const r = await ctx.db.query(
    `UPDATE provider_cancellations SET attempts = attempts + 1, next_attempt_at = $2
      WHERE id = (
        SELECT c.id FROM provider_cancellations c
         WHERE c.status <> 'done' AND c.next_attempt_at <= $1 AND ($3::bigint[] IS NULL OR c.id = ANY($3::bigint[]))
           AND (c.action = 'cancel' OR NOT EXISTS (
             SELECT 1 FROM provider_cancellations e
              WHERE e.provider_sub_id = c.provider_sub_id AND e.action <> 'cancel' AND e.id < c.id AND e.status <> 'done'))
         ORDER BY c.next_attempt_at, c.id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`,
    [now, new Date(now.getTime() + PROVIDER_ACTION_LEASE_MS), ids ?? null],
  );
  const row: QueueRow | undefined = r.rows[0];
  return row ?? null;
}

async function execute(ctx: Ctx, row: QueueRow): Promise<keyof ProviderCancellationsReport> {
  const lease = row.next_attempt_at;
  const log = { subscriptionId: row.subscription_id, providerSubId: row.provider_sub_id, action: row.action, attempts: row.attempts };
  // po anulowaniu tej subskrypcji u dostawcy wstrzymanie i wznowienie nie mają czego zmieniać (wywołanie zakończyłoby się błędem)
  const superseded = row.action !== 'cancel'
    && ((await ctx.db.query(`SELECT 1 FROM provider_cancellations WHERE provider_sub_id=$1 AND action='cancel'`, [row.provider_sub_id])).rowCount ?? 0) > 0;
  try {
    if (!superseded) await callProvider(ctx, row);
  } catch (e) {
    const err = String(e instanceof Error ? e.message : e).slice(0, 500);
    const failed = row.attempts >= PROVIDER_ACTION_FAIL_AFTER;
    const now = ctx.clock.now();
    await withTx(ctx.db, async (tx) => {
      const u = await tx.query(
        `UPDATE provider_cancellations SET status=$2, next_attempt_at=$3, last_error=$4 WHERE id=$1 AND status <> 'done' AND next_attempt_at=$5`,
        [row.id, failed ? 'failed' : 'pending', new Date(now.getTime() + providerActionBackoffMs(row.attempts)), err, lease],
      );
      // przekroczenie progu: audyt raz; kolejne nieudane próby wiersza `failed` zostają w last_error
      if (u.rowCount && failed && row.status !== 'failed') {
        await audit(tx, now, {
          actorType: 'system', action: 'subscription.provider_cancel_failed', entityType: 'subscription', entityId: row.subscription_id,
          meta: { providerSubId: row.provider_sub_id, action: row.action, reason: row.reason, attempts: row.attempts },
        });
      }
    });
    if (failed) ctx.log.error({ ...log, err }, 'provider action failed – requires manual follow-up in Stripe');
    else ctx.log.warn({ ...log, err }, 'provider action failed, will retry');
    return failed ? 'failed' : 'retrying';
  }
  const now = ctx.clock.now();
  await withTx(ctx.db, async (tx) => {
    const u = await tx.query(
      `UPDATE provider_cancellations SET status='done', done_at=$2, last_error=NULL WHERE id=$1 AND status <> 'done' AND next_attempt_at=$3`,
      [row.id, now, lease],
    );
    if (u.rowCount) {
      await audit(tx, now, {
        actorType: 'system', action: DONE_AUDIT[row.action], entityType: 'subscription', entityId: row.subscription_id,
        meta: { providerSubId: row.provider_sub_id, reason: row.reason, attempts: row.attempts, ...(superseded ? { superseded: 'cancel' } : {}) },
      });
    }
  });
  return 'done';
}

function callProvider(ctx: Ctx, row: QueueRow): Promise<void> {
  const i = { providerSubId: row.provider_sub_id };
  if (row.action === 'cancel') return ctx.payments.cancelSubscription({ ...i, atPeriodEnd: false });
  return row.action === 'pause' ? ctx.payments.pauseCollection(i) : ctx.payments.resumeCollection(i);
}

/**
 * RODO (AUD-056): purge czeka, aż każde anulowanie u dostawcy tej subskrypcji będzie `done` – po skasowaniu danych i anonimizacji konta nikt nie
 * powiąże dalszych obciążeń z osobą. Subskrypcja z żądaniem RODO sprzed migracji 058 (anulowanie jednorazowe po commicie) dostaje anulowanie teraz.
 * Czekanie widać w audycie (`subscription.purge_waiting_for_provider_cancel`, raz na subskrypcję), a nieudane anulowanie dodatkowo jako `failed`.
 */
export async function gdprPurgeWaitsForProvider(
  ctx: Ctx, tx: Tx, after: AfterCommit,
  sub: { id: string; provider_sub_id: string | null; pending_provider_sub_id: string | null; previous_provider_sub_id: string | null },
): Promise<boolean> {
  for (const providerSubId of providerSubsOf(sub)) await enqueueProviderAction(ctx, tx, after, { subscriptionId: sub.id, providerSubId, action: 'cancel', reason: 'purge_gdpr' });
  const open = (await tx.query(
    `SELECT provider_sub_id FROM provider_cancellations WHERE subscription_id=$1 AND action='cancel' AND status <> 'done' ORDER BY id`, [sub.id],
  )).rows.map((r): string => r.provider_sub_id);
  if (!open.length) return false;
  await tx.query(
    `INSERT INTO audit_log(at, actor_type, actor_id, action, entity_type, entity_id, meta)
     SELECT $1, 'system', NULL, 'subscription.purge_waiting_for_provider_cancel', 'subscription', $2, $3::jsonb
      WHERE NOT EXISTS (SELECT 1 FROM audit_log WHERE action='subscription.purge_waiting_for_provider_cancel' AND entity_type='subscription' AND entity_id=$2)`,
    [ctx.clock.now(), sub.id, JSON.stringify({ providerSubIds: open })],
  );
  ctx.log.warn({ subscriptionId: sub.id, open: open.length }, 'gdpr purge waits for provider cancellation');
  return true;
}

/**
 * Panel admina (PR-19) i zadanie pętli: ile zleceń nie jest zakończonych (`open`: pending i failed) i ile z nich przekroczyło próg prób (`failed`).
 */
export async function providerCancellationCounts(q: Queryable): Promise<{ open: number; failed: number }> {
  const r = (await q.query(
    `SELECT count(*)::int AS open, count(*) FILTER (WHERE status = 'failed')::int AS failed FROM provider_cancellations WHERE status <> 'done'`,
  )).rows[0];
  return { open: r.open, failed: r.failed };
}
