import type { JournalEntryDto, JournalEntryInputDto, JournalKind } from '@/api/dto';

/*
 * Dziennik w aplikacji (E15; polecenie właściciela 10.10.2026): szybki wpis posiłku, insuliny, ruchu albo notatki z telefonu i lista ostatnich dni
 * (GET/POST /v1/me/journal). Wpis to notatka – nie trafia do pompy ani pętli.
 */

export const ADD_KINDS: JournalKind[] = ['meal', 'insulin', 'activity', 'note'];

export interface JournalForm {
  title: string;
  carbs: string;
  insulin: string;
  minutes: string;
  note: string;
  /** minut temu (0 = teraz) */
  ago: number;
}

export const emptyForm = (): JournalForm => ({ title: '', carbs: '', insulin: '', minutes: '', note: '', ago: 0 });

/** liczba z pola („3,5” albo „3.5”); puste albo nie-liczba – null */
export function num(s: string): number | null {
  const v = Number(s.trim().replace(',', '.'));
  return s.trim() && Number.isFinite(v) ? v : null;
}

/**
 * Treść POST albo brakujące pole (klucz tekstu), jak wymaga serwer: posiłek – nazwa albo węglowodany, insulina – jednostki, ruch – minuty albo nazwa,
 * notatka – treść albo nazwa. Liczby w zakresach serwera (węglowodany 0–500 g, insulina 0–100 j, ruch 0–1440 min).
 */
export function journalBody(kind: JournalKind, f: JournalForm, now: number = Date.now()): { body: JournalEntryInputDto } | { missing: 'meal' | 'insulin' | 'activity' | 'note' | 'range' } {
  const title = f.title.trim() || null;
  const at = new Date(now - f.ago * 60_000).toISOString();
  const carbs = num(f.carbs);
  const insulin = num(f.insulin);
  const minutes = num(f.minutes);
  const note = f.note.trim() || null;
  const inRange = (v: number | null, max: number) => v === null || (v >= 0 && v <= max);
  if (!inRange(carbs, 500) || !inRange(insulin, 100) || !inRange(minutes, 1440)) return { missing: 'range' };
  switch (kind) {
    case 'meal':
      return title || carbs !== null ? { body: { kind, at, title, carbs } } : { missing: 'meal' };
    case 'insulin':
      return insulin !== null && insulin > 0 ? { body: { kind, at, insulin, note } } : { missing: 'insulin' };
    case 'activity':
      return minutes !== null || title ? { body: { kind, at, title, minutes: minutes === null ? null : Math.round(minutes) } } : { missing: 'activity' };
    default:
      return note || title ? { body: { kind: 'note', at, title, note } } : { missing: 'note' };
  }
}

/** wpisy według dni (północ czasu telefonu), najnowsze pierwsze */
export function byDay(items: JournalEntryDto[]): { day: number; items: JournalEntryDto[] }[] {
  const days = new Map<number, JournalEntryDto[]>();
  for (const e of [...items].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const d = new Date(Date.parse(e.at));
    d.setHours(0, 0, 0, 0);
    const list = days.get(d.getTime()) ?? [];
    list.push(e);
    days.set(d.getTime(), list);
  }
  return [...days.entries()].sort((a, b) => b[0] - a[0]).map(([day, list]) => ({ day, items: list }));
}

/** filtr listy: wszystko, posiłki, insulina (z pętlą to setki małych dawek tygodniowo), notatki i ruch razem z HbA1c */
export type JournalFilter = 'all' | 'meal' | 'insulin' | 'other';
export const JOURNAL_FILTERS: JournalFilter[] = ['all', 'meal', 'insulin', 'other'];

export function filterEntries(items: JournalEntryDto[], f: JournalFilter): JournalEntryDto[] {
  if (f === 'all') return items;
  if (f === 'other') return items.filter((e) => e.kind !== 'meal' && e.kind !== 'insulin');
  return items.filter((e) => e.kind === f);
}

/** insulina dnia (wpisy własne i z Nightscouta, także małe dawki pętli): do nagłówka dnia; brak insuliny – null */
export function insulinTotal(items: JournalEntryDto[]): number | null {
  const doses = items.filter((e) => e.kind === 'insulin' && e.insulin != null).map((e) => e.insulin!);
  return doses.length ? Math.round(doses.reduce((a, b) => a + b, 0) * 10) / 10 : null;
}
