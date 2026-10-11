import type { Ctx } from '../ctx.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

/*
 * Telefony z aplikacją na koncie (panel WWW › Powiadomienia › Odbiorcy i kanały; plan-mobile.md B3b/W1, polecenie właściciela 10.10.2026).
 * Lista żywych telefonów z tym, co widać z serwera: wersja, ostatnia aktywność, cukier na blokadzie, token Firebase, ostatni push, ostatnie
 * pobranie danych i to, co telefon zgłasza przy pobraniu: kiedy push do niego dotarł (potwierdzenie) i zgody telefonu. Samo pobranie nie
 * potwierdza pushu: bez pushu telefon pobiera dane z zapasowego budzika co minutę. Test z panelu: API zapisuje prośbę,
 * pętla `live` orchestratora wysyła push `t=live` z `test=1` (tylko orchestrator ma klucz Firebase), telefon pokazuje powiadomienie i pobiera dane.
 */

export const DEVICE_TEST_EVERY_SEC = 30;

export interface AppDeviceStatus {
  id: string;
  label: string | null;
  platform: 'android' | 'ios';
  role: 'owner' | 'caregiver';
  /** telefon opiekuna (B8): odbiorca alarmów, którym jest, i jego imię z listy rodziny; telefon właściciela – null */
  recipientId: string | null;
  recipientName: string | null;
  appVersion: string | null;
  osVersion: string | null;
  createdAt: string;
  lastSeenAt: string;
  /** cukier na blokadzie i widżet włączone (telefon ma token podglądu) */
  liveView: boolean;
  /** alarmy na tym telefonie włączone w aplikacji (dzwoni przy alarmach, gdy ma też token Firebase) */
  alarms: boolean;
  /** telefon zgłosił token Firebase */
  push: boolean;
  /** ostatni push „są nowe dane” albo test */
  lastPushAt: string | null;
  /** ostatnie pobranie GET /v1/app/live przez telefon */
  lastFetchAt: string | null;
  /** kiedy push ostatnio dotarł na telefon (zgłoszone przy pobraniu, czas serwera); null = nie zgłosił (aplikacja do 0.2.1 albo bez pushu) */
  lastPushReceivedAt: string | null;
  /** zgłoszone przez telefon przy ostatnim pobraniu; null = jeszcze nie zgłosił (albo, przy `pauseWhenUnused`, telefon nie umie tego sprawdzić) */
  notifications: boolean | null;
  batteryUnrestricted: boolean | null;
  /** „Wstrzymaj aktywność aplikacji, jeśli nie jest używana” włączone: po kilku miesiącach bez otwierania Android wstrzyma aplikację */
  pauseWhenUnused: boolean | null;
  /** widżety GlucareHub na ekranie głównym */
  widgets: number | null;
  test: { requestedAt: string | null; sentAt: string | null };
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

function view(d: Record<string, any>): AppDeviceStatus {
  const st = (d.phone_state ?? {}) as { notifications?: unknown; battery?: unknown; pause?: unknown; widgets?: unknown };
  return {
    id: d.id, label: d.label, platform: d.platform, role: d.role, recipientId: d.recipient_id ?? null, recipientName: d.recipient_name ?? null,
    appVersion: d.app_version, osVersion: d.os_version,
    createdAt: iso(d.created_at)!, lastSeenAt: iso(d.last_seen_at)!,
    liveView: !!d.live_token_hash, alarms: !!d.alarms_enabled, push: !!d.push_token,
    lastPushAt: iso(d.test_sent_at && (!d.live_pushed_at || d.test_sent_at > d.live_pushed_at) ? d.test_sent_at : d.live_pushed_at),
    lastFetchAt: iso(d.live_fetched_at),
    lastPushReceivedAt: iso(d.push_received_at),
    notifications: typeof st.notifications === 'boolean' ? st.notifications : null,
    batteryUnrestricted: typeof st.battery === 'boolean' ? st.battery : null,
    pauseWhenUnused: typeof st.pause === 'boolean' ? st.pause : null,
    widgets: typeof st.widgets === 'number' ? st.widgets : null,
    test: { requestedAt: iso(d.test_requested_at), sentAt: iso(d.test_sent_at) },
  };
}

/** GET /v1/me/devices: żywe telefony konta (właściciela i opiekunów), od najstarszego; `serverTime` – panel liczy „ile temu” i czas testu bez błędu zegara komputera */
export async function listAppDevices(ctx: Ctx, accountId: string): Promise<{ serverTime: string; items: AppDeviceStatus[] }> {
  const rows = (await ctx.db.query(
    `SELECT d.*, r.name AS recipient_name FROM app_devices d LEFT JOIN alert_recipients r ON r.id = d.recipient_id
      WHERE d.account_id=$1 AND d.revoked_at IS NULL ORDER BY d.created_at, d.id`,
    [accountId],
  )).rows;
  return { serverTime: ctx.clock.now().toISOString(), items: rows.map(view) };
}

async function ownLive(ctx: Ctx, accountId: string, deviceId: string): Promise<Record<string, any>> {
  const d = (await ctx.db.query(
    `SELECT d.*, r.name AS recipient_name FROM app_devices d LEFT JOIN alert_recipients r ON r.id = d.recipient_id WHERE d.id=$1 AND d.account_id=$2 AND d.revoked_at IS NULL`,
    [deviceId, accountId],
  )).rows[0];
  if (!d) throw new ProblemError(404, 'device_not_found', 'No such phone on this account');
  return d;
}

/**
 * POST /v1/me/devices/:id/test: prośba o push testowy (wyśle go pętla `live` orchestratora w ciągu kilkunastu sekund).
 * Bez tokenu Firebase → 409 `push_not_registered`; częściej niż co 30 s → 429 `test_throttled`.
 */
export async function requestAppDeviceTest(ctx: Ctx, accountId: string, deviceId: string): Promise<AppDeviceStatus> {
  const d = await ownLive(ctx, accountId, deviceId);
  if (!d.push_token) throw new ProblemError(409, 'push_not_registered', 'This phone has not registered for push yet: open the app on it once');
  const now = ctx.clock.now();
  if (d.test_requested_at && now.getTime() - new Date(d.test_requested_at).getTime() < DEVICE_TEST_EVERY_SEC * 1000) {
    const left = DEVICE_TEST_EVERY_SEC - Math.floor((now.getTime() - new Date(d.test_requested_at).getTime()) / 1000);
    throw new ProblemError(429, 'test_throttled', 'A test was requested a moment ago', { retryAfterSeconds: left });
  }
  await ctx.db.query('UPDATE app_devices SET test_requested_at=$3 WHERE id=$1 AND account_id=$2', [deviceId, accountId, now]);
  return view(await ownLive(ctx, accountId, deviceId));
}

/** DELETE /v1/me/devices/:id: odłączenie telefonu z panelu (zgubiony, nieużywany); telefon przestaje pobierać dane i dostawać pushe */
export async function revokeAppDevice(ctx: Ctx, accountId: string, deviceId: string): Promise<void> {
  await ownLive(ctx, accountId, deviceId);
  const now = ctx.clock.now();
  await ctx.db.query(`UPDATE app_devices SET revoked_at=$3, revoked_reason='panel', push_token=NULL WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`, [deviceId, accountId, now]);
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'customer.app_device_revoked', entityType: 'app_device', entityId: deviceId });
}

/**
 * Pobranie GET /v1/app/live przez telefon: czas pobrania, stan telefonu i odbiór pushu z nagłówka `X-GH-Phone: notif=1;battery=0;push=12;pause=0;widgets=1`
 * (`push` = ile sekund temu dotarł ostatni push; zapis w czasie serwera, więc zegar telefonu nie ma znaczenia; czas odbioru tylko rośnie).
 * Zły albo brakujący nagłówek nie zmienia zapisanego stanu.
 */
export async function touchLiveFetch(ctx: Ctx, deviceId: string, header: unknown): Promise<void> {
  const { pushAgeSec, ...rest } = parsePhoneState(typeof header === 'string' ? header : undefined) ?? {};
  const now = ctx.clock.now();
  const state = Object.keys(rest).length ? rest : null;
  const received = pushAgeSec !== undefined ? new Date(now.getTime() - pushAgeSec * 1000) : null;
  await ctx.db.query(
    `UPDATE app_devices SET live_fetched_at=$2, phone_state=COALESCE($3::jsonb, phone_state), push_received_at=GREATEST(push_received_at, $4::timestamptz)
      WHERE id=$1`,
    [deviceId, now, state ? JSON.stringify(state) : null, received],
  );
}

export interface PhoneReport { notifications?: boolean; battery?: boolean; pause?: boolean; widgets?: number; pushAgeSec?: number }

export function parsePhoneState(h: string | undefined): PhoneReport | null {
  if (!h || h.length > 200) return null;
  const out: PhoneReport = {};
  for (const part of h.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (k === 'push' && v !== undefined && /^\d{1,9}$/.test(v)) out.pushAgeSec = Number(v);
    if (k === 'widgets' && v !== undefined && /^\d{1,2}$/.test(v)) out.widgets = Number(v);
    if (v !== '0' && v !== '1') continue;
    if (k === 'notif') out.notifications = v === '1';
    if (k === 'battery') out.battery = v === '1';
    if (k === 'pause') out.pause = v === '1';
  }
  return Object.keys(out).length ? out : null;
}
