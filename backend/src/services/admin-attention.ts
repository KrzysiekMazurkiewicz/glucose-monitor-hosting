import type { Queryable } from '../db.js';
import { providerCancellationCounts } from './provider-cancellations.js';

/*
 * „Wymaga uwagi” po stronie serwera (PR-19, AUD-020, AUD-061, AUD-175): sprawy płatnicze, które czekają na człowieka i nie mogą zniknąć z widoku
 * ani z powiadomień, choćby minęło ile czasu. Jedna lista źródeł, z której korzystają panel (GET /v1/admin/attention) i dzienny mail
 * (attention-digest.ts), więc oba liczą to samo. Nowe źródło (np. awaria odtwarzania kontenera z PR-17: audyt `instance.reconcile_failed`)
 * to jeden wpis w ATTENTION_SOURCES: klucz i zapytanie liczące, ile spraw jest otwartych TERAZ (sprawa rozwiązana przestaje się liczyć).
 * Panel pokazuje nieznany klucz jako wiersz z licznikiem, a mail jako linię ogólną; własny tekst to dopisek w `consoleText` (att.source)
 * i w szablonie `ops_attention_digest` (test pilnuje tej drugiej linii).
 */
export interface AttentionSource {
  /** stały klucz maszynowy (camelCase, litery i cyfry): trafia do API, do maila i do tekstów panelu */
  key: string;
  /** ile spraw z tego źródła jest teraz otwartych */
  count(q: Queryable): Promise<number>;
}

const scalar = async (q: Queryable, sql: string, params: unknown[] = []): Promise<number> => Number((await q.query(sql, params)).rows[0].n);

/**
 * Tyle nieudanych uzgodnień kontenera z rzędu (PR-17) czyni sprawę dla człowieka: to RECONCILE_FAILED_AFTER z orchestrator/reconcile.ts,
 * powtórzone tutaj, żeby API nie ładowało modułów orchestratora (test admin-attention pilnuje zgodności obu stałych).
 */
export const RECONCILE_ATTENTION_AFTER = 3;

export const ATTENTION_SOURCES: readonly AttentionSource[] = [
  // wpłata z niezgodną kwotą albo na subskrypcję, której nie wolno wznowić po cichu: czeka na zatwierdzenie albo odrzucenie (webhooks.ts, reguły bez zmian)
  { key: 'manualReview', count: (q) => scalar(q, `SELECT count(*)::int AS n FROM webhook_events WHERE status='manual_review'`) },
  // zdarzenie, któremu skończyły się próby kolejki: efekt (np. przedłużenie okresu) nie został zastosowany, dopóki admin go nie ponowi
  { key: 'failedWebhooks', count: (q) => scalar(q, `SELECT count(*)::int AS n FROM webhook_events WHERE status='failed'`) },
  // opłacone (albo próbne) zakładanie, które skończyło się rollbackiem: klient czeka na usługę, admin ponawia tworzenie albo zwraca wpłatę
  { key: 'failedProvisioning', count: (q) => scalar(q, `SELECT count(*)::int AS n FROM subscriptions WHERE status='failed'`) },
  // zlecenie do dostawcy płatności (PR-14), które nie udało się po kilku próbach: subskrypcja u Stripe może dalej obciążać klienta
  { key: 'failedCancellations', count: async (q) => (await providerCancellationCounts(q)).failed },
  // osoba, której kontenera Nightscout nie udało się odtworzyć kilka razy z rzędu (PR-17, AUD-010, audyt instance.reconcile_failed): alarmy
  // tej osoby mogą nie działać; udany reconcile, restart albo recreate zeruje licznik, więc sprawa znika sama po naprawie
  { key: 'reconcileFailed', count: (q) => scalar(q, `SELECT count(*)::int AS n FROM instances WHERE reconcile_failures >= $1 AND status <> 'deleted'`, [RECONCILE_ATTENTION_AFTER]) },
];

export interface AttentionCounts {
  /** suma otwartych spraw ze wszystkich źródeł */
  total: number;
  sources: { key: string; count: number }[];
}

/** `sources` tylko dla testów (dodanie źródła); sprawy liczone po kolei na jednym połączeniu, więc działa też w transakcji */
export async function attentionCounts(q: Queryable, sources: readonly AttentionSource[] = ATTENTION_SOURCES): Promise<AttentionCounts> {
  const out: AttentionCounts['sources'] = [];
  for (const s of sources) out.push({ key: s.key, count: await s.count(q) });
  return { total: out.reduce((a, s) => a + s.count, 0), sources: out };
}
