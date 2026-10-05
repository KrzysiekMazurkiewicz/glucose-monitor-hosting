/*
 * The few strings of "Pierwsze kroki" that the account menu needs (the pill and the way back to a hidden list). They live apart from
 * firstStepsText.ts on purpose: the menu is part of the main bundle, the list page and its dialogs are loaded only when opened.
 */

const pl = { navDone: 'Gotowe', showLink: 'Pokaż pierwsze kroki', shownToast: 'Lista wróciła do menu.' };
type FirstStepsNavText = typeof pl;
const en: FirstStepsNavText = { navDone: 'Done', showLink: 'Show first steps', shownToast: 'The list is back in the menu.' };
const de: FirstStepsNavText = { navDone: 'Erledigt', showLink: 'Erste Schritte anzeigen', shownToast: 'Die Liste ist wieder im Menü.' };

const ALL: Record<string, FirstStepsNavText> = { pl, en, de };

export function firstStepsNavText(lang: string): FirstStepsNavText {
  return ALL[lang.slice(0, 2)] ?? en;
}
