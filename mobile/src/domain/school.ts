import type { SchoolCardDto, SchoolCardInput } from '@/api/dto';

/*
 * Pakiet szkolny w aplikacji (polecenie właściciela 11.10.2026: „tak samo jak strona WWW”): wybory progów, zapis karty i podgląd tego, co widzi
 * nauczycielka po linku – te same co panel (app/src/features/account/live/SchoolPage.tsx, TeacherPage.tsx). Progi zawsze w mg/dL, na ekranie w jednostce osoby.
 */

export const SCHOOL_LOWS = [60, 65, 70, 75, 80, 90, 100];
export const SCHOOL_HIGHS = [180, 200, 220, 250, 270, 300, 350];
export const SCHOOL_LIMITS = { childName: 60, className: 40, condition: 120, lowText: 400, highText: 400, glucagon: 120, contacts: 4, contactName: 40, phone: 30 } as const;

/** wybory progu z bieżącą wartością (ustawiona w panelu inna liczba zostaje do wyboru) */
export const thresholdChoices = (base: number[], current: number): number[] => [...new Set([...base, current])].sort((a, b) => a - b);

/** to, co dostaje serwer: puste wiersze telefonów pominięte (serwer przycina teksty) */
export const schoolPayload = (f: SchoolCardInput): SchoolCardInput => ({
  ...f,
  contacts: f.contacts.filter((c) => c.name.trim() || c.phone.trim()).map((c) => ({ name: c.name.trim(), phone: c.phone.trim() })),
});

export const schoolLinkExpired = (link: NonNullable<SchoolCardDto['link']>, now: number): boolean => Date.parse(link.expiresAt) <= now;

/** jeden stan widoku nauczycielki w podglądzie */
export interface TeacherPreview {
  status: 'ok' | 'low';
  childName: string;
  className: string;
  units: 'mg/dl' | 'mmol';
  showValue: boolean;
  /** mg/dL; null, gdy nauczycielka nie widzi liczby */
  value: number | null;
  direction: 'Flat' | 'FortyFiveDown';
  at: number;
  instruction: string;
  glucagon: string;
}

/** podgląd jak w panelu: „w porządku” z przykładową wartością i – gdy rodzic napisał instrukcję – „niski” z tą instrukcją */
export function teacherPreview(card: SchoolCardInput, units: 'mg/dl' | 'mmol', now: number): { ok: TeacherPreview; low: TeacherPreview | null } {
  const shown = card.showValue;
  const ok: TeacherPreview = {
    status: 'ok', childName: card.childName, className: card.className, units, showValue: shown, value: shown ? 128 : null, direction: 'Flat', at: now - 3 * 60_000, instruction: '', glucagon: card.glucagon,
  };
  const low: TeacherPreview | null = card.lowText.trim() ? { ...ok, status: 'low', value: shown ? card.lowThreshold - 8 : null, direction: 'FortyFiveDown', instruction: card.lowText } : null;
  return { ok, low };
}
