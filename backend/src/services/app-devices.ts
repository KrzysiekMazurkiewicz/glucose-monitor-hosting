import type { Ctx } from '../ctx.js';
import { audit } from './audit.js';
import { ProblemError } from './errors.js';

/*
 * Telefony z aplikacją na koncie (panel WWW › Powiadomienia › Odbiorcy i kanały; plan-mobile.md B3b/W1, polecenie właściciela 10.10.2026).
 * Lista żywych telefonów z tym, co widać z serwera: wersja, ostatnia aktywność, cukier na blokadzie, token Firebase, ostatni push i ostatnie
 * pobranie danych przez telefon (potwierdzenie, że push dotarł), zgody telefonu zgłoszone przy pobraniu. Test z panelu: API zapisuje prośbę,
 * pętla `live` orchestratora wysyła push `t=test` (tylko orchestrator ma klucz Firebase), telefon pokazuje powiadomienie i pobiera dane.
 */

export const DEVICE_TEST_EVERY_SEC = 30;

export interface AppDeviceStatus {
  id: string;
  label: string | null;
  platform: 'android' | 'ios';
  role: 'owner' | 'caregiver';
  appVersion: string | null;
  osVersion: string | null;
  createdAt: string;
  lastSeenAt: string;
  /** cukier na blokadzie i widżet włączone (telefon ma token podglądu) */
  liveView: boolean;
  /** telefon zgłosił token Firebase */
  push: boolean;
  /** ostatni push „są nowe dane” albo test */
  lastPushAt: string | null;
  /** ostatnie pobranie GET /v1/app/live przez telefon */
  lastFetchAt: string | null;
  /** zgłoszone przez telefon przy ostatnim pobraniu; null = jeszcze nie zgłosił */
  notifications: boolean | null;
  batteryUnrestricted: boolean | null;
  test: { requestedAt: string | null; sentAt: string | null };
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

function view(d: Record<string, any>): AppDeviceStatus {
  const st = (d.phone_state ?? {}) as { notifications?: unknown; battery?: unknown };
  return {
    id: d.id, label: d.label, platform: d.platform, role: d.role, appVersion: d.app_version, osVersion: d.os_version,
    createdAt: iso(d.created_at)!, lastSeenAt: iso(d.last_seen_at)!,
    liveView: !!d.live_token_hash, push: !!d.push_token,
    lastPushAt: iso(d.test_sent_at && (!d.live_pushed_at || d.test_sent_at > d.live_pushed_at) ? d.test_sent_at : d.live_pushed_at),
    lastFetchAt: iso(d.live_fetched_at),
    notifications: typeof st.notifications === 'boolean' ? st.notifications : null,
    batteryUnrestricted: typeof st.battery === 'boolean' ? st.battery : null,
    test: { requestedAt: iso(d.test_requested_at), sentAt: iso(d.test_sent_at) },
  };
}

/** GET /v1/me/devices: żywe telefony konta, od najstarszego */
export async function listAppDevices(ctx: Ctx, accountId: string): Promise<{ items: AppDeviceStatus[] }> {
  const rows = (await ctx.db.query('SELECT * FROM app_devices WHERE account_id=$1 AND revoked_at IS NULL ORDER BY created_at, id', [accountId])).rows;
  return { items: rows.map(view) };
}

async function ownLive(ctx: Ctx, accountId: string, deviceId: string): Promise<Record<string, any>> {
  const d = (await ctx.db.query('SELECT * FROM app_devices WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL', [deviceId, accountId])).rows[0];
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
  const r = (await ctx.db.query('UPDATE app_devices SET test_requested_at=$3 WHERE id=$1 AND account_id=$2 RETURNING *', [deviceId, accountId, now])).rows[0];
  return view(r);
}

/** DELETE /v1/me/devices/:id: odłączenie telefonu z panelu (zgubiony, nieużywany); telefon przestaje pobierać dane i dostawać pushe */
export async function revokeAppDevice(ctx: Ctx, accountId: string, deviceId: string): Promise<void> {
  await ownLive(ctx, accountId, deviceId);
  const now = ctx.clock.now();
  await ctx.db.query(`UPDATE app_devices SET revoked_at=$3, revoked_reason='panel', push_token=NULL WHERE id=$1 AND account_id=$2 AND revoked_at IS NULL`, [deviceId, accountId, now]);
  await audit(ctx.db, now, { actorType: 'customer', actorId: accountId, action: 'customer.app_device_revoked', entityType: 'app_device', entityId: deviceId });
}

/**
 * Pobranie GET /v1/app/live przez telefon: czas (potwierdzenie pushu w panelu) i stan zgód z nagłówka `X-GH-Phone: notif=1;battery=0`.
 * Zły albo brakujący nagłówek nie zmienia zapisanego stanu.
 */
export async function touchLiveFetch(ctx: Ctx, deviceId: string, header: unknown): Promise<void> {
  const state = parsePhoneState(typeof header === 'string' ? header : undefined);
  await ctx.db.query(
    'UPDATE app_devices SET live_fetched_at=$2, phone_state=COALESCE($3::jsonb, phone_state) WHERE id=$1',
    [deviceId, ctx.clock.now(), state ? JSON.stringify(state) : null],
  );
}

export function parsePhoneState(h: string | undefined): { notifications?: boolean; battery?: boolean } | null {
  if (!h || h.length > 200) return null;
  const out: { notifications?: boolean; battery?: boolean } = {};
  for (const part of h.split(';')) {
    const [k, v] = part.split('=').map((s) => s.trim());
    if (v !== '0' && v !== '1') continue;
    if (k === 'notif') out.notifications = v === '1';
    if (k === 'battery') out.battery = v === '1';
  }
  return Object.keys(out).length ? out : null;
}
