/* Copy of the recipient's link pages (/alerts/confirm and /alerts/unsubscribe, links from the e-mails, AUD-006). `en` and `de` are typed after `pl`. */

type Mode = 'confirm' | 'unsubscribe';

const pl = {
  h: 'Powiadomienia GlucareHub',
  working: 'Zapisuję…',
  ask: {
    confirm: 'Ktoś dodał ten adres jako odbiorcę powiadomień GlucareHub. Potwierdź tylko wtedy, gdy to Twój adres i chcesz je dostawać.',
    unsubscribe: 'Nie chcesz dostawać tych powiadomień? Po wypisaniu nie wyślemy ich już na ten adres.',
  } satisfies Record<Mode, string>,
  button: { confirm: 'Potwierdzam – to mój adres', unsubscribe: 'Wypisz mnie' } satisfies Record<Mode, string>,
  done: {
    confirm: 'Dziękujemy – adres potwierdzony. Od teraz będą tu przychodzić powiadomienia.',
    unsubscribe: 'Wypisano. Nie wyślemy już powiadomień na ten adres.',
  } satisfies Record<Mode, string>,
  doneHint: {
    confirm: 'Z każdego powiadomienia możesz się wypisać linkiem na jego końcu.',
    unsubscribe: 'Jeśli to pomyłka, poproś osobę, która Cię dodała, o nowe zaproszenie.',
  } satisfies Record<Mode, string>,
  noSave: 'Samo otwarcie tej strony niczego nie zapisuje.',
  used: 'Ten link został już użyty – adres jest potwierdzony.',
  expired: 'Ten link wygasł. Poproś osobę, która Cię dodała, o nowy.',
  dead: 'Ten link jest nieprawidłowy.',
  note: 'To dodatkowe powiadomienia – nie zastępują alarmów aplikacji CGM.',
};
type AlertChannelText = typeof pl;

const en: AlertChannelText = {
  h: 'GlucareHub notifications',
  working: 'Saving…',
  ask: {
    confirm: 'Someone added this address as a recipient of GlucareHub notifications. Confirm only if this is your address and you want to get them.',
    unsubscribe: 'Do not want these notifications? After you unsubscribe we will not send them to this address any more.',
  },
  button: { confirm: 'I confirm – this is my address', unsubscribe: 'Unsubscribe me' },
  done: {
    confirm: 'Thank you – the address is confirmed. Notifications will come here from now on.',
    unsubscribe: 'Unsubscribed. We will not send notifications to this address any more.',
  },
  doneHint: {
    confirm: 'You can unsubscribe from every notification with the link at its end.',
    unsubscribe: 'If this was a mistake, ask the person who added you for a new invitation.',
  },
  noSave: 'Just opening this page saves nothing.',
  used: 'This link was already used – the address is confirmed.',
  expired: 'This link has expired. Ask the person who added you for a new one.',
  dead: 'This link is invalid.',
  note: 'These are extra notifications – they do not replace the CGM app alarms.',
};

const de: AlertChannelText = {
  h: 'GlucareHub-Benachrichtigungen',
  working: 'Wird gespeichert…',
  ask: {
    confirm: 'Jemand hat diese Adresse als Empfänger von GlucareHub-Benachrichtigungen hinzugefügt. Bestätige nur, wenn das deine Adresse ist und du sie erhalten möchtest.',
    unsubscribe: 'Du möchtest diese Benachrichtigungen nicht? Nach der Abmeldung senden wir sie nicht mehr an diese Adresse.',
  },
  button: { confirm: 'Ich bestätige – das ist meine Adresse', unsubscribe: 'Mich abmelden' },
  done: {
    confirm: 'Danke – die Adresse ist bestätigt. Ab jetzt kommen die Benachrichtigungen hierher.',
    unsubscribe: 'Abgemeldet. Wir senden keine Benachrichtigungen mehr an diese Adresse.',
  },
  doneHint: {
    confirm: 'Von jeder Benachrichtigung kannst du dich mit dem Link am Ende abmelden.',
    unsubscribe: 'War das ein Versehen, bitte die Person, die dich hinzugefügt hat, um eine neue Einladung.',
  },
  noSave: 'Das Öffnen dieser Seite allein speichert nichts.',
  used: 'Dieser Link wurde schon benutzt – die Adresse ist bestätigt.',
  expired: 'Dieser Link ist abgelaufen. Bitte die Person, die dich hinzugefügt hat, um einen neuen.',
  dead: 'Dieser Link ist ungültig.',
  note: 'Das sind zusätzliche Benachrichtigungen – sie ersetzen nicht die Alarme der CGM-App.',
};

const ALL: Record<string, AlertChannelText> = { pl, en, de };
export function alertChannelText(lang: string): AlertChannelText {
  return ALL[lang.slice(0, 2)] ?? en;
}
export type { AlertChannelText, Mode };
