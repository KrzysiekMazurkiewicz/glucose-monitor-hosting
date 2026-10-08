/* Copy of the alarm-link page (/alerts/act, link from the alarm e-mail). `en` and `de` are typed after `pl`. */

type Act = 'ack' | 'snooze' | 'undo';

const pl = {
  h: 'Alarm GlucareHub',
  working: 'Zapisuję…',
  ask: {
    ack: 'Potwierdź, że zajmujesz się tym alarmem. Reszta rodziny zobaczy, że działasz, a ponowienia ucichną na 30–60 min (zależnie od alarmu). Jeśli problem trwa dłużej, alarm wróci.',
    snooze: 'Potwierdź drzemkę: ponowienia tego alarmu ucichną na chwilę.',
    undo: 'Potwierdź cofnięcie: alarm znów będzie się powtarzał, jakby nikt się nim nie zajął.',
  } satisfies Record<Act, string>,
  confirm: { ack: 'Potwierdź: zajmuję się', snooze: 'Potwierdź: drzemka', undo: 'Potwierdź: cofnij' } satisfies Record<Act, string>,
  noSave: 'Samo otwarcie tej strony niczego nie zapisuje.',
  undo: 'Cofnij',
  ack: 'Zajmuję się',
  panel: 'Otwórz panel',
  dead: 'Ten link wygasł albo jest nieprawidłowy. Otwórz panel, żeby zobaczyć alarm.',
  overHint: 'Jeśli trwa nowy alarm, potwierdź go z jego własnej wiadomości.',
  note: 'To dodatkowe powiadomienie – alarmy aplikacji CGM zostaw włączone.',
};
type AlertActText = typeof pl;

const en: AlertActText = {
  h: 'GlucareHub alarm',
  working: 'Saving…',
  ask: {
    ack: 'Confirm that you are taking care of this alarm. The rest of the family will see you are on it, and the repeats pause for 30–60 min (depending on the alarm). If the problem lasts longer, the alarm comes back.',
    snooze: 'Confirm the snooze: the repeats of this alarm go quiet for a while.',
    undo: 'Confirm the undo: the alarm will repeat again, as if nobody had taken care of it.',
  },
  confirm: { ack: 'Confirm: I’m on it', snooze: 'Confirm: snooze', undo: 'Confirm: undo' },
  noSave: 'Just opening this page saves nothing.',
  undo: 'Undo',
  ack: 'On it',
  panel: 'Open the panel',
  dead: 'This link has expired or is invalid. Open the panel to see the alarm.',
  overHint: 'If a new alarm is on, confirm it from its own message.',
  note: 'This is an extra notification – keep your CGM app alarms on.',
};

const de: AlertActText = {
  h: 'GlucareHub-Alarm',
  working: 'Wird gespeichert…',
  ask: {
    ack: 'Bestätige, dass du dich um diesen Alarm kümmerst. Die übrige Familie sieht, dass du dran bist, und die Wiederholungen pausieren 30–60 Min. (je nach Alarm). Dauert das Problem länger, kommt der Alarm wieder.',
    snooze: 'Schlummern bestätigen: Die Wiederholungen dieses Alarms pausieren kurz.',
    undo: 'Rücknahme bestätigen: Der Alarm wiederholt sich wieder, als hätte sich niemand darum gekümmert.',
  },
  confirm: { ack: 'Bestätigen: Ich kümmere mich', snooze: 'Bestätigen: Schlummern', undo: 'Bestätigen: Zurücknehmen' },
  noSave: 'Das Öffnen dieser Seite allein speichert nichts.',
  undo: 'Zurücknehmen',
  ack: 'Ich kümmere mich',
  panel: 'Panel öffnen',
  dead: 'Dieser Link ist abgelaufen oder ungültig. Öffne das Panel, um den Alarm zu sehen.',
  overHint: 'Läuft ein neuer Alarm, bestätige ihn in seiner eigenen Nachricht.',
  note: 'Das ist eine zusätzliche Benachrichtigung – lass die Alarme deiner CGM-App eingeschaltet.',
};

const ALL: Record<string, AlertActText> = { pl, en, de };
export function alertActText(lang: string): AlertActText {
  return ALL[lang.slice(0, 2)] ?? en;
}
export type { Act, AlertActText };
