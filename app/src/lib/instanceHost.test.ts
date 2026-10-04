import { afterEach, describe, expect, it, vi } from 'vitest';
import { DNS_LABEL_MAX, instanceHost, normalizeBaseDomain, normalizeHostSuffix } from '@/config';
import { SUBDOMAIN_MAX, subdomainMax, subdomainProblem, subdomainValid } from '@/lib/validation';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** fresh copy of config.ts + validation.ts under the given build-time env */
async function withEnv(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) vi.stubEnv(k, '');
    else vi.stubEnv(k, v);
  }
  const cfg = await import('@/config');
  const val = await import('@/lib/validation');
  return { cfg, val };
}

describe('instanceHost – host = <sub><suffix>.<base domain>', () => {
  it('explicit suffix and base domain: abc → abc-gh.xyz-365.com', () => {
    expect(instanceHost('abc', { suffix: '-gh', baseDomain: 'xyz-365.com' })).toBe('abc-gh.xyz-365.com');
  });

  it('VITE_INSTANCE_HOST_SUFFIX=-gh + VITE_INSTANCE_BASE_DOMAIN=xyz-365.com → preview abc-gh.xyz-365.com, url https://abc-gh.xyz-365.com', async () => {
    const { cfg } = await withEnv({ VITE_INSTANCE_HOST_SUFFIX: '-gh', VITE_INSTANCE_BASE_DOMAIN: 'xyz-365.com' });
    expect(cfg.instanceHost('abc')).toBe('abc-gh.xyz-365.com');
    expect(cfg.instanceUrl('abc')).toBe('https://abc-gh.xyz-365.com');
    expect(cfg.config.instanceHostSuffix).toBe('-gh');
    // the status host stays on VITE_DOMAIN; public mailboxes use CONTACT_DOMAIN, not the instance host
    expect(`${cfg.config.statusHost}.${cfg.config.domain}`).toBe(`status.${cfg.config.domain}`);
    expect(cfg.CONTACT_DOMAIN).toBe('glucarehub.com');
    expect(cfg.config.supportEmail).toBe('support@glucarehub.com');
    expect(cfg.config.supportEmail).toBe(cfg.CONTACT_EMAILS.support);
    expect(cfg.config.supportEmail).not.toContain(cfg.config.domain);
  });

  it('no suffix when the variable is empty or unset (the default): <sub>.<VITE_DOMAIN>', async () => {
    const empty = await withEnv({ VITE_INSTANCE_HOST_SUFFIX: '', VITE_INSTANCE_BASE_DOMAIN: '' });
    expect(empty.cfg.instanceHost('abc')).toBe(`abc.${empty.cfg.config.domain}`);
    expect(empty.cfg.config.instanceBaseDomain).toBe(empty.cfg.config.domain);
    const dflt = await import('@/config');
    expect(dflt.instanceHost('abc')).toBe(`abc.${dflt.config.domain}`);
  });

  it('VITE_INSTANCE_BASE_DOMAIN falls back to VITE_DOMAIN when only the latter is set', async () => {
    const { cfg } = await withEnv({ VITE_DOMAIN: 'example.org', VITE_INSTANCE_BASE_DOMAIN: '', VITE_INSTANCE_HOST_SUFFIX: '-gh' });
    expect(cfg.instanceHost('abc')).toBe('abc-gh.example.org');
  });

  it('normalisation tolerates typos: case, spaces, dots – only a-z0-9- survive in the suffix', () => {
    expect(normalizeHostSuffix(' -GH ')).toBe('-gh');
    expect(normalizeHostSuffix('.-gh.')).toBe('-gh');
    expect(normalizeHostSuffix(undefined)).toBe('');
    expect(normalizeBaseDomain(' .XYZ-365.com. ', 'x.y')).toBe('xyz-365.com');
    expect(normalizeBaseDomain('', 'x.y')).toBe('x.y');
    expect(normalizeBaseDomain(undefined, 'x.y')).toBe('x.y');
  });
});

describe('name validation counts the host suffix (DNS label ≤ 63)', () => {
  it('without a suffix the limit is the backend limit (40)', () => {
    expect(subdomainMax('')).toBe(SUBDOMAIN_MAX);
    expect(subdomainProblem('a'.repeat(40), '')).toBeNull();
    expect(subdomainProblem('a'.repeat(41), '')).toBe('too_long');
  });

  it('-gh: still 40 (40 + 3 = 43 ≤ 63)', () => {
    expect(subdomainMax('-gh')).toBe(40);
    expect(subdomainValid('a'.repeat(40), '-gh')).toBe(true);
  });

  it('a long suffix shortens the maximum so that name + suffix ≤ 63', () => {
    const suffix = `-${'x'.repeat(29)}`; // 30 characters
    expect(subdomainMax(suffix)).toBe(DNS_LABEL_MAX - 30);
    expect(subdomainProblem('a'.repeat(33), suffix)).toBeNull();
    expect(subdomainProblem('a'.repeat(34), suffix)).toBe('too_long');
    expect((`${'a'.repeat(33)}${suffix}`).length).toBe(63);
  });

  it('an absurd suffix never makes the maximum smaller than the minimum', () => {
    expect(subdomainMax('-'.padEnd(70, 'x'))).toBe(3);
  });

  it('with the real build-time env: VITE_INSTANCE_HOST_SUFFIX of 30 characters → max 33 and the message numbers follow', async () => {
    const { val } = await withEnv({ VITE_INSTANCE_HOST_SUFFIX: `-${'x'.repeat(29)}` });
    expect(val.subdomainMax()).toBe(33);
    expect(val.subdomainProblem('a'.repeat(34))).toBe('too_long');
    expect(val.subdomainValid('a'.repeat(33))).toBe(true);
  });
});
