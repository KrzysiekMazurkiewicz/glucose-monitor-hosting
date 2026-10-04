/** Domyślne `RETENTION_DAYS`, gdy zmiennej nie ma albo nie jest liczbą całkowitą. */
export const RETENTION_DAYS_DEFAULT = 60;

/**
 * Odczyt env. Brak klucza → 60, bez ostrzeżenia.
 * Liczba całkowita (także poza 30–90, także `10.0`) → ta liczba, bez ostrzeżenia.
 * `abc`, `10.5`, `NaN`, `Infinity` → 60 i tekst ostrzeżenia. Start aplikacji się nie wywala.
 */
export function readRetentionDays(raw: string | undefined): { days: number; warning: string | null; rejected?: string } {
  if (raw === undefined) return { days: RETENTION_DAYS_DEFAULT, warning: null };
  const n = Number(raw.trim());
  if (Number.isSafeInteger(n)) return { days: n, warning: null };
  const rejected = raw.trim().slice(0, 32);
  return {
    days: RETENTION_DAYS_DEFAULT,
    rejected,
    warning: `RETENTION_DAYS is not an integer; using default ${RETENTION_DAYS_DEFAULT}`,
  };
}
