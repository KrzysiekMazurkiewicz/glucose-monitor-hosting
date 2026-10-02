import { createHash } from 'node:crypto';
import type { CgmCloud, CgmCloudKind, CgmProbeResult } from '../ports.js';

/*
 * Sprawdzenie logowania w chmurach producentów – to samo API, którego używa wtyczka `connect` Nightscouta
 * (nightscout-connect) i projekty nightscout-librelink-up / pydexcom / pylibrelinkup. Tylko logowanie i lista połączeń:
 * żadnych zapisów, a treść odpowiedzi producenta nie wychodzi poza ten plik (do klienta trafia kod błędu).
 */

/** LibreLinkUp: region → host API (nightscout-librelink-up, llu-api-endpoints) */
export const LINKUP_HOSTS: Record<string, string> = {
  AE: 'api-ae.libreview.io', AP: 'api-ap.libreview.io', AU: 'api-au.libreview.io', CA: 'api-ca.libreview.io',
  DE: 'api-de.libreview.io', EU: 'api-eu.libreview.io', EU2: 'api-eu2.libreview.io', FR: 'api-fr.libreview.io',
  JP: 'api-jp.libreview.io', US: 'api-us.libreview.io', LA: 'api-la.libreview.io',
};
export const LINKUP_REGIONS = Object.keys(LINKUP_HOSTS);
const LINKUP_VERSION = '4.16.0';

/** Dexcom Share: region → baza usług (pydexcom const.py); identyfikator aplikacji jak w nightscout-connect / pydexcom */
export const DEXCOM_BASES: Record<string, string> = {
  us: 'https://share2.dexcom.com/ShareWebServices/Services/',
  ous: 'https://shareous1.dexcom.com/ShareWebServices/Services/',
};
export const DEXCOM_REGIONS = Object.keys(DEXCOM_BASES);
const DEXCOM_APP_ID = 'd89443d2-327c-4a6f-89e5-496bbb0317db';

type Fetch = typeof fetch;

export class HttpCgmCloud implements CgmCloud {
  constructor(private readonly f: Fetch = fetch, private readonly timeoutMs = 15_000) {}

  async probe(kind: CgmCloudKind, c: { region: string; username: string; password: string }): Promise<CgmProbeResult> {
    try {
      return kind === 'linkup' ? await this.linkup(c) : await this.dexcom(c);
    } catch {
      return { ok: false, error: 'unreachable' };
    }
  }

  private async post(url: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; json: any }> {
    const res = await this.f(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs) });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, json };
  }

  private async linkup(c: { region: string; username: string; password: string }): Promise<CgmProbeResult> {
    const host = LINKUP_HOSTS[c.region.toUpperCase()];
    if (!host) return { ok: false, error: 'wrong_region' };
    const base = { product: 'llu.android', version: LINKUP_VERSION, 'cache-control': 'no-cache' };
    const login = await this.post(`https://${host}/llu/auth/login`, { email: c.username, password: c.password }, base);
    if (login.status === 429) return { ok: false, error: 'locked' };
    if (login.status >= 500 || typeof login.json !== 'object' || login.json === null) return { ok: false, error: 'unreachable' };
    const data = login.json.data ?? {};
    if (data.redirect && data.region) return { ok: false, error: 'wrong_region', region: String(data.region).toUpperCase() };
    switch (data.step?.type) {
      case 'tou': return { ok: false, error: 'terms' };
      case 'pp': return { ok: false, error: 'privacy_policy' };
      case 'verifyEmail': return { ok: false, error: 'verify_email' };
    }
    const token = data.authTicket?.token as string | undefined;
    const userId = data.user?.id as string | undefined;
    if (login.json.status !== 0 || !token || !userId) return { ok: false, error: 'bad_credentials' };
    const res = await this.f(`https://${host}/llu/connections`, {
      headers: { ...base, accept: 'application/json', authorization: `Bearer ${token}`, 'account-id': createHash('sha256').update(userId).digest('hex') },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) return { ok: false, error: res.status === 401 || res.status === 403 ? 'bad_credentials' : 'unreachable' };
    const list = ((await res.json()) as { data?: unknown[] }).data ?? [];
    // konto obserwatora bez udostępnienia od osoby z sensorem: login działa, ale Nightscout nie dostanie odczytów
    return list.length ? { ok: true, patients: list.length } : { ok: false, error: 'no_connection' };
  }

  private async dexcom(c: { region: string; username: string; password: string }): Promise<CgmProbeResult> {
    const base = DEXCOM_BASES[c.region.toLowerCase()];
    if (!base) return { ok: false, error: 'wrong_region' };
    const auth = await this.post(`${base}General/AuthenticatePublisherAccount`, { accountName: c.username, password: c.password, applicationId: DEXCOM_APP_ID }, {});
    if (auth.status === 200 && typeof auth.json === 'string' && auth.json.length > 10) return { ok: true, patients: 1 };
    const code = typeof auth.json === 'object' && auth.json ? String(auth.json.Code ?? '') : '';
    if (/MaxAttempts/i.test(code)) return { ok: false, error: 'locked' };
    if (/AccountPasswordInvalid|AccountNotFound|InvalidArgument|SSO_InternalError|Authenticate/i.test(code)) return { ok: false, error: 'bad_credentials' };
    return { ok: false, error: auth.status >= 500 ? 'unreachable' : 'bad_credentials' };
  }
}
