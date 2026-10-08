import { createHash } from 'node:crypto';
import type { NightscoutReader } from '../ports.js';
import { containerNameFor } from '../services/instance-spec.js';

/**
 * Czyta API instancji Nightscout po sieci instancji (`http://ns-<subdomain>:1337`), tak jak sonda statusu.
 * Uwierzytelnienie: nagłówek `api-secret` = SHA-1 z API_SECRET (format Nightscouta); sekret nie opuszcza procesu.
 *
 * `baseUrl` (np. `http://127.0.0.1:1337`) kieruje każdą subdomenę na jedną instancję – tylko testy z prawdziwym
 * Nightscoutem (`NS_REAL_URL`). Bez niego adresem zostaje kontener `ns-<subdomena>`.
 */
export class HttpNightscoutReader implements NightscoutReader {
  constructor(private timeoutMs = 5000, private scheme: 'http' = 'http', private baseUrl?: string) {}

  private urlFor(subdomain: string, path: string): string {
    const base = (this.baseUrl ? this.baseUrl : `${this.scheme}://${containerNameFor(subdomain)}:1337`).replace(/\/$/, '');
    return base + (path.startsWith('/') ? path : `/${path}`);
  }

  async get(i: { subdomain: string; apiSecret: string }, path: string, opts?: { timeoutMs?: number }): Promise<unknown> {
    const timeoutMs = opts?.timeoutMs ?? this.timeoutMs;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(this.urlFor(i.subdomain, path), {
        headers: { 'api-secret': createHash('sha1').update(i.apiSecret).digest('hex'), accept: 'application/json' },
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`nightscout ${path.split('?')[0]}: HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      // limit obejmuje też czytanie treści; sam AbortError („This operation was aborted”) nie mówi, które żądanie nie zdążyło
      if (ctl.signal.aborted) throw new Error(`nightscout ${path.split('?')[0]}: timeout after ${timeoutMs} ms`);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }

  async send(i: { subdomain: string; apiSecret: string }, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.urlFor(i.subdomain, path), {
        method,
        headers: {
          'api-secret': createHash('sha1').update(i.apiSecret).digest('hex'),
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctl.signal,
      });
      if (method === 'DELETE' && res.status === 404) return { notFound: true };
      if (!res.ok) throw new Error(`nightscout ${method} ${path.split('?')[0]}: HTTP ${res.status}`);
      const text = await res.text();
      return text ? JSON.parse(text) : null;
    } catch (e) {
      if (ctl.signal.aborted) throw new Error(`nightscout ${method} ${path.split('?')[0]}: timeout after ${this.timeoutMs} ms`);
      throw e;
    } finally {
      clearTimeout(t);
    }
  }
}
