import type { Ctx } from '../ctx.js';
import { withTx, type Queryable } from '../db.js';
import { attentionCounts } from './admin-attention.js';
import { audit } from './audit.js';
import { enqueueEmail } from './outbox.js';

/*
 * Dzienny mail o sprawach płatniczych, które czekają na człowieka (PR-19, AUD-020): zdarzenia manual_review i failed, subskrypcje z nieudanym
 * tworzeniem usługi, nieudane zlecenia do dostawcy płatności (lista źródeł: admin-attention.ts). Panel pokazuje je w „Wymaga uwagi”, ale właściciel,
 * który go nie otwiera, nie dowiedziałby się, że klient zapłacił i nie ma usługi. Zasady:
 *  - adres to OPS_ALERT_EMAIL, inaczej BACKUP_ALERT_EMAIL (`config.opsAlertEmail`); bez adresu mail nie idzie, jest ostrzeżenie z liczbą w logu;
 *  - zero otwartych spraw = brak maila;
 *  - najwyżej raz na dobę od poprzedniego maila; stan w `admin_settings` pod FOR UPDATE (dwa ticki naraz, dwa orchestratory i restart nie wyślą dwóch
 *    maili), a klucz outboxu z datą UTC domyka resztę (zgubiony wiersz stanu nie da drugiego maila tego samego dnia);
 *  - w treści tylko liczby per źródło i link do panelu: bez adresów e-mail, imion, subdomen i identyfikatorów klientów.
 */

/** kolejny mail najwcześniej po tej dobie od poprzedniego */
export const ATTENTION_DIGEST_COOLDOWN_MS = 24 * 60 * 60_000;
/** sprawy są liczone najwyżej tak często (bez adresu albo przy zerze nie ma po co co tick); nowa sprawa dostaje mail najpóźniej po tym czasie */
export const ATTENTION_DIGEST_CHECK_MS = 30 * 60_000;
const STATE_KEY = 'attention_digest';

export interface AttentionDigestReport {
  /** policzono sprawy (false = pominięte przez dobę od maila albo odstęp sprawdzeń) */
  checked: boolean;
  sent: number;
  /** liczba otwartych spraw; brak, gdy ich nie liczono */
  total?: number;
  reason: 'cooldown' | 'interval' | 'none' | 'no_address' | 'sent';
}

interface DigestState {
  lastCheckedAt: string | null;
  lastSentAt: string | null;
}

/** stan z bazy; brak wiersza, stary albo uszkodzony stan = nic jeszcze nie wysłano */
function parseState(v: unknown): DigestState {
  const o: Record<string, unknown> = v && typeof v === 'object' ? Object.fromEntries(Object.entries(v)) : {};
  const iso = (x: unknown) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) ? x : null);
  return { lastCheckedAt: iso(o.lastCheckedAt), lastSentAt: iso(o.lastSentAt) };
}

/** czy znacznik jest świeży: z przyszłości (zegar cofnięty) to nie blokada, jak `cacheFresh` w admin-limits */
const within = (iso: string | null, now: Date, ms: number) => {
  if (!iso) return false;
  const age = now.getTime() - Date.parse(iso);
  return age >= 0 && age < ms;
};

function skip(s: DigestState, now: Date): AttentionDigestReport | null {
  if (within(s.lastSentAt, now, ATTENTION_DIGEST_COOLDOWN_MS)) return { checked: false, sent: 0, reason: 'cooldown' };
  if (within(s.lastCheckedAt, now, ATTENTION_DIGEST_CHECK_MS)) return { checked: false, sent: 0, reason: 'interval' };
  return null;
}

async function saveState(q: Queryable, now: Date, value: DigestState): Promise<void> {
  await q.query(`UPDATE admin_settings SET value=$2::jsonb, updated_at=$3 WHERE key=$1`, [STATE_KEY, JSON.stringify(value), now]);
}

/** Zadanie pętli maintenance (przed opróżnieniem outboxu, żeby mail wyszedł w tym samym ticku). */
export async function sendAttentionDigest(ctx: Ctx): Promise<AttentionDigestReport> {
  // szybka ścieżka bez blokady i bez zapisu: w ciągu doby od maila (prawie każdy tick) nic nie liczymy
  const early = skip(parseState((await ctx.db.query(`SELECT value FROM admin_settings WHERE key=$1`, [STATE_KEY])).rows[0]?.value), ctx.clock.now());
  if (early) return early;
  return withTx(ctx.db, async (tx) => {
    const now = ctx.clock.now();
    const stamp = now.toISOString();
    await tx.query(`INSERT INTO admin_settings(key, value, updated_at) VALUES ($1, '{}'::jsonb, $2) ON CONFLICT (key) DO NOTHING`, [STATE_KEY, now]);
    const state = parseState((await tx.query(`SELECT value FROM admin_settings WHERE key=$1 FOR UPDATE`, [STATE_KEY])).rows[0]?.value);
    const late = skip(state, now); // drugi tick czekał na blokadę: pierwszy właśnie wysłał
    if (late) return late;

    const { total, sources } = await attentionCounts(tx);
    if (total === 0) {
      await saveState(tx, now, { ...state, lastCheckedAt: stamp });
      return { checked: true, sent: 0, total, reason: 'none' };
    }
    const to = ctx.config.opsAlertEmail ?? null;
    if (!to) {
      await saveState(tx, now, { ...state, lastCheckedAt: stamp });
      // same liczby: bez adresów klientów i bez treści błędów
      ctx.log.warn({ task: 'attentionDigest', total }, 'attention digest not sent: OPS_ALERT_EMAIL and BACKUP_ALERT_EMAIL are not set');
      return { checked: true, sent: 0, total, reason: 'no_address' };
    }
    const queued = await enqueueEmail(tx, now, {
      to,
      template: 'ops_attention_digest',
      // data UTC w kluczu: nawet utrata wiersza stanu nie da drugiego maila tego samego dnia (kolejne maile dzieli co najmniej doba, więc daty się różnią)
      dedupeKey: `attention-digest:${stamp.slice(0, 10)}`,
      payload: { locale: 'pl', total, items: sources, panelUrl: `${ctx.config.appUrl.replace(/\/$/, '')}/admin` },
    });
    await saveState(tx, now, { lastCheckedAt: stamp, lastSentAt: stamp });
    if (queued) {
      await audit(tx, now, { actorType: 'system', action: 'attention_digest.sent', entityType: 'admin_settings', entityId: STATE_KEY, meta: { total, ...Object.fromEntries(sources.map((s) => [s.key, s.count])) } });
    }
    return { checked: true, sent: queued ? 1 : 0, total, reason: queued ? 'sent' : 'cooldown' };
  });
}
