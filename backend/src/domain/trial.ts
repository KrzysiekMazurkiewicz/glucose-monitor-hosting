/**
 * Domyślna długość okresu próbnego, gdy admin jeszcze jej nie ustawił albo zapis jest poza 0–60.
 * Decyzja właściciela (Krzysiek, 2026-10-04): domyślnie 14 dni, nie 30.
 * Żywa wartość jest w `admin_settings.trial_days` (PUT /v1/admin/settings/trial).
 * Ta stała zostaje w seedzie i jako zapas. Literał 14 w migracji 018 (trigger, gdy brak ustawienia)
 * i w 026 musi być tą samą liczbą — Postgres nie importuje tego pliku.
 */
export const TRIAL_PERIOD_DAYS = 14;
