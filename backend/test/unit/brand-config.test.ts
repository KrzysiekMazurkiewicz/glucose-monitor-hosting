import { describe, expect, it } from 'vitest';
import { DEFAULT_BRAND, DEFAULT_ERROR_TYPE_BASE_URL, DEFAULT_MAIL_FROM, brandToken, contactAddresses, formatMailFrom, loadConfig, productUserAgent } from '../../src/config.js';
import { generateKeyB64 } from '../../src/crypto/secretbox.js';
import { problemType } from '../../src/services/errors.js';
import { suspendedByAdminProblem } from '../../src/services/customer.js';
import { GitHubVersionSource } from '../../src/services/aaps/versions.js';

const base = { DATABASE_URL: 'postgres://x', JWT_SECRET: 'x'.repeat(48), ENCRYPTION_KEY: generateKeyB64() };

describe('marka, skrzynki i prefiks type', () => {
  it('domyślne wartości są w jednym miejscu konfiguracji', () => {
    const c = loadConfig(base);
    expect(c.brand).toBe(DEFAULT_BRAND);
    expect(c.brand).toBe('GlucareHub');
    expect(c.errorTypeBaseUrl).toBe(DEFAULT_ERROR_TYPE_BASE_URL);
    expect(c.errorTypeBaseUrl).toBe('https://glucarehub.com/problems/');
    expect(c.mailFrom).toBe(DEFAULT_MAIL_FROM);
    expect(c.contacts).toEqual(contactAddresses('glucarehub.com'));
    expect(c.mailReplyTo).toBe('support@glucarehub.com');
    expect(c.contacts).toEqual({
      support: 'support@glucarehub.com',
      hello: 'hello@glucarehub.com',
      billing: 'billing@glucarehub.com',
      privacy: 'privacy@glucarehub.com',
      security: 'security@glucarehub.com',
    });
  });

  it('BRAND, ERROR_TYPE_BASE_URL i CONTACT_EMAIL_DOMAIN da się nadpisać; zły URL odrzuca start', () => {
    const c = loadConfig({ ...base, BRAND: 'Inna Marka', ERROR_TYPE_BASE_URL: 'https://errors.example.test/p', CONTACT_EMAIL_DOMAIN: 'Example.Test' });
    expect(c.brand).toBe('Inna Marka');
    expect(c.errorTypeBaseUrl).toBe('https://errors.example.test/p/');
    expect(c.mailReplyTo).toBe('support@example.test');
    expect(formatMailFrom(c.mailFrom, c.brand)).toBe('Inna Marka <noreply@send.glucarehub.com>');
    expect(formatMailFrom('Inna <a@b.example>', c.brand)).toBe('Inna <a@b.example>');
    expect(productUserAgent(c.brand, 'orchestrator')).toBe('innamarka-orchestrator/1');
    expect(brandToken('GlucareHub')).toBe('glucarehub');
    for (const bad of ['http://glucarehub.com/problems/', 'https://user:pw@glucarehub.com/problems/', 'https://glucarehub.com/problems/?x=1', 'https://glucarehub.com/', 'not a url']) {
      expect(() => loadConfig({ ...base, ERROR_TYPE_BASE_URL: bad }), bad).toThrow(/ERROR_TYPE_BASE_URL/);
    }
    expect(() => loadConfig({ ...base, BRAND: 'zła<marka>' })).toThrow(/BRAND/);
  });

  it('problemType i 409 suspended_by_admin biorą podany prefiks', () => {
    expect(problemType('validation_error', DEFAULT_ERROR_TYPE_BASE_URL)).toBe('https://glucarehub.com/problems/validation_error');
    expect(problemType('bad_request', 'https://errors.example.test/p')).toBe('https://errors.example.test/p/bad_request');
    const err = suspendedByAdminProblem('https://errors.example.test/p/');
    expect(err.extra.type).toBe('https://errors.example.test/p/suspended-by-admin');
    expect(err.code).toBe('suspended_by_admin');
  });

  it('User-Agent do GitHuba bierze się z marki', async () => {
    const calls: Array<{ headers?: Record<string, string> }> = [];
    const fetchFn = (async (_url: string, init?: { headers?: Record<string, string> }) => {
      calls.push(init ?? {});
      return new Response('[]', { status: 200 });
    }) as typeof fetch;
    const src = new GitHubVersionSource(fetchFn);
    await src.fetchTags('nightscout/AndroidAPS');
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.headers?.['user-agent'] === 'glucarehub-aaps-builder/1')).toBe(true);
  });
});
