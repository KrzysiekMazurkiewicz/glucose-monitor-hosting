import { createHash } from 'node:crypto';
import type { NightscoutReader } from '../ports.js';
import { containerNameFor } from '../services/instance-spec.js';

/**
 * Czyta API instancji Nightscout po sieci instancji (`http://ns-<subdomain>:1337`), tak jak sonda statusu.
 * Uwierzytelnienie: nagłówek `api-secret` = SHA-1 z API_SECRET (format Nightscouta); sekret nie opuszcza procesu.
 */
export class HttpNightscoutReader implements NightscoutReader {
  constructor(private timeoutMs = 5000, private scheme: 'http' = 'http') {}

  async get(i: { subdomain: string; apiSecret: string }, path: string): Promise<unknown> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.scheme}://${containerNameFor(i.subdomain)}:1337${path}`, {
        headers: { 'api-secret': createHash('sha1').update(i.apiSecret).digest('hex'), accept: 'application/json' },
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error(`nightscout ${path.split('?')[0]}: HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  async send(i: { subdomain: string; apiSecret: string }, method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.scheme}://${containerNameFor(i.subdomain)}:1337${path}`, {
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
    } finally {
      clearTimeout(t);
    }
  }
}
