import { DEFAULT_BRAND } from '../config.js';
import { alertLang, alertLocaleTag, type AlertLang } from '../i18n/alert-lang.js';
import type { OutgoingEmail } from '../ports.js';

/**
 * Treść maili transakcyjnych (PL/EN wg `payload.locale`; maile alarmów i odbiorców także DE – i18n/alert-lang.ts, reszta po niemiecku na razie
 * po angielsku). Czysta funkcja: szablon + payload -> temat, tekst, HTML.
 * Wszystkie wartości z payloadu są escapowane w HTML; linki muszą być http(s). Brak danych osobowych poza tym, co jest w payloadzie.
 */
/** `headers` – dodatkowe nagłówki wiadomości (List-Unsubscribe maila alarmu, AUD-006) */
export interface RenderedMail { subject: string; text: string; html: string; headers?: Record<string, string> }

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const safeUrl = (v: unknown): string => {
  const s = str(v);
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : '';
};
function fmtDate(v: unknown, loc: AlertLang): string {
  const d = new Date(str(v));
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(alertLocaleTag(loc), { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}
/** chwila dla operatora: `2026-01-15 10:01 UTC` (pusto przy złej dacie) */
function fmtUtc(v: unknown): string {
  const d = new Date(str(v));
  return Number.isNaN(d.getTime()) ? '' : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

interface Body {
  subject: string; lines: string[]; link?: { url: string; label: string }; /** drugi link (np. „Zajmuję się” w alarmie) */ link2?: { url: string; label: string };
  /** wypis (mail alarmu): mały link na końcu */ unsubscribe?: { url: string; label: string }; headers?: Record<string, string>;
}
type Builder = (p: Record<string, unknown>, loc: AlertLang, brand: string) => Body;
/** niemiecki tylko tam, gdzie jest (maile alarmów i odbiorców); bez niego – angielski, jak dotąd */
const t = (loc: AlertLang, pl: string, en: string, de?: string) => (loc === 'pl' ? pl : loc === 'de' && de !== undefined ? de : en);

/** linie maila `ops_attention_digest` per źródło „Wymaga uwagi” (klucze z services/admin-attention.ts); `{n}` to liczba otwartych spraw */
const DIGEST_LINES: Record<string, [pl: string, en: string]> = {
  manualReview: ['Zdarzenia płatności czekające na decyzję (do zatwierdzenia lub odrzucenia): {n}', 'Payment events waiting for your decision (to approve or reject): {n}'],
  failedWebhooks: ['Zdarzenia płatności zakończone błędem (do ponowienia): {n}', 'Payment events that ended with an error (to retry): {n}'],
  failedProvisioning: ['Klienci, którym nie udało się utworzyć usługi (po wpłacie albo na okres próbny): {n}', 'Customers whose service could not be created (after a payment or for a trial): {n}'],
  failedCancellations: ['Anulowania u operatora płatności, które się nie udały (klient może być dalej obciążany): {n}', 'Cancellations at the payment provider that failed (the customer may still be charged): {n}'],
  reconcileFailed: ['Osoby bez działającego Nightscouta mimo kilku prób odtworzenia kontenera (ich alarmy mogą nie działać): {n}', 'People without a working Nightscout despite several attempts to restore the container (their alarms may not work): {n}'],
};

const TEMPLATES: Record<string, Builder> = {
  // AUD-001: tylko link i kod (bez danych osoby i glikemii); konto bez potwierdzenia nie płaci i nie dostaje alarmów
  email_verification: (p, l, brand) => {
    const code = /^\d{6}$/.test(str(p.code)) ? str(p.code) : '';
    return {
      subject: t(l, `Potwierdź adres e-mail w ${brand}`, `Confirm your e-mail address for ${brand}`),
      lines: [t(l, `Kliknij, aby potwierdzić adres i dokończyć zamówienie. Link jest ważny ${str(p.expiresInHours) || '48'} h i działa jednorazowo.`, `Click to confirm your address and finish your order. The link is valid for ${str(p.expiresInHours) || '48'} hours and works once.`),
        ...(code ? [t(l, `Zamówienie masz otwarte na innym urządzeniu? Wpisz tam kod ${code} (ważny ${str(p.codeExpiresInMinutes) || '15'} min).`, `Is your order open on another device? Enter the code ${code} there (valid for ${str(p.codeExpiresInMinutes) || '15'} minutes).`)] : []),
        t(l, `Jeśli nie zakładasz konta w ${brand}, zignoruj tę wiadomość – bez potwierdzenia nic się nie stanie.`, `If you are not creating a ${brand} account, ignore this message – nothing happens without the confirmation.`)],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Potwierdź adres', 'Confirm address') } : undefined,
    };
  },
  // AUD-001 / OWASP ASVS 5.0 6.3.7: powiadomienie o ustawieniu albo zmianie hasła (bez danych; link tylko do ekranu logowania)
  password_changed: (p, l, brand) => ({
    subject: t(l, `Hasło do konta ${brand} zostało zmienione`, `Your ${brand} password was changed`),
    lines: [t(l, `Właśnie ustawiono nowe hasło do Twojego konta ${brand}. Inne zalogowane urządzenia zostały wylogowane.`, `A new password was just set for your ${brand} account. Other signed-in devices were signed out.`),
      t(l, 'Jeśli to nie Ty, zaloguj się linkiem z maila (bez hasła) i od razu ustaw nowe hasło.', 'If this was not you, sign in with an e-mail link (no password needed) and set a new password right away.')],
    link: safeUrl(p.loginUrl) ? { url: safeUrl(p.loginUrl), label: t(l, 'Zaloguj się', 'Sign in') } : undefined,
  }),
  // AUD-006: prośba o potwierdzenie adresu odbiorcy alarmów – tylko link; bez imienia osoby, glikemii i adresu konta, które dodało ten adres
  alert_channel_verification: (p, l, brand) => ({
    subject: t(l, `Potwierdź adres, aby dostawać powiadomienia ${brand}`, `Confirm your address to get ${brand} notifications`, `Bestätige deine Adresse, um ${brand}-Benachrichtigungen zu bekommen`),
    lines: [t(l, `Ktoś dodał ten adres jako odbiorcę powiadomień w ${brand}. Kliknij i potwierdź na stronie, która się otworzy, że to Twój adres i chcesz je dostawać. Link jest ważny ${str(p.expiresInDays) || '7'} dni i działa jednorazowo.`, `Someone added this address as a recipient of ${brand} notifications. Click and confirm on the page that opens that this is your address and you want them. The link is valid for ${str(p.expiresInDays) || '7'} days and works once.`,
      `Jemand hat diese Adresse als Empfänger von ${brand}-Benachrichtigungen eingetragen. Klicke und bestätige auf der Seite, die sich öffnet, dass das deine Adresse ist und du sie bekommen möchtest. Der Link gilt ${str(p.expiresInDays) || '7'} Tage und funktioniert einmal.`),
      t(l, 'Jeśli nie wiesz, o co chodzi, zignoruj tę wiadomość – bez potwierdzenia nie wyślemy na ten adres żadnego powiadomienia.', 'If you do not know what this is about, ignore this message – without the confirmation we will not send any notification to this address.',
        'Wenn du nicht weißt, worum es geht, ignoriere diese Nachricht – ohne Bestätigung schicken wir an diese Adresse keine Benachrichtigung.')],
    link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Potwierdź adres', 'Confirm address', 'Adresse bestätigen') } : undefined,
  }),
  // AUD-078: trzecia blokada PIN-u linku z Udostępniania wyłącza link do decyzji właściciela konta; bez etykiety linku, osoby i odczytów (sam fakt i odnośnik do panelu)
  share_pin_blocked: (p, l, brand) => ({
    subject: t(l, `${brand}: link do udostępniania zablokowany po błędnych PIN-ach`, `${brand}: a sharing link was blocked after wrong PINs`),
    lines: [t(l, 'Ktoś wpisał zły PIN do jednego z Twoich linków z Udostępniania wiele razy z rzędu, więc link został zablokowany. Dopóki go nie odblokujesz, nikt nie zobaczy przez niego żadnych danych.', 'Someone entered a wrong PIN many times in a row for one of your links in Sharing, so the link was blocked. Until you unlock it, nobody can see anything through it.'),
      t(l, 'Jeśli to Ty albo osoba, której przekazano link i PIN, odblokuj link w panelu. Jeśli nie rozpoznajesz tych prób, odwołaj link i utwórz nowy z nowym PIN-em.', 'If it was you or the person you gave the link and PIN to, unlock the link in the panel. If you do not recognise these attempts, revoke the link and create a new one with a new PIN.')],
    link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Otwórz Udostępnianie', 'Open Sharing') } : undefined,
  }),
  // plan-mobile.md B8: nowy telefon opiekuna połączony kodem od właściciela – kto (imię odbiorcy z listy rodziny) i jaki telefon; bez cukru i bez danych osoby.
  // Jedyna obrona przed kodem, który trafił w złe ręce, więc zawsze z drogą do odłączenia
  app_phone_paired: (p, l, brand) => {
    const who = str(p.recipient).slice(0, 60);
    const phone = str(p.phone).slice(0, 80);
    return {
      subject: t(l, `${brand}: nowy telefon opiekuna dostaje alarmy`, `${brand}: a new caregiver phone gets alarms`),
      lines: [
        t(l, `Telefon${phone ? ` „${phone}”` : ''} połączył się z Twoją rodziną kodem, który utworzono w ${brand}${who ? ` dla: ${who}` : ''}. Widzi cukier i alarmy osób z konta, a po włączeniu alarmów w aplikacji dzwoni przy alarmach.`,
          `A phone${phone ? ` “${phone}”` : ''} joined your family with a code created in ${brand}${who ? ` for: ${who}` : ''}. It sees the glucose and alarms of the people on your account and, once alarms are on in the app, rings for alarms.`),
        t(l, 'Jeśli nie dawałeś nikomu kodu, odłącz ten telefon w panelu (Powiadomienia › Telefony z aplikacją).', 'If you did not give anyone a code, disconnect this phone in the panel (Notifications › Phones with the app).'),
      ],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Otwórz Powiadomienia', 'Open Notifications') } : undefined,
    };
  },
  app_phone_expiring: (p, l, brand) => {
    const who = str(p.recipient).slice(0, 60);
    const phone = str(p.phone).slice(0, 80);
    const until = fmtDate(p.until, l);
    return {
      subject: t(l, `${brand}: telefon${phone ? ` „${phone}”` : ''} wkrótce przestanie dostawać alarmy`, `${brand}: phone${phone ? ` “${phone}”` : ''} will soon stop getting alarms`),
      lines: [
        t(l, `Telefon${phone ? ` „${phone}”` : ''}${who ? ` (${who})` : ''} od dawna nie łączy się z ${brand}: nie odebrał żadnego alarmu ani podglądu cukru i nikt nie otwierał na nim aplikacji. ${until ? `Od ${until}` : 'Wkrótce'} przestanie dostawać alarmy.`,
          `The phone${phone ? ` “${phone}”` : ''}${who ? ` (${who})` : ''} has not connected to ${brand} for a long time: it received no alarm or glucose update and nobody opened the app on it. ${until ? `From ${until}` : 'Soon'} it will stop getting alarms.`),
        t(l, `Wystarczy otworzyć na nim aplikację ${brand}, gdy ma internet – wtedy dalej będzie dzwonić. Jeśli tego telefonu już nie używacie, odłącz go w panelu (Powiadomienia › Telefony z aplikacją).`,
          `Just open the ${brand} app on it while it has internet – then it keeps ringing. If you no longer use this phone, disconnect it in the panel (Notifications › Phones with the app).`),
      ],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Otwórz Powiadomienia', 'Open Notifications') } : undefined,
    };
  },
  magic_link: (p, l, brand) => ({
    subject: t(l, `Twój link do logowania w ${brand}`, `Your ${brand} sign-in link`),
    lines: [t(l, `Kliknij, aby się zalogować. Link jest ważny ${str(p.expiresInMinutes) || '15'} min i działa jednorazowo.`, `Click to sign in. The link is valid for ${str(p.expiresInMinutes) || '15'} minutes and works once.`),
      t(l, 'Jeśli to nie Ty, zignoruj tę wiadomość.', 'If this was not you, ignore this message.')],
    link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Zaloguj się', 'Sign in') } : undefined,
  }),
  instance_ready: (p, l) => ({
    subject: t(l, 'Twój Nightscout jest gotowy', 'Your Nightscout is ready'),
    lines: [t(l, 'Twoja instancja Nightscout została uruchomiona.', 'Your Nightscout instance is up and running.')],
    link: safeUrl(p.url) ? { url: safeUrl(p.url), label: safeUrl(p.url) } : undefined,
  }),
  domain_moved: (p, l) => {
    const until = fmtDate(p.legacyUntil, l);
    const old = str(p.legacyHost);
    return {
      subject: t(l, 'Nowy adres Twojego Nightscouta', 'New address of your Nightscout'),
      lines: [
        t(l, 'Adres Twojego Nightscouta się zmienił. Od teraz używaj nowego adresu.', 'The address of your Nightscout has changed. Use the new address from now on.'),
        old && until
          ? t(l, `Poprzedni adres ${old} działa do ${until}. Telefony (xDrip+, AAPS, Loop), które mają stary adres, nadal wysyłają dane.`, `The previous address ${old} keeps working until ${until}. Phones (xDrip+, AAPS, Loop) that still have the old address keep uploading.`)
          : t(l, 'Poprzedni adres działa jeszcze przez okres przejściowy.', 'The previous address keeps working through the transition.'),
      ],
      link: safeUrl(p.url) ? { url: safeUrl(p.url), label: safeUrl(p.url) } : undefined,
    };
  },
  provisioning_failed: (_p, l) => ({
    subject: t(l, 'Nie udało się uruchomić Twojego Nightscouta', 'We could not start your Nightscout'),
    lines: [t(l, 'Podczas zakładania instancji wystąpił błąd. Nic nie zostało naliczone ponad to, co już zapłacono; skontaktujemy się z Tobą lub spróbujemy ponownie.', 'An error occurred while creating your instance. We will contact you or retry shortly.')],
  }),
  waitlisted_paid: (_p, l) => ({
    subject: t(l, 'Jesteś na liście oczekujących', 'You are on the waiting list'),
    lines: [t(l, 'Aktualnie nie mamy wolnych miejsc. Uruchomimy Twoją instancję, gdy tylko się zwolni, i powiadomimy Cię mailem.', 'We currently have no free slots. We will start your instance as soon as one frees up and let you know by email.')],
  }),
  payment_received: (p, l) => ({
    subject: t(l, 'Płatność otrzymana', 'Payment received'),
    lines: [t(l, `Dziękujemy za płatność.${fmtDate(p.periodEnd, l) ? ` Usługa jest opłacona do ${fmtDate(p.periodEnd, l)}.` : ''}`, `Thank you for your payment.${fmtDate(p.periodEnd, l) ? ` Your service is paid until ${fmtDate(p.periodEnd, l)}.` : ''}`)],
  }),
  payment_failed: (p, l) => p.freePlan ? ({
    // free plan reaching the end of its period goes past_due like an unpaid renewal – but nothing was charged
    subject: t(l, 'Bezpłatny okres testowy się zakończył', 'Your free trial has ended'),
    lines: [t(l, `Bezpłatny okres testowy Twojego Nightscouta się zakończył.${fmtDate(p.graceUntil, l) ? ` Instancja działa jeszcze do ${fmtDate(p.graceUntil, l)}, potem zostanie zawieszona.` : ' Instancja wkrótce zostanie zawieszona.'} Dane zachowamy jeszcze przez pewien czas – o terminie usunięcia napiszemy osobno.`, `The free trial of your Nightscout has ended.${fmtDate(p.graceUntil, l) ? ` The instance keeps running until ${fmtDate(p.graceUntil, l)}, then it will be suspended.` : ' The instance will be suspended soon.'} We keep your data for a while longer and will email you before it is deleted.`)],
  }) : ({
    subject: t(l, 'Płatność nie powiodła się', 'Payment failed'),
    lines: [t(l, `Nie udało się pobrać płatności.${fmtDate(p.graceUntil, l) ? ` Masz czas na jej uregulowanie do ${fmtDate(p.graceUntil, l)}, potem usługa zostanie zawieszona.` : ''}`, `We could not collect your payment.${fmtDate(p.graceUntil, l) ? ` You have until ${fmtDate(p.graceUntil, l)} to settle it, after which the service will be suspended.` : ''}`)],
  }),
  renewal_reminder: (p, l) => p.freePlan ? ({
    // a free plan cannot be renewed (409 free_plan): inform, do not ask to renew
    subject: t(l, 'Bezpłatny okres testowy wkrótce się kończy', 'Your free trial ends soon'),
    lines: [t(l, `Bezpłatny okres testowy Twojego Nightscouta kończy się ${fmtDate(p.periodEnd, l) ? `dnia ${fmtDate(p.periodEnd, l)}` : `za ${str(p.daysBefore)} dni`}. Potem instancja zostanie zawieszona, a dane zachowamy jeszcze przez pewien czas.`, `The free trial of your Nightscout ends ${fmtDate(p.periodEnd, l) ? `on ${fmtDate(p.periodEnd, l)}` : `in ${str(p.daysBefore)} days`}. After that the instance will be suspended; we keep your data for a while longer.`)],
  }) : ({
    subject: t(l, 'Przypomnienie o odnowieniu usługi', 'Renewal reminder'),
    lines: [t(l, `Twoja usługa wygasa ${fmtDate(p.periodEnd, l) ? `dnia ${fmtDate(p.periodEnd, l)}` : `za ${str(p.daysBefore)} dni`}. Odnów ją, aby uniknąć zawieszenia.`, `Your service expires ${fmtDate(p.periodEnd, l) ? `on ${fmtDate(p.periodEnd, l)}` : `in ${str(p.daysBefore)} days`}. Renew it to avoid suspension.`)],
  }),
  suspended: (p, l) => ({
    subject: t(l, 'Usługa zawieszona', 'Service suspended'),
    lines: [t(l, `Twoja instancja została zawieszona. Dane zachowamy do ${fmtDate(p.dataRetainedUntil, l) || 'końca okresu przechowywania'}.`, `Your instance has been suspended. We keep your data until ${fmtDate(p.dataRetainedUntil, l) || 'the end of the retention period'}.`)],
  }),
  service_restored: (_p, l) => ({
    subject: t(l, 'Usługa przywrócona', 'Service restored'),
    lines: [t(l, 'Twoja instancja działa ponownie.', 'Your instance is running again.')],
  }),
  deletion_warning: (p, l) => ({
    subject: t(l, 'Ostrzeżenie: dane zostaną usunięte', 'Warning: your data will be deleted'),
    lines: [p.freePlan
      ? t(l, `Twoje dane z bezpłatnego okresu testowego zostaną trwale usunięte ${fmtDate(p.deleteAfter, l) ? `po ${fmtDate(p.deleteAfter, l)}` : 'wkrótce'}. Później nie będzie można ich odzyskać.`, `Your data from the free trial will be permanently deleted ${fmtDate(p.deleteAfter, l) ? `after ${fmtDate(p.deleteAfter, l)}` : 'soon'}. After that it cannot be recovered.`)
      : t(l, `Twoje dane zostaną trwale usunięte ${fmtDate(p.deleteAfter, l) ? `po ${fmtDate(p.deleteAfter, l)}` : 'wkrótce'}, jeśli nie odnowisz usługi.`, `Your data will be permanently deleted ${fmtDate(p.deleteAfter, l) ? `after ${fmtDate(p.deleteAfter, l)}` : 'soon'} unless you renew.`)],
  }),
  aaps_build_done: (p, l) => ({
    subject: t(l, 'Twoja aplikacja AAPS jest gotowa', 'Your AAPS app is ready'),
    lines: [t(l, `Zbudowaliśmy aplikację AAPS${str(p.version) ? ` ${str(p.version)}` : ''}. Pobierz ją w panelu (link do pobrania jest jednorazowy i nie ma go w tym mailu). Plik zostanie usunięty po ${str(p.fileDays) || '30'} dniach.`, `We built your AAPS app${str(p.version) ? ` ${str(p.version)}` : ''}. Download it in the panel (the download link is single-use and is not part of this email). The file is deleted after ${str(p.fileDays) || '30'} days.`)],
    link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Otwórz panel', 'Open the panel') } : undefined,
  }),
  aaps_build_failed: (p, l) => ({
    subject: t(l, 'Nie udało się zbudować aplikacji AAPS', 'The AAPS build failed'),
    lines: [t(l, `Budowanie aplikacji AAPS${str(p.version) ? ` ${str(p.version)}` : ''} nie powiodło się${str(p.ref) ? ` (kod: ${str(p.ref)})` : ''}. To błąd po naszej stronie – nie wlicza się do dziennego limitu. Spróbuj ponownie w panelu.`, `Building AAPS${str(p.version) ? ` ${str(p.version)}` : ''} failed${str(p.ref) ? ` (reference: ${str(p.ref)})` : ''}. This is on our side and does not count toward your daily limit. Please try again in the panel.`)],
    link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Otwórz panel', 'Open the panel') } : undefined,
  }),
  admin_access_granted: (p, l, brand) => ({
    subject: t(l, `Przyznano Ci dostęp w ${brand}`, `You have been granted access on ${brand}`),
    lines: [p.until
      ? t(l, `Przyznano Ci plan ${str(p.plan) || 'hosting'} do ${fmtDate(p.until, l) || 'wskazanej daty'}. Płatność nie jest wymagana.`, `You have been granted the ${str(p.plan) || 'hosting'} plan until ${fmtDate(p.until, l) || 'the given date'}. No payment is required.`)
      : t(l, `Przyznano Ci plan ${str(p.plan) || 'hosting'} bez daty końca. Płatność nie jest wymagana.`, `You have been granted the ${str(p.plan) || 'hosting'} plan with no end date. No payment is required.`)],
    link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Otwórz panel', 'Open the panel') } : undefined,
  }),
  admin_access_ending: (p, l, brand) => ({
    subject: t(l, `Dostęp w ${brand} kończy się ${fmtDate(p.until, l) || 'wkrótce'}`, `Your access on ${brand} ends on ${fmtDate(p.until, l) || 'soon'}`),
    lines: [
      t(l, `Dostęp do planu ${str(p.plan) || 'hosting'}, który przyznaliśmy Ci bez płatności, kończy się ${fmtDate(p.until, l) || 'wkrótce'}. Wybierz plan i zapłać przed tą datą, żeby instancja działała bez przerwy.`,
        `The ${str(p.plan) || 'hosting'} access we granted you without payment ends on ${fmtDate(p.until, l) || 'soon'}. Choose a plan and pay before then so your instance keeps running without a break.`),
      t(l, 'Jeśli tego nie zrobisz, po tej dacie zacznie się zwykła karencja, a potem instancja zostanie zawieszona (dane zostają).',
        'If you do not, a normal grace period starts after that date and then the instance is suspended (your data is kept).'),
    ],
    link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Wybierz plan', 'Choose a plan') } : undefined,
  }),
  gdpr_deletion_scheduled: (p, l) => ({
    subject: t(l, 'Usunięcie konta zaplanowane', 'Account deletion scheduled'),
    lines: [t(l, `Zgodnie z Twoim żądaniem konto i dane zostaną usunięte ${fmtDate(p.deleteAfter, l) ? `po ${fmtDate(p.deleteAfter, l)}` : 'w ciągu 72 godzin'}.`, `As requested, your account and data will be deleted ${fmtDate(p.deleteAfter, l) ? `after ${fmtDate(p.deleteAfter, l)}` : 'within 72 hours'}.`)],
  }),
  data_source_error: (p, l) => {
    const who = str(p.person) || 'Nightscout';
    const src = p.source === 'dexcomshare' ? 'Dexcom Share' : 'LibreLinkUp';
    const why: Record<string, [string, string]> = {
      terms: [`${src} wymaga zaakceptowania nowego regulaminu. Otwórz aplikację na telefonie, zaakceptuj go i kliknij „Sprawdź ponownie” w panelu.`, `${src} needs the new terms of use to be accepted. Open the app on the phone, accept them and click “Check again” in the panel.`],
      privacy_policy: [`${src} wymaga zaakceptowania nowej polityki prywatności w aplikacji na telefonie.`, `${src} needs the new privacy policy to be accepted in the app on the phone.`],
      verify_email: [`Adres e-mail konta ${src} nie jest potwierdzony.`, `The e-mail address of the ${src} account is not verified.`],
      bad_credentials: [`${src} nie przyjmuje zapisanego hasła – pewnie zostało zmienione. Wpisz nowe w panelu.`, `${src} no longer accepts the saved password – it was probably changed. Enter the new one in the panel.`],
      wrong_region: [`Konto ${src} należy do innego regionu. Zmień region w panelu.`, `The ${src} account belongs to another region. Change the region in the panel.`],
      no_connection: [`Nikt nie udostępnia odczytów temu kontu ${src}. Zaproś je w aplikacji osoby z sensorem.`, `Nobody shares readings with this ${src} account. Invite it from the app of the person wearing the sensor.`],
      locked: [`Konto ${src} jest chwilowo zablokowane po zbyt wielu próbach.`, `The ${src} account is temporarily locked after too many attempts.`],
    };
    const [pl, en] = why[str(p.error)] ?? [`${src} przestał przekazywać dane.`, `${src} stopped passing on data.`];
    return {
      subject: t(l, `${who}: odczyty przestały płynąć`, `${who}: readings stopped coming in`),
      lines: [t(l, `Nightscout osoby ${who} od ponad 20 minut nie dostał nowych odczytów z ${src}.`, `The Nightscout of ${who} has had no new readings from ${src} for over 20 minutes.`), t(l, pl, en)],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Otwórz Źródła danych', 'Open Data sources') } : undefined,
    };
  },
  glucose_alert: (p, l, brand) => ({
    subject: str(p.title) || t(l, `Powiadomienie ${brand}`, `${brand} notification`, `${brand}-Benachrichtigung`),
    lines: [str(p.title) || t(l, `Nowe powiadomienie – szczegóły w panelu ${brand}.`, `New notification – details in the ${brand} panel.`, `Neue Benachrichtigung – Details im ${brand}-Panel.`), str(p.detail),
      ...(safeUrl(p.ackUrl) ? [t(l, 'Zajmujesz się tym? Kliknij „Zajmuję się” i potwierdź na stronie, która się otworzy – reszta rodziny się dowie, a alarm przestanie się powtarzać.', 'Taking care of it? Click “On it” and confirm on the page that opens – the rest of the family will know and the alarm stops repeating.',
        'Kümmerst du dich darum? Klicke auf „Ich kümmere mich“ und bestätige auf der Seite, die sich öffnet – die restliche Familie erfährt es, und der Alarm wiederholt sich nicht mehr.')] : []),
      t(l, 'To dodatkowe powiadomienie – alarmy aplikacji CGM zostaw włączone.', 'This is an extra notification – keep your CGM app alarms on.', 'Das ist eine zusätzliche Benachrichtigung – lass die Alarme deiner CGM-App eingeschaltet.')].filter(Boolean),
    link: safeUrl(p.ackUrl) ? { url: safeUrl(p.ackUrl), label: t(l, '✋ Zajmuję się', '✋ On it', '✋ Ich kümmere mich') } : safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Ustawienia powiadomień', 'Notification settings', 'Benachrichtigungseinstellungen') } : undefined,
    link2: safeUrl(p.ackUrl) && safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Ustawienia powiadomień', 'Notification settings', 'Benachrichtigungseinstellungen') } : undefined,
    // AUD-006: wypis odbiorcy (strona z jednym przyciskiem) i List-Unsubscribe – one-click (RFC 8058) dla odbiorcy, ustawienia powiadomień dla właściciela konta
    unsubscribe: safeUrl(p.unsubscribeUrl) ? { url: safeUrl(p.unsubscribeUrl), label: t(l, 'Nie chcesz tych powiadomień? Wypisz się', 'Do not want these notifications? Unsubscribe', 'Du möchtest diese Benachrichtigungen nicht? Abmelden') } : undefined,
    headers: safeUrl(p.listUnsubscribeUrl)
      ? { 'List-Unsubscribe': `<${safeUrl(p.listUnsubscribeUrl)}>`, ...(p.listUnsubscribeOneClick === true ? { 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : {}) }
      : undefined,
  }),
  // PR-12 (AUD-073): raz na miesiąc limitu, gdy właściciel konta nie ma Telegrama ani push (alerts.ts smsLimitNotice); bez danych osoby
  sms_limit_reached: (p, l, brand) => {
    const limit = str(p.limit);
    const until = fmtDate(p.resetsAt, l);
    return {
      subject: t(l, `${brand}: limit SMS na ten miesiąc wyczerpany`, `${brand}: this month's SMS limit is used up`, `${brand}: SMS-Limit für diesen Monat aufgebraucht`),
      lines: [
        ...(limit ? [t(l, `Limit planu: ${limit} SMS na miesiąc.`, `Plan limit: ${limit} SMS a month.`, `Limit des Tarifs: ${limit} SMS pro Monat.`)] : []),
        t(l, `${until ? `Do ${until}` : 'Do końca miesiąca'} alarmy nie idą SMS-em, tylko Telegramem, push i e-mailem; bardzo niski cukier nadal idzie SMS-em.`,
          `${until ? `Until ${until}` : 'Until the end of the month'} alarms do not go by SMS, only by Telegram, push and e-mail; very low glucose still goes by SMS.`,
          `${until ? `Bis ${until}` : 'Bis zum Monatsende'} gehen Alarme nicht per SMS, sondern nur per Telegram, Push und E-Mail; sehr niedriger Zucker geht weiter per SMS.`),
        t(l, 'Kto ma tylko SMS, nie dostanie pozostałych alarmów – dodaj mu w panelu Telegram albo powiadomienia push.', 'Anyone with SMS only will miss the other alarms – add Telegram or push notifications for them in the panel.',
          'Wer nur SMS hat, verpasst die übrigen Alarme – richte im Panel Telegram oder Push-Benachrichtigungen für diese Personen ein.'),
      ],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Ustawienia powiadomień', 'Notification settings', 'Benachrichtigungseinstellungen') } : undefined,
    };
  },
  supplies_low: (p, l, brand) => {
    const who = str(p.person) || 'Nightscout';
    const names: Record<string, [string, string]> = { sensor: ['Sensory', 'Sensors'], site: ['Wkłucia', 'Infusion sets'], reservoir: ['Zbiorniki na insulinę', 'Insulin reservoirs'] };
    const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]).filter((x) => x && names[str(x.item)]) : [];
    const lines = items.map((x) => {
      const [pl, en] = names[str(x.item)]!;
      const date = fmtDate(x.runsOutAt, l);
      return t(l, `${pl}: ${str(x.count)} szt.${date ? `, wystarczy mniej więcej do ${date}` : ''}.`, `${en}: ${str(x.count)} left${date ? `, enough until about ${date}` : ''}.`);
    });
    return {
      subject: t(l, `${who}: zapas sprzętu się kończy`, `${who}: supplies are running low`),
      lines: [t(l, `Według stanu w ${brand} zapas sprzętu osoby ${who} wkrótce się skończy – czas na receptę lub zamówienie.`, `According to ${brand}, the supplies of ${who} will run out soon – time for a prescription or an order.`), ...lines,
        t(l, 'Po dostawie dopisz ją w panelu – przypomnienie wróci przy następnym końcu zapasu.', 'After the delivery, add it in the panel – the reminder comes back before the next run-out.')],
      link: safeUrl(p.link) ? { url: safeUrl(p.link), label: t(l, 'Otwórz Sprzęt i zapasy', 'Open Devices & supplies') } : undefined,
    };
  },
  host_backup_alert: (p, l, brand) => {
    const lines: string[] = [];
    if (p.stale === true) lines.push(t(l, 'Kopia zapasowa hosta jest nieaktualna: od ponad 26 godzin nie ma świeżego zapisu potwierdzonego na celu albo manifest nie był odświeżany.', 'The host backup is stale: there has been no fresh copy confirmed on a target for over 26 hours, or the manifest has not been refreshed.'));
    if (p.restoreFailed === true) lines.push(t(l, 'Ostatni test odtworzenia nie powiódł się.', 'The latest restore test did not succeed.'));
    // Critical alert codes of the off-device copy and of an unreadable manifest (closed vocabulary: any other value, and anything but a code, is ignored).
    // `backup_stale` and `restore_drill_failed` are already covered by the two flags above.
    const offsiteLines: Record<string, [string, string]> = {
      no_offsite_26h: ['Od ponad 26 godzin nie ma udanej kopii poza urządzeniem.', 'There has been no successful off-device copy for over 26 hours.'],
      offsite_auth_expired: ['Logowanie do magazynu kopii poza urządzeniem wygasło albo zostało cofnięte. Jeśli projekt OAuth jest w trybie Testing, token wygasa co 7 dni: opublikuj aplikację („Publish app”), wykonaj nowe rclone authorize i podmień wiersz token =. Kroki są w panelu, w Kopiach zapasowych.', 'The login to the off-device storage has expired or was revoked. If the OAuth project is in Testing, the token expires every 7 days: publish the app (“Publish app”), run rclone authorize again and replace the token = line. The steps are in the panel, under Backups.'],
      offsite_quota: ['Magazyn kopii poza urządzeniem jest prawie pełny albo pełny.', 'The off-device storage is almost full or full.'],
      manifest_unreadable: ['Panel nie może odczytać manifestu kopii hosta (brak pliku, złe montowanie katalogu stanu, uprawnienia albo uszkodzony plik), więc nie wiadomo, czy kopie się wykonują. Sprawdź kontener kopii i montowanie jego katalogu stanu.', 'The panel cannot read the host backup manifest (missing file, wrong mount of the state directory, permissions or a broken file), so nobody knows whether backups run. Check the backup container and the mount of its state directory.'],
    };
    const codes = Array.isArray(p.codes) ? new Set(p.codes.filter((c): c is string => typeof c === 'string')) : new Set<string>();
    for (const [code, [pl, en]] of Object.entries(offsiteLines)) if (codes.has(code)) lines.push(t(l, pl, en));
    if (!lines.length) lines.push(t(l, 'Kopia zapasowa hosta wymaga uwagi.', 'The host backup needs attention.'));
    lines.push(t(l, 'Szczegóły są w panelu administratora. Ta wiadomość nie zawiera treści błędów ani ścieżek plików.', 'Details are in the admin panel. This message does not include error text or file paths.'));
    return {
      subject: t(l, `${brand}: kopia zapasowa hosta wymaga uwagi`, `${brand}: host backup needs attention`),
      lines,
      link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Otwórz panel', 'Open the panel') } : undefined,
    };
  },
  // AUD-030: masowa awaria pobierania z Nightscoutów – mail operatora; tylko liczby, host i czas (bez osób, subdomen i treści błędów)
  glucose_fetch_outage: (p, l, brand) => {
    const host = str(p.hostId);
    const since = fmtUtc(p.since);
    const counts = str(p.failed) && str(p.attempted);
    return {
      subject: t(l, `${brand}: awaria pobierania danych z Nightscoutów${host ? ` (host ${host})` : ''}`, `${brand}: Nightscout data fetch outage${host ? ` (host ${host})` : ''}`),
      lines: [
        t(l, `Orchestrator${host ? ` (host ${host})` : ''} nie może pobrać danych z wielu Nightscoutów naraz${since ? ` od ${since}` : ''}.${counts ? ` W ostatnim przebiegu ${str(p.failed)} z ${str(p.attempted)} odpytanych instancji skończyło się błędem.` : ''}`,
          `The orchestrator${host ? ` (host ${host})` : ''} cannot fetch data from many Nightscouts at once${since ? ` since ${since}` : ''}.${counts ? ` In the latest run ${str(p.failed)} of ${str(p.attempted)} polled instances failed.` : ''}`),
        t(l, 'To wygląda na awarię po stronie serwisu (sieć Dockera, Mongo, przeciążony host), nie na problem rodzin. Po progu reguły „brak odczytów” (domyślnie 20 min) rodziny dostają ten alarm w wariancie „nie możemy pobrać danych z Nightscouta”.',
          'This looks like an outage on the service side (Docker network, Mongo, an overloaded host), not a problem of the families. After the “no readings” threshold (20 min by default) families get that alarm in the “we cannot fetch data from Nightscout” variant.'),
        t(l, 'Szczegóły w logu orchestratora: „glucose poll: fetch failed” (etap i czas żądania) oraz „glucose poll: mass fetch failure”. Jeśli awaria trwa, następny mail najwcześniej za godzinę; po powrocie danych przyjdzie mail o końcu awarii.',
          'Details are in the orchestrator log: “glucose poll: fetch failed” (stage and request time) and “glucose poll: mass fetch failure”. If the outage goes on, the next mail comes in an hour at the earliest; when data is back, a mail about the end of the outage follows.'),
        t(l, 'Ta wiadomość nie zawiera danych osób ani adresów instancji.', 'This message does not include any personal data or instance addresses.'),
      ],
    };
  },
  glucose_fetch_outage_over: (p, l, brand) => {
    const host = str(p.hostId);
    const since = fmtUtc(p.since);
    const until = fmtUtc(p.until);
    const minutes = since && until ? Math.round((new Date(str(p.until)).getTime() - new Date(str(p.since)).getTime()) / 60_000) : null;
    return {
      subject: t(l, `${brand}: pobieranie danych z Nightscoutów znów działa${host ? ` (host ${host})` : ''}`, `${brand}: Nightscout data fetching works again${host ? ` (host ${host})` : ''}`),
      lines: [
        t(l, `Masowa awaria pobierania danych z Nightscoutów${host ? ` (host ${host})` : ''} się skończyła${since && until ? `: od ${since} do ${until} (ostatni przebieg z błędami), ok. ${minutes} min` : ''}.`,
          `The mass outage of Nightscout data fetching${host ? ` (host ${host})` : ''} is over${since && until ? `: from ${since} to ${until} (the last run with errors), about ${minutes} min` : ''}.`),
        t(l, 'Od 10 minut żaden przebieg nie miał masowych błędów pobrania. Alarmy „brak odczytów” u rodzin kończą się same po pierwszych świeżych odczytach.',
          'For 10 minutes no run has had mass fetch errors. The “no readings” alarms of the families end on their own with the first fresh readings.'),
        t(l, 'Ta wiadomość nie zawiera danych osób ani adresów instancji.', 'This message does not include any personal data or instance addresses.'),
      ],
    };
  },
  // PR-19: dzienny mail właściciela o sprawach płatniczych czekających na człowieka (lista źródeł: services/admin-attention.ts). Tylko liczby per źródło
  // i link do panelu, bez adresów e-mail, imion i identyfikatorów klientów; źródło spoza słownika dostaje linię ogólną (test pilnuje słownika)
  ops_attention_digest: (p, l, brand) => {
    const rows = (Array.isArray(p.items) ? p.items : []).flatMap((x): { key: string | null; n: number }[] => {
      const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
      const n = typeof o?.count === 'number' && Number.isInteger(o.count) && o.count > 0 ? o.count : 0;
      if (!o || !n) return [];
      return [{ key: typeof o.key === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(o.key) ? o.key : null, n }];
    });
    const total = typeof p.total === 'number' && Number.isInteger(p.total) && p.total > 0 ? p.total : rows.reduce((a, r) => a + r.n, 0);
    const known = (key: string | null): [string, string] | undefined => (key && Object.prototype.hasOwnProperty.call(DIGEST_LINES, key) ? DIGEST_LINES[key] : undefined);
    const line = (r: { key: string | null; n: number }) => {
      const v = known(r.key);
      if (v) return t(l, v[0], v[1]).replace('{n}', String(r.n));
      return r.key ? t(l, `Inne sprawy (${r.key}): ${r.n}`, `Other cases (${r.key}): ${r.n}`) : t(l, `Inne sprawy: ${r.n}`, `Other cases: ${r.n}`);
    };
    return {
      subject: t(l, `${brand}: sprawy płatnicze czekają na decyzję${total ? ` (${total})` : ''}`, `${brand}: payment cases are waiting for a decision${total ? ` (${total})` : ''}`),
      lines: [
        t(l, `W panelu administratora czekają sprawy płatnicze, które wymagają człowieka${total ? `. Razem otwartych: ${total}` : ''}.`, `Payment cases that need a person are waiting in the admin panel${total ? `. Open in total: ${total}` : ''}.`),
        ...rows.map(line),
        t(l, 'Szczegóły i akcje (zatwierdź lub odrzuć, ponów, ponów tworzenie) są w panelu: Przegląd, Wymaga uwagi. Ta wiadomość nie zawiera danych klientów, tylko liczby. Następny taki mail najwcześniej za dobę, o ile sprawy pozostaną otwarte.',
          'Details and actions (approve or reject, retry, retry the set-up) are in the panel: Overview, Needs attention. This message does not include any customer data, only numbers. The next such mail comes in a day at the earliest, if the cases stay open.'),
      ],
      link: safeUrl(p.panelUrl) ? { url: safeUrl(p.panelUrl), label: t(l, 'Otwórz panel', 'Open the panel') } : undefined,
    };
  },
  instance_removal_scheduled: (p, l) => ({
    subject: t(l, 'Usunięcie Nightscouta zaplanowane', 'Nightscout removal scheduled'),
    lines: [t(l, `Zgodnie z Twoim żądaniem ten Nightscout i jego dane zostaną usunięte ${fmtDate(p.deleteAfter, l) ? `po ${fmtDate(p.deleteAfter, l)}` : 'w ciągu 72 godzin'}. Logowanie do konta zostaje.`, `As requested, this Nightscout and its data will be deleted ${fmtDate(p.deleteAfter, l) ? `after ${fmtDate(p.deleteAfter, l)}` : 'within 72 hours'}. Your login stays.`)],
  }),
};

export const KNOWN_TEMPLATES = Object.keys(TEMPLATES);

export function renderMail(m: Pick<OutgoingEmail, 'template' | 'payload'>, brand: string = DEFAULT_BRAND): RenderedMail {
  const loc = alertLang(String(m.payload?.locale ?? ''));
  const b = (TEMPLATES[m.template] ?? ((): Body => ({ subject: brand, lines: [] })))(m.payload ?? {}, loc, brand);
  const text = [...b.lines, ...(b.link ? [b.link.url] : []), ...(b.link2 ? [`${b.link2.label}: ${b.link2.url}`] : []), ...(b.unsubscribe ? [`${b.unsubscribe.label}: ${b.unsubscribe.url}`] : []), '', `— ${brand}`].join('\n\n').replace(/\n\n\n\n/g, '\n\n');
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.5;color:#1a1a1a">${b.lines.map((x) => `<p>${esc(x)}</p>`).join('')}${
    b.link ? `<p><a href="${esc(b.link.url)}">${esc(b.link.label)}</a></p>` : ''}${b.link2 ? `<p><a href="${esc(b.link2.url)}">${esc(b.link2.label)}</a></p>` : ''}${
    b.unsubscribe ? `<p style="color:#666;font-size:0.85em"><a href="${esc(b.unsubscribe.url)}">${esc(b.unsubscribe.label)}</a></p>` : ''}<p style="color:#666">— ${esc(brand)}</p></body></html>`;
  return { subject: b.subject, text, html, ...(b.headers ? { headers: b.headers } : {}) };
}
