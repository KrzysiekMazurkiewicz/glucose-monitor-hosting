/**
 * Długość okresu próbnego. Decyzja właściciela (Krzysiek, 2026-10-04): 14 dni, nie 30.
 * Jedno źródło dla seeda, `admin_settings.trial_days` (migracja 025), `GET /v1/plans`
 * (plany trial i plus), końca nowej subskrypcji próbnej i `trial_period_days` w Stripe Checkout
 * (nowe zamówienie Plusa w trybie recurring).
 * Fallback w SQL (migracja 018, trigger `subscriptions_map_legacy_plan`) i literał w 025
 * muszą zostać przy tej samej liczbie — Postgres nie importuje tego pliku.
 */
export const TRIAL_PERIOD_DAYS = 14;
