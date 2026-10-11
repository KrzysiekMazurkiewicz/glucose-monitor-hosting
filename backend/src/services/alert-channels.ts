import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AppConfig } from '../config.js';
import type { Ctx } from '../ctx.js';
import type { Queryable } from '../db.js';
import { ProblemError } from './errors.js';

/*
 * Kanały alarmów (P15). Odbiorca (alert_recipients) = osoba z imieniem, locale i jednostką; jej kanały (alert_channels) to
 * Telegram (chat_id), SMS (numer E.164), push (subskrypcja Web Push z PWA) i e-mail. Telegram jest jednym z kanałów, nie jedynym:
 * Dyżury układa się z odbiorców, „Zajmuję się” / „Drzemka” działa z każdego kanału (przyciski w Telegramie i push, odpowiedź
 * „1” / „2” na SMS, link w e-mailu), a potwierdzenie z jednego kanału zatrzymuje ponowienia na wszystkich (alerts.ts).
 * Doręczenia są liczone per (alarm, kanał) w alert_deliveries – historia, kafelek Start i koszt SMS-ów per konto.
 * Push: urządzenia konta to przeglądarki z push_subscriptions (Web Push, services/push.ts, migracja 042) i telefony z aplikacją, które włączyły
 * alarmy (app_devices: `alarms_enabled`, token Firebase, żywa sesja; plan-mobile.md B6). Kanał push w alert_channels to jeden wiersz odbiorcy
 * (`address` = PUSH_DEVICES_ADDRESS), który jego urządzenia włącza / wyłącza i nosi ich błąd trwały; przy wysyłce `targetsOf` rozwija go na urządzenia
 * (`Target.device` – przeglądarka, `Target.phone` – telefon). Właściciel: przeglądarki konta i telefony zalogowane hasłem. Inny odbiorca (drugi rodzic,
 * babcia) ma tylko telefony opiekuna sparowane kodem od właściciela (app_devices: role `caregiver`, `recipient_id`; plan-mobile.md B8). Bez żadnego
 * urządzenia kanał zostaje z ustawieniami jako „bez urządzeń” (`noDevices`, AUD-026), a alarm zapisuje w historii pominięcie `no_devices`.
 */

export const CHANNEL_KINDS = ['telegram', 'sms', 'push', 'email'] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];
export type Units = 'mg/dl' | 'mmol';
/** `waiting` = SMS zapasowy czeka na potwierdzenie odbioru z telefonu (due_at, migracja 073) */
export type DeliveryStatus = 'sent' | 'delivered' | 'confirmed' | 'failed' | 'skipped' | 'waiting';

export interface RecipientRow { id: string; account_id: string; name: string; enabled: boolean; created_at: Date; locale: string | null; units: Units | null; is_owner: boolean }
export interface ChannelRow {
  id: string; recipient_id: string; kind: ChannelKind; address: string; label: string | null; priority: number; enabled: boolean; verified_at: Date | null; failed_at: Date | null; created_at: Date;
  /** potwierdzenie adresu (AUD-006, migracja 056): kanał sprzed 056 w okresie przejściowym, ostatnia prośba, koniec okresu, wypis z maila */
  verify_grace: boolean; verify_sent_at: Date | null; verify_deadline: Date | null; unsubscribed_at: Date | null;
}
/**
 * stan potwierdzenia kanału (AUD-006): `verified` – potwierdzony (Telegram i push zawsze), `pending` – czeka na link / kod, `grace` – kanał sprzed migracji 056 dostaje
 * alarmy do `verify_deadline` (14 dni od prośby), `lapsed` – okres minął bez potwierdzenia (kanał wyłączony), `unsubscribed` – odbiorca wypisał się z maila
 */
export type VerifyStatus = 'verified' | 'pending' | 'grace' | 'lapsed' | 'unsubscribed';
/** urządzenie push z push_subscriptions (endpoint i klucze szyfrowania zapisane przez PUT /v1/me/push-subscriptions) */
export interface PushDevice { id: string; endpoint: string; p256dh: string; auth: string }
/** telefon z aplikacją, który włączył alarmy (app_devices: żywa sesja i token Firebase; wysyłka przez FCM – ctx.appPush): właściciela albo opiekuna */
export interface AppPhone { id: string; push_token: string; label: string | null }
/** `channel.address` kanału push (jeden na odbiorcę): znacznik „urządzenia odbiorcy” (właściciel: push_subscriptions i jego telefony, opiekun: jego telefony), nie adres */
export const PUSH_DEVICES_ADDRESS = 'devices';
/** odbiorca z kanałami, jak w GET /v1/me/alerts */
export interface RecipientView {
  id: string; name: string; enabled: boolean; createdAt: Date; locale: string | null; units: Units | null; isOwner: boolean;
  channels: {
    id: string; kind: ChannelKind; address: string | null; label: string | null; priority: number; enabled: boolean; verified: boolean; failed: boolean;
    /** kanał push bez żadnego urządzenia odbiorcy (właściciel: przeglądarki i telefony konta, opiekun: jego telefony): ustawienia zostają, ale alarm push nigdzie nie dojdzie (AUD-026); inne rodzaje – false */
    noDevices: boolean;
    createdAt: Date;
    verifyStatus: VerifyStatus; verifySentAt: Date | null; verifyDeadline: Date | null;
  }[];
}
/** cel wysyłki: kanał z odbiorcą (tylko włączone, bez kanałów po błędzie trwałym); push: jeden cel na urządzenie odbiorcy (`device` albo `phone`) */
export interface Target { channel: ChannelRow; recipient: RecipientRow; device?: PushDevice; phone?: AppPhone }

// ------------------------------------------------------------------------------------------------ adresy

/** numer telefonu → E.164 (`+48 500 100 200`, `0048…`, `48500100200` z domyślnym krajem nie są zgadywane poza `00` → `+`) */
export function normalizePhone(raw: string): string | null {
  let s = raw.replace(/[\s().-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!/^\+[1-9]\d{6,14}$/.test(s)) return null;
  return s;
}
export const isEmail = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;

/** adres w odpowiedzi API: SMS i e-mail częściowo zamaskowane (druga osoba na koncie nie musi widzieć całego numeru), push = etykieta urządzenia, Telegram = nic */
export function maskAddress(kind: ChannelKind, address: string): string | null {
  switch (kind) {
    case 'telegram': return null;
    case 'push': return null;
    case 'sms': return address.length > 6 ? `${address.slice(0, 3)}•••${address.slice(-3)}` : address;
    case 'email': {
      const [u = '', d = ''] = address.split('@');
      return `${u.slice(0, 2)}•••@${d}`;
    }
  }
}

/** region danych odbiorcy SMS do czasu P14: numer +1 (USA/Kanada) → us-east, reszta → eu-central */
export const regionOfPhone = (e164: string): string => (/^\+1\d{10}$/.test(e164) ? 'us-east' : 'eu-central');
/** nadawca SMS dla numeru: wpis regionu, inaczej `default` (TWILIO_FROM); brak = kanał SMS nie może wysyłać */
export function smsSenderFor(config: Pick<AppConfig, 'sms'>, to: string): string | null {
  return config.sms.senders[regionOfPhone(to)] ?? config.sms.senders.default ?? null;
}

/**
 * Odpowiedź „1” / „2” dochodzi tylko do nadawcy-numeru (E.164). Nazwa alfanumeryczna (na produkcji „GlucareHub”, decyzja właściciela 8.10.2026)
 * nie odbiera SMS-ów, więc alarm z takiego nadawcy nie obiecuje odpowiedzi (smsText `replies`).
 */
export const smsSenderTakesReplies = (from: string) => /^\+[1-9]\d{6,14}$/.test(from);
/** panel może obiecać odpowiedź „1” / „2” na SMS (GET /v1/me/alerts `channels.sms.replies`): każdy nadawca (domyślny i regionów) to numer; bez nadawcy – nie */
export const smsRepliesWork = (config: Pick<AppConfig, 'sms'>) => {
  const senders = Object.values(config.sms.senders);
  return senders.length > 0 && senders.every(smsSenderTakesReplies);
};

export const smsAvailable = (config: Pick<AppConfig, 'sms'>) => !!config.sms.accountSid && !!config.sms.authToken && Object.keys(config.sms.senders).length > 0;
/** alarm może wyjść push-em: komplet VAPID (klucz publiczny, prywatny i nadawca; loadConfig wyłącza kanał przy zestawie częściowym albo błędnym, `config.channelIssues.push`) */
export const pushCanSend = (config: Pick<AppConfig, 'push'>) => !!config.push.publicKey && !!config.push.privateKey && !!config.push.subject;

/**
 * SQL: kanał może dostać alarm, bo adres jest potwierdzony (AUD-006): e-mail i SMS po potwierdzeniu albo kanał sprzed migracji 056 w okresie przejściowym;
 * Telegram (/start) i push (urządzenie właściciela) zawsze. `now` = parametr z chwilą (ctx.clock), np. `$4`.
 */
export const verifiedChannelSql = (c: string, now: string) =>
  `(${c}.kind NOT IN ('sms', 'email') OR ${c}.verified_at IS NOT NULL OR (${c}.verify_grace AND (${c}.verify_deadline IS NULL OR ${c}.verify_deadline > ${now})))`;

/**
 * SQL: kanał, którym alarm może teraz dojść: włączony, bez błędu trwałego, z potwierdzonym adresem, a push także z co najmniej jednym urządzeniem odbiorcy
 * (właściciel: przeglądarka z push_subscriptions albo telefon z alarmami; inny odbiorca: telefon opiekuna z alarmami). `c` = alias alert_channels,
 * `r` = alias alert_recipients, `now` = parametr z chwilą.
 */
export const liveChannelSql = (c: string, r: string, now: string) =>
  `${c}.enabled AND ${c}.failed_at IS NULL AND ${verifiedChannelSql(c, now)} AND (${c}.kind <> 'push' OR ${pushDevicesSql(r, now)})`;

/** SQL: odbiorca `r` ma urządzenie push (właściciel: przeglądarka konta albo jego telefon z alarmami; inny odbiorca: telefon opiekuna z alarmami) */
const pushDevicesSql = (r: string, now: string) =>
  `(CASE WHEN ${r}.is_owner THEN EXISTS (SELECT 1 FROM push_subscriptions ps WHERE ps.account_id = ${r}.account_id)
          OR EXISTS (SELECT 1 FROM app_devices pd WHERE pd.account_id = ${r}.account_id AND ${alarmPhoneSql('pd', now)})
        ELSE EXISTS (SELECT 1 FROM app_devices pd WHERE ${caregiverPhoneSql('pd', `${r}.id`, now)}) END)`;

export function verifyStatusOf(c: Pick<ChannelRow, 'kind' | 'verified_at' | 'verify_grace' | 'verify_deadline' | 'unsubscribed_at'>, now: Date): VerifyStatus {
  if ((c.kind !== 'sms' && c.kind !== 'email') || c.verified_at) return 'verified';
  if (c.unsubscribed_at) return 'unsubscribed';
  if (!c.verify_grace) return 'pending';
  return c.verify_deadline && new Date(c.verify_deadline).getTime() <= now.getTime() ? 'lapsed' : 'grace';
}

// ------------------------------------------------------------------------------------------------ dane

/** stała kolejność rodzajów przy równym priorytecie (Telegram, SMS, push, e-mail) – deterministyczna także przy tym samym created_at */
const KIND_ORDER_SQL = `array_position(ARRAY['telegram','sms','push','email']::text[], kind)`;

export async function loadRecipients(q: Queryable, accountId: string, now: Date): Promise<RecipientView[]> {
  const rec = (await q.query('SELECT * FROM alert_recipients WHERE account_id=$1 ORDER BY created_at, id', [accountId])).rows as RecipientRow[];
  if (!rec.length) return [];
  const ch = (await q.query(
    `SELECT * FROM alert_channels WHERE recipient_id = ANY($1::uuid[]) ORDER BY priority, ${KIND_ORDER_SQL}, created_at, id`,
    [rec.map((r) => r.id)],
  )).rows as ChannelRow[];
  // kanał push zostaje po ostatnim urządzeniu (AUD-026): flaga „bez urządzeń” liczona z push_subscriptions i telefonów z alarmami, więc zawsze zgodna z urządzeniami
  // odbiorcy – właściciel: przeglądarki i telefony konta, inny odbiorca: jego telefony opiekuna
  const pushOf = new Set(ch.filter((c) => c.kind === 'push').map((c) => c.recipient_id));
  const ownerNoDevices = rec.some((r) => r.is_owner && pushOf.has(r.id)) && !(await q.query('SELECT 1 FROM push_subscriptions WHERE account_id=$1 LIMIT 1', [accountId])).rowCount
    && !(await countAlarmPhones(q, accountId, now));
  const caregiverPhones = new Set(pushOf.size ? (await q.query(
    `SELECT DISTINCT d.recipient_id FROM app_devices d WHERE d.account_id=$1 AND d.recipient_id = ANY($2::uuid[]) AND ${caregiverPhoneSql('d', 'd.recipient_id', '$3')}`,
    [accountId, [...pushOf], now],
  )).rows.map((x) => x.recipient_id as string) : []);
  const noDevicesOf = (r: RecipientRow) => (r.is_owner ? ownerNoDevices : !caregiverPhones.has(r.id));
  return rec.map((r) => ({
    id: r.id, name: r.name, enabled: r.enabled, createdAt: r.created_at, locale: r.locale, units: r.units, isOwner: r.is_owner,
    channels: ch.filter((c) => c.recipient_id === r.id).map((c) => ({
      id: c.id, kind: c.kind, address: maskAddress(c.kind, c.address), label: c.label, priority: c.priority, enabled: c.enabled, verified: !!c.verified_at, failed: !!c.failed_at,
      noDevices: c.kind === 'push' && noDevicesOf(r), createdAt: c.created_at,
      verifyStatus: verifyStatusOf(c, now), verifySentAt: c.verify_sent_at, verifyDeadline: c.verify_deadline,
    })),
  }));
}

/**
 * Cele wysyłki konta: włączeni odbiorcy × włączone kanały z potwierdzonym adresem (po trwałym błędzie – `failed_at` – kanał czeka na odnowienie;
 * niepotwierdzony e-mail / SMS nie dostaje niczego, AUD-006). `onlyRecipient` = dyżur (alarm tylko do osoby na dyżurze). Kolejność: odbiorcy wg
 * dołączenia, kanały wg priorytetu. `unverified: true` – odwrotnie: tylko włączone kanały e-mail / SMS, które czekają na potwierdzenie (do historii
 * „pominięte – niepotwierdzony”, nigdy do wysyłki). `noDevices: true` – tylko kanały push odbiorców bez żadnego urządzenia: jeden cel bez `device`
 * (do historii „pominięte – brak urządzeń”, AUD-026, nigdy do wysyłki). Bez tej opcji taki kanał nie daje celu (dyżur go nie liczy).
 */
export async function targetsOf(q: Queryable, accountId: string, onlyRecipient: string | null, kinds: ChannelKind[], now: Date, opts: { unverified?: boolean; noDevices?: boolean } = {}): Promise<Target[]> {
  if (!kinds.length) return [];
  const rows = (await q.query(
    `SELECT row_to_json(c) AS channel, row_to_json(r) AS recipient
       FROM alert_channels c JOIN alert_recipients r ON r.id = c.recipient_id
      WHERE r.account_id = $1 AND r.enabled AND c.enabled AND c.failed_at IS NULL AND c.kind = ANY($3::text[])
        AND ${opts.unverified ? 'NOT ' : ''}${verifiedChannelSql('c', '$4')}
        AND ($2::uuid IS NULL OR r.id = $2)
      ORDER BY r.created_at, r.id, c.priority, ${KIND_ORDER_SQL.replace(/\bkind\b/g, 'c.kind')}, c.created_at, c.id`,
    [accountId, onlyRecipient, kinds, now],
  )).rows as { channel: ChannelRow; recipient: RecipientRow }[];
  const out: Target[] = [];
  let devices: PushDevice[] | null = null;
  let phones: AppPhone[] | null = null;
  for (const x of rows) {
    const channel = dates(x.channel, ['created_at', 'verified_at', 'failed_at', 'verify_sent_at', 'verify_deadline', 'unsubscribed_at']);
    const recipient = dates(x.recipient, ['created_at']);
    if (channel.kind !== 'push') {
      if (!opts.noDevices) out.push({ channel, recipient });
      continue;
    }
    // kanał push = urządzenia odbiorcy: właściciela – przeglądarki konta i jego telefony, innego odbiorcy – jego telefony opiekuna (B8)
    if (!recipient.is_owner) {
      const own = await caregiverPhonesOf(q, recipient.id, now);
      if (opts.noDevices) {
        if (!own.length) out.push({ channel, recipient });
        continue;
      }
      for (const phone of own) out.push({ channel, recipient, phone });
      continue;
    }
    devices ??= await pushDevicesOf(q, accountId);
    phones ??= await alarmPhonesOf(q, accountId, now);
    if (opts.noDevices) {
      if (!devices.length && !phones.length) out.push({ channel, recipient });
      continue;
    }
    // telefon z aplikacją przed przeglądarką: dzwoni jak budzik i potwierdza doręczenie
    for (const phone of phones) out.push({ channel, recipient, phone });
    for (const device of devices) out.push({ channel, recipient, device });
  }
  return out;
}

/** urządzenia konta z subskrypcją push, w kolejności dodania */
export async function pushDevicesOf(q: Queryable, accountId: string): Promise<PushDevice[]> {
  return (await q.query('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE account_id=$1 ORDER BY created_at, id', [accountId])).rows as PushDevice[];
}

/** SQL: telefon z aplikacją, który dzwoni przy alarmach – włączone alarmy, token Firebase, żywa sesja (odłączony albo wylogowany telefon nie dzwoni); `d` = alias app_devices */
export const ringingPhoneSql = (d: string, now: string) =>
  `${d}.revoked_at IS NULL AND ${d}.alarms_enabled AND ${d}.push_token IS NOT NULL AND ${d}.refresh_expires_at > ${now}`;
/** SQL: telefon właściciela (zalogowany hasłem), który dostaje alarmy kanału push właściciela */
export const alarmPhoneSql = (d: string, now: string) => `${d}.role = 'owner' AND ${ringingPhoneSql(d, now)}`;
/** SQL: telefon opiekuna sparowany z odbiorcą `recipient` (wyrażenie SQL z id odbiorcy), który dostaje alarmy kanału push tego odbiorcy (B8) */
export const caregiverPhoneSql = (d: string, recipient: string, now: string) => `${d}.role = 'caregiver' AND ${d}.recipient_id = ${recipient} AND ${ringingPhoneSql(d, now)}`;

/** telefony właściciela z aplikacją, które dostają alarmy, w kolejności zalogowania */
export async function alarmPhonesOf(q: Queryable, accountId: string, now: Date): Promise<AppPhone[]> {
  return (await q.query(`SELECT d.id, d.push_token, d.label FROM app_devices d WHERE d.account_id=$1 AND ${alarmPhoneSql('d', '$2')} ORDER BY d.created_at, d.id`, [accountId, now])).rows as AppPhone[];
}

/** telefony opiekuna jednego odbiorcy, które dostają alarmy, w kolejności sparowania */
export async function caregiverPhonesOf(q: Queryable, recipientId: string, now: Date): Promise<AppPhone[]> {
  return (await q.query(`SELECT d.id, d.push_token, d.label FROM app_devices d WHERE ${caregiverPhoneSql('d', '$1', '$2')} ORDER BY d.created_at, d.id`, [recipientId, now])).rows as AppPhone[];
}

/** ile telefonów właściciela dostaje alarmy (GET /v1/me/alerts › channels.push.phones) */
export async function countAlarmPhones(q: Queryable, accountId: string, now: Date): Promise<number> {
  return (await q.query(`SELECT count(*)::int AS n FROM app_devices d WHERE d.account_id=$1 AND ${alarmPhoneSql('d', '$2')}`, [accountId, now])).rows[0]!.n as number;
}
function dates<T extends Record<string, any>>(o: T, keys: string[]): T {
  const out: Record<string, any> = { ...o };
  for (const k of keys) if (typeof out[k] === 'string') out[k] = new Date(out[k]);
  return out as T;
}

/** liczba włączonych odbiorców z co najmniej jednym włączonym kanałem z potwierdzonym adresem (Pierwsze kroki, Dyżury) */
export async function reachableRecipients(q: Queryable, accountId: string, now: Date): Promise<number> {
  return (await q.query(
    `SELECT count(DISTINCT r.id)::int AS n FROM alert_recipients r JOIN alert_channels c ON c.recipient_id = r.id AND ${liveChannelSql('c', 'r', '$2')}
      WHERE r.account_id = $1 AND r.enabled`,
    [accountId, now],
  )).rows[0]!.n as number;
}

/** imię właściciela do listy odbiorców: pierwszy segment lokalnej części e-maila (`anna.kowalska@…` → „Anna”); zmienialne w panelu */
export function ownerNameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  const first = local.split(/[._+-]/).find(Boolean) ?? local;
  const name = first ? first.charAt(0).toUpperCase() + first.slice(1) : 'Owner';
  return name.slice(0, 60);
}

/**
 * created_at nowego odbiorcy: teraz, ale zawsze po ostatnim odbiorcy konta (+1 ms). Kolejność odbiorców (wysyłka, lista, dyżury) jest
 * wtedy kolejnością dołączenia także wtedy, gdy dwa wpisy powstają w tej samej milisekundzie.
 */
export const NEXT_CREATED_AT_SQL = `GREATEST($NOW::timestamptz, COALESCE((SELECT max(created_at) FROM alert_recipients WHERE account_id = $ACC), $NOW::timestamptz - interval '1 millisecond') + interval '1 millisecond')`;
export const nextCreatedAt = (nowParam: string, accountParam: string) => NEXT_CREATED_AT_SQL.replace(/\$NOW/g, nowParam).replace(/\$ACC/g, accountParam);

/** odbiorca „właściciel konta” (jego urządzenia push); tworzony przy pierwszej potrzebie */
export async function ownerRecipient(q: Queryable, accountId: string, now: Date): Promise<RecipientRow> {
  const have = (await q.query('SELECT * FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [accountId])).rows[0] as RecipientRow | undefined;
  if (have) return have;
  const acc = (await q.query('SELECT email, locale FROM accounts WHERE id=$1', [accountId])).rows[0] as { email: string; locale: string } | undefined;
  // jeden właściciel na konto (indeks częściowy): równoległy zapis dwóch urządzeń nie zrobi drugiego, przegrany czyta zwycięzcę
  const made = (await q.query(
    `INSERT INTO alert_recipients(account_id, chat_id, name, enabled, created_at, is_owner) VALUES ($1, NULL, $2, true, ${nextCreatedAt('$3', '$1')}, true)
     ON CONFLICT (account_id) WHERE is_owner DO NOTHING RETURNING *`,
    [accountId, ownerNameFromEmail(acc?.email ?? ''), now],
  )).rows[0] as RecipientRow | undefined;
  return made ?? ((await q.query('SELECT * FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [accountId])).rows[0] as RecipientRow);
}

/**
 * Zapis nowego urządzenia (`ensurePushChannel`) i wyrejestrowanie ostatniego (`prunePushChannel`) tego samego konta idą po kolei: obie funkcje zaczynają od
 * blokady wiersza właściciela do końca swojej transakcji. Bez niej prune liczył urządzenia PRZED commitem zapisu, a jego DELETE kanału czekał na blokadzie
 * wiersza kanału i kasował go PO commicie: urządzenie było zapisane, a kanału push nie było (panel: „push włączony”, alarm tam nie szedł; QA Q17).
 * Po blokadzie każde zapytanie (READ COMMITTED) widzi już zatwierdzony stan drugiej strony. Od AUD-026 prune niczego nie kasuje (kanał zostaje „bez urządzeń”).
 */
async function lockOwner(q: Queryable, ownerId: string): Promise<void> {
  await q.query('SELECT 1 FROM alert_recipients WHERE id=$1 FOR UPDATE', [ownerId]);
}

/**
 * Kanał push właściciela razem z jego urządzeniami: wołane po zapisaniu subskrypcji (PUT /v1/me/push-subscriptions). Tworzy właściciela-
 * odbiorcę i jego kanał push (priorytet 5 – przed Telegramem), włącza go i czyści błąd trwały. Właściciel wyciszony tylko dlatego, że
 * nie miał żadnego działającego kanału (ostatnie urządzenie wygasło), wraca do odbioru; wyciszony świadomie (ma inny działający kanał) zostaje.
 */
export async function ensurePushChannel(q: Queryable, accountId: string, now: Date): Promise<void> {
  const owner = await ownerRecipient(q, accountId, now);
  await lockOwner(q, owner.id);
  await q.query(
    `INSERT INTO alert_channels(recipient_id, kind, address, priority, verified_at, created_at) VALUES ($1,'push',$2,5,$3,$3)
     ON CONFLICT (recipient_id, kind, address) DO UPDATE SET enabled = true, failed_at = NULL`,
    [owner.id, PUSH_DEVICES_ADDRESS, now],
  );
  await q.query(
    `UPDATE alert_recipients SET enabled = true
      WHERE id = $1 AND NOT enabled
        AND NOT EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = $1 AND c.kind <> 'push' AND c.enabled AND c.failed_at IS NULL)`,
    [owner.id],
  );
}

/**
 * Kanał push odbiorcy-opiekuna (B8): telefon opiekuna włącza alarmy (PUT /v1/app/device `alarmsEnabled`), więc jego odbiorca dostaje kanał push (priorytet 5 – przed
 * Telegramem, jak u właściciela), włączony i bez błędu trwałego. Odbiorca wyciszony tylko dlatego, że nie miał żadnego działającego kanału, wraca do odbioru;
 * wyciszony świadomie (ma inny działający kanał) zostaje – jak ensurePushChannel właściciela.
 */
export async function ensureCaregiverPushChannel(q: Queryable, recipientId: string, now: Date): Promise<void> {
  await q.query(
    `INSERT INTO alert_channels(recipient_id, kind, address, priority, verified_at, created_at) VALUES ($1,'push',$2,5,$3,$3)
     ON CONFLICT (recipient_id, kind, address) DO UPDATE SET enabled = true, failed_at = NULL`,
    [recipientId, PUSH_DEVICES_ADDRESS, now],
  );
  await q.query(
    `UPDATE alert_recipients SET enabled = true
      WHERE id = $1 AND NOT enabled AND NOT is_owner
        AND NOT EXISTS (SELECT 1 FROM alert_channels c WHERE c.recipient_id = $1 AND c.kind <> 'push' AND c.enabled AND c.failed_at IS NULL)`,
    [recipientId],
  );
}

/**
 * Konto straciło urządzenie push (ktoś je wyrejestrował, np. wylogowanie z „Wyłącz alarmy”, albo przeglądarka przeszła na inne konto). Kanał push właściciela
 * ZOSTAJE z ustawieniami (włączenie, priorytet) także po ostatnim urządzeniu (AUD-026; wcześniej znikał tu po cichu): jest wtedy „bez urządzeń” (`noDevices`
 * w widoku kanałów, ostrzeżenie w panelu), alarm zapisuje w historii pominięcie `no_devices`, a następne urządzenie (ensurePushChannel) znowu z niego korzysta.
 * Kanał znika tylko po jawnym „Usuń” w panelu (kanał albo właściciel). Blokada właściciela zostaje jak dotąd: ta sama kolejność z ensurePushChannel (QA Q17).
 */
export async function prunePushChannel(q: Queryable, accountId: string): Promise<void> {
  const owner = (await q.query('SELECT id FROM alert_recipients WHERE account_id=$1 AND is_owner ORDER BY created_at LIMIT 1', [accountId])).rows[0] as { id: string } | undefined;
  if (!owner) return; // bez właściciela nie ma kanału push
  await lockOwner(q, owner.id);
}

/** usługa push zgłosiła 404 / 410: urządzenie wygasło na stałe i znika z push_subscriptions; zwraca, ile urządzeń konta zostało */
export async function dropPushDevice(q: Queryable, accountId: string, deviceId: string): Promise<number> {
  await q.query('DELETE FROM push_subscriptions WHERE id=$1 AND account_id=$2', [deviceId, accountId]);
  return (await q.query('SELECT count(*)::int AS n FROM push_subscriptions WHERE account_id=$1', [accountId])).rows[0]!.n as number;
}

// ------------------------------------------------------------------------------------------------ limit SMS

/** limit SMS na miesiąc kalendarzowy (UTC) = najwyższy limit planów żywych subskrypcji konta (SMS_MONTHLY_LIMITS, klucz = id planu) */
export async function smsLimitOf(ctx: Ctx, accountId: string): Promise<number> {
  const plans = (await ctx.db.query(
    `SELECT DISTINCT plan_id FROM subscriptions WHERE account_id=$1 AND status NOT IN ('deleted') AND plan_id IS NOT NULL`,
    [accountId],
  )).rows.map((r) => String(r.plan_id));
  const limits = ctx.config.sms.monthlyLimits;
  const mine = plans.map((p) => limits[p] ?? limits[p.replace(/-.*$/, '')]).filter((x): x is number => typeof x === 'number');
  if (!mine.length) return limits.default ?? 0;
  return Math.max(...mine);
}

export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * Reguły, których SMS idzie zawsze, poza miesięcznym limitem planu: limit go nie blokuje i SMS się do niego nie liczy (decyzja właściciela 8.10.2026,
 * AUD-073: „brak danych” nie może zużyć limitu przed „bardzo niskim”). Koszt i tak trafia do alert_deliveries jak każdego SMS-a.
 */
export const SMS_OUTSIDE_LIMIT: readonly string[] = ['urgent_low'];

/** SMS-y konta w tym miesiącu liczone do limitu (wysłane, doręczone, potwierdzone – bez pominiętych i nieudanych, bez reguł SMS_OUTSIDE_LIMIT) */
export async function smsUsage(ctx: Ctx, accountId: string, now: Date): Promise<{ used: number; limit: number; resetsAt: Date }> {
  const used = (await ctx.db.query(
    `SELECT count(*)::int AS n FROM alert_deliveries d JOIN alert_log l ON l.id = d.alert_id
      WHERE d.account_id=$1 AND d.kind='sms' AND d.status IN ('sent','delivered','confirmed') AND d.at >= $2 AND l.rule <> ALL($3::text[])`,
    [accountId, monthStart(now), SMS_OUTSIDE_LIMIT],
  )).rows[0]!.n as number;
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { used, limit: await smsLimitOf(ctx, accountId), resetsAt: next };
}

// ------------------------------------------------------------------------------------------------ doręczenia

/**
 * Zapis doręczenia zaraz po wysyłce (AUD-064). Kanał albo odbiorca usunięty w trakcie wysyłki (panel, /stop) zostaje w historii jako NULL – jak po
 * ON DELETE SET NULL – zamiast łamać klucz obcy; alarm usunięty razem z instancją nie zostawia wiersza. Usunięcie równoległe między odczytem a
 * sprawdzeniem klucza: drugi zapis bez odbiorcy i kanału. Poza transakcją (błąd klucza obcego kończyłby całą transakcję).
 */
export async function recordDelivery(q: Queryable, d: {
  alertId: string | number; accountId: string; recipientId: string | null; channelId: string | null; kind: ChannelKind; recipientName: string;
  status: DeliveryStatus; error?: string | null; providerRef?: string | null; at: Date; dueAt?: Date | null;
}): Promise<void> {
  const insert = (recipientId: string | null, channelId: string | null) => q.query(
    `INSERT INTO alert_deliveries(alert_id, account_id, recipient_id, channel_id, kind, recipient_name, status, error, provider_ref, at, updated_at, due_at)
     SELECT $1::bigint, $2::uuid, (SELECT id FROM alert_recipients WHERE id = $3::uuid), (SELECT id FROM alert_channels WHERE id = $4::uuid), $5, $6, $7, $8, $9, $10, $10, $11
      WHERE EXISTS (SELECT 1 FROM alert_log WHERE id = $1::bigint)`,
    [d.alertId, d.accountId, recipientId, channelId, d.kind, d.recipientName, d.status, d.error ?? null, d.providerRef ?? null, d.at, d.dueAt ?? null],
  );
  try {
    await insert(d.recipientId, d.channelId);
  } catch (e) {
    if ((e as { code?: string }).code !== '23503') throw e; // błąd pg niesie SQLSTATE w `code`; 23503 = naruszenie klucza obcego
    await insert(null, null);
  }
}

/** webhook statusu Twilio: `delivered` / `undelivered` / `failed` z ceną (ujemna u Twilio → wartość bezwzględna, w mikro) */
export async function updateDeliveryByProvider(q: Queryable, providerRef: string, s: { status: 'delivered' | 'failed'; error?: string | null; price?: string | null; currency?: string | null }, now: Date): Promise<boolean> {
  const micros = s.price !== null && s.price !== undefined && s.price !== '' && Number.isFinite(Number(s.price)) ? Math.round(Math.abs(Number(s.price)) * 1_000_000) : null;
  const r = await q.query(
    `UPDATE alert_deliveries SET status = CASE WHEN status = 'confirmed' THEN status ELSE $2 END, error = COALESCE($3, error),
            cost_micros = COALESCE($4, cost_micros), cost_currency = COALESCE($5, cost_currency), updated_at = $6
      WHERE provider_ref = $1 AND kind = 'sms'`,
    [providerRef, s.status, s.error ?? null, micros, s.currency ? s.currency.toUpperCase() : null, now],
  );
  return (r.rowCount ?? 0) > 0;
}

/** kliknięcie / odpowiedź odbiorcy: doręczenie tym kanałem staje się `confirmed` */
export async function confirmDelivery(q: Queryable, alertId: string | number, channelId: string | null, kind: ChannelKind, now: Date): Promise<void> {
  if (!channelId) return;
  await q.query(
    `UPDATE alert_deliveries SET status='confirmed', updated_at=$4 WHERE alert_id=$1 AND channel_id=$2 AND kind=$3 AND status IN ('sent','delivered')`,
    [alertId, channelId, kind, now],
  );
}

// ------------------------------------------------------------------------------------------------ tokeny akcji (push, e-mail)

const TOKEN_TTL_MS = 48 * 3_600_000;
const b64u = (b: Buffer) => b.toString('base64url');
/** klucz HMAC tokenów akcji: wyprowadzony z JWT_SECRET z etykietą przeznaczenia, żeby ten sam klucz nie podpisywał dwóch różnych rzeczy (sesje i tokeny akcji) */
const tokenKey = (secret: string) => createHmac('sha256', secret).update('glucarehub:alert-action:v1').digest();

/**
 * Token „Zajmuję się” / „Drzemka” spoza Telegrama: `v1.<alertId>.<channelId>.<exp>.<hmac>` – HMAC-SHA256 z JWT_SECRET. Niesie tylko id
 * (bez danych zdrowotnych), ważny 48 h, działa dla jednego alarmu i jednego kanału (po nim wiadomo, kto kliknął). Powtórne użycie jest
 * dozwolone (Cofnij po Zajmuję się); „Już zapisane” wraca jak w Telegramie.
 */
export function actionToken(secret: string, alertId: string | number, channelId: string, now: Date): string {
  const exp = Math.floor((now.getTime() + TOKEN_TTL_MS) / 1000);
  const body = `v1.${alertId}.${channelId}.${exp}`;
  return `${body}.${b64u(createHmac('sha256', tokenKey(secret)).update(body).digest()).slice(0, 32)}`;
}
export function parseActionToken(secret: string, token: string, now: Date): { alertId: string; channelId: string } | null {
  const m = /^v1\.(\d{1,18})\.([0-9a-f-]{36})\.(\d{1,12})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return null;
  const body = `v1.${m[1]}.${m[2]}.${m[3]}`;
  const want = Buffer.from(b64u(createHmac('sha256', tokenKey(secret)).update(body).digest()).slice(0, 32));
  const got = Buffer.from(m[4]!);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  if (Number(m[3]) * 1000 < now.getTime()) return null;
  return { alertId: m[1]!, channelId: m[2]! };
}

/** osobny klucz HMAC wypisu (inne przeznaczenie niż tokeny akcji, ten sam JWT_SECRET) */
const unsubscribeKey = (secret: string) => createHmac('sha256', secret).update('glucarehub:alert-unsubscribe:v1').digest();
/**
 * Token wypisu z maila alarmu (AUD-006): `u1.<channelId>.<hmac>` – tylko id kanału, bez terminu (link w starym mailu działa dalej). Wypis jedynie
 * wyłącza ten kanał, więc nie ma czego chronić terminem; nagłówek List-Unsubscribe i link w treści niosą ten sam token.
 */
export function unsubscribeToken(secret: string, channelId: string): string {
  const body = `u1.${channelId}`;
  return `${body}.${b64u(createHmac('sha256', unsubscribeKey(secret)).update(body).digest()).slice(0, 32)}`;
}
export function parseUnsubscribeToken(secret: string, token: string): string | null {
  const m = /^u1\.([0-9a-f-]{36})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return null;
  const want = Buffer.from(b64u(createHmac('sha256', unsubscribeKey(secret)).update(`u1.${m[1]}`).digest()).slice(0, 32));
  const got = Buffer.from(m[2]!);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1]! : null;
}

// ------------------------------------------------------------------------------------------------ walidacja (API)

export const recipientBody = z.object({
  name: z.string().trim().min(1).max(60),
  locale: z.enum(['pl', 'en', 'de', 'cs', 'uk']).nullable().optional(),
  units: z.enum(['mg/dl', 'mmol']).nullable().optional(),
  /** pierwszy kanał od razu (SMS albo e-mail); Telegram dołącza linkiem, push – z urządzenia odbiorcy */
  channel: z.object({ kind: z.enum(['sms', 'email']), address: z.string().trim().min(3).max(254) }).strict().optional(),
}).strict();
export const channelBody = z.object({
  kind: z.enum(['sms', 'email']),
  address: z.string().trim().min(3).max(254),
  priority: z.number().int().min(1).max(99).optional(),
}).strict();
export const channelPatch = z.object({
  enabled: z.boolean().optional(),
  priority: z.number().int().min(1).max(99).optional(),
}).strict().refine((b) => Object.keys(b).length > 0, { message: 'Nothing to change' });
export const actBody = z.object({
  token: z.string().min(20).max(200),
  action: z.enum(['ack', 'snooze', 'undo', 'mute']),
}).strict();
/** kod z SMS-a potwierdzającego: 6 cyfr (zły format = 422 validation_error i nie liczy się do prób) */
export const verifyCodeBody = z.object({ code: z.string().trim().regex(/^\d{6}$/, 'Six digits') }).strict();
/** token z linku potwierdzającego albo wypisu (publiczne POST /v1/alerts/confirm i /v1/alerts/unsubscribe) */
export const channelTokenBody = z.object({ token: z.string().min(1).max(200) }).strict();

/** adres kanału po walidacji: SMS → E.164, e-mail → małe litery; zły adres = 422 */
export function normalizeAddress(kind: 'sms' | 'email', raw: string): string {
  if (kind === 'sms') {
    const p = normalizePhone(raw);
    if (!p) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'address', code: 'invalid_phone', message: 'Use the international format, e.g. +48 500 100 200' }] });
    return p;
  }
  const e = raw.trim().toLowerCase();
  if (!isEmail(e)) throw new ProblemError(422, 'validation_error', 'Request validation failed', { errors: [{ field: 'address', code: 'invalid_email', message: 'Not an e-mail address' }] });
  return e;
}
