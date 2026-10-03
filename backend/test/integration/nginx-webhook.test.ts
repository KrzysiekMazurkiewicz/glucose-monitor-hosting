import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** deploy/staging/nginx.conf: z /v1/webhooks* do API przechodzi tylko POST na dokładną ścieżkę webhooka Stripe (sprawdzone też na nginx 1.31.6, README-STAGING.md). */
const conf = readFileSync(new URL('../../deploy/staging/nginx.conf', import.meta.url), 'utf8');
const locations = [...conf.matchAll(/^\s*location\s+([^{]+?)\s*\{/gm)].map((m) => m[1]!.trim());
const body = (sel: string) => {
  const i = conf.indexOf(`location ${sel} {`);
  expect(i, sel).toBeGreaterThan(-1);
  return conf.slice(i, conf.indexOf('\n  }', i));
};

describe('deploy/staging/nginx.conf: webhook Stripe', () => {
  it('dokładna ścieżka, tylko POST, stały URI do api:3000; reszta /v1/webhooks* = 404', () => {
    const wh = body('= /v1/webhooks/stripe');
    expect(wh).toMatch(/limit_except POST \{ deny all; \}/);
    expect(wh).toContain('proxy_pass http://api:3000/v1/webhooks/stripe;');
    expect(wh).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(wh).not.toMatch(/proxy_request_buffering off|client_max_body_size\s+0/);
    expect(body('/v1/webhooks')).toMatch(/return 404;/);
  });
  it('żaden inny blok nie dotyczy /v1/webhooks', () => {
    expect(locations.filter((l) => l.includes('webhooks')).sort()).toEqual(['/v1/webhooks', '= /v1/webhooks/stripe']);
    expect(locations.filter((l) => /^~/.test(l))).toEqual([]);
  });
});
