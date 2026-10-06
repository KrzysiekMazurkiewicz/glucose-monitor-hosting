/**
 * Osoba (subskrypcja) widoczna na koncie: każda poza usuniętą i poza zgłoszoną do usunięcia z RODO (ta znika z panelu od razu, choć purge
 * przychodzi później). Jeden warunek SQL dla wszystkich ekranów i list osób konta, zamiast kopii w każdym serwisie. `alias` to alias tabeli
 * `subscriptions` w zapytaniu (pusty: zapytanie wprost na tej tabeli).
 */
export function liveSubscriptionSql(alias = 's'): string {
  const a = alias ? `${alias}.` : '';
  return `${a}status <> 'deleted' AND NOT (${a}status = 'scheduled_deletion' AND ${a}deletion_reason = 'gdpr')`;
}
