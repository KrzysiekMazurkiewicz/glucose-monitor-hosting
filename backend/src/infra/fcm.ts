import { createSign } from 'node:crypto';
import type { AppPushResult, AppPushSender } from '../ports.js';

/*
 * Firebase Cloud Messaging (HTTP v1) do telefonów z aplikacją (plan-mobile.md, B5 dla A9): bez bibliotek, z kluczem konta usługi projektu Firebase.
 * Token dostępu OAuth: JWT RS256 podpisany kluczem prywatnym konta usługi → oauth2.googleapis.com, w pamięci do ~minuty przed wygaśnięciem.
 * Klucz i tokeny nigdy nie trafiają do logów ani do treści błędów. Odpowiedzi: 200 = doręczone do FCM; token telefonu nieważny
 * (UNREGISTERED, 404, SENDER_ID_MISMATCH) = `gone` (wywołujący czyści token); 401 = jedno ponowienie z nowym tokenem dostępu; reszta = `failed`.
 */

export interface FcmServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri: string;
}

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TIMEOUT_MS = 10_000;
const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/** plik klucza konta usługi (JSON z konsoli Firebase) → wymagane pola; błąd nie cytuje treści pliku */
export function parseServiceAccount(raw: string): FcmServiceAccount {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new Error('FCM service account: not JSON');
  }
  const str = (k: string) => (typeof o[k] === 'string' && (o[k] as string).length > 0 ? (o[k] as string) : null);
  const projectId = str('project_id');
  const email = str('client_email');
  const key = str('private_key');
  if (o.type !== 'service_account' || !projectId || !email || !key?.includes('PRIVATE KEY')) {
    throw new Error('FCM service account: missing type=service_account, project_id, client_email or private_key');
  }
  return { project_id: projectId, client_email: email, private_key: key, token_uri: str('token_uri') ?? 'https://oauth2.googleapis.com/token' };
}

export class FcmSender implements AppPushSender {
  private access: { token: string; exp: number } | null = null;

  constructor(
    private readonly sa: FcmServiceAccount,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  private assertion(): string {
    const iat = Math.floor(this.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify({ iss: this.sa.client_email, scope: SCOPE, aud: this.sa.token_uri, iat, exp: iat + 3600 }));
    const sig = createSign('RSA-SHA256').update(`${head}.${body}`).sign(this.sa.private_key).toString('base64url');
    return `${head}.${body}.${sig}`;
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.exp - 60_000 > this.now()) return this.access.token;
    const r = await this.fetchImpl(this.sa.token_uri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: this.assertion() }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!r.ok) throw new Error(`FCM OAuth: HTTP ${r.status}`);
    const j = (await r.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof j.access_token !== 'string') throw new Error('FCM OAuth: no access_token');
    const ttl = typeof j.expires_in === 'number' ? j.expires_in : 3600;
    this.access = { token: j.access_token, exp: this.now() + ttl * 1000 };
    return this.access.token;
  }

  async send(token: string, data: Record<string, string>, opts: { ttlSec: number; collapseKey?: string; priority: 'high' | 'normal' }): Promise<AppPushResult> {
    const body = JSON.stringify({
      message: {
        token,
        data,
        android: { priority: opts.priority === 'high' ? 'HIGH' : 'NORMAL', ttl: `${opts.ttlSec}s`, ...(opts.collapseKey ? { collapse_key: opts.collapseKey } : {}) },
      },
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let r: Response;
      try {
        r = await this.fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(this.sa.project_id)}/messages:send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        return { ok: false, error: 'failed' };
      }
      if (r.ok) return { ok: true };
      if (r.status === 401 && attempt === 0) {
        this.access = null; // token dostępu odrzucony: nowy i jeszcze raz
        continue;
      }
      if (r.status === 404) return { ok: false, error: 'gone' };
      const err = (await r.json().catch(() => null)) as { error?: { details?: { errorCode?: string }[] } } | null;
      const codes = (err?.error?.details ?? []).map((d) => d.errorCode);
      if (codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) return { ok: false, error: 'gone' };
      return { ok: false, error: 'failed' };
    }
    return { ok: false, error: 'failed' };
  }
}
