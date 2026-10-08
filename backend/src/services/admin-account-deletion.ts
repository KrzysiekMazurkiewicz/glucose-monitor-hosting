import type { Ctx } from '../ctx.js';
import { withTx } from '../db.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';
import { requestInstanceRemoval, scheduleAccountDeletion } from './customer.js';
import { liveSubscriptionSql } from './live-subscriptions.js';

/*
 * Usunięcie kont klientów na polecenie właściciela: skrypt delete-accounts i przycisk „Usuń konto” w panelu admina (adminDeleteAccount).
 * Ta sama ścieżka co „Usuń konto” klienta (DELETE /v1/me): każda subskrypcja dostaje GDPR_DELETE_REQUESTED → scheduled_deletion,
 * a kasuje JEDYNIE purge schedulera (kontener, baza Mongo, kopie, dane w Postgresie), który przy ostatniej subskrypcji anonimizuje konto.
 * `now` skraca okno RODO do zera (purge przy najbliższym ticku orchestratora). Bez `mail` klient nie dostaje maila o usunięciu.
 * Konta admina i konta już usunięte są odrzucane.
 */

export interface DeletionInstance { subdomain: string; status: string }
export interface DeletionSubscription { id: string; status: string; deletionReason: string | null; deleteAfter: string | null; instances: DeletionInstance[] }
export interface AccountDeletionEntry {
  email: string;
  accountId: string | null;
  result: 'would-delete' | 'scheduled' | 'erased' | 'refused';
  reason?: 'not_found' | 'admin' | 'already_deleted';
  deleteAfter?: string | null;
  subscriptions: DeletionSubscription[];
}
export interface AccountDeletionOptions { apply: boolean; now: boolean; mail: boolean; /** admin panelu (audyt); skrypt: brak */ adminId?: string | null }

interface AccountRow { id: string; email: string; role: string; deleted_at: Date | null }

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

async function describeSubs(db: Ctx['db'], accountId: string): Promise<DeletionSubscription[]> {
  const subs = (await db.query(
    `SELECT id, status, deletion_reason, delete_after FROM subscriptions WHERE account_id=$1 AND status <> 'deleted' ORDER BY created_at, id`,
    [accountId],
  )).rows as { id: string; status: string; deletion_reason: string | null; delete_after: Date | null }[];
  const out: DeletionSubscription[] = [];
  for (const s of subs) {
    const inst = (await db.query(
      `SELECT subdomain, status FROM instances WHERE subscription_id=$1 AND status <> 'deleted' ORDER BY subdomain`,
      [s.id],
    )).rows as DeletionInstance[];
    out.push({ id: s.id, status: s.status, deletionReason: s.deletion_reason, deleteAfter: iso(s.delete_after), instances: inst });
  }
  return out;
}

function refusal(a: AccountRow | undefined): AccountDeletionEntry['reason'] | null {
  if (!a) return 'not_found';
  if (a.deleted_at) return 'already_deleted';
  if (a.role !== 'customer') return 'admin';
  return null;
}

export async function deleteAccounts(ctx: Ctx, emails: string[], o: AccountDeletionOptions): Promise<AccountDeletionEntry[]> {
  const report: AccountDeletionEntry[] = [];
  for (const raw of emails) {
    const email = raw.trim().toLowerCase();
    if (!o.apply) {
      const a = (await ctx.db.query('SELECT id, email, role, deleted_at FROM accounts WHERE lower(email)=$1', [email])).rows[0] as AccountRow | undefined;
      const why = refusal(a);
      report.push(why
        ? { email, accountId: a?.id ?? null, result: 'refused', reason: why, subscriptions: [] }
        : { email, accountId: a!.id, result: 'would-delete', subscriptions: await describeSubs(ctx.db, a!.id) });
      continue;
    }
    const entry = await withTx(ctx.db, async (tx, after): Promise<AccountDeletionEntry> => {
      const a = (await tx.query('SELECT id, email, role, deleted_at FROM accounts WHERE lower(email)=$1 FOR UPDATE', [email])).rows[0] as AccountRow | undefined;
      const why = refusal(a);
      if (why) return { email, accountId: a?.id ?? null, result: 'refused', reason: why, subscriptions: [] };
      const now = ctx.clock.now();
      const people = Number((await tx.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND status <> 'deleted'`, [a!.id])).rows[0].n);
      const { erased, mailKeys } = await scheduleAccountDeletion(ctx, tx, after, a!.id, { actor: { type: 'admin', id: o.adminId ?? null }, reason: 'owner_delete' });
      if (erased) {
        await audit(tx, now, { actorType: 'admin', actorId: o.adminId ?? null, action: 'account.deleted_by_owner', entityType: 'account', entityId: a!.id, meta: { subscriptions: 0 } });
        return { email, accountId: a!.id, result: 'erased', subscriptions: [] };
      }
      if (o.now) {
        await tx.query(
          `UPDATE subscriptions SET delete_after=$2, updated_at=$2 WHERE account_id=$1 AND status='scheduled_deletion' AND deletion_reason='gdpr'`,
          [a!.id, now],
        );
      }
      if (!o.mail && mailKeys.length) await tx.query(`DELETE FROM email_outbox WHERE status='pending' AND dedupe_key = ANY($1::text[])`, [mailKeys]);
      await audit(tx, now, { actorType: 'admin', actorId: o.adminId ?? null, action: 'account.deletion_requested_by_owner', entityType: 'account', entityId: a!.id, meta: { subscriptions: people, now: o.now, mail: o.mail } });
      const latest = (await tx.query(`SELECT max(delete_after) AS d FROM subscriptions WHERE account_id=$1 AND status='scheduled_deletion'`, [a!.id])).rows[0]?.d as Date | null;
      return { email, accountId: a!.id, result: 'scheduled', deleteAfter: iso(latest), subscriptions: [] };
    });
    if (entry.result === 'scheduled') entry.subscriptions = await describeSubs(ctx.db, entry.accountId!);
    report.push(entry);
  }
  return report;
}

export interface AdminAccountDeletion { accountId: string; result: 'scheduled' | 'erased'; deleteAfter: string | null; people: number }

/** Usuwać konta i osoby może tylko właściciel panelu (role support i finance: 403) */
async function requireOwner(ctx: Ctx, adminId: string): Promise<void> {
  const role = (await ctx.db.query(`SELECT panel_role FROM accounts WHERE id=$1 AND role='admin' AND deleted_at IS NULL`, [adminId])).rows[0] as { panel_role: string | null } | undefined;
  if (!role || role.panel_role === 'support' || role.panel_role === 'finance') throw new ProblemError(403, 'forbidden', 'Only the owner of the panel can delete accounts');
}

/** konto, do którego należy subskrypcja; potwierdzenie = jego e-mail przepisany w panelu (bez rozróżniania wielkości liter) */
async function confirmedAccountOf(ctx: Ctx, subscriptionId: string, confirmEmail: string): Promise<AccountRow> {
  const acc = (await ctx.db.query(
    `SELECT a.id, a.email, a.role, a.deleted_at FROM subscriptions s JOIN accounts a ON a.id = s.account_id WHERE s.id=$1`,
    [subscriptionId],
  )).rows[0] as AccountRow | undefined;
  if (!acc) throw new ProblemError(404, 'subscription_not_found', 'No such subscription');
  if (confirmEmail.trim().toLowerCase() !== acc.email.toLowerCase()) throw new ProblemError(422, 'confirm_mismatch', 'The e-mail does not match the account');
  return acc;
}

/**
 * Panel admina, karta klienta: usuwa całe konto, do którego należy subskrypcja – wszystkie osoby (Nightscouty) i dane, bez okna RODO
 * (purge przy najbliższym ticku orchestratora) i bez maila do klienta. Tylko właściciel panelu (role support i finance: 403).
 * Potwierdzenie: e-mail konta przepisany w panelu (`confirmEmail`, bez rozróżniania wielkości liter).
 */
export async function adminDeleteAccount(ctx: Ctx, adminId: string, subscriptionId: string, confirmEmail: string): Promise<AdminAccountDeletion> {
  await requireOwner(ctx, adminId);
  const acc = await confirmedAccountOf(ctx, subscriptionId, confirmEmail);
  const [entry] = await deleteAccounts(ctx, [acc.email], { apply: true, now: true, mail: false, adminId });
  if (!entry || entry.result === 'refused' || entry.result === 'would-delete') {
    throw new ProblemError(409, 'account_not_deletable', 'This account cannot be deleted', { reason: entry?.reason ?? 'not_found' });
  }
  return { accountId: entry.accountId!, result: entry.result, deleteAfter: entry.deleteAfter ?? null, people: entry.subscriptions.reduce((n, s) => n + s.instances.length, 0) };
}

export interface AdminPersonDeletion { subscriptionId: string; accountId: string; deleteAfter: string | null; peopleLeft: number }

/**
 * Panel admina, „Usuń tylko tę osobę”: usuwa JEDNĄ osobę konta (subskrypcję i jej Nightscout) tą samą funkcją, którą klient usuwa swoją
 * (`requestInstanceRemoval`, POST /v1/me/instance/remove): okno RODO `GDPR_DELETE_DELAY_HOURS`, mail do klienta, login i pozostałe osoby zostają, a anulowanie
 * u dostawcy płatności robi zdarzenie maszyny stanów, nie ta funkcja. Aktorem w audycie jest admin. Tylko właściciel panelu; potwierdzenie jak przy usunięciu konta.
 */
export async function adminDeletePerson(ctx: Ctx, adminId: string, subscriptionId: string, confirmEmail: string): Promise<AdminPersonDeletion> {
  await requireOwner(ctx, adminId);
  const acc = await confirmedAccountOf(ctx, subscriptionId, confirmEmail);
  const why = refusal(acc);
  if (why) throw new ProblemError(409, 'account_not_deletable', 'This account cannot be deleted', { reason: why });
  const r = await requestInstanceRemoval(ctx, acc.id, subscriptionId, { type: 'admin', id: adminId });
  const left = Number((await ctx.db.query(`SELECT count(*)::int AS n FROM subscriptions WHERE account_id=$1 AND ${liveSubscriptionSql('')}`, [acc.id])).rows[0].n);
  return { subscriptionId, accountId: acc.id, deleteAfter: iso(r.body.deleteAfter), peopleLeft: left };
}
